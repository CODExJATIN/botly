import { telemetryRegistry } from "../modules/telemetry/store.js";
import { deliveryCache } from "../modules/delivery/cache.js";
import { deliveryRegistry } from "../modules/delivery/metrics.js";
import { memoryRegistry } from "../modules/memory/metrics.js";
import { summaryQueue } from "../modules/memory/summaries.js";
import { groundingRegistry } from "../modules/grounding/metrics.js";
import { hybridMetricsRegistry } from "../modules/hybrid/metrics.js";
import { ingestionMetrics } from "../modules/ingestion/metrics.js";
import { Counter, Histogram, Registry, Gauge } from "prom-client";
import { timingSafeEqual } from "node:crypto";
import type { Express } from "express";
import { cache, redisReady } from "./cache.js";
import { redisConnection, bounded } from "./connections.js";
import { qdrant } from "./vectors.js";
import type { Settings } from "./settings.js";
import { isReady } from "../config/database.js";
import { logger } from "../middleware/operations.js";

export function runtime(
  config: Settings & {
    NODE_ENV: string;
    INGESTION_V2_ENABLED?: boolean;
    HYBRID_SEARCH_ENABLED?: boolean;
    GROUNDING_ENABLED?: boolean;
    CONVERSATION_MEMORY_ENABLED?: boolean;
    DELIVERY_CACHE_ENABLED?: boolean;
    DELIVERY_STREAM_ENABLED?: boolean;
    DELIVERY_FALLBACK_ENABLED?: boolean;
    RAG_ANALYTICS_ENABLED?: boolean;
  },
) {
  const registry = new Registry();
  const collectIngestion = config.INGESTION_V2_ENABLED
    ? ingestionMetrics(registry)
    : undefined;
  const options = (name: string) => ({
    name: "botly_" + name,
    help: name,
    registers: [registry],
  });
  const counter = (name: string) => new Counter(options(name + "_total"));
  const events = {
    hits: counter("cache_hits"),
    misses: counter("cache_misses"),
    errors: counter("cache_errors"),
  };
  const available = new Gauge({
    ...options("dependency_available"),
    labelNames: ["service"],
  });
  const reconnects = new Counter({
    ...options("dependency_reconnects_total"),
    labelNames: ["service"],
  });
  const metrics = {
    search: new Histogram(options("vector_search_duration_seconds")),
    upsert: counter("vector_upsert"),
    errors: counter("vector_search_errors"),
    fallback: counter("retrieval_fallback"),
    differences: counter("shadow_differences"),
  };
  const checks: Record<string, () => Promise<boolean>> = {
    mongo: async () => isReady(),
  };
  function redis(url: string, service: "cache" | "queue") {
    const client = redisConnection(url, service, () =>
      reconnects.inc({ service }),
    );
    client.on("close", () => logger.warn({ service }, "Disconnected"));
    client.on("ready", () => logger.info({ service }, "Connected"));
    void client.connect().catch(() => {});
    checks[service] = () => redisReady(client, service === "queue");
    return client;
  }
  const store = config.QDRANT_ENABLED ? qdrant(config) : undefined;
  let initialized = false;
  let initializing: Promise<void> | undefined;
  if (store) {
    checks.qdrant = async () => {
      if (!initialized) {
        initializing ??= store.init().finally(() => {
          initializing = undefined;
        });
        await initializing;
        initialized = true;
      }
      return store.health();
    };
    void checks.qdrant().catch(() => {});
  }
  const connection = config.REDIS_CACHE_ENABLED
    ? redis(config.REDIS_CACHE_URL!, "cache")
    : undefined;
  const cached =
    connection && config.BOT_CONFIG_CACHE_ENABLED
      ? cache(connection, config.NODE_ENV, (e) => events[e].inc())
      : undefined;
  const queue = config.REDIS_QUEUE_ENABLED
    ? redis(config.REDIS_QUEUE_URL!, "queue")
    : undefined;
  const summaries =
    config.CONVERSATION_MEMORY_ENABLED && config.REDIS_QUEUE_ENABLED
      ? summaryQueue()
      : undefined;
  async function probe(service: string) {
    const start = performance.now();
    const ok = await bounded(checks[service], 2000).catch(() => false);
    available.set({ service }, Number(ok));
    return { ok, latencyMs: Math.round(performance.now() - start) };
  }
  async function dependencies() {
    const results = await Promise.all(
      Object.keys(checks).map(async (k) => [k, await probe(k)] as const),
    );
    return {
      degraded: results.some(([, v]) => !v.ok),
      services: Object.fromEntries(results),
    };
  }
  return {
    store,
    config,
    metrics,
    cache: cached,
    memoryCache: connection,
    deliveryCache:
      connection && config.DELIVERY_CACHE_ENABLED
        ? deliveryCache(connection)
        : undefined,
    summaries,
    async ready() {
      return (
        isReady() &&
        (config.VECTOR_PROVIDER !== "qdrant" || (await probe("qdrant")).ok)
      );
    },
    routes(app: Express) {
      app.get(["/health/dependencies", "/metrics"], async (req, res) => {
        const expected = Buffer.from("Bearer " + config.OPERATOR_TOKEN);
        const actual = Buffer.from(req.get("authorization") ?? "");
        if (
          !config.OPERATOR_TOKEN ||
          expected.length !== actual.length ||
          !timingSafeEqual(expected, actual)
        )
          return res.sendStatus(403);
        if (req.path === "/health/dependencies")
          return res.json(await dependencies());
        if (!config.METRICS_ENABLED) return res.sendStatus(404);
        await dependencies();
        if (isReady()) await collectIngestion?.();
        return res
          .type(registry.contentType)
          .send(
            (await registry.metrics()) +
              (config.GROUNDING_ENABLED
                ? await groundingRegistry.metrics()
                : "") +
              (config.HYBRID_SEARCH_ENABLED
                ? await hybridMetricsRegistry.metrics()
                : "") +
              (config.CONVERSATION_MEMORY_ENABLED
                ? await memoryRegistry.metrics()
                : "") +
              (config.DELIVERY_CACHE_ENABLED ||
              config.DELIVERY_STREAM_ENABLED ||
              config.DELIVERY_FALLBACK_ENABLED
                ? await deliveryRegistry.metrics()
                : "") +
              (config.RAG_ANALYTICS_ENABLED
                ? await telemetryRegistry.metrics()
                : ""),
          );
      });
    },
    async close() {
      connection?.disconnect();
      queue?.disconnect();
      await summaries?.close();
    },
  };
}
export type Runtime = ReturnType<typeof runtime>;
