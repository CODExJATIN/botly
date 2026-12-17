import { randomUUID } from "node:crypto";
import { env } from "../../config/env.js";
import { AppError } from "../../shared/errors.js";
import { Bot } from "../bots/repository.js";
import { hash } from "../../infrastructure/vectors.js";
import {
  activeStates,
  store,
  type Scope,
  type Input,
  type Job,
} from "./store.js";

export async function owned(scope: Scope) {
  if (!/^[a-f0-9]{24}$/i.test(scope.botId)) throw new AppError("NOT_FOUND");
  const bot = await Bot.findOne({
    _id: scope.botId,
    ownerid: scope.tenantId,
  }).lean();
  if (!bot) throw new AppError("NOT_FOUND");
  return bot;
}
export async function exclusive<T>(key: string, action: () => Promise<T>) {
  const { locks } = store();
  const token = randomUUID();
  const now = new Date();
  try {
    await locks.updateOne(
      { _id: key, until: { $lte: now } },
      { $set: { token, until: new Date(+now + 30000) } },
      { upsert: true },
    );
  } catch (error) {
    if ((error as { code?: number }).code === 11000)
      throw new AppError("CONFLICT", "Concurrent change in progress");
    throw error;
  }
  try {
    return await action();
  } finally {
    await locks.deleteOne({ _id: key, token });
  }
}
export async function admit(
  scope: Scope,
  input: Input,
  key: string | undefined,
  target?: string,
) {
  const { jobs, versions } = store();
  return exclusive("admission/" + scope.tenantId, async () => {
    const bot = await owned(scope);
    const now = new Date();
    const operation = target ? "replace" : "create";
    const reservation = key ? hash(key) : undefined;
    const fingerprint = hash(
      JSON.stringify([operation, target, input.format, input.checksum]),
    );
    if (reservation) {
      const existing = await jobs.findOne({ ...scope, reservation });
      if (existing && existing.reservedUntil > now) {
        if (existing.fingerprint !== fingerprint)
          throw new AppError(
            "CONFLICT",
            "Idempotency key conflicts with prior input",
          );
        return { jobId: existing.jobId, replayed: true };
      }
      if (existing)
        await jobs.updateOne(
          { ...scope, jobId: existing.jobId },
          { $unset: { reservation: "" } },
        );
    }
    const refs =
      (
        await versions.findOne({ ...scope, version: bot.ingestionVersion })
      )?.sources.filter((x) => !bot.ingestionDeleted?.includes(x.sourceId)) ??
      [];
    if (target && !refs.some((x) => x.sourceId === target))
      throw new AppError("NOT_FOUND");
    const active = await jobs
      .find({ tenantId: scope.tenantId, status: { $in: activeStates } })
      .project({ botId: 1, operation: 1 })
      .toArray();
    if (
      active.length >= env.INGESTION_TENANT_PENDING ||
      (!target &&
        refs.length +
          active.filter(
            (x) => x.botId === scope.botId && x.operation === "create",
          ).length >=
          env.INGESTION_MAX_SOURCES)
    )
      throw new AppError("RATE_LIMIT");
    const job: Job = {
      ...scope,
      jobId: randomUUID(),
      sourceId: target ?? randomUUID(),
      input,
      fingerprint,
      ...(reservation ? { reservation } : {}),
      reservedUntil: new Date(+now + 86400000),
      status: "pending",
      stage: "validate",
      progress: 0,
      attempt: 0,
      totalChunks: 0,
      processedChunks: 0,
      duplicatesSkipped: 0,
      nextRun: now,
      createdAt: now,
      updatedAt: now,
      operation,
    };
    await jobs.insertOne(job);
    return { jobId: job.jobId, replayed: false };
  });
}
