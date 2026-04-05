#!/usr/bin/env bash
set -euo pipefail

US_URL="${US_URL:-http://localhost:8081}"
EU_URL="${EU_URL:-http://localhost:8082}"
APAC_URL="${APAC_URL:-http://localhost:8083}"

require_cmd() {
  command -v "$1" >/dev/null 2>&1 || {
    echo "Missing required command: $1"
    exit 1
  }
}

require_cmd curl
require_cmd jq

echo "[1/9] Creating incident in US"
CREATE_RESPONSE=$(curl -sS -X POST "${US_URL}/incidents" \
  -H "Content-Type: application/json" \
  -d '{"title":"Database outage","description":"Primary DB unreachable","severity":"HIGH"}')

echo "$CREATE_RESPONSE" | jq .
INCIDENT_ID=$(echo "$CREATE_RESPONSE" | jq -r '.id')

if [[ -z "$INCIDENT_ID" || "$INCIDENT_ID" == "null" ]]; then
  echo "Failed to create incident"
  exit 1
fi

echo "[2/9] Waiting for baseline replication"
sleep 6

echo "[3/9] Simulating partition: block US -> EU replication"
curl -sS -X POST "${US_URL}/internal/replication/block/eu" | jq .

echo "[4/9] Updating incident in US during partition"
US_CURRENT=$(curl -sS "${US_URL}/incidents/${INCIDENT_ID}")
US_VC=$(echo "$US_CURRENT" | jq '.vector_clock')

curl -sS -X PUT "${US_URL}/incidents/${INCIDENT_ID}" \
  -H "Content-Type: application/json" \
  -d "$(jq -nc --argjson vc "$US_VC" '{status:"CRITICAL",assigned_team:"SRE-US",vector_clock:$vc}')" | jq .

echo "[5/9] Updating same incident in EU (concurrent change)"
EU_CURRENT=$(curl -sS "${EU_URL}/incidents/${INCIDENT_ID}")
EU_VC=$(echo "$EU_CURRENT" | jq '.vector_clock')

curl -sS -X PUT "${EU_URL}/incidents/${INCIDENT_ID}" \
  -H "Content-Type: application/json" \
  -d "$(jq -nc --argjson vc "$EU_VC" '{status:"ACKNOWLEDGED",assigned_team:"SRE-EU",vector_clock:$vc}')" | jq .

echo "[6/9] Restoring replication path US -> EU"
curl -sS -X POST "${US_URL}/internal/replication/unblock/eu" | jq .

echo "[7/9] Forcing replication cycle"
curl -sS -X POST "${US_URL}/internal/replicate/flush" | jq .
sleep 3

echo "[8/9] Fetching incident from EU"
FINAL_EU=$(curl -sS "${EU_URL}/incidents/${INCIDENT_ID}")
echo "$FINAL_EU" | jq .

echo "[9/9] Assertion: version_conflict must be true"
IS_CONFLICT=$(echo "$FINAL_EU" | jq -r '.version_conflict')

if [[ "$IS_CONFLICT" != "true" ]]; then
  echo "Expected version_conflict=true, got ${IS_CONFLICT}"
  exit 1
fi

echo "Partition simulation completed successfully."
