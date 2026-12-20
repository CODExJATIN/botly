import {
  pdfFixture,
  docxFixture,
  fixtureFetch,
} from "../benchmarks/datasets/phase8.mjs";
import { collectWebsite } from "../src/modules/ingestion/website.js";
import { runtime } from "../src/infrastructure/runtime.js";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { GenericContainer, Wait } from "testcontainers";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import mongoose from "mongoose";
import request from "supertest";
import { env } from "../src/config/env.js";
import { createApp } from "../src/app.js";
import { Bot } from "../src/modules/bots/repository.js";
import { indexes, store } from "../src/modules/ingestion/store.js";
import { ingestionQueue } from "../src/modules/ingestion/queue.js";
import { publish } from "../src/modules/ingestion/publication.js";
import { ingestionEncoder, miniLM } from "../src/providers/minilm.js";

const origin = "http://localhost:3000";
const encoder = miniLM(env.MODEL_PATH);
const generate = vi.fn(async () => ({ text: "fixture answer", model: "mock" }));
let service;
let api,
  owner,
  visitor,
  bot,
  sibling,
  foreign,
  mongo,
  folder,
  close,
  firstJob,
  sourceId,
  version;
const containers = [];
const opts = {
  INGESTION_V2_ENABLED: true,
  INGESTION_DASHBOARD_ENABLED: true,
  INGESTION_DOCUMENTS_ENABLED: true,
};
const random = () => randomBytes(24).toString("hex");

async function start(image, port, environment, command) {
  let config = new GenericContainer(image)
    .withExposedPorts(port)
    .withWaitStrategy(Wait.forListeningPorts())
    .withEnvironment(environment);
  if (command) config = config.withCommand(command);
  const started = await config.start();
  containers.push(started);
  return started.getHost() + ":" + started.getMappedPort(port);
}
function call(method, id, path, cookie = owner, host = origin) {
  return api[method]("/frontend-api/bots/" + id + path).set({
    Cookie: cookie,
    Origin: host,
  });
}
async function register(email) {
  return (
    await api
      .post("/frontend-api/auth/register")
      .set("Origin", origin)
      .send({ email, password: "canary-password" })
      .expect(200)
  ).headers["set-cookie"][0].split(";")[0];
}
async function createBot(cookie) {
  const body = {
    botName: "Fixture",
    model: "Gemini",
    botType: "FAQ Bot",
    description: "test",
    targetAudience: "all",
    responseStyle: "short",
    websiteUrl: origin,
    capabilities: ["help"],
    manualContext: [{ input: "Existing question", output: "Existing answer" }],
  };
  const result = await api
    .post("/frontend-api/botForm")
    .set({ Cookie: cookie, Origin: origin })
    .send(body)
    .expect(201);
  return Bot.findOne({ apikey: result.body.data }).lean();
}

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "botly-ingestion-"));
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await indexes();
  Object.assign(env, opts, { INGESTION_BLOB_DIR: folder });
  const key = process.env.QDRANT_KEY || random();
  const password = process.env.QUEUE_KEY || random();
  env.QDRANT_API_KEY = key;
  env.QDRANT_COLLECTION = "ingest_" + random();
  env.QDRANT_URL =
    "http://" +
    (process.env.QDRANT_KEY
      ? "127.0.0.1:18373"
      : await start("qdrant/qdrant:v1.20.4", 6333, {
          QDRANT__SERVICE__API_KEY: key,
        }));
  env.REDIS_QUEUE_URL =
    "redis://:" +
    password +
    "@" +
    (process.env.QUEUE_KEY
      ? "127.0.0.1:18372/8"
      : await start("redis:7.4.7-bookworm", 6379, {}, [
          "redis-server",
          "--requirepass",
          password,
          "--maxmemory-policy",
          "noeviction",
          "--appendonly",
          "yes",
        ]));
  service = runtime({
    ...env,
    METRICS_ENABLED: true,
    OPERATOR_TOKEN: "fixture-operator-secret-not-production",
  });
  api = request(
    createApp(
      { encoder, generator: () => ({ generate }), runtime: service },
      () => {},
    ),
  );
  owner = await register("ingestion-owner@example.org");
  visitor = await register("ingestion-visitor@example.org");
  [bot, sibling, foreign] = await Promise.all([
    createBot(owner),
    createBot(owner),
    createBot(visitor),
  ]);
});
afterAll(async () => {
  await close?.();
  service?.close();
  await mongoose.disconnect();
  await mongo?.stop();
  await Promise.all(containers.map((c) => c.stop()));
  if (folder) await rm(folder, { recursive: true, force: true });
});
const sourcePath = "/knowledge/sources";
const jobPath = "/ingestion/jobs";
const rows = [
  { input: "What color is the lantern?", output: "The lantern is violet." },
];
const absent = randomUUID();
const operations = [
  ["post", sourcePath],
  ["get", sourcePath],
  ["get", sourcePath + "/" + absent],
  ["put", sourcePath + "/" + absent],
  ["delete", sourcePath + "/" + absent],
  ["get", jobPath],
  ["get", jobPath + "/" + absent],
  ["post", jobPath + "/" + absent + "/retry"],
  ["post", jobPath + "/" + absent + "/cancel"],
  ["get", "/knowledge/versions"],
  ["post", "/knowledge/versions/1/rollback"],
];
for (const [method, path] of operations)
  for (const [which, code] of [
    ["missing session", 401],
    ["invalid session", 401],
    ["foreign tenant", 404],
    ["foreign bot", 404],
    ["malformed bot", 404],
    ["absent bot", 404],
  ]) {
    it(`${method} ${path} denies ${which}`, async () => {
      const id =
        which === "foreign bot"
          ? foreign._id
          : which === "malformed bot"
            ? "bad"
            : which === "absent bot"
              ? new mongoose.Types.ObjectId()
              : bot._id;
      const cookie =
        which === "missing session"
          ? ""
          : which === "invalid session"
            ? "botly_session=invalid"
            : which === "foreign tenant"
              ? visitor
              : owner;
      await call(method, id, path, cookie).expect(code);
    });
  }
