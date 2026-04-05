const { Pool } = require("pg");

const pool = new Pool({
  connectionString: process.env.DATABASE_URL
});

async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS incidents (
      id UUID PRIMARY KEY NOT NULL,
      title VARCHAR(255) NOT NULL,
      description TEXT,
      status VARCHAR(50) NOT NULL,
      severity VARCHAR(50) NOT NULL,
      assigned_team VARCHAR(100),
      vector_clock JSONB NOT NULL,
      version_conflict BOOLEAN NOT NULL DEFAULT FALSE,
      updated_at TIMESTAMP NOT NULL DEFAULT NOW()
    )
  `);

  await pool.query(
    "CREATE INDEX IF NOT EXISTS idx_incidents_updated_at ON incidents (updated_at)"
  );
}

function mapIncident(row) {
  if (!row) {
    return null;
  }

  return {
    id: row.id,
    title: row.title,
    description: row.description,
    status: row.status,
    severity: row.severity,
    assigned_team: row.assigned_team,
    vector_clock: row.vector_clock,
    version_conflict: row.version_conflict,
    updated_at: row.updated_at
  };
}

async function getIncidentById(id) {
  const { rows } = await pool.query("SELECT * FROM incidents WHERE id = $1", [id]);
  return mapIncident(rows[0]);
}

async function listIncidents() {
  const { rows } = await pool.query("SELECT * FROM incidents ORDER BY updated_at DESC");
  return rows.map(mapIncident);
}

async function upsertIncident(incident) {
  const { rows } = await pool.query(
    `
    INSERT INTO incidents (
      id, title, description, status, severity, assigned_team, vector_clock, version_conflict, updated_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, NOW())
    ON CONFLICT (id) DO UPDATE SET
      title = EXCLUDED.title,
      description = EXCLUDED.description,
      status = EXCLUDED.status,
      severity = EXCLUDED.severity,
      assigned_team = EXCLUDED.assigned_team,
      vector_clock = EXCLUDED.vector_clock,
      version_conflict = EXCLUDED.version_conflict,
      updated_at = NOW()
    RETURNING *
    `,
    [
      incident.id,
      incident.title,
      incident.description || null,
      incident.status,
      incident.severity,
      incident.assigned_team || null,
      JSON.stringify(incident.vector_clock),
      Boolean(incident.version_conflict)
    ]
  );

  return mapIncident(rows[0]);
}

module.exports = {
  pool,
  initDb,
  getIncidentById,
  listIncidents,
  upsertIncident
};
