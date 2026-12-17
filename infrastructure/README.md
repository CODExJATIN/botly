# Phase 2 operations

Use Docker Compose v2, Bash, OpenSSL and a trusted host. Run
`infrastructure/scripts/bootstrap.sh` once at the repository root.
Keep .env private. Run `docker compose build api` to cache the verified MiniLM
artifacts, then `docker compose up -d --wait --wait-timeout 30`. Only
127.0.0.1:8001 is published. Use `docker compose -f compose.yaml -f compose.dev.yaml up --watch`
for rebuilds. For production substitute compose.prod.yaml, supply an LLM
key, trusted origin and independent runtime credentials from a secret manager.
Use TLS at the ingress. Internal plaintext traffic assumes an isolated trusted
network. See compose.yaml for CPU and memory limits. Qdrant has one replica.

Send the operator bearer token to GET /health/dependencies and /metrics.
GET /health/live tests HTTP and /health/ready checks Mongo and required Qdrant.
Cache TTL is 300 seconds. Mongo authorizes every request and owns versions.
Queue Redis is reserved for Phase 3. Cache and queue each budget 256 MiB.

## Pilot and rollback

Legacy is the default. Run the following in a trusted Bash shell with tenant and bot IDs.

```sh
docker compose exec -T api node --input-type=module - "$TENANT" "$BOT" < <(sed 's|../dist/|./dist/|g' server/scripts/pilot.mjs)
```

Use small bots since parity checks score every source. Set VECTOR_PROVIDER to
shadow and recreate api. Watch shadow differences and vector errors. Switch
to qdrant only after parity. New knowledge clears eligibility. Fallback is
off unless VECTOR_FALLBACK_ENABLED=true. Roll back by setting legacy and
recreating api. Keep Mongo, indexes and bot keys intact.

## Recovery

Install GnuPG, supply BACKUP_KEY_FILE outside the checkout and an off-host
BACKUP_DIR. Schedule `infrastructure/scripts/recovery.sh backup` daily with
cron during a write pause. Keep seven days and escrow the key separately.
Use encrypted temporary storage with space for snapshots. Set TMPDIR as needed.
Run the same script with `verify FILE` then `restore FILE`. Restore creates
a random Compose project, checks document counts, point and source digest,
queue key count and removes the isolated volumes. Cache starts empty.
Stop on any mismatch. Retain the original volumes, repeat with a known-good
copy, and require an approved cutover before changing live endpoints.
Only the configured MiniLM collection and botly database are covered.

PR verification uploads coverage, test results, recovery and 10K reports.
Manual dispatch runs 100K separately. EC2 stays disabled.

Use `docker compose --profile monitoring up -d` for internal Prometheus and
Grafana at localhost:3300. Set an independent GRAFANA_PASSWORD first.
