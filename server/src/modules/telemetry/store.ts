import mongoose from "mongoose";
import { Counter, Registry } from "prom-client";
import { env } from "../../config/env.js";
import type { Scope } from "../rag/contracts.js";
import { vendors } from "../delivery/settings.js";
import { latencyBins, periods } from "./settings.js";
import { metricsOutcomes, type CompletedReply } from "./contracts.js";

const hour = 3600_000;
const day = 24 * hour;
type Period = (typeof periods)[number];
type Bucket = Scope & {
  _id: string;
  hour: Date;
  expires: Date;
  counts: Record<string, number>;
};
const buckets = () => mongoose.connection.db!.collection<Bucket>("rag_hourly");
const ceilBin = (ms: number) =>
  latencyBins.find((bound) => ms <= bound) ?? "overflow";
const statKeys = [...latencyBins, "overflow"];
export const telemetryRegistry = new Registry();
const writes = new Counter({
  name: "botly_rag_rollup_writes_total",
  help: "Committed chat telemetry writes by bounded result",
  labelNames: ["result"] as const,
  registers: [telemetryRegistry],
});
export async function telemetryIndexes() {
  await Promise.all([
    buckets().createIndex({ expires: 1 }, { expireAfterSeconds: 0 }),
    buckets().createIndex({ tenantId: 1, botId: 1, hour: -1 }),
  ]);
}

async function add(scope: Scope, reply: CompletedReply) {
  const now = Date.now();
  const start = Math.floor(now / hour) * hour;
  const increments: Record<string, number> = {};
  const count = (key: string, value = 1) => {
    increments["counts." + key] = (increments["counts." + key] ?? 0) + value;
  };
  count("total");
  count("transport_" + reply.transport);
  count("outcome_" + (reply.meta?.outcome ?? "legacy"));
  if (reply.meta?.citations.length) count("cited");
  if (reply.model === "verified-cache") count("cacheHit");
  if (reply.meta?.outcome === "answer" && reply.model === "grounding-policy")
    count("extractive");
  count("latency_" + ceilBin(reply.elapsedMs));
  if (reply.retrieverMs !== undefined)
    count("retrieval_" + ceilBin(reply.retrieverMs));
  for (const event of reply.event) {
    if (event.type === "fallback") count("fallback");
    else if (event.type === "attempt") count(event.vendor + "_attempts");
    else if (
      Number.isFinite(event.input) &&
      event.input >= 0 &&
      Number.isFinite(event.output) &&
      event.output >= 0
    ) {
      count(event.vendor + "_input", event.input);
      count(event.vendor + "_output", event.output);
      const rate = env.RAG_PROVIDER_RATES_JSON[event.vendor];
      if (rate) {
        count(event.vendor + "_pricedUsage");
        count(
          event.vendor + "_microUsd",
          rate.input * event.input + rate.output * event.output,
        );
      } else count(event.vendor + "_unpriced", event.input + event.output);
      count(event.vendor + "_usage");
    }
  }
  const _id = [scope.tenantId, scope.botId, start].join("/");
  await buckets().updateOne(
    { _id, ...scope },
    {
      $setOnInsert: {
        hour: new Date(start),
        expires: new Date(start + env.RAG_ANALYTICS_RETENTION_DAYS * day),
      },
      $inc: increments,
    },
    { upsert: true },
  );
}

let pending = 0;
export function observeReply(scope: Scope, reply: CompletedReply) {
  if (!env.RAG_ANALYTICS_ENABLED) return;
  if (pending >= 32) {
    writes.inc({ result: "dropped" });
    return;
  }
  pending++;
  void add(scope, reply)
    .then(
      () => writes.inc({ result: "stored" }),
      () => writes.inc({ result: "error" }),
    )
    .finally(() => pending--);
}

export async function rollup(scope: Scope, period: Period, now = Date.now()) {
  const requested = { "24h": 1, "7d": 7, "30d": 30 }[period];
  const days = Math.min(requested, env.RAG_ANALYTICS_RETENTION_DAYS);
  const end = (Math.floor(now / hour) + 1) * hour;
  const start = end - days * day;
  const values: Record<string, number> = Object.create(null);
  for await (const row of buckets()
    .find({
      ...scope,
      hour: { $gte: new Date(start), $lt: new Date(end) },
      expires: { $gt: new Date(now) },
    })
    .limit(days * 24)) {
    for (const [key, value] of Object.entries(row.counts))
      values[key] = (values[key] ?? 0) + value;
  }
  const read = (key: string) => values[key] ?? 0;
  const percentile = (prefix: string) => {
    const counts = statKeys.map((key) => read(prefix + key));
    const samples = counts.reduce((a, b) => a + b, 0);
    let seen = 0;
    const bin = counts.findIndex((value) => (seen += value) >= samples * 0.95);
    return {
      samples,
      p95UpperMs: samples ? (latencyBins[bin] ?? null) : null,
      overflow: samples > 0 && bin === latencyBins.length,
    };
  };
  return {
    period,
    days,
    from: new Date(start).toISOString(),
    through: new Date(now).toISOString(),
    total: read("total"),
    cited: read("cited"),
    cacheHits: read("cacheHit"),
    fallbacks: read("fallback"),
    extractive: read("extractive"),
    streaming: read("transport_stream"),
    outcomes: Object.fromEntries(
      metricsOutcomes.map((value) => [value, read("outcome_" + value)]),
    ),
    latency: percentile("latency_"),
    retrieval: percentile("retrieval_"),
    providers: vendors.map((vendor) => ({
      vendor,
      attempts: read(vendor + "_attempts"),
      inputTokens: read(vendor + "_input"),
      outputTokens: read(vendor + "_output"),
      unpricedTokens: read(vendor + "_unpriced"),
      estimatedUsd: read(vendor + "_pricedUsage")
        ? Number((read(vendor + "_microUsd") / 1e6).toFixed(6))
        : null,
    })),
  };
}
