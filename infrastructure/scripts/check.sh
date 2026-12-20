#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
report=server/benchmarks/reports
mkdir -p "$report"
dc(){ docker compose -f compose.yaml -f compose.grounding.yaml "$@"; }
infrastructure/scripts/bootstrap.sh
dc --profile monitoring config -q
dc --profile monitoring run --rm --no-deps --entrypoint /bin/promtool prometheus check config /etc/prometheus/prometheus.yml
docker compose -f compose.yaml -f compose.dev.yaml config -q
docker compose -f compose.yaml -f compose.prod.yaml config -q
docker compose -f compose.yaml -f compose.hybrid.yaml --profile hybrid config -q
dc pull mongo queue cache qdrant
export API_PORT=18417
export CORS_ORIGIN=http://localhost:3000,http://127.0.0.1:3217,http://127.0.0.1:3218
export INGESTION_V2_ENABLED=true
export HYBRID_SEARCH_ENABLED=true
export CONVERSATION_MEMORY_ENABLED=true
export INGESTION_DASHBOARD_ENABLED=true
dc up -d --no-build --wait --wait-timeout 30 || { dc logs api | grep -E "Invalid configuration fields|initialization failed|Could not bind" || true; exit 1; }
cleanup(){
 if [[ -n ${web_pid:-} ]]; then kill "$web_pid" || true; fi
 dc --profile ingestion --profile hybrid down -v
}
trap cleanup EXIT
set -a
source .env
set +a
export CORS_ORIGIN=http://localhost:3000,http://127.0.0.1:3217,http://127.0.0.1:3218
url=http://127.0.0.1:18417
probe(){
 curl -fsS -H "Authorization: Bearer $OPERATOR_TOKEN" "$url/health/dependencies" | jq -e ".services.$1.ok == $2" >/dev/null
}
wait_for(){
 local start=$SECONDS
 until probe "$1" "$2"; do
   if ((SECONDS-start>=30)); then return 1; fi
   sleep 1
 done
 echo "$1 healthy=$2 after $((SECONDS-start)) seconds"
}
for service in mongo cache queue qdrant; do
 wait_for "$service" true
 dc stop -t 5 "$service"
 wait_for "$service" false
 curl -fsS "$url/health/live"
 if [[ $service == mongo ]]; then
   test "$(curl -so /dev/null -w '%{http_code}' "$url/health/ready")" = 503
 else
   curl -fsS "$url/health/ready"
 fi
 dc start "$service"
 wait_for "$service" true
done
dc exec -T mongo sh -ec 'mongosh --quiet -u botly -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin botly --eval "db.drill.insertOne({fixture:1})"'
dc exec -T queue redis-cli set drill pending
dc exec -T api node --input-type=module <<'JS'
import {qdrant,scoped,hash} from "./dist/infrastructure/vectors.js"
import {env} from "./dist/config/env.js"
const s={tenantId:"t",botId:"b",knowledgeVersion:1,embeddingVersion:"minilm-v1"}
const db=scoped(qdrant(env),s)
await db.init()
await db.upsert(s,{vector:Array(384).fill(1),payload:{...s,sourceId:"source",chunkId:"0",sourceType:"faq",content:"test",title:"test",contentHash:hash("test"),createdAt:new Date().toISOString()}})
JS
dc --profile ingestion up -d --no-build worker
for attempt in $(seq 1 30); do
 if curl -fsS -H "Authorization: Bearer $OPERATOR_TOKEN" "$url/metrics" | grep -q '^botly_ingestion_worker_available 1$'; then break; fi
 if [[ $attempt == 30 ]]; then dc logs worker; exit 1; fi
 sleep 1
done
(cd client && exec node_modules/.bin/next start -H 127.0.0.1 -p 3217) > /tmp/botly-phase3-next.log 2>&1 &
web_pid=$!
curl --retry 15 --retry-delay 1 --retry-all-errors -fsS http://127.0.0.1:3217/frontend-api/auth/config
node client/scripts/smoke-ingestion.mjs > "$report/ingestion-ui.json"
INGESTION_API_ORIGIN="$url" node server/benchmarks/ingestion.mjs > "$report/ingestion.json"
INGESTION_API_ORIGIN="$url" node server/benchmarks/ingestion-recovery.mjs > "$report/ingestion-recovery.json"
dc --profile ingestion stop -t 20 worker
export BACKUP_DIR="$(mktemp -d)"
export BACKUP_KEY_FILE="$(mktemp)"
openssl rand -hex 32 > "$BACKUP_KEY_FILE"
recovery=infrastructure/scripts/recovery.sh
backup_and_restore_start=$SECONDS
"$recovery" backup
restore_started=$SECONDS
"$recovery" restore "$BACKUP_DIR"/*.gpg
restore_elapsed=$((SECONDS-restore_started))
backup_and_restore_elapsed=$((SECONDS-backup_and_restore_start))
head -c 100 "$BACKUP_DIR"/*.gpg > "$BACKUP_DIR/truncated"
if "$recovery" verify "$BACKUP_DIR/truncated"; then exit 1; fi
echo "Recovery verified on $GITHUB_SHA" > "$report/recovery.txt"
jq -n --arg sha "$GITHUB_SHA" --argjson restoreSeconds "$restore_elapsed" \
  --argjson backupAndRestoreSeconds "$backup_and_restore_elapsed" \
  '{sha:$sha,restoreSeconds:$restoreSeconds,backupAndRestoreSeconds:$backupAndRestoreSeconds,verifiedFixtureDataLoss:0}' \
  > "$report/recovery-drill.json"
dc --profile hybrid up -d --no-build reindex
INGESTION_API_ORIGIN="$url" node server/benchmarks/hybrid-compose.mjs > "$report/hybrid-compose.json"
INGESTION_API_ORIGIN="$url" node client/scripts/smoke-grounding.mjs > "$report/grounding-ui.json"
dc --profile hybrid stop -t 20 reindex
dc exec -T -e SHA="$GITHUB_SHA" -e SCALE="$SCALE" -e IMAGES="$(dc config --images | sort -u | xargs)" -e LIMITS="api 2 cores 1536MiB, qdrant 2 cores 2GiB, cache 0.5 cores 384MiB" api node --input-type=module < <(sed 's|../dist/|./dist/|g' server/benchmarks/infrastructure.mjs) > "$report/network.json"
jq -e '.errors==0 and .search.samples==100' "$report/network.json"
{ echo '# Network benchmark'; echo '~~~json'; cat "$report/network.json"; echo '~~~'; } > "$report/network.md"
dc logs > "$BACKUP_DIR/logs"
docker save botly:foundation > "$BACKUP_DIR/image"
if grep -aFrq -f <(grep -E 'PASSWORD|SECRET|TOKEN|API_KEY' .env | cut -d= -f2) client/.next/static "$BACKUP_DIR/logs" "$BACKUP_DIR/image" "$report" server/coverage; then echo "Credential canary detected"; exit 1; fi
