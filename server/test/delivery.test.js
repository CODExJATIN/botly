import { groundedAnswer } from "../src/modules/grounding/pipeline.js";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import { GenericContainer, Wait } from "testcontainers";
import { Redis } from "ioredis";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { createApp } from "../src/app.js";
import { env } from "../src/config/env.js";
import { Bot } from "../src/modules/bots/repository.js";
import {
  Conversations,
  createSession,
  identity,
} from "../src/modules/memory/store.js";
import { deliveryCache } from "../src/modules/delivery/cache.js";
import { ProviderFailure } from "../src/modules/delivery/failure.js";
import { deliveryGateway } from "../src/modules/delivery/gateway.js";
import { provider } from "../src/providers/generation.js";
import { route } from "../src/modules/memory/rewrite.js";
import { readChatStream } from "../../client/src/lib/chat-delivery.mjs";
import { cases } from "../benchmarks/datasets/phase7.mjs";
import { digest } from "../src/modules/hybrid/contracts.js";

const question = "How do I clear E402?";
const answer = "Rinse the inlet filter.";
const vectors = [1, 0];
let mongo, container, redis, server, origin;
const calls = [];
const cachePrefix = "test-" + randomUUID() + ":";
let slow = false;
let blocked = false;
let redisOffline = false;
const generator = () => ({
  async generate(request) {
    calls.push(request);
    if (blocked) throw new ProviderFailure("refused");
    if (slow) await delay(450, undefined, { signal: request.signal });
    return {
      model: "fixture",
      text: JSON.stringify({
        claims: [
          {
            text: request.evidence[0].output,
            support: [
              {
                evidenceId: request.evidence[0].id,
                span: request.evidence[0].output,
              },
            ],
          },
        ],
      }),
    };
  },
});
const options = {
  encoder: {
    embed: async () => vectors,
    embedBatch: async (texts) => texts.map(() => vectors),
  },
  generator,
  reranker: {
    rank: async (_, evidence) =>
      evidence.map((row) => ({ ...row, relevance: 12 })),
  },
};

beforeAll(async () => {
  const key = process.env.CACHE_KEY || randomUUID();
  if (!process.env.CACHE_KEY)
    container = await new GenericContainer("redis:7.4-alpine")
      .withCommand(["redis-server", "--requirepass", key])
      .withExposedPorts(6379)
      .withWaitStrategy(Wait.forListeningPorts())
      .start();
  const host = container
    ? `${container.getHost()}:${container.getMappedPort(6379)}`
    : "127.0.0.1:18371";
  redis = new Redis(`redis://:${key}@${host}/10`);
  await redis.ping();
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await Conversations.init();
  Object.assign(env, {
    GROUNDING_ENABLED: true,
    CONVERSATION_MEMORY_ENABLED: true,
    DELIVERY_STREAM_ENABLED: true,
    DELIVERY_CACHE_ENABLED: true,
    DELIVERY_FALLBACK_ENABLED: true,
    OPERATOR_TOKEN: randomUUID(),
  });
  const cache = deliveryCache({
    get: (key) =>
      redisOffline
        ? Promise.reject(Error("offline"))
        : redis.get(cachePrefix + key),
    set: (key, ...args) =>
      redisOffline
        ? Promise.reject(Error("offline"))
        : redis.set(cachePrefix + key, ...args),
  });
  const runtime = { routes() {}, deliveryCache: cache };
  await new Promise((resolve) => {
    server = createApp({ runtime, ...options }, () => {}).listen(
      0,
      "127.0.0.1",
      resolve,
    );
  });
  origin = "http://127.0.0.1:" + server.address().port;
});
afterAll(async () => {
  server?.closeAllConnections();
  await new Promise((resolve) => (server ? server.close(resolve) : resolve()));
  redis?.disconnect();
  await mongoose.disconnect();
  await mongo?.stop();
  await container?.stop();
});

async function bot(fields = {}) {
  const record = {
    _id: new mongoose.Types.ObjectId(),
    ownerid: new mongoose.Types.ObjectId(),
    apikey: randomUUID(),
    language: "English",
    model: "gemini",
    prompt: "Private workspace instructions",
    groundingMode: "pilot",
    configVersion: 1,
    knowledgeVersion: 1,
    websitecontext: [{ input: question, output: answer, embedding: [vectors] }],
    ...fields,
  };
  await Bot.collection.insertOne(record);
  return record;
}
function request(record, message, { stream = false, token, key, signal } = {}) {
  const headers = {
    apikey: record.apikey,
    "Content-Type": "application/json",
    "X-Botly-Response-Format": "grounded-v1",
  };
  if (token) headers["X-Conversation-Token"] = token;
  if (key) headers["Idempotency-Key"] = key;
  return fetch(origin + "/bot-api/botResponse" + (stream ? "/stream" : ""), {
    method: "POST",
    headers,
    body: JSON.stringify({ userMessage: message }),
    signal,
  });
}
const p95 = (samples) =>
  samples.slice().sort((a, b) => a - b)[Math.ceil(samples.length * 0.95) - 1];