for (const [method, path] of operations.filter(
  ([method]) => method !== "get",
)) {
  it(`rejects unrelated mutation origin for ${method} ${path}`, async () => {
    await call(method, bot._id, path, owner, "https://foreign.example").expect(
      403,
    );
  });
}
it("rejects sibling source and job references without mutation", async () => {
  const job = await call("post", sibling._id, sourcePath)
    .send(rows)
    .expect(202);
  const identity = job.body.jobId;
  const saved = await store().jobs.findOne({ jobId: identity });
  await call("get", bot._id, jobPath + "/" + identity).expect(404);
  await call("post", bot._id, jobPath + "/" + identity + "/cancel").expect(404);
  await call("post", bot._id, jobPath + "/" + identity + "/retry").expect(404);
  await call("delete", bot._id, sourcePath + "/" + saved.sourceId).expect(404);
  expect((await store().jobs.findOne({ jobId: identity })).status).toBe(
    "pending",
  );
  await call("post", sibling._id, jobPath + "/" + identity + "/cancel").expect(
    200,
  );
});
it("persists before dispatch, replays identical submissions and rejects changed content", async () => {
  const key = random();
  const submit = () =>
    call("post", bot._id, sourcePath).set("Idempotency-Key", key);
  const accepted = await submit().send(rows).expect(202);
  firstJob = accepted.body.jobId;
  expect((await submit().send(rows).expect(202)).body.jobId).toBe(firstJob);
  await submit()
    .send([{ input: "other", output: "different" }])
    .expect(409);
  const job = await call("get", bot._id, jobPath + "/" + firstJob).expect(200);
  expect(job.body.status).toBe("pending");
  expect(job.body.input).toBeUndefined();
  sourceId = job.body.sourceId;
  expect(
    (await call("get", bot._id, sourcePath + "/" + sourceId).expect(200)).body
      .status,
  ).toBe("pending");
});
it("rejects wrong format, then publishes and serves verified evidence through the real queue", async () => {
  await call("post", bot._id, sourcePath)
    .attach("file", Buffer.from("bad"), "wrong.bin")
    .expect(400);
  close = ingestionQueue(publish);
  await expect
    .poll(
      async () => {
        const status = await call(
          "get",
          bot._id,
          jobPath + "/" + firstJob,
        ).expect(200);
        return { status: status.body.status, error: status.body.error };
      },
      { timeout: 14000, interval: 250 },
    )
    .toEqual({ status: "completed", error: null });
  const versions = (
    await call("get", bot._id, "/knowledge/versions").expect(200)
  ).body;
  version = versions[0].version;
  expect(versions[0].active).toBe(true);
  await api
    .post("/bot-api/botResponse")
    .set("apikey", bot.apikey)
    .send({ userMessage: rows[0].input })
    .expect(201);
  expect(
    generate.mock.lastCall[0].evidence.some((x) => x.output === rows[0].output),
  ).toBe(true);
});
it("reuses embeddings, publishes replacements, rolls back and fences deleted evidence", async () => {
  const job = (
    await call("put", bot._id, sourcePath + "/" + sourceId)
      .send(rows)
      .expect(202)
  ).body.jobId;
  await expect
    .poll(
      async () => (await call("get", bot._id, jobPath + "/" + job)).body.status,
      { timeout: 12000 },
    )
    .toBe("completed");
  const status = (await call("get", bot._id, jobPath + "/" + job)).body;
  expect(status.duplicatesSkipped).toBe(1);
  await call(
    "post",
    bot._id,
    "/knowledge/versions/" + version + "/rollback",
  ).expect(200);
  await call("delete", bot._id, sourcePath + "/" + sourceId).expect(204);
  await call("get", bot._id, sourcePath + "/" + sourceId).expect(404);
  await call(
    "post",
    bot._id,
    "/knowledge/versions/" + (version + 1) + "/rollback",
  ).expect(409);
  await api
    .post("/bot-api/botResponse")
    .set("apikey", bot.apikey)
    .send({ userMessage: rows[0].input })
    .expect(201);
  expect(
    generate.mock.lastCall[0].evidence.every(
      (x) => x.output !== rows[0].output,
    ),
  ).toBe(true);
});
it("reports permanent parse failure then allows one authorized retry", async () => {
  const job = (
    await call("post", bot._id, sourcePath)
      .attach("file", Buffer.from("invalid json"), "faq.json")
      .expect(202)
  ).body.jobId;
  await expect
    .poll(
      async () => (await call("get", bot._id, jobPath + "/" + job)).body.status,
      { timeout: 12000 },
    )
    .toBe("failed");
  expect((await call("get", bot._id, jobPath + "/" + job)).body.attempt).toBe(
    1,
  );
  await call("post", bot._id, jobPath + "/" + job + "/retry").expect(200);
});
it("compares real batched and single embeddings within cosine tolerance", async () => {
  const model = await ingestionEncoder(env.MODEL_PATH);
  const texts = [
    "Short question and answer",
    "A somewhat longer example with a paragraph",
  ];
  const vectors = await model.batch(texts);
  for (const [i, text] of texts.entries()) {
    const [single] = await model.batch([text]);
    expect(
      single.reduce((sum, v, j) => sum + v * vectors[i][j], 0),
    ).toBeGreaterThan(0.98);
  }
  await expect(model.batch(["text ".repeat(400)])).rejects.toThrow();
});
it("exports the twelve protected ingestion metrics without identifiers", async () => {
  await api.get("/metrics").expect(403);
  const response = await api
    .get("/metrics")
    .set("Authorization", "Bearer fixture-operator-secret-not-production")
    .expect(200);
  for (const metric of [
    "ingestion_jobs_total",
    "ingestion_duration_seconds",
    "ingestion_stage_duration_seconds",
    "ingestion_queue_depth",
    "ingestion_queue_wait_seconds",
    "ingestion_retries_total",
    "ingestion_failures_total",
    "ingestion_chunks_total",
    "ingestion_duplicates_total",
    "embedding_batch_duration_seconds",
    "ingestion_worker_available",
    "ingestion_publication_total",
  ])
    expect(response.text).toContain("botly_" + metric);
  expect(response.text).not.toContain(sourceId);
});
import { sweep } from "../src/modules/ingestion/maintenance.js";
import { writeFile, utimes, access } from "node:fs/promises";
it("sweeps orphaned uploads and old index versions while preserving the active pointer", async () => {
  const orphan = join(folder, randomUUID());
  const old = new Date(Date.now() - 10 * 86400000);
  await writeFile(orphan, "old");
  await utimes(orphan, old, old);
  const scope = { tenantId: String(bot.ownerid), botId: String(bot._id) };
  const versions = store().versions;
  await versions.updateMany(scope, {
    $set: { createdAt: old, publishedAt: old },
  });
  await sweep();
  await expect(access(orphan)).rejects.toThrow();
  expect(await versions.findOne({ ...scope, version })).toBeTruthy();
  expect(await versions.findOne({ ...scope, version: version + 1 })).toBeNull();
});
it("reports transient job errors and safely recovers expired attempts", async () => {
  await close?.();
  close = undefined;
  const job = (
    await call("post", sibling._id, sourcePath).send(rows).expect(202)
  ).body.jobId;
  const expired = (
    await call("post", foreign._id, sourcePath, visitor).send(rows).expect(202)
  ).body.jobId;
  await store().jobs.updateOne(
    { jobId: expired },
    {
      $set: {
        status: "processing",
        attempt: 3,
        lease: "dead",
        leaseUntil: new Date(0),
      },
    },
  );
  const fails = vi.fn(async (_job, check) => {
    await check();
    throw new Error("transient fixture");
  });
  close = ingestionQueue(fails);
  await expect
    .poll(async () => (await store().jobs.findOne({ jobId: job })).status, {
      timeout: 8000,
    })
    .toBe("retrying");
  expect((await store().jobs.findOne({ jobId: expired })).error).toBe(
    "WORKER_INTERRUPTED",
  );
  expect(fails).toHaveBeenCalled();
});
it("renews a live lease, serializes imports and fences cancellation", async () => {
  await close?.();
  close = undefined;
  const first = (
    await call("post", sibling._id, sourcePath).send(rows).expect(202)
  ).body.jobId;
  let second;
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const worker = vi.fn(async (job, check) => {
    if (job.jobId === first) await gate;
    await check();
  });
  close = ingestionQueue(worker);
  const read = (id) => store().jobs.findOne({ jobId: id });
  try {
    await expect
      .poll(async () => (await read(first)).status, { timeout: 6000 })
      .toBe("processing");
    second = (
      await call("post", sibling._id, sourcePath).send(rows).expect(202)
    ).body.jobId;
    const lease = (await read(first)).leaseUntil;
    await expect
      .poll(async () => +(await read(first)).leaseUntil, { timeout: 6500 })
      .toBeGreaterThan(+lease);
    expect((await read(second)).attempt).toBe(0);
    await call("post", sibling._id, jobPath + "/" + first + "/cancel").expect(
      200,
    );
  } finally {
    release();
  }
  await expect
    .poll(async () => (await read(second)).status, { timeout: 6000 })
    .toBe("completed");
  expect((await read(first)).status).toBe("cancelled");
});
import { cases, corpus } from "../benchmarks/datasets/fixtures.mjs";
import { publishedRetrieval } from "../src/modules/ingestion/publication.js";
import { createRetriever } from "../src/modules/rag/retrieval.js";
it("measures question-plus-answer retrieval against the labeled Phase 1 benchmark", async () => {
  await close?.();
  close = ingestionQueue(publish);
  const labeled = await createBot(owner);
  const scope = {
    tenantId: String(labeled.ownerid),
    botId: String(labeled._id),
  };
  const data = corpus.filter((row) => row.tenantId === "demo");
  const lookup = new Map(data.map((row) => [row.input, row.id]));
  const upload = data.map(({ input, output }) => ({ input, output }));
  const job = (
    await call("post", labeled._id, sourcePath).send(upload).expect(202)
  ).body.jobId;
  await expect
    .poll(async () => (await store().jobs.findOne({ jobId: job })).status, {
      timeout: 15000,
    })
    .toBe("completed");
  const current = await Bot.findById(labeled._id).lean();
  const candidate = publishedRetrieval(scope, current.ingestionVersion, [], {
    search: async () => [],
  });
  const reference = createRetriever(
    await Promise.all(
      data.map(async (row) => ({
        ...row,
        ...scope,
        embedding: await encoder.embed(row.input),
      })),
    ),
  );
  let baselineHits = 0,
    candidateHits = 0,
    count = 0;
  for (const test of cases.filter((test) => test.answerable)) {
    const query = {
      ...scope,
      embedding: await encoder.embed(test.query),
      limit: 5,
    };
    const [legacy, active] = await Promise.all([
      reference.search(query),
      candidate.search(query),
    ]);
    baselineHits += Number(legacy.some((hit) => test.grades[hit.id] > 0));
    candidateHits += Number(
      active.some((hit) => test.grades[lookup.get(hit.input)] > 0),
    );
    expect(active.every((hit) => lookup.has(hit.input))).toBe(true);
    count++;
  }
  const report = {
    caseCount: count,
    baselineRecall5: baselineHits / count,
    ingestionRecall5: candidateHits / count,
  };
  await mkdir("benchmarks/reports", { recursive: true });
  await writeFile(
    "benchmarks/reports/ingestion-retrieval.json",
    JSON.stringify(report, null, 2) + "\n",
  );
  expect(candidateHits / count).toBeGreaterThanOrEqual(0.9);
}, 60000);

