import { Queue, Worker } from "bullmq";
import { env } from "../../config/env.js";
import { Bot } from "../bots/repository.js";
import { active, Conversations, credentialVersion } from "./store.js";
import { budget, userReferences } from "./context.js";
import { memoryEvents, memoryLatency } from "./metrics.js";

type Job = { id: string; revision: number };
const name = "botly-conversation-summary-v1";
export async function summarize({ id, revision }: Job) {
  const cutoff = revision - 6;
  if (revision < 8) return false;
  const session = await Conversations.findOne({
    _id: id,
    revision,
    ...active(new Date()),
  })
    .select({
      turns: { $slice: [Math.max(0, cutoff - 16), Math.min(cutoff, 16)] },
    })
    .lean();
  if (!session) return false;
  const bot = await Bot.findOne({
    _id: session.botId,
    ownerid: session.tenantId,
  })
    .select("apikey memoryMode groundingMode")
    .lean();
  if (
    !bot ||
    credentialVersion(bot.apikey) !== session.credentialVersion ||
    bot.memoryMode !== "pilot" ||
    bot.groundingMode !== "pilot"
  )
    return false;
  const previous = session.summary?.references ?? [];
  const confirmed = userReferences(session.turns);
  const merged = new Map(
    [...previous, ...confirmed].map((row) => [row.revision, row]),
  );
  const references = budget(
    [...merged.values()].sort((a, b) => a.revision - b.revision),
    300,
    6,
  );
  const result = await Conversations.updateOne(
    {
      _id: id,
      revision,
      ...active(new Date()),
      $or: [
        { summary: { $exists: false } },
        { "summary.coveredRevision": { $lt: cutoff } },
      ],
    },
    { $set: { summary: { coveredRevision: cutoff, references } } },
  );
  return Boolean(result.modifiedCount);
}

export function summaryQueue() {
  const connection = { url: env.REDIS_QUEUE_URL!, connectTimeout: 3000 };
  const queue = new Queue<Job>(name, {
    connection: {
      ...connection,
      maxRetriesPerRequest: 0,
      enableOfflineQueue: false,
    },
  });
  const worker = new Worker<Job>(
    name,
    async (job) => {
      memoryLatency.observe(
        { operation: "summary_lag" },
        Math.max(0, Date.now() - job.timestamp) / 1000,
      );
      const published = await summarize(job.data);
      memoryEvents.inc({
        operation: "summary",
        result: published ? "published" : "stale",
      });
    },
    { connection, concurrency: 1, limiter: { max: 10, duration: 1000 } },
  );
  queue.on("error", () =>
    memoryEvents.inc({ operation: "summary", result: "queue_error" }),
  );
  worker.on("error", () =>
    memoryEvents.inc({ operation: "summary", result: "worker_error" }),
  );
  worker.on("failed", () =>
    memoryEvents.inc({ operation: "summary", result: "failed" }),
  );
  let submitting = 0;
  return {
    async schedule(job: Job) {
      if (job.revision < 8 || submitting >= 16) return;
      submitting++;
      try {
        if ((await queue.count()) >= 256) {
          memoryEvents.inc({ operation: "summary", result: "queue_full" });
          return;
        }
        await queue.add("summarize", job, {
          jobId: job.id + "-" + job.revision,
          attempts: 2,
          backoff: { type: "fixed", delay: 750 },
          removeOnComplete: true,
          removeOnFail: true,
        });
      } catch {
        memoryEvents.inc({ operation: "summary", result: "submit_error" });
      } finally {
        submitting--;
      }
    },
    async close() {
      await Promise.allSettled([worker.close(), queue.close()]);
    },
  };
}
