import { Queue, Worker } from "bullmq";
import { randomUUID } from "node:crypto";
import { env } from "../../config/env.js";
import { logger } from "../../middleware/operations.js";
import { AppError } from "../../shared/errors.js";
import { hybridStore } from "./repository.js";
import { backfill, identityOf } from "./backfill.js";
import type { Generation } from "./contracts.js";

const name = "botly-reindex-v1";
const leaseMs = 15000;
const due = (now: Date) => ({
  status: { $in: ["pending", "building"] as const },
  nextRun: { $lte: now },
  $or: [{ leaseUntil: { $exists: false } }, { leaseUntil: { $lte: now } }],
});
type Reference = Pick<Generation, "tenantId" | "botId" | "generation">;
export function reindexQueue(build = backfill) {
  const { generations } = hybridStore();
  const connection = { url: env.REDIS_QUEUE_URL!, connectTimeout: 3000 };
  const queue = new Queue<Reference>(name, {
    connection: {
      ...connection,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 0,
    },
  });
  queue.on("error", () => logger.warn("Reindex dispatcher unavailable"));
  let dispatching: Promise<void> | undefined;
  async function dispatch() {
    const now = new Date();
    await generations.updateMany(
      { ...due(now), attempts: { $gte: 3 } },
      {
        $set: { status: "failed", error: "WORKER_INTERRUPTED" },
        $unset: { lease: "", leaseUntil: "" },
      },
    );
    for (const job of await generations
      .find({ ...due(now), attempts: { $lt: 3 } })
      .sort({ nextRun: 1 })
      .limit(16)
      .toArray()) {
      await queue.add("reindex", identityOf(job), {
        jobId: job.generation,
        removeOnComplete: true,
        removeOnFail: true,
      });
    }
  }
  const worker = new Worker<Reference>(
    name,
    async (message) => {
      const identity = {
        tenantId: message.data.tenantId,
        botId: message.data.botId,
        generation: message.data.generation,
      };
      const lease = randomUUID();
      const now = new Date();
      const job = await generations.findOneAndUpdate(
        { ...identity, ...due(now), attempts: { $lt: 3 } },
        {
          $set: {
            status: "building",
            lease,
            leaseUntil: new Date(+now + leaseMs),
          },
          $inc: { attempts: 1 },
        },
        { returnDocument: "after" },
      );
      if (!job) return;
      const claim = { ...identity, status: "building" as const, lease };
      const assertClaim = async () => {
        if (
          !(await generations.findOne(
            { ...claim, leaseUntil: { $gt: new Date() } },
            { projection: { _id: 1 } },
          ))
        )
          throw new AppError("CONFLICT", "Reindex lease expired");
      };
      const heartbeat = setInterval(() => {
        const t = new Date();
        void generations
          .updateOne(
            { ...claim, leaseUntil: { $gt: t } },
            { $set: { leaseUntil: new Date(+t + leaseMs) } },
          )
          .catch(() => {});
      }, 4000);
      try {
        const manifest = await build(job, assertClaim);
        await generations.updateOne(
          { ...claim, leaseUntil: { $gt: new Date() } },
          {
            $set: { ...manifest, status: "verified" },
            $unset: { lease: "", leaseUntil: "", error: "" },
          },
        );
      } catch (error) {
        const code = error instanceof AppError ? error.code : "REINDEX_FAILED";
        const retry =
          job.attempts < 3 &&
          ![
            "CONFLICT",
            "VALIDATION_ERROR",
            "FORBIDDEN",
            "NOT_FOUND",
            "TOO_LARGE",
          ].includes(code);
        const delay =
          (job.attempts === 1 ? 5000 : 30000) +
          Math.floor(Math.random() * 1000);
        await generations.updateOne(
          { ...claim, leaseUntil: { $gt: new Date() } },
          {
            $set: {
              status: retry ? "pending" : "failed",
              error: code,
              nextRun: new Date(Date.now() + delay),
            },
            $unset: { lease: "", leaseUntil: "" },
          },
        );
      } finally {
        clearInterval(heartbeat);
      }
    },
    {
      connection,
      concurrency: 1,
      lockDuration: 15000,
      stalledInterval: 5000,
      limiter: { max: 1, duration: 750 },
    },
  );
  worker.on("error", () => logger.warn("Reindex worker unavailable"));
  const tick = () => {
    dispatching ??= dispatch()
      .catch(() => logger.warn("Reindex dispatch will retry"))
      .finally(() => {
        dispatching = undefined;
      });
  };
  const interval = setInterval(tick, 750);
  tick();
  return async () => {
    clearInterval(interval);
    await dispatching;
    await worker.close();
    await queue.close();
  };
}
