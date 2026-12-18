import { Counter, Histogram, Registry } from "prom-client";

export const memoryRegistry = new Registry();
export const memoryEvents = new Counter({
  name: "botly_conversation_events_total",
  help: "Conversation memory events by operation and result",
  labelNames: ["operation", "result"] as const,
  registers: [memoryRegistry],
});
export const memoryLatency = new Histogram({
  name: "botly_conversation_operation_seconds",
  help: "Conversation operation latency including summary queue wait",
  labelNames: ["operation"] as const,
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.2, 0.5, 1, 5, 30, 120],
  registers: [memoryRegistry],
});
export const rewriteTokens = new Counter({
  name: "botly_conversation_rewrite_tokens_total",
  help: "Reported provider tokens for estimating rewrite cost",
  labelNames: ["direction"] as const,
  registers: [memoryRegistry],
});
