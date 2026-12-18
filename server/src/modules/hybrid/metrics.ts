import { Counter, Histogram, Registry } from "prom-client";

export const hybridMetricsRegistry = new Registry();
const registers = [hybridMetricsRegistry];
export const branchLatency = new Histogram({
  name: "botly_hybrid_branch_seconds",
  help: "Hybrid branch duration",
  labelNames: ["branch"],
  registers,
});
export const overlap = new Histogram({
  name: "botly_hybrid_candidate_overlap",
  help: "Fraction of candidates returned by both branches",
  buckets: [0, 0.25, 0.5, 0.75, 1],
  registers,
});
export const routeOutcomes = new Counter({
  name: "botly_hybrid_retrieval_total",
  help: "Count of hybrid retrieval outcomes",
  labelNames: ["outcome"],
  registers,
});

export const branchFailures = new Counter({
  name: "botly_hybrid_branch_failures_total",
  help: "Hybrid branch failures, including deadline expiry",
  labelNames: ["branch", "reason"],
  registers,
});
