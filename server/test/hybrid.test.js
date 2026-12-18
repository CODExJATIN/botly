import { branchFailures } from "../src/modules/hybrid/metrics.js";
import { beforeAll, afterAll, it, expect } from "vitest";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import { GenericContainer, Wait } from "testcontainers";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import request from "supertest";
import { env } from "../src/config/env.js";
import { Bot } from "../src/modules/bots/repository.js";
import { indexes, store } from "../src/modules/ingestion/store.js";
import {
  hybridIndexes,
  hybridStore,
} from "../src/modules/hybrid/repository.js";
import { createApp } from "../src/app.js";
import { runtime } from "../src/infrastructure/runtime.js";
import { indexFor, identityOf } from "../src/modules/hybrid/backfill.js";
import { reindexQueue } from "../src/modules/hybrid/reindex-queue.js";
import {
  digest,
  passageHash,
  snapshot,
} from "../src/modules/hybrid/contracts.js";
import { hybridEncoder } from "../src/modules/hybrid/encoder.js";
import {
  retrieveHybrid,
  hybridRetrieval,
} from "../src/modules/hybrid/search.js";
import { createRetriever } from "../src/modules/rag/retrieval.js";
import { AppError } from "../src/shared/errors.js";
import { corpus, cases } from "../benchmarks/datasets/phase4.mjs";
import {
  corpus as originalCorpus,
  cases as originalCases,
} from "../benchmarks/datasets/fixtures.mjs";
import { miniLM } from "../src/providers/minilm.js";

const password = () => randomBytes(24).toString("hex");
const containers = [];
const operator = password();
const metrics = () => runtime({ ...env, METRICS_ENABLED: true });
let mongo, close, services, scope, api, first;
async function start(image, port, environment, command) {
  let container = new GenericContainer(image)
    .withEnvironment(environment)
    .withExposedPorts(port)
    .withWaitStrategy(Wait.forListeningPorts());
  if (command) container = container.withCommand(command);
  const running = await container.start();
  containers.push(running);
  return running.getHost() + ":" + running.getMappedPort(port);
}
const makeBot = async (
  websitecontext = [
    {
      input: "E402 procedure",
      output: "Reset the inlet filter",
      embedding: [Array(384).fill(1)],
    },
  ],
  ownerid = new mongoose.Types.ObjectId(),
) => {
  const _id = new mongoose.Types.ObjectId();
  const apikey = randomUUID();
  await Bot.collection.insertOne({
    _id,
    ownerid,
    apikey,
    model: "gemini",
    prompt: "",
    websitecontext,
  });
  return { tenantId: String(ownerid), botId: String(_id), apikey };
};
const queueRecord = (id) =>
  hybridStore().generations.findOne({ generation: id });
