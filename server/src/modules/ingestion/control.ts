import { env } from "../../config/env.js";
import { AppError } from "../../shared/errors.js";
import { exclusive, owned } from "./admission.js";
import { botKey } from "./publication.js";
import { activeStates, store, type Job, type Scope } from "./store.js";

export function jobView(job: Job) {
  const {
    jobId,
    sourceId,
    status,
    stage,
    progress,
    totalChunks,
    processedChunks,
    duplicatesSkipped,
    attempt,
    error,
    createdAt,
    updatedAt,
  } = job;
  return {
    jobId,
    sourceId,
    name: job.input.name,
    status,
    stage,
    progress,
    totalChunks,
    processedChunks,
    duplicatesSkipped,
    attempt,
    error: error ?? null,
    createdAt,
    updatedAt,
  };
}
export async function jobById(scope: Scope, jobId: string) {
  const job = await store().jobs.findOne({ ...scope, jobId });
  if (!job) throw new AppError("NOT_FOUND");
  return job;
}
export async function controlJob(
  scope: Scope,
  jobId: string,
  action: "retry" | "cancel",
) {
  const { jobs } = store();
  return exclusive("admission/" + scope.tenantId, () =>
    exclusive(botKey(scope), async () => {
      const bot = await owned(scope);
      const job = await jobById(scope, jobId);
      if (
        bot.ingestionJob === jobId ||
        bot.ingestionDeleted?.includes(job.sourceId)
      )
        throw new AppError("CONFLICT");
      if (
        (action === "retry" && job.status !== "failed") ||
        (action === "cancel" && !activeStates.includes(job.status))
      )
        throw new AppError("CONFLICT");
      if (
        action === "retry" &&
        (await jobs.countDocuments({
          tenantId: scope.tenantId,
          status: { $in: activeStates },
        })) >= env.INGESTION_TENANT_PENDING
      )
        throw new AppError("RATE_LIMIT");
      const now = new Date();
      const reset =
        action === "retry"
          ? {
              status: "pending" as const,
              stage: "validate",
              attempt: 0,
              progress: 0,
              processedChunks: 0,
              totalChunks: 0,
              duplicatesSkipped: 0,
              nextRun: now,
            }
          : { status: "cancelled" as const };
      const updated = await jobs.findOneAndUpdate(
        { ...scope, jobId, status: job.status },
        {
          $set: { ...reset, updatedAt: now },
          $unset: {
            lease: "",
            leaseUntil: "",
            ...(action === "retry"
              ? { candidate: "", base: "", epoch: "", error: "" }
              : {}),
          },
        },
        { returnDocument: "after" },
      );
      if (!updated) throw new AppError("CONFLICT");
      return jobView(updated);
    }),
  );
}
export async function listSources(scope: Scope) {
  const bot = await owned(scope);
  const { sources, versions, jobs } = store();
  const current = await versions.findOne({
    ...scope,
    version: bot.ingestionVersion,
  });
  const refs =
    current?.sources.filter(
      (x) => !bot.ingestionDeleted?.includes(x.sourceId),
    ) ?? [];
  const ready = refs.length
    ? await sources.find({ ...scope, $or: refs }).toArray()
    : [];
  const views = new Map(
    ready.map(({ sourceId, name, format, revision, chunkCount }) => [
      sourceId,
      { sourceId, name, format, revision, chunkCount, status: "ready" },
    ]),
  );
  const pending = await jobs
    .find({ ...scope, status: { $in: [...activeStates, "failed"] } })
    .sort({ createdAt: 1 })
    .limit(200)
    .toArray();
  for (const job of pending) {
    if (bot.ingestionDeleted?.includes(job.sourceId)) continue;
    const current = views.get(job.sourceId);
    views.set(job.sourceId, {
      sourceId: job.sourceId,
      name: job.input.name,
      format: job.input.format,
      revision: current?.revision ?? 0,
      chunkCount: current?.chunkCount ?? 0,
      status: job.status,
    });
  }
  return [...views.values()];
}
export async function listVersions(scope: Scope) {
  const bot = await owned(scope);
  const versions = await store()
    .versions.find({
      ...scope,
      verified: true,
      $or: [
        { version: bot.ingestionVersion },
        { publishedAt: { $gte: new Date(Date.now() - 7 * 86400000) } },
      ],
    })
    .sort({ publishedAt: -1 })
    .limit(4)
    .toArray();
  const previous = versions
    .filter((x) => x.version !== bot.ingestionVersion)
    .slice(0, 2);
  return versions
    .filter((x) => x.version === bot.ingestionVersion || previous.includes(x))
    .map((x) => ({
      version: x.version,
      createdAt: x.createdAt,
      active: x.version === bot.ingestionVersion,
      count: x.count,
      canRollback:
        previous.includes(x) &&
        !x.sources.some((ref) => bot.ingestionDeleted?.includes(ref.sourceId)),
    }));
}
