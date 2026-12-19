import { Counter, Histogram, Registry, Gauge } from "prom-client";

export const deliveryRegistry = new Registry();
const registers = [deliveryRegistry];
export const deliveryEvents = new Counter({
  name: "botly_delivery_events_total",
  help: "Delivery events by bounded operation and result",
  labelNames: ["operation", "result"] as const,
  registers,
});
export const deliveryLatency = new Histogram({
  name: "botly_delivery_seconds",
  help: "Time to first progress and verified answer",
  labelNames: ["stage"] as const,
  buckets: [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2, 4, 8, 15, 30],
  registers,
});
export const providerUsage = new Counter({
  name: "botly_delivery_provider_tokens_total",
  help: "Reported tokens for configured provider cost estimates",
  labelNames: ["vendor", "direction"] as const,
  registers,
});
export const providerCircuit = new Gauge({
  name: "botly_delivery_provider_circuit_open",
  help: "Whether the configured provider circuit is open",
  labelNames: ["vendor", "role"] as const,
  registers,
});