const report = async (name, data) => {
  await mkdir("benchmarks/reports", { recursive: true });
  await writeFile(
    `benchmarks/reports/delivery-${name}.json`,
    JSON.stringify(
      {
        sha: process.env.GITHUB_SHA ?? "local",
        ...data,
      },
      null,
      2,
    ) + "\n",
  );
};

it("delivers progress before verified text, commits once and supports idempotent recovery", async () => {
  const record = await bot({ deliveryStream: true });
  const startCount = calls.length;
  const initial = await request(record, question, { stream: true });
  expect(initial.headers.get("content-type")).toContain("text/event-stream");
  const first = await readChatStream(initial.body);
  expect(first.meta.citations).toEqual([{ number: 1, label: question }]);
  slow = true;
  try {
    const durations = [];
    for (let i = 0; i < 4; i++) {
      const start = performance.now();
      const response = await request(record, question, {
        stream: true,
        token: first.token,
        key: "paired-" + i,
      });
      let progressTime;
      let verifiedTime;
      const final = await readChatStream(response.body, {
        progress: () => {
          progressTime ??= performance.now() - start;
        },
        delta: () => {
          verifiedTime ??= performance.now() - start;
        },
      });
      expect(final.reply).toBe(answer);
      expect(progressTime).toBeLessThan(verifiedTime);
      durations.push({ progressTime, verifiedTime });
    }
    const jsonBaseline = [];
    for (let i = 0; i < 4; i++) {
      const start = performance.now();
      const response = await request(record, question);
      expect((await response.json()).data).toBe(answer);
      jsonBaseline.push(performance.now() - start);
    }
    const progressP95 = p95(durations.map((row) => row.progressTime));
    const verifiedP95 = p95(durations.map((row) => row.verifiedTime));
    const baselineP95 = p95(jsonBaseline);
    expect(progressP95).toBeLessThanOrEqual(250);
    // The dedicated Next.js proxy smoke enforces the 10% bound without concurrent retrieval benchmarks.
    await report("transport", {
      samples: 4,
      fixtureDelayMs: 450,
      progressP95,
      verifiedP95,
      baselineP95,
    });

    const replay = await request(record, question, {
      stream: true,
      token: first.token,
      key: "paired-3",
    });
    expect((await readChatStream(replay.body)).reply).toBe(answer);
    expect(calls.length - startCount).toBe(9);
    const conflict = await request(record, "Other E402?", {
      stream: true,
      token: first.token,
      key: "paired-3",
    });
    expect(conflict.status).toBe(409);
    expect(
      (await Conversations.findOne({ botId: String(record._id) }).lean())
        .revision,
    ).toBe(5);
  } finally {
    slow = false;
  }
});

it("rejects unverified requests before SSE and cancels an uncommitted turn", async () => {
  const record = await bot({ deliveryStream: true });
  const disabled = await bot();
  expect((await request(disabled, question, { stream: true })).status).toBe(
    404,
  );
  expect((await request(record, " ", { stream: true })).status).toBe(400);
  const initial = await request(record, question, { stream: true });
  const first = await readChatStream(initial.body);
  expect(
    (await request(record, question, { stream: true, token: "f".repeat(64) }))
      .status,
  ).toBe(403);
  const controller = new AbortController();
  slow = true;
  const before = calls.length;
  try {
    const response = await request(record, question, {
      stream: true,
      token: first.token,
      key: "cancel",
      signal: controller.signal,
    });
    const settle = readChatStream(response.body).catch((error) => error);
    await expect.poll(() => calls.length).toBe(before + 1);
    controller.abort();
    expect((await settle).name).toBe("AbortError");
    await expect
      .poll(
        async () =>
          (await Conversations.findOne({ botId: String(record._id) }).lean())
            .lease,
      )
      .toBeUndefined();
    expect(
      (await Conversations.findOne({ botId: String(record._id) }).lean())
        .revision,
    ).toBe(1);
  } finally {
    slow = false;
  }
  const retry = await request(record, question, {
    stream: true,
    token: first.token,
    key: "cancel",
  });
  expect((await readChatStream(retry.body)).reply).toBe(answer);
  expect(
    (await Conversations.findOne({ botId: String(record._id) }).lean())
      .revision,
  ).toBe(2);
});

