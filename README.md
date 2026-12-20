# Botly

**Botly** is a SaaS platform for creating, managing, and deploying AI-powered chatbots that you can easily embed in your website or React app. It provides a user-friendly dashboard, robust backend, and a customizable React component (`<BotlyBot />`) available as an npm package.

---

## Run the full RAG stack locally

Install Node.js 24, Docker with the Compose plugin, OpenSSL, and curl. The model scripts use `sha256sum`. The Compose stack runs the API, MongoDB, Qdrant, two Redis instances for cache and queues, and the ingestion and reindex workers. Next.js runs separately.

### 1. Configure the backend

From the repository root, generate the root `.env` once on a fresh checkout. Reuse it on subsequent starts so the database credentials and JWT signing key stay consistent.

```sh
./infrastructure/scripts/bootstrap.sh
```

Keep the generated credentials and append these settings to the root `.env`. The script already sets `CORS_ORIGIN=http://localhost:3000`.

```dotenv
VECTOR_PROVIDER=qdrant
HYBRID_SEARCH_ENABLED=true
INGESTION_V2_ENABLED=true
INGESTION_DASHBOARD_ENABLED=true
INGESTION_DOCUMENTS_ENABLED=true
CONVERSATION_MEMORY_ENABLED=true
DELIVERY_STREAM_ENABLED=true
DELIVERY_CACHE_ENABLED=true
DELIVERY_FALLBACK_ENABLED=true
RAG_ANALYTICS_ENABLED=true
```

- **Email and password** works with the generated `JWT_SECRET`. Register a local test account from the sign-in page.
- **Google sign-in** needs `GOOGLE_CLIENT_ID` from a web OAuth client. Register `http://localhost` and `http://localhost:3000` as authorized JavaScript origins. Botly verifies the Google ID token using the client ID. [Google setup](https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid)
- **Live answers** need a key for the bot's selected provider. Set `GEMINI_API_KEY`, `MISTRAL_API_KEY`, or `OPENROUTER_API_KEY` as appropriate. Live fallback requires a configured key for a different provider, owner approval, and operator activation. You can sign in and publish knowledge without provider keys. Automated delivery tests use provider fixtures. [Delivery settings](server/docs/delivery.md)
- **Estimated provider cost** requires `RAG_PROVIDER_RATES_JSON` with the actual model rates per million tokens. Usage counters depend on the provider reporting them. [Analytics settings](server/docs/production-readiness.md)

### 2. Download the models and start the backend

Download the pinned E5 and reranker assets used by the Compose overlays. The API image downloads MiniLM during its build and includes Poppler for PDF imports.

```sh
(cd server && npm run model:e5 && npm run model:reranker)
```

For real website and sitemap imports, create `compose.local.yaml` at the repo root. This override gives the ingestion worker outbound access and keeps MongoDB, Qdrant, and Redis on the internal network. For file-only testing, omit the override and its `-f` argument below. [Supported sources](server/docs/document-ingestion.md)

```yaml
services:
  worker:
    networks: [data, edge]
```

Run from the repository root in Bash:

```bash
compose=(docker compose -f compose.yaml -f compose.hybrid.yaml \
  -f compose.grounding.yaml -f compose.local.yaml \
  --profile ingestion --profile hybrid)

"${compose[@]}" config --quiet
"${compose[@]}" build api
"${compose[@]}" up -d --wait --wait-timeout 120
curl -fsS http://127.0.0.1:8001/health/ready
```

### 3. Start Next.js

In another terminal, run the following from the repository root and open [Your Bots](http://localhost:3000/bots).

```sh
cd client
npm ci
npm run dev
```

Next.js forwards API requests to `http://127.0.0.1:8001`. If you change `API_PORT`, set `BOTLY_API_ORIGIN` in `client/.env.local` to match. If you change the frontend origin, update `CORS_ORIGIN` and the Google authorized origin to match what you open in the browser. Confirm the proxy with `curl -fsS http://localhost:3000/frontend-api/auth/config`.

### 4. Enable RAG on a test bot

Create an English FAQ bot. Upload a small CSV, PDF, or DOCX, or import a public HTTPS page or sitemap, and wait for publication. The environment flags make the features available. Use the following operator calls to activate them for this bot.

Send the calls to `http://127.0.0.1:8001` with `Authorization: Bearer <OPERATOR_TOKEN>` and `Content-Type: application/json` for POSTs. The signed-in workspace response at `GET /frontend-api/getBot` contains the bot's `ownerid` for `{tenantId}` and `_id` for `{botId}`.

| Step | Method and route | Request body or expected result |
| --- | --- | --- |
| Build the MiniLM index | `POST /operator/hybrid/{tenantId}/{botId}/reindex` | `{"model":"minilm"}`. Save the returned generation ID. |
| Wait for indexing | `GET /operator/hybrid/{tenantId}/{botId}` | The job for that generation reaches `verified`. |
| Activate hybrid search | `POST /operator/hybrid/{tenantId}/{botId}/rollout` | `{"action":"pilot","generation":"<generation ID>"}` |
| Enable grounding and reranking | `POST /operator/grounding/{tenantId}/{botId}` | `{"mode":"pilot"}` |
| Enable conversation memory | `POST /operator/memory/{tenantId}/{botId}` | `{"mode":"pilot"}` |
| Enable streaming and cache | `POST /operator/delivery/{tenantId}/{botId}` | `{"stream":true,"cache":true,"faqs":["How do I clear E402?"]}`. Replace the example with an exact standalone public FAQ from your source. |

In Playground, ask for an answer that should cite a source, then ask a follow-up. Reset the conversation and repeat the follow-up to check for clarification. Ask the allowlisted FAQ in two fresh conversations and check **Answer analytics** for a cache hit. Follow the [delivery guide](server/docs/delivery.md) to configure a live secondary provider.

## Retrieval-augmented generation

Botly publishes bot knowledge in background jobs and indexes it in Qdrant. Hybrid search combines lexical and vector retrieval. The reranker selects evidence for grounded answers, which carry citations. When evidence is insufficient, Botly can abstain or ask for clarification. Conversation memory helps resolve follow-up questions, and per-bot delivery controls enable streaming, FAQ caching, and an approved secondary provider.

## Features

- **No-code Bot Creation:** Build chatbots with custom context, capabilities, and personality using a simple form.
- **Embed Anywhere:** Use the [botly-bot](npm-module/) npm package to add your chatbot to any React app.
- **Generation providers:** Gemini, Mistral, and OpenRouter, which serves the DeepSeek bot option.
- **Knowledge sources:** Publish CSVs, text PDFs, DOCX files, pages, and sitemaps. Grounded answers can cite the relevant source.
- **User Authentication:** Email and password or Google sign-in with HTTP-only JWT cookies. See [setup and migration](server/README.md).
- **Dashboard & Analytics:** Track bot usage, ratings, and chat history.
- **Rate Limiting & Security:** Protects APIs with IP and API key rate limiters.
- **Modern Stack:** Built with React, Tailwind CSS, Node.js, Express, and MongoDB.

---

## Tech Stack

- **Frontend:** [Next.js 16 App Router](client/README.md), React, Tailwind CSS
- **Backend:** Node.js, Express.js, MongoDB (Mongoose)
- **Retrieval and generation:** Qdrant, local embeddings and reranking, and Gemini, Mistral, or OpenRouter for answer generation.
- **NPM Package:** [botly-bot](npm-module/) for easy React integration

---



