# BOTLY-RAG-001 · Local verification

The application branch is feature/rag-v2-foundation. The specification and
[measured baseline](../../../botly-specs/phases/phase-01-foundation/BASELINE-REPORT.md)
are in the sibling private botly-specs checkout at 331ec89. This relative link
works with both repositories checked out side by side.

| Gate | Local evidence |
|---|---|
| Original behavior | 6970f34, [contract snapshot](original-contracts.md), [original report](../benchmarks/reports/baseline.md) |
| Candidate retrieval | 2dbf333, two identical candidate rankings, no rank changes or failed comparison gates |
| Quality, timing and model protocol | [Evaluation guide](../benchmarks/README.md) and paired results in the specs repository |
| Build | Clean npm ci, strict typecheck, TypeScript build, ESLint, dependency cycle check, Next.js lint and production build passed |
| Tests | 33 tests passed, 92.47% overall line coverage and 100% core RAG line coverage |
| API | OpenAPI 3.1 parser validation, 19 operations including two health endpoints, Swagger UI response and Supertest contracts |
| Clients | botlyapi 1.0.1 with redirected Axios transport, botly-bots 1.0.3 with simulated XHR in jsdom, Next.js 16.5.2 with localhost proxy |
| Isolation | Distinct tokens behind one IP, cross-bot reuse rejected, no history for legacy or tokenless requests, owner and canary checks |
| Runtime | Compiled startup, readiness, real MiniLM indexing via Next.js, missing-provider failure, active HTTP request drained on SIGTERM |

The full live generation metrics remain unmeasured. No Google or LLM provider
credentials were used. Client tests use isolated MongoDB or simulated responses.
Docker build, container readiness and hosted workflow evidence remain pending.
Use the Backend foundation workflow on the candidate commit before release.

## Behavior changes

- Existing chat clients receive the same success envelope. To continue a
  conversation, return the opaque X-Conversation-Token. IP-based history is
  never restored. The playground resets the token when changing bots or clearing chat.
- Management requests validate bodies and bot ownership before modifying knowledge.
  CSV uploads are bounded and parsed from memory. Ratings are bot-level owner feedback.
- Error responses now include a stable code and request ID. Invalid requests,
  missing credentials, denied access and provider errors have distinct statuses.
- MiniLM loads pinned local artifacts. The API runs compiled JavaScript on Node 24.
  Follow the [server guide](../README.md) before upgrading a deployment.
