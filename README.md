# Multi-Region Incident Management System with Vector Clocks

This project implements a distributed, eventually consistent incident management backend across three regions: `us`, `eu`, and `apac`.

## Quick navigation

- What this system demonstrates
- Repository structure
- Step-by-step setup and run
- API contract
- Requirement mapping
- Manual verification commands
- Demo runnable commands (Bash + PowerShell)
- Notes

## What this system demonstrates

- Causal ordering with vector clocks (`BEFORE`, `AFTER`, `EQUAL`, `CONCURRENT`)
- Rejection of stale updates to prevent lost writes
- Asynchronous, idempotent replication between regions
- Conflict detection for concurrent updates (`version_conflict=true`)
- Manual conflict resolution endpoint
- A partition simulation script to prove resilience behavior

## Repository structure

- `docker-compose.yml`: starts all 6 required services
- `Dockerfile`: builds the Node.js app image
- `.env.example`: all required environment variables
- `db/init.sql`: incident schema auto-initialization
- `src/index.js`: API and replication conflict logic
- `src/vectorClock.js`: vector clock operations
- `src/db.js`: DB access helpers
- `src/replication.js`: async replication worker
- `simulate_partition.sh`: end-to-end partition and conflict demo

## Step-by-step setup and run

1. Copy env template.

```bash
cp .env.example .env
```

1. Start the complete stack.

```bash
docker-compose up --build -d
```

1. Check health.

```bash
docker-compose ps
```

You should see these services healthy:

- `db-us`, `region-us`
- `db-eu`, `region-eu`
- `db-apac`, `region-apac`

1. Run the partition simulation.

```bash
chmod +x simulate_partition.sh
./simulate_partition.sh
```

Expected: final printed incident JSON from EU includes:

```json
"version_conflict": true
```

## API contract

### 1) Create incident

- **POST** `/incidents`

Request:

```json
{
  "title": "Database outage",
  "description": "Primary DB unreachable",
  "severity": "HIGH"
}
```

Behavior:

- Creates incident locally.
- Initializes vector clock with local region incremented to 1.
- Default status: `OPEN`.

Example response on US:

```json
{
  "id": "...",
  "status": "OPEN",
  "vector_clock": { "us": 1, "eu": 0, "apac": 0 },
  "version_conflict": false
}
```

### 2) Update incident with vector clock precondition

- **PUT** `/incidents/{id}`

Request (must include client clock):

```json
{
  "status": "ACKNOWLEDGED",
  "assigned_team": "SRE-Team-A",
  "vector_clock": { "us": 1, "eu": 0, "apac": 0 }
}
```

Behavior:

- `BEFORE`: reject with `409` stale update.
- `AFTER` or `EQUAL`: accept update, increment local vector component.
- `CONCURRENT`: reject with `409`.

### 3) Internal replication endpoint

- **POST** `/internal/replicate`

Body: full incident object with vector clock.

Behavior when local row exists:

- Incoming `AFTER` local: overwrite local fields, merge clocks.
- Incoming `BEFORE` local: ignore.
- Incoming `EQUAL` local: ignore (idempotent behavior).
- Incoming `CONCURRENT` local: keep local fields, set `version_conflict=true`, merge clocks.

### 4) Resolve conflict

- **POST** `/incidents/{id}/resolve`

Request example:

```json
{
  "status": "RESOLVED",
  "assigned_team": "SRE-Managers"
}
```

Behavior:

- Requires `version_conflict=true`, else `409`.
- Updates chosen fields, clears conflict flag.
- Increments local vector clock to represent resolution event.

### 5) Helper endpoints used by simulation

- **GET** `/incidents/{id}`
- **POST** `/internal/replication/block/{peerId}`
- **POST** `/internal/replication/unblock/{peerId}`
- **POST** `/internal/replicate/flush`

## How this satisfies each requirement

1. **Containerized system with one compose file**: `docker-compose.yml` defines 6 services and health checks for each.
1. **Incidents schema in each DB**: `db/init.sql` creates required columns/types/constraints.
1. **Create endpoint**: `POST /incidents` sets default `OPEN`, initializes vector clock.
1. **Update endpoint with stale rejection**: `PUT /incidents/{id}` compares request clock with stored clock.
1. **Replication endpoint logic**: `POST /internal/replicate` handles `AFTER/BEFORE/CONCURRENT/EQUAL`.
1. **Concurrent conflict detection**: `CONCURRENT` in replication marks `version_conflict=true`.
1. **Conflict resolution endpoint**: `POST /incidents/{id}/resolve` clears conflict and increments clock.
1. **Partition simulation script**: `simulate_partition.sh` automates partition + concurrent writes + reconciliation.
1. **Causal chain across regions**: vector clock merge+increment rules preserve chains like us -> eu -> apac.
1. **Idempotent replication**: duplicate replication messages become `EQUAL/BEFORE` and are ignored.
1. **Documented env vars**: `.env.example` includes DB creds, ports, peer URLs, replication settings.

## Manual verification commands

### Create incident in US

```bash
curl -sS -X POST http://localhost:8081/incidents \
  -H "Content-Type: application/json" \
  -d '{"title":"Database outage","description":"Primary DB unreachable","severity":"HIGH"}' | jq .
```

