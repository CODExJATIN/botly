import type { Runtime } from "./runtime.js";
import { authorize, scoped, hash, type Partition } from "./vectors.js";
import {
  createRetriever,
  type Source,
  type RetrievalProvider,
  type RetrievedChunk,
} from "../modules/rag/index.js";
import { AppError } from "../shared/errors.js";
function stamp(r: Runtime, s: Partition, n: number) {
  return hash(
    JSON.stringify([
      r.config.QDRANT_COLLECTION,
      s.tenantId,
      s.botId,
      s.embeddingVersion,
      s.knowledgeVersion,
      n,
    ]),
  );
}
function ids(rows: RetrievedChunk[]) {
  return JSON.stringify(rows.map((row) => row.id));
}
let pending = 0;
export function retrieval(
  r: Runtime | undefined,
  s: Partition,
  sources: Source[],
  verified?: string,
): RetrievalProvider {
  const legacy = createRetriever(sources);
  if (
    !r?.store ||
    r.config.VECTOR_PROVIDER === "legacy" ||
    verified !== stamp(r, s, sources.length)
  )
    return legacy;
  const store = scoped(r.store, s, r.config.VECTOR_BATCH_SIZE);
  return {
    async search(q) {
      authorize(s, { ...s, tenantId: q.tenantId, botId: q.botId });
      async function remote() {
        const end = r!.metrics.search.startTimer();
        try {
          const hits = await store.search(s, q.embedding, q.limit);
          if (hits.length !== Math.min(sources.length, q.limit))
            throw new AppError("DEPENDENCY_UNAVAILABLE");
          return hits.map(({ payload: p, score }) => {
            const source = sources.find((x) => x.id === p.sourceId);
            if (
              !source ||
              source.input !== p.title ||
              source.output !== p.content
            )
              throw new AppError("FORBIDDEN");
            return { id: p.sourceId, input: p.title, output: p.content, score };
          });
        } catch (e) {
          r!.metrics.errors.inc();
          throw e;
        } finally {
          end();
        }
      }
      if (r.config.VECTOR_PROVIDER === "shadow") {
        const rows = await legacy.search(q);
        if (pending < 8) {
          pending++;
          setImmediate(
            () =>
              void remote()
                .then(
                  (hits) => {
                    if (ids(hits) !== ids(rows)) r.metrics.differences.inc();
                  },
                  () => {},
                )
                .finally(() => pending--),
          );
        }
        return rows;
      }
      try {
        return await remote();
      } catch (e) {
        if (
          !r.config.VECTOR_FALLBACK_ENABLED ||
          !(e instanceof AppError) ||
          e.code !== "DEPENDENCY_UNAVAILABLE"
        )
          throw e;
        q.degraded?.();
        r.metrics.fallback.inc();
        return legacy.search(q);
      }
    },
  };
}
export async function pilot(r: Runtime, s: Partition, sources: Source[]) {
  if (!r.store || !sources.length) throw new AppError("VALIDATION_ERROR");
  const store = scoped(r.store, s, r.config.VECTOR_BATCH_SIZE);
  const points = sources.map((x) => {
    authorize(s, { ...s, tenantId: x.tenantId, botId: x.botId });
    return {
      vector: Array.isArray(x.embedding[0])
        ? x.embedding[0]
        : (x.embedding as number[]),
      payload: {
        ...s,
        chunkId: "0",
        sourceType: "faq",
        sourceId: x.id,
        title: x.input,
        content: x.output,
        contentHash: hash(x.output),
        createdAt: new Date().toISOString(),
      },
    };
  });
  await store.init();
  await store.upsert(s, points);
  r.metrics.upsert.inc(points.length);
  if ((await store.count(s)) !== sources.length) throw new AppError("CONFLICT");
  const exact = createRetriever(sources);
  for (const { vector } of points) {
    const result = await exact.search({ ...s, embedding: vector, limit: 3 });
    const hits = await store.search(s, vector, 3);
    if (ids(result) !== JSON.stringify(hits.map((h) => h.payload.sourceId)))
      throw new AppError("CONFLICT");
  }
  return stamp(r, s, sources.length);
}
