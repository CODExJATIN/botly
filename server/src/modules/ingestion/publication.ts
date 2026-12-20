import { AppError } from "../../shared/errors.js";
import { Bot } from "../bots/repository.js";
import { exclusive, owned } from "./admission.js";
import { buildIndex, vectorIndex } from "./indexing.js";
import { store, type Job, type Scope } from "./store.js";
import type { RetrievalProvider } from "../rag/contracts.js";

export const botKey = (scope: Scope) =>
  "publication/" + scope.tenantId + "/" + scope.botId;
const filter = (scope: Scope) => ({
  _id: scope.botId,
  ownerid: scope.tenantId,
});

export async function publish(
  job: Job,
  assertClaim: () => Promise<void>,
  websiteLoader?: Parameters<typeof buildIndex>[5],
) {
  const scope = { tenantId: job.tenantId, botId: job.botId };
  const { jobs, versions } = store();
  const identity = { ...scope, jobId: job.jobId, lease: job.lease };
  const bot = await owned(scope);
  if (bot.ingestionJob === job.jobId) {
    await versions.updateOne(
      { ...scope, version: bot.ingestionVersion },
      { $set: { publishedAt: new Date() } },
    );
    return;
  }
  if (bot.ingestionDeleted?.includes(job.sourceId))
    throw new AppError("CONFLICT");
  const base = job.base ?? bot.ingestionVersion ?? 0;
  const epoch = job.epoch ?? bot.ingestionEpoch ?? 0;
  let version = job.candidate;
  if (version === undefined) {
    const allocated = await Bot.findOneAndUpdate(
      filter(scope),
      { $inc: { ingestionSequence: 1 } },
      { returnDocument: "after" },
    ).lean();
    if (!allocated) throw new AppError("NOT_FOUND");
    version = allocated.ingestionSequence;
    await assertClaim();
    await jobs.updateOne(identity, {
      $set: { candidate: version, base, epoch },
    });
  }
  if (
    base !== (bot.ingestionVersion ?? 0) ||
    epoch !== (bot.ingestionEpoch ?? 0)
  )
    throw new AppError("CONFLICT", "Knowledge changed during import");
  await buildIndex(
    job,
    version,
    base,
    bot.ingestionDeleted ?? [],
    assertClaim,
    websiteLoader,
  );
  await exclusive(botKey(scope), async () => {
    await assertClaim();
    const latest = await owned(scope);
    if (latest.ingestionDeleted?.includes(job.sourceId))
      throw new AppError("CONFLICT");
    if (
      (latest.ingestionVersion ?? 0) !== base ||
      (latest.ingestionEpoch ?? 0) !== epoch
    )
      throw new AppError("CONFLICT");
    const result = await Bot.updateOne(
      {
        ...filter(scope),
        ingestionVersion: latest.ingestionVersion ?? { $exists: false },
        ingestionEpoch: latest.ingestionEpoch ?? { $exists: false },
      },
      {
        $set: { ingestionVersion: version, ingestionJob: job.jobId },
        $inc: { ingestionEpoch: 1 },
      },
    );
    if (!result.modifiedCount) throw new AppError("CONFLICT");
    await versions.updateOne(
      { ...scope, version },
      { $set: { publishedAt: new Date() } },
    );
  });
}

export async function rollback(scope: Scope, version: number) {
  return exclusive(botKey(scope), async () => {
    const bot = await owned(scope);
    const recent = await store()
      .versions.find({
        ...scope,
        verified: true,
        publishedAt: { $gte: new Date(Date.now() - 7 * 86400000) },
        version: { $ne: bot.ingestionVersion },
      })
      .sort({ publishedAt: -1 })
      .limit(2)
      .toArray();
    const candidate = recent.find((row) => row.version === version);
    if (
      !candidate ||
      candidate.sources.some((x) => bot.ingestionDeleted?.includes(x.sourceId))
    )
      throw new AppError("CONFLICT", "Version is unavailable for rollback");
    const { db, partition } = vectorIndex(scope, version);
    if ((await db.count(partition)) !== candidate.count)
      throw new AppError("DEPENDENCY_UNAVAILABLE");
    await Bot.updateOne(filter(scope), {
      $set: { ingestionVersion: version, ingestionJob: candidate.jobId },
      $inc: { ingestionEpoch: 1 },
    });
    return { version };
  });
}

export async function deleteSource(scope: Scope, sourceId: string) {
  return exclusive(botKey(scope), async () => {
    const bot = await owned(scope);
    const { versions, jobs } = store();
    const current = await versions.findOne({
      ...scope,
      version: bot.ingestionVersion,
    });
    const pending = await jobs.findOne({
      ...scope,
      sourceId,
      status: { $nin: ["cancelled", "completed"] },
    });
    if (!current?.sources.some((x) => x.sourceId === sourceId) && !pending)
      throw new AppError("NOT_FOUND");
    await Bot.updateOne(filter(scope), {
      $addToSet: { ingestionDeleted: sourceId },
      $inc: { ingestionEpoch: 1 },
    });
    await jobs.updateMany(
      {
        ...scope,
        sourceId,
        status: {
          $in: ["pending", "queued", "processing", "verifying", "retrying"],
        },
      },
      {
        $set: { status: "cancelled", updatedAt: new Date() },
        $unset: { lease: "", leaseUntil: "" },
      },
    );
  });
}

export function publishedRetrieval(
  scope: Scope,
  version: number,
  deleted: string[],
  legacy: RetrievalProvider,
): RetrievalProvider {
  const { db, partition } = vectorIndex(scope, version);
  return {
    async search(query) {
      if (query.tenantId !== scope.tenantId || query.botId !== scope.botId)
        throw new AppError("FORBIDDEN");
      const [hits, old] = await Promise.all([
        db.search(partition, query.embedding, query.limit, deleted),
        legacy.search(query),
      ]);
      const allowed = await store()
        .chunks.find({
          ...scope,
          version,
          chunkId: { $in: hits.map((h) => h.payload.chunkId) },
          sourceId: { $nin: deleted },
        })
        .toArray();
      const byId = new Map(allowed.map((chunk) => [chunk.chunkId, chunk]));
      return [
        ...old,
        ...hits.map(({ payload, score }) => {
          const chunk = byId.get(payload.chunkId);
          if (
            !chunk ||
            chunk.sourceId !== payload.sourceId ||
            chunk.content !== payload.content ||
            chunk.title !== payload.title
          )
            throw new AppError("DEPENDENCY_UNAVAILABLE");
          return {
            id: chunk.chunkId,
            input: chunk.title,
            output: chunk.content,
            score,
            ...(query.grounding
              ? {
                  sourceId: chunk.sourceId,
                  ...(chunk.location ? { location: chunk.location } : {}),
                }
              : {}),
          };
        }),
      ]
        .sort((a, b) => b.score - a.score)
        .slice(0, query.limit);
    },
  };
}
