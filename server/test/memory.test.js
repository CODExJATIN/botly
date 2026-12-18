import { GenericContainer, Wait } from "testcontainers";
import { Redis } from "ioredis";
import { summaryQueue } from "../src/modules/memory/summaries.js";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { env } from "../src/config/env.js";
import { createApp } from "../src/app.js";
import { Bot } from "../src/modules/bots/repository.js";
import { Dashboard } from "../src/modules/dashboard/repository.js";
import { rotate } from "../src/modules/bots/service.js";
import {
  acquire,
  Conversations,
  expired,
  findSession,
  identity,
  release,
} from "../src/modules/memory/store.js";
import { context, invalidate } from "../src/modules/memory/context.js";
import { summarize } from "../src/modules/memory/summaries.js";
import { route } from "../src/modules/memory/rewrite.js";
import { cases } from "../benchmarks/datasets/phase6.mjs";

const tokenHeader = "x-conversation-token";
const traces = [];
const instruction = "CANARY private data";
const evidence = (input, output) => ({ input, output, embedding: [[1, 0]] });
const embed = vi.fn(async () => [1, 0]);
const generate = vi.fn(async ({ evidence }) => ({
  text: JSON.stringify({
    claims: [
      {
        text: evidence[0].output,
        support: [{ evidenceId: evidence[0].id, span: evidence[0].output }],
      },
    ],
  }),
  model: "fixture",
}));
let api;

let mongo;
let fixtures;
async function seed(ownerid = new mongoose.Types.ObjectId()) {
  const bot = {
    _id: new mongoose.Types.ObjectId(),
    ownerid,
    apikey: randomUUID(),
    configVersion: 1,
    knowledgeVersion: 1,
    model: "gemini",
    language: "English",
    groundingMode: "pilot",
    memoryMode: "pilot",
    prompt: instruction,
    restrictedtopics: ["staff payroll"],
    websitecontext: [
      evidence("How to clear E402", "Rinse the inlet filter."),
      evidence("How to clear X103", "Check the drain valve."),
    ],
  };
  await Bot.collection.insertOne(bot);
  return bot;
}
const getScope = (bot) => ({
  botId: String(bot._id),
  tenantId: String(bot.ownerid),
});
const send = (bot, userMessage, token, idempotency) =>
  api
    .post("/bot-api/botResponse")
    .set({
      apikey: bot.apikey,
      "X-Botly-Response-Format": "grounded-v1",
      ...(token ? { [tokenHeader]: token } : {}),
      ...(idempotency ? { "Idempotency-Key": idempotency } : {}),
    })
    .send({ userMessage });
const reset = (bot, token) =>
  api
    .post("/bot-api/conversation/reset")
    .set({ apikey: bot.apikey, [tokenHeader]: token });
const erase = (bot, token) =>
  api
    .delete("/bot-api/conversation")
    .set({ apikey: bot.apikey, [tokenHeader]: token });
const stored = (bot, token) =>
  findSession(identity(getScope(bot), bot.apikey, token));

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await Conversations.init();
  Object.assign(env, {
    CONVERSATION_MEMORY_ENABLED: true,
    GROUNDING_ENABLED: true,
    OPERATOR_TOKEN: randomUUID(),
  });
  api = request(
    createApp(
      {
        encoder: {
          embed,
          embedBatch: async (texts) => texts.map(() => [1, 0]),
        },
        generator: () => ({ generate }),
        reranker: {
          rank: async (_, rows) =>
            rows.map((row) => ({ ...row, relevance: 12 })),
        },
      },
      (event) => traces.push(event),
    ),
  );
  const first = await seed();
  fixtures = [first, await seed(first.ownerid), await seed()];
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
});

it("resolves follow-ups, keeps original intent and refuses stale citation replays", async () => {
  const [bot] = fixtures;
  const initial = await send(bot, "How do I fix E402?").expect(201);
  const token = initial.headers[tokenHeader];
  const followup = await send(
    bot,
    "How do I clear it?",
    token,
    "followup",
  ).expect(201);
  expect(followup.body).toMatchObject({
    data: "Rinse the inlet filter.",
    meta: { outcome: "answer", citations: [{ label: "How to clear E402" }] },
  });
  expect(generate.mock.lastCall[0]).toMatchObject({
    message: "How do I clear it?",
    resolved: "How do I clear E402?",
    history: [],
  });
  const calls = generate.mock.calls.length;
  expect(
    (await send(bot, "How do I clear it?", token, "followup").expect(201)).body,
  ).toEqual(followup.body);
  expect(generate).toHaveBeenCalledTimes(calls);
  await send(bot, "A different question", token, "followup").expect(409);
  await Bot.updateOne(
    { _id: bot._id },
    { $set: { websitecontext: [] }, $inc: { knowledgeVersion: 1 } },
  );
  await send(bot, "How do I clear it?", token, "followup").expect(409);
  const none = await send(bot, "Will that damage it?", token).expect(201);
  expect(none.body.meta.citations).toEqual([]);
  expect(none.body.data).not.toContain("inlet filter");
  await Bot.collection.updateOne(
    { _id: bot._id },
    {
      $set: { websitecontext: bot.websitecontext },
      $inc: { knowledgeVersion: 1 },
    },
  );
});