it("serves scoped, fresh exact cache hits and safely bypasses Redis failures", async () => {
  const record = await bot({ deliveryCache: true, deliveryFaqs: [question] });
  const foreign = await bot({
    deliveryCache: true,
    deliveryFaqs: [question],
    websitecontext: [
      {
        input: question,
        output: "Replace the drain valve.",
        embedding: [vectors],
      },
    ],
  });
  const control = await bot();
  slow = true;
  try {
    const initial = await request(record, question);
    expect((await initial.json()).data).toBe(answer);
    await expect
      .poll(
        async () =>
          (await redis.keys(cachePrefix + "botly:delivery:v1:answer:*")).length,
      )
      .toBeGreaterThan(0);
    const initialCalls = calls.length;
    const hot = [];
    for (let i = 0; i < 6; i++) {
      const start = performance.now();
      expect((await (await request(record, question)).json()).data).toBe(
        answer,
      );
      hot.push(performance.now() - start);
    }
    expect(calls.length).toBe(initialCalls);
    const uncached = [];
    for (let i = 0; i < 4; i++) {
      const start = performance.now();
      expect((await (await request(control, question)).json()).data).toBe(
        answer,
      );
      uncached.push(performance.now() - start);
    }
    const hitP95 = p95(hot),
      uncachedP95 = p95(uncached);
    expect(hitP95).toBeLessThanOrEqual(uncachedP95 * 0.7);
    await report("cache", {
      hits: hot.length,
      generatedOnHits: 0,
      hitP95,
      uncachedP95,
    });
    expect((await (await request(foreign, question)).json()).data).toBe(
      "Replace the drain valve.",
    );
    await Bot.collection.updateOne(
      { _id: record._id },
      {
        $inc: { knowledgeVersion: 1 },
        $set: {
          websitecontext: [
            {
              input: question,
              output: "Inspect the new filter.",
              embedding: [vectors],
            },
          ],
        },
      },
    );
    expect((await (await request(record, question)).json()).data).toBe(
      "Inspect the new filter.",
    );
    redisOffline = true;
    expect((await (await request(record, question)).json()).data).toBe(
      "Inspect the new filter.",
    );
    await Bot.collection.updateOne(
      { _id: record._id },
      { $inc: { configVersion: 1 }, $set: { restrictedtopics: ["E402"] } },
    );
    expect((await (await request(record, question)).json()).meta).toEqual({
      outcome: "restricted",
      claims: [],
      citations: [],
    });
  } finally {
    redisOffline = false;
    slow = false;
  }
});

it("switches only for eligible failures, removes private prompt data and bounds repair", async () => {
  const attempts = [];
  const request = {
    instructions: "internal instructions",
    message: question,
    history: ["private conversation"],
    evidence: [
      {
        id: "e1",
        sourceId: "private reference",
        input: question,
        output: answer,
        score: 1,
      },
    ],
    grounding: { repair: false },
  };
  const factory = (vendor) => ({
    async generate(payload) {
      attempts.push([vendor, payload]);
      if (vendor === "gemini") throw new ProviderFailure("transient");
      return { text: "validated downstream", model: "fixture" };
    },
  });
  const gateway = deliveryGateway(factory, "gemini", "mistral");
  expect((await gateway.generate(request)).text).toBe("validated downstream");
  expect(attempts.map(([vendor]) => vendor)).toEqual(["gemini", "mistral"]);
  expect(JSON.stringify(attempts)).not.toMatch(/private|internal instructions/);
  await expect(
    gateway.generate({ ...request, grounding: { repair: true } }),
  ).rejects.toMatchObject({ kind: "timeout" });
  expect(attempts).toHaveLength(2);
  for (const [code, kind] of [
    [400, "invalid"],
    [401, "credentials"],
    [429, "transient"],
  ]) {
    const adapter = provider(
      "openrouter",
      {
        key: "fixture",
        model: "fixture",
        attempts: 1,
        timeout: 100,
        strict: true,
      },
      async () => new Response(null, { status: code }),
    );
    await expect(adapter.generate(request)).rejects.toMatchObject({ kind });
  }
  const refused = vi.fn(() => ({
    generate: async () => {
      throw new ProviderFailure("refused");
    },
  }));
  await expect(
    deliveryGateway(refused, "openrouter", "mistral").generate(request),
  ).rejects.toMatchObject({ kind: "refused" });
  expect(refused).toHaveBeenCalledTimes(1);
});

