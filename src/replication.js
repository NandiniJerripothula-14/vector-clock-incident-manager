const { listIncidents } = require("./db");

function createReplicationService({ regionId, peers, blockedPeers }) {
  async function replicateAll() {
    const incidents = await listIncidents();

    for (const peer of peers) {
      if (blockedPeers.has(peer.id)) {
        continue;
      }

      for (const incident of incidents) {
        try {
          const response = await fetch(`${peer.url}/internal/replicate`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(incident)
          });

          if (!response.ok) {
            console.error(
              `[${regionId}] replication to ${peer.id} failed: ${response.status}`
            );
          }
        } catch (error) {
          console.error(
            `[${regionId}] replication to ${peer.id} error: ${error.message}`
          );
        }
      }
    }
  }

  let timer = null;

  function start(intervalMs) {
    if (timer) {
      clearInterval(timer);
    }

    timer = setInterval(() => {
      replicateAll().catch((error) => {
        console.error(`[${regionId}] replication cycle failed: ${error.message}`);
      });
    }, intervalMs);
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  return {
    start,
    stop,
    replicateAll
  };
}

module.exports = {
  createReplicationService
};
