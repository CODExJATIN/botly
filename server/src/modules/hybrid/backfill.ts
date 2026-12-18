import { randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { env } from "../../config/env.js";
import { AppError } from "../../shared/errors.js";
import { exclusive } from "../ingestion/admission.js";
import { hybridStore, passages, scopedBot } from "./repository.js";
import {
  digest,
  passageHash,
  sameSnapshot,
  snapshot,
  type Generation,
  type ModelName,
} from "./contracts.js";
import { hybridEncoder } from "./encoder.js";
import { hybridIndex } from "./qdrant-index.js";
import type { Scope } from "../rag/contracts.js";

const indexes = new Map<ModelName, ReturnType<typeof hybridIndex>>();
export function indexFor(model: ModelName) {
  let index = indexes.get(model);
  if (!index) {
    index = hybridIndex(env, model);
    indexes.set(model, index);
  }
  return index;
}
export const scopeOf = (value: Scope): Scope => ({
  tenantId: value.tenantId,
  botId: value.botId,
});
export const identityOf = (job: Generation) => ({
  ...scopeOf(job),
  generation: job.generation,
});
export const lockName = (scope: Scope) =>
  "hybrid/" + scope.tenantId + "/" + scope.botId;
export async function enqueue(scope: Scope, model: ModelName) {
  return exclusive(lockName(scope), async () => {
    const bot = await scopedBot(scope);
    const captured = snapshot(bot);
    const { generations } = hybridStore();
    const pending = await generations.findOne({
      ...scope,
      status: { $in: ["pending", "building"] },
    });
    if (pending)
      throw new AppError(
        "CONFLICT",
        "A reindex is already pending for this bot",
      );
    const generation = randomUUID();
    const now = new Date();
    await generations.insertOne({
      ...scope,
      generation,
      model,
      snapshot: captured,
      status: "pending",
      checkpoint: 0,
      count: 0,
      attempts: 0,
      nextRun: now,
      createdAt: now,
    });
    return { generation };
  });
}
export async function backfill(
  job: Generation,
  assertClaim: () => Promise<void>,
) {
  const scope = scopeOf(job);
  const bot = await scopedBot(scope);
  if (!sameSnapshot(snapshot(bot), job.snapshot))
    throw new AppError("CONFLICT", "Knowledge changed");
  const [{ generations, chunks }, model, index] = [
    hybridStore(),
    await hybridEncoder(job.model),
    indexFor(job.model),
  ] as const;
  await index.init();
  const source = await passages(scope, bot, job.snapshot);
  const rows = source
    .flatMap((row) => model.segments(row))
    .map((row) => ({
      ...scope,
      ...row,
      generation: job.generation,
      hash: passageHash(row),
    }));
  if (!rows.length)
    throw new AppError("VALIDATION_ERROR", "Bot has no knowledge to index");
  if (rows.length > 50000)
    throw new AppError("TOO_LARGE", "Reindex chunk limit exceeded");
  const claim = {
    ...identityOf(job),
    lease: job.lease,
    status: "building" as const,
  };
  await assertClaim();
  await generations.updateOne(claim, { $set: { count: rows.length } });
  for (
    let cursor = job.checkpoint;
    cursor < rows.length;
    cursor += env.HYBRID_REINDEX_BATCH
  ) {
    await assertClaim();
    const batch = rows.slice(cursor, cursor + env.HYBRID_REINDEX_BATCH);
    const vectors = await model.passages(
      batch.map((row) =>
        row.input ? row.input + "\n\n" + row.output : row.output,
      ),
    );
    await assertClaim();
    await chunks.bulkWrite(
      batch.map((chunk) => ({
        replaceOne: {
          filter: { ...identityOf(job), id: chunk.id },
          replacement: chunk,
          upsert: true,
        },
      })),
    );
    await index.put(
      job,
      batch.map((chunk, i) => ({ chunk, vector: vectors[i] })),
    );
    const checkpoint = cursor + batch.length;
    if (
      !(await generations.updateOne(claim, { $set: { checkpoint } }))
        .matchedCount
    )
      throw new AppError("CONFLICT");
    await pause(env.HYBRID_REINDEX_PAUSE_MS);
  }
  const expected = new Map(rows.map((row) => [row.id, row.hash]));
  for await (const point of index.manifest(job)) {
    if (expected.get(point.id) !== point.hash)
      throw new AppError("CONFLICT", "Index differs from its manifest");
    expected.delete(point.id);
  }
  if (
    expected.size ||
    rows.length !== (await chunks.countDocuments(identityOf(job)))
  )
    throw new AppError("CONFLICT", "Index is incomplete");
  if (!sameSnapshot(snapshot(await scopedBot(scope)), job.snapshot))
    throw new AppError("CONFLICT", "Knowledge changed");
  await assertClaim();
  return {
    digest: digest(rows.map(({ id, hash }) => [id, hash]).sort()),
    count: rows.length,
  };
}