it("pairs 250 frozen cases against Phase 6 and rejects malformed streams", async () => {
  expect(cases).toHaveLength(250);
  expect(new Set(cases.map((row) => row.id)).size).toBe(250);
  let routesVerified = 0;
  let memoryPairs = 0;
  let supported = 0;
  let citations = 0;
  let candidateCalls = 0;
  for (const row of cases) {
    const refs = (row.history ?? []).map((text, i) => ({
      text,
      revision: i + 1,
    }));
    const outcome = await route(row.query, refs, row.topics ?? []);
    if (row.outcome !== "answer") {
      expect(outcome.outcome, row.id).toBe(row.outcome);
      routesVerified++;
      const code = row.deleted ? "Q996" : row.source;
      const title = `Service guide for ${code}`;
      const fact = `Open the maintenance panel for ${code}.`;
      const record = await bot({
        deliveryStream: true,
        memoryMode: "pilot",
        restrictedtopics: row.topics ?? [],
        websitecontext: [{ input: title, output: fact, embedding: [vectors] }],
      });
      async function withHistory() {
        const token =
          randomUUID().replaceAll("-", "") + randomUUID().replaceAll("-", "");
        const session = await createSession(
          identity(
            {
              tenantId: String(record.ownerid),
              botId: String(record._id),
            },
            record.apikey,
            token,
          ),
        );
        await Conversations.updateOne(
          { _id: session._id },
          {
            $set: {
              turns: refs.map((ref) => ({
                revision: ref.revision,
                message: ref.text,
                reply: "Earlier fixture response.",
                model: "fixture",
                duration: 0,
                embedding: [],
                at: new Date(),
              })),
              revision: refs.length,
            },
          },
        );
        return token;
      }
      const before = await (
        await request(record, row.query, { token: await withHistory() })
      ).json();
      const after = await readChatStream(
        (
          await request(record, row.query, {
            token: await withHistory(),
            stream: true,
          })
        ).body,
      );
      expect(after.meta, row.id).toEqual(before.meta);
      expect(after.reply, row.id).toBe(before.data);
      if (row.deleted) expect(after.meta.outcome, row.id).toBe("abstain");
      if (after.meta.outcome === "answer") {
        expect(after.reply, row.id).toBe(fact);
        expect(after.meta.citations, row.id).toEqual([
          { number: 1, label: title },
        ]);
        supported++;
        citations += after.meta.citations.length;
      }
      memoryPairs++;
      continue;
    }
    const title = `Filter for ${row.evidence}`;
    const fact = `Check the inlet filter for ${row.evidence}.`;
    const websitecontext = [
      { input: title, output: fact, embedding: [vectors] },
    ];
    const baseline = await bot({ websitecontext });
    const candidate = await bot({
      websitecontext,
      deliveryCache: true,
      deliveryStream: true,
      deliveryFaqs: row.eligible ? [row.query] : [row.query.replace("!", "?")],
    });
    const expected = await (await request(baseline, row.query)).json();
    const previousCalls = calls.length;
    const observed = await readChatStream(
      (await request(candidate, row.query, { stream: true })).body,
    );
    expect(observed.meta, row.id).toEqual(expected.meta);
    expect(observed.reply, row.id).toBe(expected.data);
    expect(observed.reply, row.id).toBe(fact);
    expect(observed.meta.citations, row.id).toEqual([
      { number: 1, label: title },
    ]);
    supported++;
    citations += observed.meta.citations.length;
    if (row.eligible) {
      await expect
        .poll(async () => {
          const keys = await redis.keys(
            cachePrefix + "botly:delivery:v1:answer:*",
          );
          const entries = keys.length ? await redis.mget(...keys) : [];
          return entries.some((entry) => entry?.includes(fact));
        })
        .toBe(true);
    }
    const repeated = await readChatStream(
      (await request(candidate, row.query, { stream: true })).body,
    );
    expect(repeated.meta, row.id).toEqual(expected.meta);
    const delta = calls.length - previousCalls;
    expect(delta, row.id).toBe(row.eligible ? 1 : 2);
    candidateCalls += delta;
  }
  expect(routesVerified).toBe(200);
  expect(candidateCalls).toBe(75);
  const utf8 = new TextEncoder();
  for (const wire of [
    'event: delta\ndata: {"text":"premature"}\n\n',
    'event: accepted\ndata: {"protocol":"botly-sse-v1"}\n\n',
  ]) {
    const body = new ReadableStream({
      start(sink) {
        for (const byte of utf8.encode(wire)) sink.enqueue(Uint8Array.of(byte));
        sink.close();
      },
    });
    await expect(readChatStream(body)).rejects.toThrow("Chat request failed");
  }
  await report("paired", {
    count: cases.length,
    fixture: digest(cases),
    routesVerified,
    memoryPairs,
    faqPairs: 50,
    supported,
    citations,
    candidateCalls,
    warmEligibleHits: 25,
  });
}, 120000);

