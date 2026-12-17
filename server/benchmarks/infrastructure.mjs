import { cpus, totalmem } from "node:os";
import { qdrant, scoped, hash } from "../dist/infrastructure/vectors.js";
import { redisConnection } from "../dist/infrastructure/connections.js";
import { createRetriever } from "../dist/modules/rag/index.js";
const env = process.env;
const scale = env.SCALE === "100000" ? 100000 : 10000;
let seed = 402;
function vector() {
  const data = Array.from(
    { length: 384 },
    () =>
      (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32 - 0.5,
  );
  const norm = Math.hypot(...data);
  return data.map((x) => x / norm);
}
const redis = redisConnection(env.REDIS_CACHE_URL, "cache", () => {});
const db = qdrant({ ...env, QDRANT_COLLECTION: "benchmark_" + scale });
const stats = {
  sha: env.SHA,
  scale,
  seed,
  dimensions: 384,
  scopes: 10,
  tenants: 5,
  warmupPerScope: 5,
  queries: 100,
  concurrency: 1,
  runs: 1,
  cpu: cpus()[0].model,
  cores: cpus().length,
  memory: totalmem(),
  images: env.IMAGES,
  limits: env.LIMITS,
  ef: 256,
  valueBytes: 256,
  ttl: 300,
  errors: 0,
  timeouts: 0,
  foreign: 0,
};
const durations = { search: [], get: [], set: [] };
let matches = 0;
async function time(name, record, fn) {
  const start = performance.now();
  const result = await fn();
  if (record) durations[name].push(performance.now() - start);
  return result;
}
try {
  await redis.connect();
  await db.init();
  for (let i = 0; i < 10; i++) {
    const s = {
      tenantId: "t" + Math.floor(i / 2),
      botId: "b" + i,
      knowledgeVersion: 1,
      embeddingVersion: "minilm-v1",
    };
    const store = scoped(db, s);
    const rows = Array.from({ length: scale / 10 }, (_, j) => ({
      ...s,
      id: i + "-" + j,
      input: "q",
      output: "a",
      embedding: vector(),
    }));
    const exact = createRetriever(rows);
    for (let j = 0; j < rows.length; j += 64)
      await store.upsert(
        s,
        rows
          .slice(j, j + 64)
          .map((x) => ({
            payload: {
              ...s,
              chunkId: "0",
              sourceId: x.id,
              sourceType: "faq",
              title: x.input,
              content: x.output,
              contentHash: hash(x.output),
              createdAt: new Date().toISOString(),
            },
            vector: x.embedding,
          })),
      );
    if ((await store.count(s)) !== rows.length) throw Error("count");
    const queries = Array.from({ length: 15 }, () => vector());
    const expected = await Promise.all(
      queries.map((embedding) => exact.search({ ...s, embedding, limit: 5 })),
    );
    globalThis.samples ??= [];
    globalThis.samples.push({ s, queries, expected });
  }
  for (const { s, queries, expected } of globalThis.samples) {
    const store = scoped(db, s);
    for (const [j, v] of queries.entries()) {
      const measure = j >= 5;
      const hits = await time("search", measure, () => store.search(s, v, 5));
      for (const { payload: p } of hits) {
        if (
          p.tenantId !== s.tenantId ||
          p.botId !== s.botId ||
          !p.sourceId.startsWith(s.botId.slice(1) + "-")
        )
          stats.foreign++;
        if (measure && expected[j].some((x) => x.id === p.sourceId)) matches++;
      }
      const value = "v".repeat(256);
      await time("set", measure, () => redis.set("bench", value, "EX", 300));
      if ((await time("get", measure, () => redis.get("bench"))) !== value)
        throw Error("cache");
    }
  }
} catch (e) {
  stats.errors++;
  if (/timeout|UNAVAILABLE/i.test(e.message)) stats.timeouts++;
} finally {
  redis.disconnect();
}
stats.recall = matches / 500;
for (const [key, t] of Object.entries(durations))
  stats[key] = {
    samples: t.length,
    p95: t.sort((a, b) => a - b)[Math.ceil(0.95 * t.length) - 1],
  };
console.log(JSON.stringify(stats, null, 2));
if (
  stats.errors ||
  stats.foreign ||
  stats.recall < 0.98 ||
  stats.search.p95 > (scale === 10000 ? 75 : 150) ||
  stats.set.p95 > 15 ||
  stats.get.p95 > 10
)
  process.exitCode = 1;
