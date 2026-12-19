// Disposable browser fixture with a real HTTP server and a slow local provider.
import { randomBytes } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { MongoMemoryServer } from "mongodb-memory-server-core";

const db = await MongoMemoryServer.create();
Object.assign(process.env, {
  NODE_ENV: "test",
  JWT_SECRET: randomBytes(32).toString("hex"),
  MONGODB_URL: db.getUri(),
  CORS_ORIGIN: "http://127.0.0.1:3217,http://127.0.0.1:3218",
  DELIVERY_STREAM_ENABLED: "true",
  GROUNDING_ENABLED: "true",
});
const { connect, disconnect } = await import("../dist/config/database.js");
const { createApp } = await import("../dist/app.js");
await connect();
const fixture = [1, 0];
const generator = {
  async generate(request) {
    await wait(750, undefined, { signal: request.signal });
    const { id, output } = request.evidence[0];
    return {
      model: "slow-fixture",
      text: JSON.stringify({ claims: [{ text: output, support: [{ evidenceId: id, span: output }] }] }),
    };
  },
};
const server = createApp({
  encoder: { embed: async () => fixture, embedBatch: async (texts) => texts.map(() => fixture) },
  reranker: { rank: async (_, rows) => rows.map((row) => ({ ...row, relevance: 12 })) },
  generator: () => generator,
  deliveryProvider: () => generator,
}, () => {}).listen(18417, "127.0.0.1");
process.once("SIGTERM", async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await disconnect();
  await db.stop();
});
