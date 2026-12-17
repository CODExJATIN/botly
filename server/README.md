# Botly API

Use Node 24 and run `npm ci`, `npm run model` and `npm run build` here. Create server/src/.env (ignored by Git).
Generate a private key with `openssl rand -hex 48` and store its output as JWT_SECRET.
Never reuse a development key in production.

```dotenv
JWT_SECRET=
CORS_ORIGIN=http://localhost:3000
MONGODB_URL=mongodb://127.0.0.1:27017/botly
GOOGLE_CLIENT_ID=
PORT=8001
```

Run `npm run preview` for an isolated local database that disappears on exit.
The first run downloads MongoDB. Use `npm start` with MONGODB_URL for durable data.
Run `npm test` for integration tests with a separate temporary database.
Configure the relevant AI provider keys for real chat.

For Google sign-in create a Web application OAuth client in Google Cloud,
register the exact browser origin (including port) under Authorized JavaScript
origins, and set GOOGLE_CLIENT_ID to the public client ID. Restart the API.
The Google Identity Services button sends an ID token for server verification.
No Google client secret is needed. Google accounts are identified by subject.
Matching an email alone never links accounts. Password sign-up does not verify mailbox ownership.

Use HTTPS and NODE_ENV=production in deployment for Secure cookies.
Set CORS_ORIGIN to the exact comma-separated frontend origins without trailing
slashes. Keep the API behind a trusted reverse proxy. Configure client IP
forwarding for your topology and shared rate limiting for multiple instances.
JWTs last eight hours. Logout invalidates all sessions for that account.
Changing JWT_SECRET invalidates all sessions across the installation.

## Existing databases

Back up the database and pause writes. Run `npm run migrate` before enabling
registrations. It checks normalized emails for conflicts, normalizes addresses,
drops the obsolete unique external identity index and creates current indexes.
Original user IDs and bot ownership remain unchanged. Review any reported duplicates.
The migration is unnecessary on a new database.

Old passwords are unavailable. For each account, independently verify the
owner before provisioning a password. Supply a new private 12–128 character
password via stdin from a secure channel to
`node scripts/migrate-users.js user@example.com`. The tool refuses to overwrite
existing credentials. Existing accounts cannot be claimed through Google or
registration. No automatic recovery emails are sent.

## Phase 1 foundation

Run commands from server. The model task fetches a pinned MiniLM snapshot,
checks its hashes and stores it under .cache/minilm. The API loads the files
locally on first use. Rebuild with npm run build after TypeScript changes.
The deployed process runs dist/server.js. Set HOST to 127.0.0.1 for loopback.

- GET /docs/ serves Swagger UI. GET /openapi.json serves OpenAPI 3.1.
- GET /health/live checks HTTP service. GET /health/ready returns 503 until MongoDB is connected.
- Send apikey and JSON { "userMessage": "..." } to POST /bot-api/botResponse.
  Save the X-Conversation-Token response header in visitor memory per bot and
  return it for follow-ups. Omit it to reset. Invalid tokens return 403.
  Callers without this header keep the 201 response format and start fresh on
  every turn. Old IP-based records remain available to owner analytics only.
  The dashboard rating endpoint records an owner rating at bot level.
- Configure LLM_PROVIDER as bot (default), gemini, mistral or openrouter.
  Set GEMINI_API_KEY, MISTRAL_API_KEY or OPENROUTER_API_KEY for each provider
  in use. Override models with GEMINI_MODEL, MISTRAL_MODEL or OPENROUTER_MODEL.
  DeepSeek uses OpenRouter. Production requires a provider key. Development
  without keys supports local ingestion and returns 502 on generation.
  LLM_TIMEOUT_MS defaults to 15000 total and LLM_ATTEMPTS to 2.
- The server emits only request metadata and stage durations in milliseconds.
  Missing stages did not run. Responses expose X-Request-Id. Shutdown drains
  requests and closes MongoDB within a 20-second deadline.
- Run npm run lint, npm run typecheck and npm run coverage. See
  [retrieval evaluation](benchmarks/README.md) and [original contracts](docs/original-contracts.md).
  Published client smoke tests substitute local transports. The original SDK
  endpoints remain external in the published packages.
- For Docker run docker build -t botly-api . and provide settings at runtime
  with docker run --env-file src/.env -p 127.0.0.1:8001:8001 botly-api.
  Use a database reachable from the container. Never bake credentials into images.
  The deployment workflow uses Node 24 on the target host and the PM2 ecosystem
  file. Verify the host runtime, provider configuration and MongoDB backup before release.

### Disposable Next.js smoke test

Build the client with BOTLY_API_ORIGIN=http://127.0.0.1:18417 and start it on
127.0.0.1 port 3217. Start npm run preview with PORT=18417 and
CORS_ORIGIN=http://127.0.0.1:3217, a temporary JWT_SECRET and no model provider keys.
Run node scripts/smoke-next.mjs against these local processes. The script creates
a synthetic user and bot and expects the missing-provider response.
