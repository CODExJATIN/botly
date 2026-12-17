import { Queue, Worker } from "bullmq";
import { randomUUID } from "node:crypto";
import { env } from "../../config/env.js";
import { logger } from "../../middleware/operations.js";
import { AppError } from "../../shared/errors.js";
import { exclusive } from "./admission.js";
import { activeStates, store, type Job } from "./store.js";

const leaseDuration = 15000;
const queueName = "botly-ingestion-v1";
const due = (now: Date) => ({
  status: { $in: activeStates },
  nextRun: { $lte: now },
  $or: [{ leaseUntil: { $exists: false } }, { leaseUntil: { $lte: now } }],
});

export function ingestionQueue(
  processJob: (job: Job, assertClaim: () => Promise<void>) => Promise<void>,
) {
  const { jobs } = store();
  const connection = { url: env.REDIS_QUEUE_URL!, connectTimeout: 3000 };
  const queue = new Queue(queueName, {
    connection: {
      ...connection,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 0,
    },
  });
  queue.on("error", () =>
    logger.warn("Ingestion dispatch temporarily unavailable"),
  );
  const workerKey = "heartbeat/" + randomUUID();
  let busy = false;
  let closed = false;
  const dispatch = async () => {
    if (closed || busy) return;
    busy = true;
    try {
      await jobs.updateMany(
        {
          status: { $in: ["processing", "verifying"] },
          leaseUntil: { $lte: new Date() },
          attempt: { $gte: env.INGESTION_MAX_ATTEMPTS },
        },
        {
          $set: {
            status: "failed",
            error: "WORKER_INTERRUPTED",
            updatedAt: new Date(),
          },
          $unset: { lease: "", leaseUntil: "" },
        },
      );
      if (worker.isRunning())
        await store().locks.updateOne(
          { _id: workerKey },
          { $set: { token: workerKey, until: new Date(Date.now() + 5000) } },
          { upsert: true },
        );
      for (const job of await jobs
        .find(due(new Date()))
        .sort({ nextRun: 1 })
        .limit(32)
        .toArray()) {
        await queue.add(
          "ingest",
          { jobId: job.jobId, tenantId: job.tenantId, botId: job.botId },
          {
            jobId: job.jobId,
            removeOnComplete: true,
            removeOnFail: true,
          },
        );
        await jobs.updateOne(
          { jobId: job.jobId, status: { $in: ["pending", "retrying"] } },
          { $set: { status: "queued", updatedAt: new Date() } },
        );
      }
    } catch {
      logger.warn("Ingestion reconciliation will retry");
    } finally {
      busy = false;
    }
  };
  const worker = new Worker(
    queueName,
    async (message) => {
      const { jobId, tenantId, botId } = message.data as Pick<
        Job,
        "jobId" | "tenantId" | "botId"
      >;
      const identity = { jobId, tenantId, botId };
      const lease = randomUUID();
      let job: Job | null;
      try {
        job = await exclusive("claim/" + tenantId, async () => {
          const now = new Date();
          const inflight = {
            tenantId,
            leaseUntil: { $gt: now },
            status: { $in: ["processing", "verifying"] as const },
          };
          if (
            (await jobs.countDocuments({ ...inflight, botId })) ||
            (await jobs.countDocuments(inflight)) >=
              env.INGESTION_TENANT_CONCURRENCY
          )
            return null;
          return jobs.findOneAndUpdate(
            { ...identity, ...due(now) },
            {
              $set: {
                status: "processing",
                startedAt: now,
                lease,
                leaseUntil: new Date(+now + leaseDuration),
                updatedAt: now,
              },
              $inc: { attempt: 1 },
            },
            { returnDocument: "after" },
          );
        });
      } catch (error) {
        if (error instanceof AppError && error.code === "CONFLICT") return;
        throw error;
      }
      if (!job) return;
      const claim = {
        ...identity,
        lease,
        status: { $in: ["processing", "verifying"] as const },
      };
      const assertClaim = async () => {
        if (
          !(await jobs.findOne(
            { ...claim, leaseUntil: { $gt: new Date() } },
            { projection: { _id: 1 } },
          ))
        )
          throw new AppError("CONFLICT");
      };
      const heartbeat = setInterval(() => {
        const now = new Date();
        void jobs
          .updateOne(
            { ...claim, leaseUntil: { $gt: now } },
            { $set: { leaseUntil: new Date(+now + leaseDuration) } },
          )
          .catch(() => {});
      }, 4000);
      try {
        await processJob(job, assertClaim);
        await jobs.updateOne(claim, {
          $set: {
            status: "completed",
            stage: "publish",
            progress: 100,
            updatedAt: new Date(),
          },
          $unset: { lease: "", leaseUntil: "", error: "" },
        });
      } catch (error) {
        const permanent =
          error instanceof AppError &&
          [
            "VALIDATION_ERROR",
            "NOT_FOUND",
            "FORBIDDEN",
            "TOO_LARGE",
            "CONFLICT",
          ].includes(error.code);
        const retry = !permanent && job.attempt < env.INGESTION_MAX_ATTEMPTS;
        const delay =
          (job.attempt === 1 ? 5000 : 30000) + Math.floor(Math.random() * 1000);
        await jobs.updateOne(claim, {
          $set: {
            status: retry ? "retrying" : "failed",
            error: error instanceof AppError ? error.code : "PROCESSING_FAILED",
            nextRun: new Date(Date.now() + delay),
            updatedAt: new Date(),
          },
          $unset: { lease: "", leaseUntil: "" },
        });
      } finally {
        clearInterval(heartbeat);
      }
    },
    {
      connection,
      concurrency: env.INGESTION_WORKER_CONCURRENCY,
      lockDuration: 15000,
      stalledInterval: 5000,
      maxStalledCount: 3,
    },
  );
  worker.on("error", () =>
    logger.warn("Ingestion worker temporarily unavailable"),
  );
  const tick = setInterval(() => void dispatch(), 750);
  void dispatch();
  return async () => {
    closed = true;
    clearInterval(tick);
    const deadline = setTimeout(() => process.exit(1), 19000);
    deadline.unref();
    try {
      await worker.close();
      await queue.close();
      await store().locks.deleteOne({ _id: workerKey });
    } finally {
      clearTimeout(deadline);
    }
  };
}