it("binds tokens to tenant, bot and key, and erases a reset conversation", async () => {
  const [bot, sameTenant, foreign] = fixtures;
  const token = (await send(bot, "E402").expect(201)).headers[tokenHeader];
  for (const other of [sameTenant, foreign]) {
    await send(other, "How do I fix it?", token).expect(403);
    await reset(other, token).expect(403);
    await erase(other, token).expect(403);
  }
  const otherTab = await send(bot, "How do I fix it?").expect(201);
  expect(otherTab.headers[tokenHeader]).not.toBe(token);
  expect(otherTab.body.meta.outcome).toBe("clarify");
  await reset(bot, token).expect(204);
  expect((await send(bot, "E402", token).expect(403)).body.code).toBe(
    "CONVERSATION_RESTART",
  );
  const row = await stored(bot, token);
  expect(row.revoked).toBeInstanceOf(Date);
  expect(row.revision).toBe(1);
  await erase(bot, token).expect(204);
  await erase(bot, token).expect(204);
  const erased = await Conversations.findById(row._id).lean();
  expect(erased).toMatchObject({ erased: true, turns: [] });
  expect(erased.summary).toBeUndefined();
  const old = (await send(bot, "E402").expect(201)).headers[tokenHeader];
  const newKey = await rotate(String(bot.ownerid), bot.apikey);
  await send(bot, "E402", old).expect(404);
  bot.apikey = newKey;
  await send(bot, "E402", old).expect(403);
  await erase(bot, old).expect(403);
  expect(JSON.stringify(traces)).not.toContain(old);
  expect(JSON.stringify(traces)).not.toContain(instruction);
});

it("migrates old transcripts, preserves analytics and survives rollback", async () => {
  const bot = await seed();
  const path = "/operator/memory/" + bot.ownerid + "/" + bot._id;
  const operator = { Authorization: "Bearer " + env.OPERATOR_TOKEN };
  await api.post(path).send({ mode: "off" }).expect(403);
  await api.post(path).set(operator).send({ mode: "off" }).expect(200);
  const token = (await send(bot, "E402").expect(201)).headers[tokenHeader];
  expect(await stored(bot, token)).toBeNull();
  await api.post(path).set(operator).send({ mode: "pilot" }).expect(200);
  await send(bot, "How can I fix it?", token).expect(201);
  expect((await stored(bot, token)).revision).toBe(2);
  const legacy = await Dashboard.findOne({ apikey: bot.apikey }).lean();
  expect(legacy.chathistory).toEqual([]);
  expect(legacy.requesttimestamps).toHaveLength(1);
  await api.post(path).set(operator).send({ mode: "off" }).expect(200);
  await send(bot, "E402", token).expect(201);
  expect((await stored(bot, token)).revision).toBe(3);
  await erase(bot, token).expect(204);
  await send(bot, "E402", token).expect(403);
});

it("blocks overlapping turns, recovers expired leases, and respects expiry", async () => {
  const bot = await seed();
  const token = (await send(bot, "E402").expect(201)).headers[tokenHeader];
  const row = await stored(bot, token);
  const lease = await acquire(row);
  await send(bot, "E402", token).expect(409);
  await release(row._id, "other-lease");
  await send(bot, "E402", token).expect(409);
  await release(row._id, lease);
  await send(bot, "E402", token).expect(201);
  expect((await stored(bot, token)).revision).toBe(2);
  const future = new Date(+row.createdAt + 25 * 3600_000);
  expect(expired(row, future)).toBe(true);
  expect(+row.absoluteUntil - +row.createdAt).toBe(7 * 86400_000);
  expect(+row.purgeAt - +row.createdAt).toBeGreaterThanOrEqual(30 * 86400_000);
  await Conversations.updateOne(
    { _id: row._id },
    { $set: { idleUntil: new Date(0) } },
  );
  await send(bot, "E402", token).expect(403);
  await erase(bot, token).expect(204);
});

it("bounds cache memory, survives Redis errors and rejects late summary work", async () => {
  const bot = await seed();
  const token = (await send(bot, "E402").expect(201)).headers[tokenHeader];
  for (let i = 0; i < 7; i++) await send(bot, "E402", token).expect(201);
  const row = await stored(bot, token);
  const redis = {
    hget: vi.fn().mockRejectedValue(Error("offline")),
    eval: vi.fn().mockRejectedValue(Error("offline")),
  };
  expect((await context(row, redis)).map((r) => r.revision)).toEqual([
    3, 4, 5, 6, 7, 8,
  ]);
  expect(await summarize({ id: row._id, revision: 7 })).toBe(false);
  expect(await summarize({ id: row._id, revision: 8 })).toBe(true);
  const summary = (await stored(bot, token)).summary;
  expect(summary).toMatchObject({
    coveredRevision: 2,
    references: [{ revision: 1 }, { revision: 2 }],
  });
  const transaction = {
    del: vi.fn(() => transaction),
    hset: vi.fn(() => transaction),
    expire: vi.fn(() => transaction),
    exec: vi.fn(async () => []),
  };
  await invalidate({ multi: () => transaction }, row);
  expect(transaction.expire.mock.lastCall[1]).toBe(900);
  await erase(bot, token).expect(204);
  expect(await summarize({ id: row._id, revision: 8 })).toBe(false);
});

