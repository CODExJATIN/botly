import { beforeAll, afterAll, it, expect } from "vitest";
import { GenericContainer, Wait } from "testcontainers";
import { randomBytes } from "node:crypto";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import mongoose from "mongoose";
import {
  scoped,
  qdrant,
  reference,
  hash,
  deleteTenant,
} from "../src/infrastructure/vectors.js";
const key = () => randomBytes(24).toString("hex");
const containers = [];
async function start(image, port, environment, cmd) {
  let c = new GenericContainer(image)
    .withEnvironment(environment)
    .withExposedPorts(port)
    .withWaitStrategy(Wait.forListeningPorts());
  if (cmd) c = c.withCommand(cmd);
  const running = await c.start();
  containers.push(running);
  return running.getHost() + ":" + running.getMappedPort(port);
}
const cfg = {
  QDRANT_API_KEY: process.env.QDRANT_KEY || key(),
  QDRANT_COLLECTION: "test_" + key(),
  QDRANT_URL: "http://127.0.0.1:18373",
};
let mongo, remote;
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  if (!process.env.QDRANT_KEY)
    cfg.QDRANT_URL =
      "http://" +
      (await start("qdrant/qdrant:v1.20.4", 6333, {
        QDRANT__SERVICE__API_KEY: cfg.QDRANT_API_KEY,
      }));
  remote = qdrant(cfg);
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
  await Promise.all(containers.map((c) => c.stop()));
});
const s = {
  tenantId: "a",
  botId: "b",
  knowledgeVersion: 1,
  embeddingVersion: "minilm-v1",
};
const v = Array(384).fill(1);
const point = (scope = s, i = 0) => ({
  payload: {
    ...scope,
    sourceId: String(i),
    chunkId: "0",
    content: "answer",
    title: "question",
    contentHash: hash("answer"),
    createdAt: new Date().toISOString(),
    sourceType: "faq",
  },
  vector: v,
});
it.each(["memory", "mongo", "qdrant"])("scoped %s lifecycle", async (kind) => {
  const db = kind === "qdrant" ? remote : reference(kind === "mongo");
  const store = scoped(db, s);
  await store.init();
  await store.init();
  expect(await store.health()).toBe(true);
  const foreign = { ...s, tenantId: "other" };
  const other = scoped(db, foreign);
  await other.upsert(foreign, point(foreign));
  const n = kind === "qdrant" ? 1000 : 3;
  await store.upsert(
    s,
    Array.from({ length: n }, (_, i) => point(s, i)),
  );
  await store.upsert(s, point());
  expect(await store.count(s)).toBe(n);
  for (const vector of [[1], [NaN, ...v.slice(1)], [Infinity, ...v.slice(1)]])
    await expect(store.upsert(s, { ...point(), vector })).rejects.toThrow();
  const hits = await store.search(s, v, 2);
  expect(hits).toHaveLength(2);
  expect(hits[0].score).toBeCloseTo(1);
  expect(hits[0].payload.tenantId).toBe(s.tenantId);
  await store.deleteSource(s, "0");
  expect(await store.count(s)).toBe(n - 1);
  await store.deleteBot(s);
  expect(await store.search(s, v, 1)).toEqual([]);
  expect(await other.count(foreign)).toBe(1);
  await expect(deleteTenant(db, "other", async () => false)).rejects.toThrow();
  await deleteTenant(db, "other", async () => true);
  expect(await other.count(foreign)).toBe(0);
  store.close();
  await expect(store.count(s)).rejects.toThrow();
});
