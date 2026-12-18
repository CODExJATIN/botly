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

## Phase 3 ingestion

Enable `INGESTION_V2_ENABLED=true` and `INGESTION_DASHBOARD_ENABLED=true`
in the runtime environment. Start the separate worker with
`docker compose --profile ingestion up -d --build`. Both processes share a
private upload volume. The worker uses the local MiniLM model and the dedicated
queue Redis. The dashboard can resume polling persisted jobs after a reload.

Pause admissions and drain the worker before backup or rollback. The encrypted
backup includes the upload volume. Restore into an isolated project and verify
the backup before starting workers. Use the operator metrics to watch job
failures, progress and worker availability. Roll back to existing knowledge by
disabling the ingestion flags and recreating the API after draining work.

## Phase 4 hybrid retrieval

For a local or pilot environment, run `npm run model:e5` from `server/`
to prepare the optional, checksum-verified E5 files for shadow comparisons.
From the repository root, start the API and separate reindex worker:

```sh
docker compose -f compose.yaml -f compose.hybrid.yaml --profile hybrid up -d --build
```

Use the same development and ingestion profiles if you also need the Phase 3
dashboard and workers. In other environments set `HYBRID_SEARCH_ENABLED=true`
and start the `hybrid` profile. A deployment that evaluates E5 needs the
pinned artifacts mounted read-only for both API and reindex worker. MiniLM is
included in the API image. Both worker queues can run independently.

Send the operator bearer token to the following paths under
`/operator/hybrid/<tenantId>/<botId>`. Botly resolves both IDs and checks
ownership against MongoDB. Use a private operator network for these controls.

| Operation | Request |
|---|---|
| Start reindex | POST `/reindex` with `{"model":"minilm"}` or `{"model":"e5"}` |
| Inspect active generation and job progress | GET the base path |
| Retry a failed job | POST `/retry/<generation>` |
| Evaluate quietly | POST `/rollout` with `{"action":"shadow","generation":"<id>"}` |
| Activate a verified generation | POST `/rollout` with `{"action":"pilot","generation":"<id>"}` |
| Expand a pilot | POST `/rollout` with `{"action":"expanded","generation":"<id>"}` |
| Restore the previous eligible generation or disable hybrid | POST `/rollout` with action `rollback` or `off` |

Reindex after knowledge changes invalidate an active generation. While waiting,
the bot uses current knowledge through the existing retrieval path. Disabling
hybrid on the API restores the existing path across the fleet. The hybrid
collections can be rebuilt from the authoritative MongoDB data after recovery.
Keep E5 in shadow evaluation until it passes the paired admission criteria.

CI uploads paired quality, warm retrieval latency at 10K chunks, and
worker recovery and chat latency evidence. The Phase 4 tests run on hosted
runner hardware. See the artifact reports for measured CPU and memory.

## Phase 5 grounded answers

Prepare the pinned reranker from the server directory with
`npm run model:reranker`. Start the API with the local model mounted read-only.

```sh
docker compose -f compose.yaml -f compose.grounding.yaml up -d --build
```

Grounding is off by default. Using the operator bearer token, send GET or POST
to `/operator/grounding/<tenantId>/<botId>`. POST accepts a mode of `off`,
`shadow`, or `pilot`. Use `off` to roll back per bot. The current pinned
profile is for English bots. Run shadow first and review evidence before
moving a bot to pilot.

The Playground and widget request `grounded-v1` using
`X-Botly-Response-Format`. Existing clients keep the text envelope. Linkless
sources appear as labels. Operators can inspect outcome counts, rejected
citations, and the per-stage numeric timings. Cited text still has to pass
validation after the model generates a reply.

Mandatory CI uses real local embeddings and reranking with fixture generation
or verified extraction. The factual-support results cover these fixtures.
Audit your selected external generation model against the same held-out
corpus before production rollout. EC2 deployment stays disabled.