import { setTimeout as pause } from "node:timers/promises";
import { spawn } from "node:child_process";
import { once } from "node:events";
it("benchmarks chat during a concurrent CPU ingestion workload", async () => {
  await close?.();
  close = undefined;
  const worker = spawn(process.execPath, ["dist/ingestion-worker.js"], {
    env: {
      ...process.env,
      MONGODB_URL: mongo.getUri(),
      INGESTION_V2_ENABLED: "true",
      INGESTION_WORKER_ENABLED: "true",
      REDIS_QUEUE_ENABLED: "true",
      QDRANT_ENABLED: "true",
      REDIS_QUEUE_URL: env.REDIS_QUEUE_URL,
      QDRANT_URL: env.QDRANT_URL,
      QDRANT_API_KEY: env.QDRANT_API_KEY,
      QDRANT_COLLECTION: env.QDRANT_COLLECTION,
      INGESTION_BLOB_DIR: folder,
    },
    stdio: ["ignore", "ignore", "ignore"],
  });
  const exited = once(worker, "exit");
  try {
    const chatApp = request(
      createApp(
        {
          encoder,
          generator: () => ({
            generate: async () => {
              await pause(100);
              return { text: "Controlled reply", model: "fixture" };
            },
          }),
        },
        () => {},
      ),
    );
    const chat = async () => {
      const start = performance.now();
      await chatApp
        .post("/bot-api/botResponse")
        .set("apikey", bot.apikey)
        .send({ userMessage: "Existing question" })
        .expect(201);
      return performance.now() - start;
    };
    const n = 20;
    for (let i = 0; i < 3; i++) await chat();
    const measure = async () => {
      const samples = [];
      for (let i = 0; i < n; i++) samples.push(await chat());
      return samples.sort((a, b) => a - b)[Math.ceil(0.95 * n) - 1];
    };
    const idle = await measure();
    const entries = Array.from({ length: 1500 }, (_, i) => ({
      input: "Which bay is assigned to pickup " + i + "?",
      output:
        "Collect package " +
        i +
        " from loading station " +
        (i + 100) +
        " near the reception entrance.",
    }));
    const upload = await call("post", sibling._id, sourcePath)
      .attach("file", Buffer.from(JSON.stringify(entries)), "chat-load.json")
      .expect(202);
    const read = () => store().jobs.findOne({ jobId: upload.body.jobId });
    await expect
      .poll(async () => (await read()).processedChunks, { timeout: 12000 })
      .toBeGreaterThan(0);
    const loaded = await measure();
    expect(["processing", "verifying"]).toContain((await read()).status);
    await expect
      .poll(async () => (await read()).status, { timeout: 30000 })
      .toBe("completed");
    const report = {
      samplesPerScenario: n,
      concurrency: 1,
      generationMs: 100,
      idleP95: idle,
      loadedP95: loaded,
      regression: loaded / idle - 1,
    };
    await writeFile(
      "benchmarks/reports/ingestion-chat.json",
      JSON.stringify(report, null, 2) + "\n",
    );
    expect(report.regression).toBeLessThanOrEqual(0.15);
  } finally {
    const stopStarted = performance.now();
    worker.kill("SIGTERM");
    const timer = setTimeout(() => worker.kill("SIGKILL"), 19000);
    try {
      const [code] = await exited;
      expect(code).toBe(0);
      expect(performance.now() - stopStarted).toBeLessThan(20000);
    } finally {
      clearTimeout(timer);
    }
  }
}, 60000);

