const express = require("express");
const { v4: uuidv4 } = require("uuid");
const { initDb, getIncidentById, listIncidents, upsertIncident, pool } = require("./db");
const {
  ORDER,
  compareClocks,
  incrementClock,
  mergeClocks,
  normalizeClock
} = require("./vectorClock");
const { createReplicationService } = require("./replication");

const app = express();
app.use(express.json());

const allRegions = (process.env.REGIONS || "us,eu,apac")
  .split(",")
  .map((r) => r.trim())
  .filter(Boolean);

const regionId = process.env.REGION_ID;
if (!regionId || !allRegions.includes(regionId)) {
  throw new Error("REGION_ID must be one of REGIONS");
}

const blockedPeers = new Set(
  (process.env.BLOCKED_PEERS || "")
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean)
);

const peerUrlByRegion = {
  us: process.env.PEER_US_URL,
  eu: process.env.PEER_EU_URL,
  apac: process.env.PEER_APAC_URL
};

const peers = allRegions
  .filter((region) => region !== regionId)
  .map((id) => ({ id, url: peerUrlByRegion[id] }))
  .filter((peer) => Boolean(peer.url));

const replication = createReplicationService({
  regionId,
  peers,
  blockedPeers
});

function applyUpdatableFields(base, patch) {
  const out = { ...base };
  const updatableFields = [
    "title",
    "description",
    "status",
    "severity",
    "assigned_team"
  ];

  for (const field of updatableFields) {
    if (Object.prototype.hasOwnProperty.call(patch, field)) {
      out[field] = patch[field];
    }
  }

  return out;
}

app.get("/health", async (_req, res) => {
  try {
    await pool.query("SELECT 1");
    res.status(200).json({ status: "ok", region: regionId });
  } catch (_error) {
    res.status(500).json({ status: "db_down", region: regionId });
  }
});

app.get("/incidents", async (_req, res) => {
  const incidents = await listIncidents();
  res.status(200).json(incidents);
});

app.get("/incidents/:id", async (req, res) => {
  const incident = await getIncidentById(req.params.id);
  if (!incident) {
    return res.status(404).json({ error: "Incident not found" });
  }
  return res.status(200).json(incident);
});

app.post("/incidents", async (req, res) => {
  const { title, description = "", severity } = req.body;

  if (!title || !severity) {
    return res
      .status(400)
      .json({ error: "title and severity are required fields" });
  }

  const incident = {
    id: uuidv4(),
    title,
    description,
    status: "OPEN",
    severity,
    assigned_team: null,
    vector_clock: incrementClock(normalizeClock({}, allRegions), regionId, allRegions),
    version_conflict: false
  };

  const saved = await upsertIncident(incident);
  return res.status(201).json(saved);
});

app.put("/incidents/:id", async (req, res) => {
  const incident = await getIncidentById(req.params.id);
  if (!incident) {
    return res.status(404).json({ error: "Incident not found" });
  }

  if (!req.body.vector_clock || typeof req.body.vector_clock !== "object") {
    return res.status(400).json({ error: "vector_clock is required" });
  }

  const incomingClock = normalizeClock(req.body.vector_clock, allRegions);
  const localClock = normalizeClock(incident.vector_clock, allRegions);
  const relation = compareClocks(incomingClock, localClock, allRegions);

  if (relation === ORDER.BEFORE) {
    return res
      .status(409)
      .json({ error: "stale update rejected", relation, current: incident });
  }

  if (relation === ORDER.CONCURRENT) {
    return res
      .status(409)
      .json({ error: "concurrent client update rejected", relation, current: incident });
  }

  const mergedBaseClock = mergeClocks(incomingClock, localClock, allRegions);
  const nextClock = incrementClock(mergedBaseClock, regionId, allRegions);
  const updated = applyUpdatableFields(incident, req.body);

  updated.vector_clock = nextClock;
  updated.version_conflict = false;

  const saved = await upsertIncident(updated);
  return res.status(200).json(saved);
});

app.post("/internal/replicate", async (req, res) => {
  const incoming = req.body;
  if (!incoming.id || !incoming.vector_clock) {
    return res.status(400).json({ error: "id and vector_clock are required" });
  }

  const incomingClock = normalizeClock(incoming.vector_clock, allRegions);
  const local = await getIncidentById(incoming.id);

  if (!local) {
    await upsertIncident({
      ...incoming,
      vector_clock: incomingClock,
      version_conflict: Boolean(incoming.version_conflict)
    });
    return res.status(200).json({});
  }

  const localClock = normalizeClock(local.vector_clock, allRegions);
  const relation = compareClocks(incomingClock, localClock, allRegions);

  if (relation === ORDER.BEFORE || relation === ORDER.EQUAL) {
    return res.status(200).json({});
  }

  if (relation === ORDER.AFTER) {
    const mergedClock = mergeClocks(incomingClock, localClock, allRegions);
    await upsertIncident({
      ...local,
      ...incoming,
      vector_clock: mergedClock,
      version_conflict: Boolean(incoming.version_conflict)
    });
    return res.status(200).json({});
  }

  if (relation === ORDER.CONCURRENT) {
    const mergedClock = mergeClocks(incomingClock, localClock, allRegions);
    await upsertIncident({
      ...local,
      vector_clock: mergedClock,
      version_conflict: true
    });
    return res.status(200).json({});
  }

  return res.status(200).json({});
});

app.post("/incidents/:id/resolve", async (req, res) => {
  const incident = await getIncidentById(req.params.id);
  if (!incident) {
    return res.status(404).json({ error: "Incident not found" });
  }

  if (!incident.version_conflict) {
    return res.status(409).json({ error: "Incident has no active conflict" });
  }

  const merged = applyUpdatableFields(incident, req.body);
  merged.version_conflict = false;
  merged.vector_clock = incrementClock(
    normalizeClock(incident.vector_clock, allRegions),
    regionId,
    allRegions
  );

  const saved = await upsertIncident(merged);
  return res.status(200).json(saved);
});

app.post("/internal/replication/block/:peerId", (req, res) => {
  blockedPeers.add(req.params.peerId);
  res.status(200).json({ blocked_peers: Array.from(blockedPeers) });
});

app.post("/internal/replication/unblock/:peerId", (req, res) => {
  blockedPeers.delete(req.params.peerId);
  res.status(200).json({ blocked_peers: Array.from(blockedPeers) });
});

app.get("/internal/replication/blocked", (_req, res) => {
  res.status(200).json({ blocked_peers: Array.from(blockedPeers) });
});

app.post("/internal/replicate/flush", async (_req, res) => {
  await replication.replicateAll();
  res.status(200).json({ status: "replication triggered" });
});

const port = Number(process.env.PORT || 3000);

async function start() {
  await initDb();
  const intervalMs = Number(process.env.REPLICATION_INTERVAL_MS || 5000);
  replication.start(intervalMs);

  app.listen(port, () => {
    console.log(`region ${regionId} listening on ${port}`);
  });
}

start().catch((error) => {
  console.error("failed to start service", error);
  process.exit(1);
});
