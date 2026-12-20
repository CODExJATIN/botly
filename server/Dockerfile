FROM node:24-bookworm AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci --no-audit
COPY benchmarks/model.sh benchmarks/model.sha256 benchmarks/
RUN npm run model
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev --no-audit

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
RUN apt-get update && apt-get install -y --no-install-recommends poppler-utils && rm -rf /var/lib/apt/lists/*
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/.cache/minilm ./.cache/minilm
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY benchmarks/e5.sha256 benchmarks/e5.sha256
COPY benchmarks/reranker.sha256 benchmarks/reranker.sha256
RUN install -d -o node -g node -m 0700 /app/.data/ingestion
USER node
EXPOSE 8001
HEALTHCHECK --interval=15s --timeout=4s --retries=4 CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8001)+'/health/ready').then(r=>process.exit(r.ok?0:1))"
CMD ["node","dist/server.js"]