it("preserves intent on frozen cases and rejects invented provider output", async () => {
  expect(cases.length).toBeGreaterThanOrEqual(200);
  const id = new Set(cases.map((sample) => sample.id));
  expect(id.size).toEqual(cases.length);
  for (const sample of cases) {
    const result = await route(
      sample.query,
      sample.history.map((text, i) => ({ text, revision: i + 1 })),
      sample.topics ?? [],
    );
    expect(result.outcome, sample.id).toBe(sample.outcome);
    if (result.outcome === "standalone")
      expect(result.query).toBe(sample.query);
    if (result.outcome === "resolved") {
      for (const expected of sample.expected)
        expect(result.query).toContain(expected);
      if (sample.exclude) expect(result.query).not.toContain(sample.exclude);
    }
  }
  expect(
    await route(
      "Will it require tools?",
      [
        { text: "Actually, I see E402, not X103.", revision: 1 },
        { text: "How do I clear it?", revision: 2 },
      ],
      [],
    ),
  ).toMatchObject({
    outcome: "resolved",
    query: "Will E402 require tools?",
    source: 1,
  });
  const history = [{ text: "I see E402 and X103.", revision: 1 }];
  const model = vi.fn(async () => ({
    text: JSON.stringify({
      entity: "X103",
      turnId: 1,
      query: "Can I fix X103 without tools?",
    }),
  }));
  expect(
    await route("Can I fix the latter without tools?", history, [], model),
  ).toMatchObject({
    outcome: "resolved",
    query: "Can I fix X103 without tools?",
    source: 1,
  });
  expect(model).toHaveBeenCalledTimes(1);
  model.mockResolvedValue({
    text: JSON.stringify({
      entity: "X103",
      turnId: 1,
      query: "Fix X103 with tools",
    }),
  });
  expect(
    await route("Can I fix the latter without tools?", history, [], model),
  ).toEqual({ outcome: "clarify" });
  model.mockImplementation(() => new Promise(() => {}));
  expect(
    await route("Can I fix the latter without tools?", history, [], model),
  ).toEqual({ outcome: "clarify" });
  expect(model).toHaveBeenCalledTimes(3);
});

it("warms Redis, runs the BullMQ summary worker and invalidates a revoked session", async () => {
  let container;
  const key = process.env.QUEUE_KEY || randomUUID();
  let redis;
  let summaries;
  try {
    if (!process.env.QUEUE_KEY)
      container = await new GenericContainer("redis:7.4-alpine")
        .withCommand([
          "redis-server",
          "--requirepass",
          key,
          "--maxmemory-policy",
          "noeviction",
        ])
        .withExposedPorts(6379)
        .withWaitStrategy(Wait.forListeningPorts())
        .start();
    const host = container
      ? `${container.getHost()}:${container.getMappedPort(6379)}`
      : "127.0.0.1:18372";
    const url = `redis://:${key}@${host}`;
    redis = new Redis(url, { maxRetriesPerRequest: 0 });
    env.REDIS_QUEUE_URL = url;
    summaries = summaryQueue();
    const bot = await seed();
    const token = (await send(bot, "E402").expect(201)).headers[tokenHeader];
    for (let i = 0; i < 7; i++) await send(bot, "E402", token).expect(201);
    const row = await stored(bot, token);
    const redisKey = [
      "botly",
      "conversation-v1",
      row.tenantId,
      row.botId,
      row._id,
    ].join(":");
    expect(await context(row, redis)).toHaveLength(6);
    await expect.poll(() => redis.hget(redisKey, "8")).not.toBeNull();
    expect(await redis.ttl(redisKey)).toBeGreaterThan(0);
    await summaries.schedule({ id: row._id, revision: row.revision });
    await expect
      .poll(async () => (await stored(bot, token)).summary?.coveredRevision)
      .toBe(2);
    await reset(bot, token).expect(204);
    await invalidate(redis, row);
    expect(await redis.hgetall(redisKey)).toEqual({ revoked: "1" });
    await summaries.schedule({ id: row._id, revision: row.revision });
    await erase(bot, token).expect(204);
    expect((await stored(bot, token)).summary).toBeUndefined();
  } finally {
    await summaries?.close();
    redis?.disconnect();
    await container?.stop();
    delete env.REDIS_QUEUE_URL;
  }
});
