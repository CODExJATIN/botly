import { Counter, Gauge, Registry } from "prom-client";
import { store } from "./store.js";

export function ingestionMetrics(registry: Registry) {
  const options = (name: string) => ({
    name,
    help: name.replaceAll("_", " "),
    registers: [registry],
  });
  // Values are derived from durable job history, including after an API restart.
  const jobs = new Gauge({
    ...options("botly_ingestion_jobs_total"),
    labelNames: ["status"],
  });
  const stage = new Gauge({
    ...options("botly_ingestion_stage_duration_seconds"),
    labelNames: ["stage"],
  });
  const depth = new Gauge(options("botly_ingestion_queue_depth"));
  const available = new Gauge(options("botly_ingestion_worker_available"));
  const elapsed = new Gauge(options("botly_ingestion_duration_seconds"));
  const queued = new Gauge(options("botly_ingestion_queue_wait_seconds"));
  const batch = new Gauge(options("botly_embedding_batch_duration_seconds"));
  const counters = Object.fromEntries(
    ["retries", "failures", "chunks", "duplicates", "publication"].map(
      (name) => [
        name,
        new Counter(options("botly_ingestion_" + name + "_total")),
      ],
    ),
  );
  const totals: Record<string, number> = {};
  return async () => {
    const data = store();
    const groups = await data.jobs
      .aggregate<{
        _id: string;
        n: number;
        retries: number;
        chunks: number;
        duplicates: number;
        duration: number;
        wait: number;
        batch: number;
        stages: Record<string, number>[];
      }>([
        {
          $group: {
            _id: "$status",
            n: { $sum: 1 },
            retries: { $sum: { $max: [0, { $subtract: ["$attempt", 1] }] } },
            chunks: { $sum: "$processedChunks" },
            duplicates: { $sum: "$duplicatesSkipped" },
            duration: { $sum: { $subtract: ["$updatedAt", "$createdAt"] } },
            wait: {
              $sum: {
                $subtract: [
                  { $ifNull: ["$startedAt", "$createdAt"] },
                  "$createdAt",
                ],
              },
            },
            batch: { $sum: "$batchMs" },
            stages: { $firstN: { input: "$stageMs", n: 100 } },
          },
        },
      ])
      .toArray();
    for (const status of [
      "pending",
      "queued",
      "processing",
      "verifying",
      "retrying",
      "completed",
      "failed",
      "cancelled",
    ])
      jobs.set({ status }, groups.find((x) => x._id === status)?.n ?? 0);
    const sum = (
      key:
        | "n"
        | "retries"
        | "chunks"
        | "duplicates"
        | "duration"
        | "wait"
        | "batch",
    ) => groups.reduce((value, row) => value + row[key], 0);
    const total = Math.max(1, sum("n"));
    depth.set(
      groups
        .filter((x) => ["pending", "queued", "retrying"].includes(x._id))
        .reduce((n, x) => n + x.n, 0),
    );
    available.set(
      Number(
        (await data.locks.countDocuments({
          _id: /^heartbeat\//,
          until: { $gt: new Date() },
        })) > 0,
      ),
    );
    elapsed.set(sum("duration") / total / 1000);
    queued.set(sum("wait") / total / 1000);
    batch.set(sum("batch") / total / 1000);
    const samples = groups.flatMap((x) => x.stages.filter(Boolean));
    for (const key of [
      "parse",
      "chunk",
      "embedding",
      "index",
      "verify",
      "publish",
    ]) {
      stage.set(
        { stage: key },
        samples.reduce((n, s) => n + (s[key] ?? 0), 0) /
          Math.max(1, samples.length) /
          1000,
      );
    }
    for (const [name, value] of Object.entries({
      retries: sum("retries"),
      failures: groups.find((x) => x._id === "failed")?.n ?? 0,
      chunks: sum("chunks"),
      duplicates: sum("duplicates"),
      publication: groups.find((x) => x._id === "completed")?.n ?? 0,
    })) {
      const delta = Math.max(0, value - (totals[name] ?? 0));
      counters[name].inc(delta);
      totals[name] = Math.max(totals[name] ?? 0, value);
    }
  };
}
