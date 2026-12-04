#!/usr/bin/env bash
# Drill: SIGKILL the indexer repeatedly while transactions are flowing, then reconcile the
# projection with the chain. Evidence -> evidence/recovery/.
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=evidence/recovery; mkdir -p "$OUT"; STAMP=$(date -u +%Y%m%dT%H%M%SZ); LOG="$OUT/kill-restart-$STAMP.log"
dc() { docker compose "$@"; }
echo "start $(date -u +%FT%TZ)" | tee "$LOG"
dc --profile tools run --rm -T -e TX_COUNT=150 seed node dist/src/tools/traffic.js >> "$LOG" 2>&1 &
TRAFFIC=$!
for i in 1 2 3 4 5 6; do
  sleep 1.5
  echo "--- kill #$i at $(date -u +%T): checkpoint before kill:" | tee -a "$LOG"
  curl -s localhost:8080/health | python3 -c 'import json,sys;i=json.load(sys.stdin)["indexer"];print(i.get("indexedBlock"),i.get("chainHead"))' | tee -a "$LOG"
  docker kill -s KILL andx-indexer-1 >> "$LOG"
  sleep 1
  dc start indexer >> "$LOG" 2>&1
done
wait $TRAFFIC
echo "--- traffic finished; indexer restart log lines:" | tee -a "$LOG"
docker logs --since 90s andx-indexer-1 2>&1 | grep -E "lease acquired|indexer started|committed|recovered" | tail -12 >> "$LOG"
echo "--- reconcile" | tee -a "$LOG"
dc --profile tools run --rm -T seed node dist/src/tools/reconcile.js | tee "$OUT/reconcile-$STAMP.json"
echo "done $(date -u +%FT%TZ)" | tee -a "$LOG"
