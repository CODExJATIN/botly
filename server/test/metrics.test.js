import { test, expect } from "vitest";
import "../benchmarks/validate.mjs";
import { metrics, compare } from "../benchmarks/metrics.mjs";
import base from "../benchmarks/reports/baseline.json";
test("scoring excludes unanswerable cases and respects graded rank", () => {
  expect(metrics({}, ["a"])).toBeNull();
  const result = metrics({ a: 2, b: 1 }, ["wrong", "b", "x", "a", "d"]);
  expect(result).toEqual({
    recall3: 0.5,
    recall5: 1,
    precision3: 1 / 3,
    mrr: 0.5,
    ndcg5: (1 / Math.log2(3) + 3 / Math.log2(5)) / (3 + 1 / Math.log2(3)),
  });
});
test("comparison fails on quality or latency regression and identifies changed cases", () => {
  const candidate = structuredClone(base);
  expect(compare(base, candidate).failures).toEqual([]);
  candidate.scores.mrr -= 0.01;
  candidate.p95 *= 1.11;
  candidate.rankings["direct-0"] = [];
  expect(compare(base, candidate)).toMatchObject({
    failures: ["mrr", "p95"],
    changed: ["direct-0"],
  });
});