### Valid update

```bash
curl -sS -X PUT http://localhost:8081/incidents/<id> \
  -H "Content-Type: application/json" \
  -d '{"status":"ACKNOWLEDGED","assigned_team":"SRE-Team-A","vector_clock":{"us":1,"eu":0,"apac":0}}' | jq .
```

### Stale update (should return 409)

Reuse old vector clock from before last update.

### Resolve conflict

```bash
curl -sS -X POST http://localhost:8082/incidents/<id>/resolve \
  -H "Content-Type: application/json" \
  -d '{"status":"RESOLVED","assigned_team":"SRE-Managers"}' | jq .
```

## Demo runnable commands only

### 1) Setup and start (PowerShell)

```bash
cp .env.example .env
docker compose up -d
docker compose ps
```

### 2) Health checks (PowerShell)

```bash
curl -sS http://localhost:8081/health
curl -sS http://localhost:8082/health
curl -sS http://localhost:8083/health
```

### 3) Create incident and capture ID (PowerShell)

```bash
CREATE=$(curl -sS -X POST http://localhost:8081/incidents \
  -H "Content-Type: application/json" \
  -d '{"title":"Demo Incident","description":"API demo","severity":"HIGH"}')
echo "$CREATE" | jq .
ID=$(echo "$CREATE" | jq -r '.id')
echo "$ID"
```

### 4) Fetch current state (PowerShell)

```bash
curl -sS "http://localhost:8081/incidents/$ID" | jq .
```

### 5) Valid update (replace vector_clock with the latest from fetch)

```bash
curl -sS -X PUT "http://localhost:8081/incidents/$ID" \
  -H "Content-Type: application/json" \
  -d '{"status":"ACKNOWLEDGED","assigned_team":"SRE-Team-A","vector_clock":{"us":1,"eu":0,"apac":0}}' | jq .
```

### 6) Stale rejection proof (expected HTTP 409)

```bash
curl -i -X PUT "http://localhost:8081/incidents/$ID" \
  -H "Content-Type: application/json" \
  -d '{"status":"RESOLVED","vector_clock":{"us":0,"eu":0,"apac":0}}'
```

### 7) Resolve conflict (run when `version_conflict=true`)

```bash
curl -sS -X POST "http://localhost:8082/incidents/$ID/resolve" \
  -H "Content-Type: application/json" \
  -d '{"status":"RESOLVED","assigned_team":"SRE-Managers"}' | jq .
```

### 8) Official partition simulation

```bash
chmod +x simulate_partition.sh
./simulate_partition.sh
```

Expected final line:

```text
Partition simulation completed successfully.
```

## Demo runnable commands (PowerShell)

### 1) Setup and start

```powershell
Copy-Item .env.example .env -Force
docker compose up -d
docker compose ps
```

### 2) Health checks

```powershell
Invoke-RestMethod -Method Get -Uri http://localhost:8081/health
Invoke-RestMethod -Method Get -Uri http://localhost:8082/health
Invoke-RestMethod -Method Get -Uri http://localhost:8083/health
```

### 3) Create incident and capture ID

```powershell
$createBody = @{title='Demo Incident';description='API demo';severity='HIGH'} | ConvertTo-Json
$create = Invoke-RestMethod -Method Post -Uri http://localhost:8081/incidents -ContentType 'application/json' -Body $createBody
$id = $create.id
$create | ConvertTo-Json -Depth 6
Write-Output $id
```

### 4) Fetch current state

```powershell
Invoke-RestMethod -Method Get -Uri "http://localhost:8081/incidents/$id" | ConvertTo-Json -Depth 6
```

### 5) Valid update (PowerShell, use latest fetched `vector_clock`)

```powershell
$current = Invoke-RestMethod -Method Get -Uri "http://localhost:8081/incidents/$id"
$validBody = @{status='ACKNOWLEDGED';assigned_team='SRE-Team-A';vector_clock=$current.vector_clock} | ConvertTo-Json -Depth 6
Invoke-RestMethod -Method Put -Uri "http://localhost:8081/incidents/$id" -ContentType 'application/json' -Body $validBody | ConvertTo-Json -Depth 6
```

### 6) Stale rejection proof (PowerShell, expected HTTP 409)

```powershell
$staleBody = @{status='RESOLVED';vector_clock=@{us=0;eu=0;apac=0}} | ConvertTo-Json
try {
  Invoke-RestMethod -Method Put -Uri "http://localhost:8081/incidents/$id" -ContentType 'application/json' -Body $staleBody
} catch {
  Write-Output $_.Exception.Message
}
```

### 7) Resolve conflict (PowerShell, run when `version_conflict=true`)

```powershell
$resolveBody = @{status='RESOLVED';assigned_team='SRE-Managers'} | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri "http://localhost:8082/incidents/$id/resolve" -ContentType 'application/json' -Body $resolveBody | ConvertTo-Json -Depth 6
```

### 8) Official partition simulation (PowerShell)

```powershell
bash ./simulate_partition.sh
```

Expected final line:

```text
Partition simulation completed successfully.
```

## Notes

- This project is intentionally simple and uses periodic HTTP fan-out replication.
- Internal endpoints are exposed in this exercise for demonstrability; in production they should be restricted to private network access.
