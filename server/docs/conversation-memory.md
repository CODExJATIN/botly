# Conversation memory

Phase 6 defaults off. Set `CONVERSATION_MEMORY_ENABLED=true` with `GROUNDING_ENABLED=true` and an operator token to enable the per-bot controls. For Compose, use the grounding overlay. Configure cache and queue Redis independently to enable caching and summaries. MongoDB is the authoritative transcript and supplies recent memory during cache outages.

Use the authenticated `/operator/memory/{tenantId}/{botId}` endpoint. Start with `{"mode":"shadow"}` to observe routing decisions without changing the answer. Switch to `{"mode":"pilot"}` on a bot already using a supported grounding pilot. `{"mode":"off"}` stops rewrites and new summary jobs while durable tokens and transcripts continue to work. The global flag also stops summary processing. Serving remains opt-in after deployments.

| Setting | Default | Allowed range |
|---|---:|---:|
| `CONVERSATION_IDLE_HOURS` | 24 hours | 1–168 hours |
| `CONVERSATION_LIFETIME_DAYS` | 7 days | 1–30 days |
| `CONVERSATION_RETENTION_DAYS` | 30 days | 7–90 days |

Idle expiry must fit within the absolute lifetime, which must fit within retention. Successful turns renew the idle window and extend the transcript retention deadline. MongoDB TTL cleanup is asynchronous. Access checks enforce expiry immediately. A session has an 8 MiB encoded turn storage budget to keep each complete turn atomic on standalone MongoDB. Start a new session when the boundary is reached.

Keep `X-Conversation-Token` private, in tab memory, and scoped to the visitor and bot. `POST /bot-api/conversation/reset` revokes access while leaving the transcript under its retention policy. `DELETE /bot-api/conversation` revokes and removes transcript and summary content. Both accept the bot key and current conversation token. Keep both credentials to retry a deletion. Credential rotation invalidates previous visitor tokens. The next request after reset omits the token. A validly shaped token that cannot resume a memory session receives `CONVERSATION_RESTART`. The Playground and widget clear the transcript and preserve the unsent follow-up for the visitor to retry.

Send `Idempotency-Key` on an existing durable session to replay the same completed response. Reusing the key with different content returns a conflict. A retry also conflicts if the knowledge snapshot or policy changed, which prevents replay of old citations after new publication or deletion. Concurrent requests for a session can return a conflict while one is in progress.

A pilot may enable the optional rewriter with `{"mode":"pilot","provider":true}` and `CONVERSATION_REWRITE_VENDOR` set to `gemini`, `mistral` or `openrouter`. Use that vendor's existing model and API key settings. The local resolver runs first. The provider can resolve explicitly ordered references and its result must match supported history and preserve the original request. Provider calls time out at 200 ms, with one attempt and clarification on failure. Track input and output tokens and apply the configured vendor's rates when comparing cost.

The backend workflow runs the frozen Phase 6 holdout on real MiniLM, Qdrant and local reranking. It also measures 10K-chunk pre-generation latency with durable memory and records the results alongside the Playwright evidence. The fixture replies verify citation and release behavior without a paid key. Run a separate audit with the intended serving provider before enabling it. Evidence is tied to the CI commit.