const getStatus = (s) => "/operator/hybrid/" + s.tenantId + "/" + s.botId;
const ctl = (method, route = "", s = scope) =>
  api[method](getStatus(s) + route).set("Authorization", "Bearer " + operator);
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await indexes();
  await hybridIndexes();
  const key = process.env.QDRANT_KEY || password();
  const redis = process.env.QUEUE_KEY || password();
  const [qdrant, queue] = await Promise.all([
    process.env.QDRANT_KEY
      ? "127.0.0.1:18373"
      : start("qdrant/qdrant:v1.20.4", 6333, { QDRANT__SERVICE__API_KEY: key }),
    process.env.QUEUE_KEY
      ? "127.0.0.1:18372/9"
      : start("redis:7.4.7-bookworm", 6379, {}, [
          "redis-server",
          "--requirepass",
          redis,
          "--appendonly",
          "yes",
        ]),
  ]);
  Object.assign(env, {
    QDRANT_ENABLED: true,
    QDRANT_URL: "http://" + qdrant,
    QDRANT_API_KEY: key,
    QDRANT_COLLECTION: "p4_" + randomBytes(6).toString("hex"),
    REDIS_QUEUE_ENABLED: true,
    REDIS_QUEUE_URL: "redis://:" + redis + "@" + queue,
    HYBRID_SEARCH_ENABLED: true,
    HYBRID_REINDEX_PAUSE_MS: 0,
    OPERATOR_TOKEN: operator,
    INGESTION_V2_ENABLED: true,
  });
  const bot = await makeBot();
  scope = { tenantId: bot.tenantId, botId: bot.botId };
  services = metrics();
  api = request(
    createApp(
      {
        runtime: services,
        encoder: miniLM(env.MODEL_PATH),
        generator: () => ({
          generate: async ({ evidence }) => ({
            text: evidence[0].output,
            model: "fixture",
          }),
        }),
      },
      () => {},
    ),
  );
});
afterAll(async () => {
  await close?.();
  services?.close();
  await mongoose.disconnect();
  await mongo?.stop();
  await Promise.all(containers.map((c) => c.stop()));
});
it("persists a reindex before dispatch, gates activation and serves verified chat evidence", async () => {
  await api
    .post(getStatus(scope) + "/reindex")
    .send({ model: "minilm" })
    .expect(403);
  await ctl("get", "", {
    ...scope,
    tenantId: String(new mongoose.Types.ObjectId()),
  }).expect(404);
  const accepted = await ctl("post", "/reindex")
    .send({ model: "minilm" })
    .expect(202);
  first = accepted.body.generation;
  expect((await queueRecord(first)).status).toBe("pending");
  await ctl("post", "/reindex").send({ model: "minilm" }).expect(409);
  await ctl("post", "/rollout")
    .send({ action: "pilot", generation: first })
    .expect(409);
  close = reindexQueue();
  await expect
    .poll(async () => (await queueRecord(first)).status, { timeout: 15000 })
    .toBe("verified");
  const manifest = await queueRecord(first);
  expect(manifest.checkpoint).toBe(1);
  expect(manifest.digest).toMatch(/^[a-f0-9]{64}$/);
  await ctl("post", "/rollout")
    .send({ action: "shadow", generation: first })
    .expect(200);
  await ctl("post", "/rollout")
    .send({ action: "pilot", generation: first })
    .expect(200);
  expect((await ctl("get").expect(200)).body.active).toBe(first);
  const bot = await Bot.findById(scope.botId).lean();
  const reply = await api
    .post("/bot-api/botResponse")
    .set("apikey", bot.apikey)
    .send({ userMessage: "E402" })
    .expect(201);
  expect(reply.body.data).toBe("Reset the inlet filter");
  const m = await api
    .get("/metrics")
    .set("Authorization", "Bearer " + operator)
    .expect(200);
  expect(m.text).toContain("botly_hybrid_branch_seconds");
  expect(m.text).not.toContain("E402");
});
it("migrates imported content with legacy attribution, rolls back, and rejects stale activation", async () => {
  const accepted = await ctl("post", "/reindex")
    .send({ model: "minilm" })
    .expect(202);
  const second = accepted.body.generation;
  await expect
    .poll(async () => (await queueRecord(second)).status, { timeout: 12000 })
    .toBe("verified");
  await ctl("post", "/rollout")
    .send({ action: "expanded", generation: second })
    .expect(200);
  await ctl("post", "/rollout").send({ action: "rollback" }).expect(200);
  expect((await ctl("get").expect(200)).body.active).toBe(first);
  const sourceId = randomUUID();
  await store().chunks.insertOne({
    ...scope,
    version: 1,
    sourceId,
    chunkId: "c",
    ordinal: 0,
    title: "Madrid",
    content: "Use entrada norte",
    embeddingInput: "Madrid",
    hash: "h",
    headings: ["Travel"],
    format: "txt",
    createdAt: new Date(),
  });
  await Bot.updateOne(
    { _id: scope.botId },
    { $set: { ingestionVersion: 1 }, $inc: { ingestionEpoch: 1 } },
  );
  await ctl("post", "/rollout")
    .send({ action: "pilot", generation: first })
    .expect(409);
  const e5 = (await ctl("post", "/reindex").send({ model: "e5" }).expect(202))
    .body.generation;
  await expect
    .poll(async () => (await queueRecord(e5)).status, { timeout: 20000 })
    .toBe("verified");
  const job = await queueRecord(e5);
  expect(job.count).toBe(2);
  expect(
    await hybridStore().chunks.findOne({ ...scope, generation: e5, sourceId }),
  ).toMatchObject({ headings: ["Travel"] });
  await ctl("post", "/rollout")
    .send({ action: "pilot", generation: e5 })
    .expect(409);
  await Bot.updateOne(
    { _id: scope.botId },
    { $addToSet: { ingestionDeleted: sourceId }, $inc: { ingestionEpoch: 1 } },
  );
  await ctl("post", "/rollout")
    .send({ action: "pilot", generation: e5 })
    .expect(409);
  await ctl("post", "/rollout").send({ action: "off" }).expect(200);
});
const chunk = (job, id, sourceId, input, output) => {
  const row = { ...identityOf(job), id, sourceId, input, output, headings: [] };
  return { ...row, hash: passageHash(row) };
};
const unit = Array.from({ length: 384 }, (_, i) => (i === 0 ? 1 : 0));
it("holds BM25 statistics constant when foreign, stale and deleted points are added", async () => {
  const index = indexFor("minilm");
  await index.init();
  const job = {
    ...scope,
    generation: randomUUID(),
    model: "minilm",
    snapshot: { legacy: 0, imported: 0, epoch: 0, deleted: ["deleted"] },
  };
  await index.put(job, [
    {
      chunk: chunk(job, "main", "active", "E402 SKU-12A", "Fix"),
      vector: unit,
    },
    {
      chunk: chunk(job, "similar", "similar", "E402X SKU-12AX", "Fix"),
      vector: unit,
    },
  ]);
  const before = await index.sparse(job, "E402 SKU-12A");
  expect(before.map((row) => row.id)).toEqual(["main"]);
  const foreign = { ...job, tenantId: String(new mongoose.Types.ObjectId()) };
  const sibling = { ...job, botId: String(new mongoose.Types.ObjectId()) };
  const stale = { ...job, generation: randomUUID() };
  const deleted = { ...job, snapshot: { ...job.snapshot, deleted: [] } };
  for (const [partition, source] of [
    [foreign, "foreign"],
    [sibling, "sibling"],
    [stale, "stale"],
    [deleted, "deleted"],
  ]) {
    await index.put(
      partition,
      Array.from({ length: 12 }, (_, i) => ({
        chunk: chunk(
          partition,
          source + i,
          source,
          "E402 SKU-12A",
          "Other answer",
        ),
        vector: unit,
      })),
    );
  }
  expect(await index.sparse(job, "E402 SKU-12A")).toEqual(before);
  const forged = chunk(foreign, "bad", "foreign", "E402", "Foreign");
  await expect(
    index.put(job, [{ chunk: forged, vector: unit }]),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(await index.sparse(job, "!!!")).toEqual([]);
  await expect(index.dense(job, [1])).rejects.toMatchObject({
    code: "VALIDATION_ERROR",
  });
});
it("degrades on branch timeouts and discards invalid evidence", async () => {
  const job = await queueRecord(first);
  const row = await hybridStore().chunks.findOne(identityOf(job));
  const valid = { id: row.id, hash: row.hash, score: 1 };
  const embed = async () => unit;
  const timeout = async () => {
    throw new AppError("DEPENDENCY_UNAVAILABLE");
  };
  expect(
    await retrieveHybrid(job, "E402", embed, {
      dense: timeout,
      sparse: async () => [valid],
    }),
  ).toHaveLength(1);
  await expect(
    retrieveHybrid(job, "E402", embed, { dense: timeout, sparse: timeout }),
  ).rejects.toMatchObject({ code: "DEPENDENCY_UNAVAILABLE" });
  await expect(
    retrieveHybrid(job, "E402", embed, {
      dense: async () => [{ ...valid, hash: "forged" }],
      sparse: async () => [],
    }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  const fallback = {
    search: async () => [{ id: "fallback", score: 1, input: "x", output: "y" }],
  };
  const live = await Bot.findById(scope.botId).lean();
  const retriever = hybridRetrieval(
    scope,
    { ...live, hybridActive: first },
    "E402",
    fallback,
  );
  expect(
    (await retriever.search({ ...scope, limit: 3, embedding: unit }))[0].id,
  ).toBe("fallback");
  await expect(
    retriever.search({ ...scope, botId: "foreign", limit: 3, embedding: unit }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
});
async function seed(model, rows) {
  const bot = await makeBot([]);
  const job = {
    tenantId: bot.tenantId,
    botId: bot.botId,
    generation: randomUUID(),
    model,
    snapshot: snapshot({}),
  };
  const index = indexFor(model);
  const encoder = await hybridEncoder(model);
  await index.init();
  for (let i = 0; i < rows.length; i += 24) {
    const batch = rows
      .slice(i, i + 24)
      .map((row) => ({ ...identityOf(job), ...row, hash: passageHash(row) }));
    const vectors = await encoder.passages(
      batch.map((row) => row.input + "\n\n" + row.output),
    );
    await hybridStore().chunks.insertMany(batch);
    await index.put(
      job,
      batch.map((row, i) => ({ chunk: row, vector: vectors[i] })),
    );
  }
  return { job, encoder, index };
}
it("compares four pinned retrieval variants on the legacy and Phase 4 labeled fixtures", async () => {
  const originals = originalCorpus
    .filter((row) => row.tenantId === "demo")
    .map((row) => ({
      id: row.id,
      sourceId: row.id,
      input: row.input,
      output: row.output,
      headings: [],
    }));
  const queries = [
    ...originalCases
      .filter((row) => row.answerable)
      .map((row) => ({
        category: "phase3",
        query: row.query,
        relevant: Object.keys(row.grades),
      })),
    ...cases,
  ];
  const all = [...originals, ...corpus];
  const legacy = miniLM(env.MODEL_PATH);
  const baselineScope = { tenantId: "fixture", botId: "fixture" };
  const baseline = createRetriever(
    await Promise.all(
      all.map(async (row) => ({
        ...baselineScope,
        ...row,
        embedding: await legacy.embed(row.input),
      })),
    ),
  );
  const minilm = await seed("minilm", all);
  const e5 = await seed("e5", all);
  const scores = Object.fromEntries(
    [
      "baseline",
      "publishedMiniLMDense",
      "minilmHybrid",
      "e5Dense",
      "e5Hybrid",
    ].map((key) => [key, {}]),
  );
  for (const test of queries) {
    const q = await legacy.embed(test.query);
    const rankings = await Promise.all([
      baseline.search({ ...baselineScope, embedding: q, limit: 15 }),
      retrieveHybrid(
        minilm.job,
        test.query,
        async () => q,
        minilm.index,
        "dense",
      ),
      retrieveHybrid(minilm.job, test.query, minilm.encoder.query),
      retrieveHybrid(e5.job, test.query, e5.encoder.query, e5.index, "dense"),
      retrieveHybrid(e5.job, test.query, e5.encoder.query),
    ]);
    Object.keys(scores).forEach((key, index) => {
      const slice = (scores[key][test.category] ??= {
        n: 0,
        hits: 0,
        rr: 0,
        returned: 0,
      });
      const ids = rankings[index].map((row) => row.id);
      slice.n++;
      if (ids.length) slice.returned++;
      if (ids.slice(0, 5).some((id) => test.relevant.includes(id)))
        slice.hits++;
      const rank = ids
        .slice(0, 10)
        .findIndex((id) => test.relevant.includes(id));
      if (rank >= 0) slice.rr += 1 / (rank + 1);
    });
  }
  const overall = (key) => {
    const scored = Object.entries(scores[key])
      .filter(([name]) => name !== "no-match")
      .map(([, row]) => row);
    return (
      scored.reduce((n, row) => n + row.hits, 0) /
      scored.reduce((n, row) => n + row.n, 0)
    );
  };
  const min = scores.minilmHybrid.identifier;
  const e5Eligible =
    overall("e5Hybrid") >= overall("minilmHybrid") &&
    Object.entries(scores.minilmHybrid).every(
      ([key, row]) =>
        key === "no-match" ||
        (scores.e5Hybrid[key].hits - row.hits) / row.n >= -0.02,
    );
  await mkdir("benchmarks/reports", { recursive: true });
  await writeFile(
    "benchmarks/reports/hybrid-quality.json",
    JSON.stringify(
      {
        fixture: digest({ all, queries }),
        scores,
        recall5: Object.fromEntries(
          Object.keys(scores).map((key) => [key, overall(key)]),
        ),
        e5Eligible,
      },
      null,
      2,
    ) + "\n",
  );
  expect(overall("minilmHybrid")).toBeGreaterThanOrEqual(
    Math.max(0.9, overall("baseline"), overall("publishedMiniLMDense")),
  );
  expect(min.hits / min.n).toBeGreaterThanOrEqual(0.95);
  expect(min.rr / min.n).toBeGreaterThanOrEqual(
    Math.max(
      scores.baseline.identifier.rr / scores.baseline.identifier.n,
      scores.publishedMiniLMDense.identifier.rr /
        scores.publishedMiniLMDense.identifier.n,
    ),
  );
}, 120000);

import { cpus, totalmem } from "node:os";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";

const p95 = (values) =>
  [...values].sort((a, b) => a - b)[Math.ceil(0.95 * values.length) - 1];
const report = async (name, data) => {
  await mkdir("benchmarks/reports", { recursive: true });
  await writeFile(
    "benchmarks/reports/hybrid-" + name + ".json",
    JSON.stringify(data, null, 2) + "\n",
  );
};
it("measures warm end-to-end retrieval with ten thousand indexed chunks", async () => {
  const scope = await makeBot([]);
  const job = {
    tenantId: scope.tenantId,
    botId: scope.botId,
    generation: randomUUID(),
    snapshot: snapshot({}),
    model: "minilm",
  };
  const index = indexFor("minilm");
  const encoder = await hybridEncoder("minilm");
  await index.init();
  let state = 73;
  for (let start = 0; start < 10000; start += 100) {
    const points = Array.from({ length: 100 }, (_, n) => {
      const id = String(start + n);
      const values = Array.from({ length: 384 }, () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state / 2 ** 32 - 0.5;
      });
      const norm = Math.hypot(...values);
      return {
        chunk: chunk(
          job,
          id,
          "source-" + id,
          "Pickup bay L-" + id,
          "Open between nine and five.",
        ),
        vector: values.map((x) => x / norm),
      };
    });
    await hybridStore().chunks.insertMany(points.map((point) => point.chunk));
    await index.put(job, points);
  }
  const totalFailures = async (reason) =>
    (await branchFailures.get()).values
      .filter((row) => row.labels.reason === reason)
      .reduce((total, row) => total + row.value, 0);
  const errors = await totalFailures("error");
  const timeouts = await totalFailures("timeout");
  const times = [];
  for (let i = 0; i < 110; i++) {
    const token = "L-" + i * 83;
    const start = performance.now();
    const rows = await retrieveHybrid(
      job,
      "Pickup bay " + token,
      encoder.query,
    );
    if (i >= 10) times.push(performance.now() - start);
    expect(rows.length).toBeGreaterThan(0);
  }
  const data = {
    scale: 10000,
    sha: process.env.GITHUB_SHA ?? "local",
    model: job.model,
    cpu: cpus()[0].model,
    cores: cpus().length,
    hostMemoryBytes: totalmem(),
    processPeakRssKiB: process.resourceUsage().maxRSS,
    denseVectorBytes: 10000 * 384 * 4,
    warmup: 10,
    samples: times.length,
    p95: p95(times),
    concurrency: 1,
    syntheticDenseVectors: true,
    errors: (await totalFailures("error")) - errors,
    timeouts: (await totalFailures("timeout")) - timeouts,
  };
  await report("latency", data);
  expect(data.p95).toBeLessThan(500);
}, 120000);

function childWorker(overrides = {}) {
  const processHandle = spawn(process.execPath, ["dist/reindex-worker.js"], {
    env: {
      ...process.env,
      MONGODB_URL: mongo.getUri(),
      HYBRID_SEARCH_ENABLED: "true",
      QDRANT_ENABLED: "true",
      REDIS_QUEUE_ENABLED: "true",
      QDRANT_URL: env.QDRANT_URL,
      QDRANT_API_KEY: env.QDRANT_API_KEY,
      QDRANT_COLLECTION: env.QDRANT_COLLECTION,
      REDIS_QUEUE_URL: env.REDIS_QUEUE_URL,
      OPERATOR_TOKEN: operator,
      HYBRID_REINDEX_PAUSE_MS: "90",
      ...overrides,
    },
    stdio: "ignore",
  });
  return { processHandle, exit: once(processHandle, "exit") };
}
async function stopWorker(worker, signal = "SIGTERM") {
  if (!worker) return;
  worker.processHandle.kill(signal);
  const limit = setTimeout(() => worker.processHandle.kill("SIGKILL"), 19000);
  try {
    return await worker.exit;
  } finally {
    clearTimeout(limit);
  }
}
it("recovers checkpointed reindexing after a worker crash without affecting chat latency", async () => {
  await close?.();
  close = undefined;
  const legacy = await makeBot();
  const reindex = await makeBot(
    Array.from({ length: 900 }, (_, i) => ({
      input: "Sample SKU-" + i,
      output: "Use the standard holder for locker " + i,
      embedding: [unit],
    })),
  );
  const app = request(
    createApp(
      {
        encoder: miniLM(env.MODEL_PATH),
        generator: () => ({
          generate: async () => {
            await wait(100);
            return { text: "Controlled fixture reply", model: "fixture" };
          },
        }),
      },
      () => {},
    ),
  );
  const measure = async (n) => {
    const samples = [];
    for (let i = 0; i < n; i++) {
      const start = performance.now();
      await app
        .post("/bot-api/botResponse")
        .set("apikey", legacy.apikey)
        .send({ userMessage: "E402" })
        .expect(201);
      samples.push(performance.now() - start);
    }
    return p95(samples);
  };
  await measure(4);
  const idle = await measure(25);
  const job = (
    await ctl("post", "/reindex", reindex).send({ model: "minilm" }).expect(202)
  ).body.generation;
  const read = () => queueRecord(job);
  let worker = childWorker();
  try {
    await expect
      .poll(async () => (await read()).checkpoint, { timeout: 15000 })
      .toBeGreaterThan(0);
    const indexed = (await read()).checkpoint;
    expect((await read()).status).toBe("building");
    await stopWorker(worker, "SIGKILL");
    expect((await read()).checkpoint).toBeGreaterThanOrEqual(indexed);
    expect((await ctl("get", "", reindex).expect(200)).body.active).toBeNull();
    const restarted = performance.now();
    worker = childWorker();
    await expect
      .poll(async () => (await read()).attempts, { timeout: 30000 })
      .toBe(2);
    const reclaimMs = performance.now() - restarted;
    const busy = await measure(25);
    await expect
      .poll(async () => (await read()).status, { timeout: 30000 })
      .toBe("verified");
    const row = await read();
    expect(row.checkpoint).toBe(900);
    expect(row.count).toBe(900);
    expect(await hybridStore().chunks.countDocuments(identityOf(row))).toBe(
      900,
    );
    const latency = {
      idleP95: idle,
      loadedP95: busy,
      samplesPerRun: 25,
      regression: busy / idle - 1,
    };
    await report("recovery", {
      checkpointBeforeCrash: indexed,
      workerReclaimMs: reclaimMs,
      count: row.count,
      attempts: row.attempts,
      latency,
    });
    expect(latency.regression).toBeLessThanOrEqual(0.15);
    const stopped = await stopWorker(worker);
    worker = undefined;
    expect(stopped[0]).toBe(0);
  } finally {
    await stopWorker(worker);
  }
}, 90000);

it("rejects stale verification after a legacy edit or knowledge rollback", async () => {
  const bot = await makeBot();
  await Bot.updateOne(
    { _id: bot.botId },
    { $set: { ingestionVersion: 5, ingestionEpoch: 8 } },
  );
  const initial = await Bot.findById(bot.botId).lean();
  const build = (
    await ctl("post", "/reindex", bot).send({ model: "minilm" }).expect(202)
  ).body.generation;
  const { backfill } = await import("../src/modules/hybrid/backfill.js");
  await Bot.updateOne(
    { _id: bot.botId },
    { $inc: { knowledgeVersion: 1, ingestionEpoch: 1 } },
  );
  await expect(
    backfill(await queueRecord(build), async () => {}),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  await hybridStore().generations.updateOne(
    { generation: build },
    { $set: { status: "verified" } },
  );
  await Bot.updateOne(
    { _id: bot.botId },
    {
      $set: {
        knowledgeVersion: initial.knowledgeVersion ?? 0,
        ingestionVersion: 2,
      },
      $inc: { ingestionEpoch: 1 },
    },
  );
  await ctl("post", "/rollout", bot)
    .send({ action: "pilot", generation: build })
    .expect(409);
  expect((await ctl("get", "", bot).expect(200)).body.active).toBeNull();
});
it("retains accepted reindex jobs through a Redis outage and retries a failed Qdrant connection", async () => {
  const bot = await makeBot();
  const accepted = (
    await ctl("post", "/reindex", bot).send({ model: "minilm" }).expect(202)
  ).body.generation;
  let worker = childWorker({ REDIS_QUEUE_URL: "redis://:fixture@127.0.0.1:1" });
  try {
    await wait(1000);
    expect((await queueRecord(accepted)).status).toBe("pending");
    await stopWorker(worker, "SIGKILL");
    worker = childWorker({ QDRANT_URL: "http://127.0.0.1:1" });
    await expect
      .poll(async () => (await queueRecord(accepted)).error, { timeout: 15000 })
      .toBe("DEPENDENCY_UNAVAILABLE");
    expect((await queueRecord(accepted)).attempts).toBe(1);
    await stopWorker(worker);
    worker = childWorker();
    await expect
      .poll(async () => (await queueRecord(accepted)).status, {
        timeout: 20000,
      })
      .toBe("verified");
    expect((await queueRecord(accepted)).attempts).toBe(2);
    expect((await ctl("get", "", bot).expect(200)).body.active).toBeNull();
  } finally {
    await stopWorker(worker);
  }
}, 60000);