it("recovers fixture failures through the secondary or verified extraction", async () => {
  const recovered = { secondary: 0, extracted: 0, abstained: 0 };
  for (let i = 0; i < 30; i++) {
    const approved = i < 20;
    const gateway = deliveryGateway(
      (vendor) =>
        vendor === "openrouter"
          ? {
              generate: async () => {
                throw new ProviderFailure("transient");
              },
            }
          : generator(),
      "openrouter",
      approved ? "mistral" : undefined,
    );
    const result = await groundedAnswer(
      {
        encoder: options.encoder,
        generator: () => gateway,
        reranker: options.reranker,
        retriever: {
          search: async () => [
            { id: "current", input: question, output: answer, score: 1 },
          ],
        },
        decorate: async (rows) => rows,
        fresh: async () => {},
      },
      {
        tenantId: "fixture",
        botId: "fixture",
        message: question,
        instructions: "Support",
        history: [],
        topics: [],
      },
      {},
    );
    if (result.meta.outcome === "answer") {
      expect(result.text).toBe(answer);
      expect(result.meta.citations).toEqual([{ number: 1, label: question }]);
      recovered[result.model === "fixture" ? "secondary" : "extracted"]++;
    } else {
      recovered.abstained++;
    }
  }
  expect(
    (recovered.secondary + recovered.extracted) / 30,
  ).toBeGreaterThanOrEqual(0.95);
  expect(recovered).toEqual({ secondary: 20, extracted: 10, abstained: 0 });
  await report("fallback", { cases: 30, ...recovered });
});

it("requires tenant approval and an audit reference before activating a secondary", async () => {
  const workspaceOrigin = env.CORS_ORIGIN[0];
  const register = await fetch(origin + "/frontend-api/auth/register", {
    method: "POST",
    headers: { Origin: workspaceOrigin, "Content-Type": "application/json" },
    body: JSON.stringify({
      email: randomUUID() + "@delivery.invalid",
      password: randomUUID(),
    }),
  });
  expect(register.status).toBe(200);
  const owner = (await register.json()).user.id;
  const cookie = register.headers.get("set-cookie").split(";")[0];
  const record = await bot({ ownerid: new mongoose.Types.ObjectId(owner) });
  const foreign = await bot();
  const approved = (target, secondary) =>
    fetch(origin + "/frontend-api/bots/" + target._id + "/delivery-provider", {
      method: "POST",
      headers: {
        Origin: workspaceOrigin,
        Cookie: cookie,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ secondary }),
    });
  const control = () =>
    origin + "/operator/delivery/" + record.ownerid + "/" + record._id;
  const operator = () => ({
    Authorization: "Bearer " + env.OPERATOR_TOKEN,
    "Content-Type": "application/json",
  });
  const activate = (fields) =>
    fetch(control(), {
      method: "POST",
      headers: operator(),
      body: JSON.stringify(fields),
    });
  env.MISTRAL_API_KEY = "fixture-credential";
  try {
    expect(
      (await activate({ secondary: "mistral", audit: "fixture-audit" })).status,
    ).toBe(409);
    expect((await approved(foreign, "mistral")).status).toBe(404);
    expect((await approved(record, "mistral")).status).toBe(200);
    expect((await activate({ secondary: "mistral" })).status).toBe(409);
    expect(
      (await activate({ secondary: "mistral", audit: "fixture-audit" })).status,
    ).toBe(200);
    expect(
      (await (await fetch(control(), { headers: operator() })).json())
        .secondary,
    ).toBe("mistral");
    expect((await approved(record, null)).status).toBe(200);
    expect(
      (await (await fetch(control(), { headers: operator() })).json())
        .secondary,
    ).toBeNull();
  } finally {
    delete env.MISTRAL_API_KEY;
  }
});
