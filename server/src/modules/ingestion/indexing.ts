import { collectWebsite } from "./website.js";
import { docxSections, pdfSections, readBinary } from "./documents.js";
import { env } from "../../config/env.js";
import {
  hash,
  scoped,
  qdrant,
  type Partition,
} from "../../infrastructure/vectors.js";
import { ingestionEncoder } from "../../providers/minilm.js";
import { AppError } from "../../shared/errors.js";
import { blobStorage } from "./blob.js";
import { decode, parseKnowledge } from "./parsing.js";
import { chunkSections, inputVersion } from "./chunking.js";
import { store, type Chunk, type Job, type Scope } from "./store.js";

let encoder: ReturnType<typeof ingestionEncoder> | undefined;
let backend: ReturnType<typeof qdrant> | undefined;
let initialization: Promise<void> | undefined;
export function vectorIndex(scope: Scope, knowledgeVersion: number) {
  const partition: Partition = {
    ...scope,
    knowledgeVersion,
    embeddingVersion: inputVersion,
  };
  backend ??= qdrant(env);
  return {
    partition,
    db: scoped(backend, partition, 64),
    manifest: () => backend!.manifest(partition),
  };
}
export function warmEncoder() {
  encoder ??= ingestionEncoder(env.MODEL_PATH).catch(() => {
    encoder = undefined;
    throw new AppError("EMBEDDING_FAILED");
  });
  return encoder;
}
export async function buildIndex(
  job: Job,
  version: number,
  base: number,
  deleted: string[],
  assertClaim: () => Promise<void>,
  websiteLoader = collectWebsite,
) {
  const scope = { tenantId: job.tenantId, botId: job.botId };
  const claim = { ...scope, jobId: job.jobId, lease: job.lease };
  const { chunks, versions, sources, jobs } = store();
  let stageStarted = performance.now();
  let stageName = "parse";
  let batchMs = 0;
  const stageMs: Record<string, number> = {};
  const stage = async (fields: Partial<Job>) => {
    await assertClaim();
    const now = performance.now();
    stageMs[stageName] = (stageMs[stageName] ?? 0) + now - stageStarted;
    stageStarted = now;
    stageName = fields.stage ?? stageName;
    await jobs.updateOne(claim, {
      $set: { ...fields, stageMs, batchMs, updatedAt: new Date() },
    });
  };
  const index = vectorIndex(scope, version);
  const { db, partition } = index;
  initialization ??= db.init().catch((error) => {
    initialization = undefined;
    throw error;
  });
  await initialization;
  const prior = await versions.findOne({
    ...scope,
    version: base,
    verified: true,
  });
  const removed = [...deleted, job.sourceId];
  const refs =
    prior?.sources.filter((x) => !removed.includes(x.sourceId)) ?? [];
  const maxBytes = env.INGESTION_MAX_FILE_SIZE_MB * 1024 ** 2;
  const files = blobStorage(env.INGESTION_BLOB_DIR, maxBytes);
  const { format, blob, checksum } = job.input;
  const data = await files.open(blob);
  const binary = format === "pdf" || format === "docx";
  const sections = binary
    ? await (format === "pdf" ? pdfSections : docxSections)(
        await readBinary(data, checksum, maxBytes),
      )
    : await (async () => {
        const text = await decode(data, checksum, maxBytes);
        if (format === "website" || format === "sitemap")
          return websiteLoader(text, format === "sitemap");
        return parseKnowledge(
          format,
          text,
          format === "faq"
            ? env.INGESTION_MAX_MANUAL
            : env.INGESTION_MAX_RECORDS,
        );
      })();
  await stage({ stage: "chunk", progress: 10 });
  const model = await warmEncoder();
  const createdAt = job.createdAt;
  const incoming = chunkSections(
    sections,
    job.sourceId,
    model.count,
    model.limit,
    env.INGESTION_MAX_CHUNKS,
  ).map((chunk) => ({
    ...chunk,
    ...scope,
    sourceId: job.sourceId,
    version,
    createdAt,
    format: job.input.format,
  }));
  const inherited = base
    ? await chunks
        .find(
          { ...scope, version: base, sourceId: { $nin: removed } },
          { projection: { _id: 0 } },
        )
        .toArray()
    : [];
  const all: Chunk[] = [
    ...inherited.map((chunk) => ({ ...chunk, version })),
    ...incoming,
  ];
  if (all.length > env.INGESTION_MAX_BOT_CHUNKS)
    throw new AppError(
      "TOO_LARGE",
      "This bot has reached its indexed chunk limit",
    );
  const manifest = hash(JSON.stringify(all.map((x) => x.chunkId).sort()));
  await versions.updateOne(
    { ...scope, version },
    {
      $setOnInsert: {
        base,
        jobId: job.jobId,
        sources: [],
        verified: false,
        count: 0,
        digest: "",
        createdAt: new Date(),
      },
    },
    { upsert: true },
  );
  await stage({ stage: "embedding", totalChunks: all.length, progress: 15 });
  let processed = 0;
  let duplicates = 0;
  for (
    let offset = 0;
    offset < all.length;
    offset += env.INGESTION_BATCH_SIZE
  ) {
    await assertClaim();
    const batch = all.slice(offset, offset + env.INGESTION_BATCH_SIZE);
    const known = new Map(
      batch.flatMap((chunk) =>
        chunk.vector ? [[chunk.hash, chunk.vector] as const] : [],
      ),
    );
    const missing = new Map<string, string>();
    for (const chunk of batch) {
      if (known.has(chunk.hash) || missing.has(chunk.hash)) continue;
      const reuse = await chunks.findOne(
        { ...scope, hash: chunk.hash, vector: { $exists: true } },
        { projection: { vector: 1 } },
      );
      if (reuse?.vector) known.set(chunk.hash, reuse.vector);
      else missing.set(chunk.hash, chunk.embeddingInput);
    }
    const batchStarted = performance.now();
    const vectors = missing.size
      ? await model.batch([...missing.values()])
      : [];
    if (missing.size) batchMs += performance.now() - batchStarted;
    [...missing.keys()].forEach((key, index) => known.set(key, vectors[index]));
    duplicates += batch.length - missing.size;
    for (const chunk of batch) chunk.vector = known.get(chunk.hash)!;
    await chunks.bulkWrite(
      batch.map((chunk) => ({
        replaceOne: {
          filter: { ...scope, version, chunkId: chunk.chunkId },
          replacement: chunk,
          upsert: true,
        },
      })),
    );
    await db.upsert(
      partition,
      batch.map((chunk) => ({
        vector: chunk.vector!,
        payload: {
          ...partition,
          sourceId: chunk.sourceId,
          chunkId: chunk.chunkId,
          sourceType: chunk.format,
          title: chunk.title,
          content: chunk.content,
          contentHash: hash(chunk.content),
          createdAt: chunk.createdAt.toISOString(),
        },
      })),
    );
    processed += batch.length;
    await stage({
      stage: "index",
      processedChunks: processed,
      duplicatesSkipped: duplicates,
      progress: 15 + Math.floor((75 * processed) / all.length),
    });
  }
  await stage({ stage: "verify", status: "verifying", progress: 95 });
  if ((await db.count(partition)) !== all.length)
    throw new AppError(
      "CONFLICT",
      "Candidate index count differs from manifest",
    );
  const expected = new Map(all.map((chunk) => [chunk.chunkId, chunk]));
  for await (const point of index.manifest()) {
    const chunk = expected.get(point.chunkId);
    if (
      !chunk ||
      chunk.sourceId !== point.sourceId ||
      chunk.content !== point.content ||
      chunk.title !== point.title
    )
      throw new AppError("CONFLICT", "Indexed points differ from the manifest");
    expected.delete(point.chunkId);
  }
  if (expected.size)
    throw new AppError("CONFLICT", "Candidate index is incomplete");
  const revision = version;
  await sources.updateOne(
    { ...scope, sourceId: job.sourceId, revision },
    { $setOnInsert: { ...job.input, chunkCount: incoming.length, createdAt } },
    { upsert: true },
  );
  await versions.replaceOne(
    { ...scope, version },
    {
      ...scope,
      version,
      base,
      jobId: job.jobId,
      sources: [...refs, { sourceId: job.sourceId, revision }],
      verified: true,
      count: all.length,
      digest: manifest,
      createdAt: new Date(),
    },
    { upsert: true },
  );
}
