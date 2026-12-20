# Botly production readiness

Enable `RAG_ANALYTICS_ENABLED` to collect hourly owner-scoped answer aggregates. The default is off. Buckets contain counts, coarse latency bins and optional provider token totals. A 30-day default retention can be set from 7 to 90 days. The API excludes expired buckets immediately and MongoDB removes them asynchronously. Reports have 24-hour, seven-day and 30-day views bounded by retention, with the current hour included. Response times are histogram bounds and include only sampled completed turns. Explicit retries that replay a committed turn do not add another observation.

Set `RAG_PROVIDER_RATES_JSON` only with the actual approved USD rates per million tokens for each configured generation model, keyed by provider. The UI marks unpriced usage. Attempts count Phase 7 gateway calls, and usage depends on counters reported by providers. The best-effort writer caps pending operations and reports dropped or failed writes.

## Release evidence

The backend workflow runs fixture-based retrieval, grounding, source, conversation, cache, stream, provider fallback, API compatibility and isolation checks. It runs recovery against disposable Compose data and measures the backup and restore drill. The readiness script compares prior-phase baselines with the candidate and writes a JSON report with evidence digests and a Markdown summary. Audit live provider results and deployment hardware separately before activating production flags.

The current release path uses the published production image with a scoped health endpoint. Supply secrets through the deployment environment and keep MongoDB, Redis, Qdrant and Prometheus on the internal network. Retain pre-release backup and rollback evidence. Keep EC2 deployment disabled.

## Incident response

| Signal | Checks and recovery |
|---|---|
| Metrics scrape unavailable for two minutes | Check the API process and readiness, then verify the operator credential file and internal network. |
| Dependency unavailable for two minutes | Check the authenticated dependency endpoint. Confirm Redis cache bypass, hold publication if the queue or vector store is unhealthy, and verify the active MongoDB knowledge pointer before resuming. |
| Provider circuit open for two minutes | Inspect bounded route metrics and credential readiness. Disable the affected secondary or delivery pilot if needed. Preserve grounded extraction and abstention behavior. |
| More than ten telemetry write failures or drops within ten minutes | Check MongoDB and workload pressure. Keep chat serving and interpret the affected dashboard interval as partial. |
| A bad publication | Revert the affected bot to a retained verified version and confirm current citations. Disable new document admissions if needed. |
| Lost infrastructure state | Restore into an isolated Compose stack first. Verify the backup manifest, database and active knowledge records before using the restore. Record elapsed time and any data loss. |

The local benchmark and hosted recovery drill describe fixture behavior. Record production recovery objectives and run the same checks against the intended serving configuration before expansion.