it("publishes PDF, DOCX, website and sitemap fixtures and preserves provenance on their current chunks", async () => {
  const local = await createBot(owner);
  const scope = { tenantId: String(local.ownerid), botId: String(local._id) };
  const worker = ingestionQueue((job, check) =>
    publish(job, check, (url, sitemap) =>
      collectWebsite(url, sitemap, fixtureFetch),
    ),
  );
  try {
    for (const [filename, bytes, expected] of [
      ["pump.pdf", pdfFixture(), { page: 2 }],
      ["pump.docx", docxFixture(), undefined],
      [
        "website",
        { url: "https://manual.demo.org/startup" },
        { publicUrl: "https://manual.demo.org/startup" },
      ],
      [
        "sitemap",
        { url: "https://manual.demo.org/sitemap.xml", sitemap: true },
        { publicUrl: "https://manual.demo.org/startup" },
      ],
    ]) {
      const submitted = Buffer.isBuffer(bytes)
        ? await call("post", local._id, "/knowledge/sources")
            .attach("file", bytes, filename)
            .expect(202)
        : await call("post", local._id, "/knowledge/website")
            .send(bytes)
            .expect(202);
      const { jobId } = submitted.body;
      await expect
        .poll(
          async () => (await store().jobs.findOne({ ...scope, jobId }))?.status,
          { timeout: 15000 },
        )
        .toBe("completed");
      const job = await store().jobs.findOne({ ...scope, jobId });
      const current = await Bot.findById(local._id).lean();
      const rows = await store()
        .chunks.find({
          ...scope,
          version: current.ingestionVersion,
          sourceId: job.sourceId,
        })
        .toArray();
      expect(rows.length).toBeGreaterThan(0);
      if (expected)
        expect(rows.map((row) => row.location)).toContainEqual(expected);
      else
        expect(
          rows.some((row) => row.headings.includes("Pressure checks")),
        ).toBe(true);
    }
    await call("post", local._id, "/knowledge/website", visitor)
      .send({ url: "https://manual.demo.org/startup" })
      .expect(404);
  } finally {
    await worker();
  }
}, 45000);
