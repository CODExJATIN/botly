import "./validate.mjs";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import os from "node:os";
import { cases, corpus } from "./datasets/fixtures.mjs";
import { original } from "./original.mjs";
import { metrics } from "./metrics.mjs";
import assert from "node:assert/strict";
const vectors = JSON.parse(readFileSync(".cache/vectors.json"));
const sources = corpus.map((s) => ({ ...s, embedding: [vectors[s.input]] }));
const scoped = sources.filter(
  (s) => s.botId === "store" && s.tenantId === "demo",
);
const queries = cases.map((c) => ({
  ...c,
  embedding: vectors[c.query],
  limit: 5,
}));
const baseline = process.argv.includes("--baseline");
const search = baseline
  ? (q) => original(scoped, q)
  : (await import("../dist/modules/rag/retrieval.js")).createRetriever(sources)
      .search;
const times = [],
  rankings = {},
  rows = [];
for (let pass = 0; pass < 4; pass++)
  for (const q of queries) {
    const start = performance.now();
    const result = await search(q);
    if (pass) times.push(performance.now() - start);
    const ids = result.map((s) => s.id);
    assert(!ids.some((id) => q.forbidden.includes(id)));
    if (pass) assert.deepEqual(ids, rankings[q.id]);
    else {
      rankings[q.id] = ids;
      const row = metrics(q.grades, ids);
      if (row) rows.push(row);
    }
  }
const scores = Object.fromEntries(
  Object.keys(rows[0]).map((k) => [
    k,
    rows.reduce((s, r) => s + r[k], 0) / rows.length,
  ]),
);
const report = {
  revision: baseline
    ? "6970f3460c6ec68d174a3df790094785c8ce29a8"
    : execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
  dataset: createHash("sha256")
    .update(JSON.stringify({ cases, corpus }))
    .digest("hex"),
  model:
    "Xenova/all-MiniLM-L6-v2@751bff37182d3f1213fa05d7196b954e230abad9 q8 mean normalized transformers.js 4.3.2",
  hardware: os.cpus()[0].model,
  node: process.version,
  protocol:
    "Precomputed embeddings, in-memory search only, 1 concurrent, 200 warm-up, 3 measured passes, k=5",
  samples: times.length,
  scored: rows.length,
  scores,
  p95: times.sort((a, b) => a - b)[Math.ceil(0.95 * times.length) - 1],
  generation: "Unmeasured in retrieval-only run",
  rankings,
};
const path = "benchmarks/reports/" + (baseline ? "reference" : "candidate");
mkdirSync("benchmarks/reports", { recursive: true });
writeFileSync(path + ".json", JSON.stringify(report));
const { rankings: ignored, ...summary } = report;
writeFileSync(
  path + ".md",
  "# " +
    (baseline ? "Original" : "Candidate") +
    " retrieval\n\n" +
    Object.entries({ ...summary, scores: JSON.stringify(scores) })
      .map(([k, v]) => "- **" + k + "** — " + v)
      .join("\n") +
    "\n",
);
console.log(summary);
