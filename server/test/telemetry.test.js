import { afterAll, beforeAll, expect, it } from "vitest";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { Bot } from "../src/modules/bots/repository.js";
import { createApp } from "../src/app.js";
import { env } from "../src/config/env.js";
import { Conversations } from "../src/modules/memory/store.js";
import { deliveryCache } from "../src/modules/delivery/cache.js";
import { ProviderFailure } from "../src/modules/delivery/failure.js";
import { rollup, telemetryIndexes } from "../src/modules/telemetry/store.js";

const data = new Map();
const origin = "http://localhost:3000";
const question = "What does M290 mean?";
const code = "M290: pressure test.";
const alternate = "M291: inlet test.";
const generator = (name) => ({
  async generate(input) {
    if (name === "gemini" && input.message.includes("M291"))
      throw new ProviderFailure("transient");
    const evidence = input.evidence[0];
    return {
      text: JSON.stringify({
        claims: [
          {
            text: evidence.output,
            support: [{ evidenceId: evidence.id, span: evidence.output }],
          },
        ],
      }),
      model: "fixture-" + name,
      usage: { input: 120, output: 40 },
    };
  },
});
let mongo, api, owner, foreign, botId, tenantId, apikey;
const signUp = async () => {
  const response = await api
    .post("/frontend-api/auth/register")
    .set("Origin", origin)
    .send({
      email: randomUUID() + "@analytics.invalid",
      password: randomUUID(),
    })
    .expect(200);
  return {
    id: response.body.user.id,
    cookie: response.headers["set-cookie"][0].split(";")[0],
  };
};
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await Promise.all([Conversations.init(), telemetryIndexes()]);
  Object.assign(env, {
    RAG_ANALYTICS_ENABLED: true,
    GROUNDING_ENABLED: true,
    DELIVERY_STREAM_ENABLED: true,
    DELIVERY_FALLBACK_ENABLED: true,
    DELIVERY_CACHE_ENABLED: true,
    CONVERSATION_MEMORY_ENABLED: true,
    RAG_PROVIDER_RATES_JSON: { gemini: { input: 2, output: 4 } },
  });
  api = request(
    createApp(
      {
        encoder: {
          embed: async () => [1, 0],
          embedBatch: async (queries) => queries.map(() => [1, 0]),
        },
        reranker: {
          rank: async (_, rows) =>
            rows.map((row) => ({ ...row, relevance: 10 })),
        },
        runtime: {
          routes() {},
          deliveryCache: deliveryCache({
            async get(key) {
              return data.get(key) ?? null;
            },
            async set(key, value) {
              data.set(key, value);
            },
          }),
        },
        generator,
        deliveryProvider: generator,
      },
      () => {},
    ),
  );
  owner = await signUp();
  foreign = await signUp();
  const record = {
    _id: new mongoose.Types.ObjectId(),
    ownerid: new mongoose.Types.ObjectId(owner.id),
    apikey: randomUUID(),
    model: "gemini",
    prompt: "PRIVATE_WORKSPACE_PROMPT",
    language: "English",
    groundingMode: "pilot",
    memoryMode: "pilot",
    deliveryStream: true,
    deliveryCache: true,
    deliveryFaqs: [question],
    deliveryFallback: "mistral",
    deliverySecondary: "mistral",
    configVersion: 1,
    knowledgeVersion: 1,
    restrictedtopics: ["staff payroll"],
    websitecontext: [
      { input: "M290", output: code, embedding: [[1, 0]] },
      { input: "M291", output: alternate, embedding: [[1, 0]] },
    ],
  };
  await Bot.collection.insertOne(record);
  botId = String(record._id);
  tenantId = String(record.ownerid);
  apikey = record.apikey;
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
});
const view = (cookie = owner.cookie, period = "24h") =>
  api
    .get("/frontend-api/bots/" + botId + "/rag-analytics")
    .query({ period })
    .set("Cookie", cookie);
const send = (message, extra = {}, path = "") =>
  api
    .post("/bot-api/botResponse" + path)
    .set({ apikey, "X-Botly-Response-Format": "grounded-v1", ...extra })
    .send({ userMessage: message });

it("reports authorized scoped outcomes, cache, fallback, cost and latency without storing chat content", async () => {
  await view(foreign.cookie).expect(404);
  await view("").expect(401);
  await view(owner.cookie, "60d").expect(400);
  expect((await view().expect(200)).body.total).toBe(0);

  const first = await send(question).expect(201);
  expect(first.body.data).toBe(code);
  const token = first.headers["x-conversation-token"];
  await expect
    .poll(
      () => [...data.keys()].filter((key) => key.includes(":answer:")).length,
    )
    .toBe(1);
  const cached = await send(question, { "X-Conversation-Token": token }).expect(
    201,
  );
  expect(cached.body.data).toBe(code);
  const stream = {
    "X-Conversation-Token": token,
    "Idempotency-Key": "stream-once",
  };
  await send("Resolve M291", stream, "/stream").expect(200);
  await send("Resolve M291", stream, "/stream").expect(200);
  await send("How much are the employees paid?", {
    "X-Conversation-Token": token,
  }).expect(201);
  await expect.poll(async () => (await view().expect(200)).body.total).toBe(4);
  const result = (await view().expect(200)).body;
  expect(result).toMatchObject({
    total: 4,
    cited: 3,
    cacheHits: 1,
    fallbacks: 1,
    streaming: 1,
    outcomes: { answer: 3, restricted: 1 },
    latency: { samples: 4 },
  });
  expect(result.providers.find((p) => p.vendor === "gemini")).toMatchObject({
    attempts: 2,
    inputTokens: 120,
    outputTokens: 40,
    estimatedUsd: 0.0004,
  });
  expect(result.providers.find((p) => p.vendor === "mistral")).toMatchObject({
    attempts: 1,
    inputTokens: 120,
    outputTokens: 40,
    estimatedUsd: null,
    unpricedTokens: 160,
  });
  const raw = JSON.stringify(
    await mongoose.connection.db.collection("rag_hourly").find().toArray(),
  );
  for (const forbidden of [
    question,
    code,
    alternate,
    token,
    apikey,
    "PRIVATE_WORKSPACE_PROMPT",
  ])
    expect(raw).not.toContain(forbidden);

  expect(await rollup({ botId, tenantId: foreign.id }, "24h")).toMatchObject({
    total: 0,
  });
  const index = await mongoose.connection.db.collection("rag_hourly").indexes();
  expect(
    index.some((row) => row.key.expires === 1 && row.expireAfterSeconds === 0),
  ).toBe(true);
  const saved = await mongoose.connection.db
    .collection("rag_hourly")
    .findOne({ tenantId, botId });
  expect(saved.expires - saved.hour).toBe(30 * 24 * 3600_000);
  await mongoose.connection.db
    .collection("rag_hourly")
    .updateMany({}, { $set: { expires: new Date(0) } });
  expect(await rollup({ botId, tenantId }, "30d")).toMatchObject({
    total: 0,
    latency: { samples: 0 },
  });
  env.RAG_ANALYTICS_ENABLED = false;
  await view().expect(404);
});
