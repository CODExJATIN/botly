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
import { cache, redisReady } from "../src/infrastructure/cache.js";
import { redisConnection } from "../src/infrastructure/connections.js";
import { Queue, Worker } from "bullmq";
import { setTimeout as sleep } from "node:timers/promises";
async function redis(queue) {
  const password =
    (queue ? process.env.QUEUE_KEY : process.env.CACHE_KEY) || key();
  const address = process.env.QDRANT_KEY
    ? "127.0.0.1:" + (queue ? 18372 : 18371)
    : await start("redis:7.4.7-bookworm", 6379, {}, [
        "redis-server",
        "--requirepass",
        password,
        "--maxmemory",
        "256mb",
        "--maxmemory-policy",
        queue ? "noeviction" : "allkeys-lru",
        "--appendonly",
        queue ? "yes" : "no",
      ]);
  const url = "redis://:" + password + "@" + address;
  const client = redisConnection(url, queue ? "queue" : "cache", () => {});
  await client.connect();
  expect(await redisReady(client, queue)).toBe(true);
  return { client, url };
}
it("validates cached configuration, expiry, invalidation and outage bypass", async () => {
  const { client } = await redis(false);
  const events = [];
  const c = cache(client, key(), (e) => events.push(e));
  try {
    expect(await c.health()).toBe(true);
    expect(await c.get(s, s, 0)).toBeNull();
    await c.set(s, s, 0, "gemini");
    expect((await c.get(s, s, 0)).model).toBe("gemini");
    expect(await c.get(s, s, 1)).toBeNull();
    await c.invalidate(s, s, 0);
    await expect(c.set(s, s, 1, "x", 0)).rejects.toThrow();
    await c.set(s, s, 1, "x", 1);
    await sleep(1100);
    expect(await c.get(s, s, 1)).toBeNull();
    await c.set(s, s, 1, "x");
    const original = client.get.bind(client);
    client.get = async () => '{ "permissions":true }';
    expect(await c.resolve(s, 1, async () => "new")).toBe("new");
    client.get = original;
    await sleep(20);
    expect(await c.resolve(s, 1, async () => "old")).toBe("new");
    expect(events).toEqual(
      expect.arrayContaining(["hits", "misses", "errors"]),
    );
  } finally {
    c.close();
  }
  expect(await c.resolve(s, 1, async () => "fallback")).toBe("fallback");
});
it("keeps one BullMQ job through queue restart", async () => {
  const { client, url } = await redis(true);
  const name = "smoke" + key();
  const connection = { url };
  let q = new Queue(name, { connection });
  let worker;
  try {
    await q.add("test", {}, { jobId: "proof" });
    if (!process.env.QDRANT_KEY) {
      await sleep(1100);
      await q.close();
      client.disconnect();
      const instance = containers.at(-1);
      await instance.restart();
      const address = new URL(url);
      address.port = String(instance.getMappedPort(6379));
      connection.url = address.href;
      q = new Queue(name, { connection });
    }
    let completed = 0;
    worker = new Worker(
      name,
      async () => {
        completed++;
      },
      { connection },
    );
    await expect.poll(() => q.getCompletedCount(), { timeout: 10000 }).toBe(1);
    expect(completed).toBe(1);
  } finally {
    await worker?.close();
    await q.close();
    client.disconnect();
  }
});
it("rejects invalid Qdrant credentials", async () => {
  expect(await qdrant({ ...cfg, QDRANT_API_KEY: key() }).health()).toBe(false);
});
import { runtime } from "../src/infrastructure/runtime.js";
import request from "supertest";
import express from "express";
it("restricts probes, measures dependency status and closes clients", async () => {
  const a = await redis(false),
    b = await redis(true);
  a.client.disconnect();
  b.client.disconnect();
  const token = key();
  const services = runtime({
    ...cfg,
    NODE_ENV: "test",
    VECTOR_PROVIDER: "qdrant",
    QDRANT_ENABLED: true,
    REDIS_CACHE_ENABLED: true,
    BOT_CONFIG_CACHE_ENABLED: true,
    REDIS_CACHE_URL: a.url,
    REDIS_QUEUE_ENABLED: true,
    REDIS_QUEUE_URL: b.url,
    OPERATOR_TOKEN: token,
    METRICS_ENABLED: true,
  });
  const app = express();
  services.routes(app);
  const api = request(app);
  try {
    await api.get("/metrics").expect(403);
    await api.get("/health/dependencies").expect(403);
    expect(await services.ready()).toBe(true);
    const get = (path) => api.get(path).set("Authorization", "Bearer " + token);
    await expect
      .poll(async () => (await get("/health/dependencies")).body.degraded)
      .toBe(false);
    await services.cache.get(s, s, 22);
    const response = await get("/metrics").expect(200);
    expect(response.text).toContain("botly_dependency_available");
    expect(response.text).not.toContain(token);
  } finally {
    services.close();
  }
  expect(
    (
      await api
        .get("/health/dependencies")
        .set("Authorization", "Bearer " + token)
    ).body.degraded,
  ).toBe(true);
});
import { Bot, bots } from "../src/modules/bots/repository.js";
import { QdrantClient } from "@qdrant/js-client-rest";
it("refuses incompatible schemas without replacing them", async () => {
  const name = "incompatible_" + key();
  const sdk = new QdrantClient({
    url: cfg.QDRANT_URL,
    apiKey: cfg.QDRANT_API_KEY,
    checkCompatibility: false,
  });
  await sdk.createCollection(name, { vectors: { size: 8, distance: "Dot" } });
  await expect(
    qdrant({ ...cfg, QDRANT_COLLECTION: name }).init(),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  expect((await sdk.getCollection(name)).config.params.vectors.size).toBe(8);
  await sdk.deleteCollection(name);
});
it("isolates identical FAQ IDs and questions across sibling and foreign bots", async () => {
  const scopes = ["t1", "t2"].flatMap((tenantId) =>
    ["a", "b"].map((botId) => ({ ...s, tenantId, botId })),
  );
  for (const f of scopes) {
    const p = point(f);
    p.payload.content = f.tenantId + f.botId;
    p.payload.contentHash = hash(p.payload.content);
    await scoped(remote, f).upsert(f, p);
  }
  for (const f of scopes) {
    const store = scoped(remote, f);
    expect(await store.count(f)).toBe(1);
    expect((await store.search(f, v, 3))[0].payload.content).toBe(
      f.tenantId + f.botId,
    );
    await store.deleteBot(f);
  }
});
it("changes authoritative cache namespaces on updates, rotation and append without Redis", async () => {
  const ownerid = new mongoose.Types.ObjectId(),
    apikey = key(),
    next = key();
  await Bot.collection.insertOne({
    ownerid,
    apikey,
    model: "first",
    verifiedIndex: "marker",
  });
  const initial = await bots.byKey(apikey, true);
  expect(initial.model).toBeUndefined();
  expect(await bots.model(apikey, initial)).toBe("first");
  await bots.update(ownerid, apikey, { model: "second" });
  await expect(bots.model(apikey, initial)).rejects.toThrow();
  await bots.update(ownerid, apikey, { apikey: next });
  expect(await bots.byKey(apikey)).toBeNull();
  await bots.append(ownerid, next, [
    { input: "q", output: "a", embedding: [v] },
  ]);
  const current = await bots.byKey(next);
  expect(current.configVersion).toBe(2);
  expect(current.knowledgeVersion).toBe(1);
  expect(current.verifiedIndex).toBeUndefined();
});
