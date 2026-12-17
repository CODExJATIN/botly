import { QdrantClient } from "@qdrant/js-client-rest";
import { createHash } from "node:crypto";
import { z } from "zod";
import { AppError } from "../shared/errors.js";
import { Gate } from "./connections.js";
import type { Settings } from "./settings.js";
import { createRetriever } from "../modules/rag/retrieval.js";
import { Schema, model } from "mongoose";

const id = z
  .string()
  .min(1)
  .max(256)
  .refine((v) => v.trim() === v);
const partition = z.object({
  tenantId: id,
  botId: id,
  knowledgeVersion: z.number().int().nonnegative(),
  embeddingVersion: z.enum(["minilm-v1", "minilm-qa-v1"]),
});
export type Partition = z.infer<typeof partition>;
const fields = Object.keys(partition.shape) as (keyof Partition)[];
export function authorize(owner: Partition, scope: Partition) {
  if (
    !partition.safeParse(owner).success ||
    fields.some((k) => owner[k] !== scope?.[k])
  )
    throw new AppError("FORBIDDEN");
}
const payload = partition
  .extend({
    sourceId: id,
    chunkId: id,
    sourceType: id,
    content: z.string(),
    title: z.string(),
    contentHash: z.string(),
    createdAt: z.iso.datetime(),
  })
  .strict();
type Payload = z.infer<typeof payload>;
export type Point = { payload: Payload; vector: number[] };
type Hit = { payload: Payload; score: number };
export interface VectorStore {
  init(): Promise<void>;
  upsert(s: Partition, p: Point | Point[]): Promise<void>;
  search(
    s: Partition,
    v: number[],
    limit: number,
    excluded?: string[],
  ): Promise<Hit[]>;
  count(s: Partition): Promise<number>;
  deleteVersion(s: Partition): Promise<void>;
  deleteSource(s: Partition, source: string): Promise<void>;
  deleteBot(s: Partition): Promise<void>;
  health(): Promise<boolean>;
  close(): void;
}
export const hash = (s: string) => createHash("sha256").update(s).digest("hex");
function uuid(p: Payload) {
  const h = hash(
    JSON.stringify([...fields.map((k) => p[k]), p.sourceId, p.chunkId]),
  );
  return [
    h.slice(0, 8),
    h.slice(8, 12),
    h.slice(12, 16),
    h.slice(16, 20),
    h.slice(20, 32),
  ].join("-");
}
function checkVector(v: number[]) {
  if (v?.length !== 384 || !v.every(Number.isFinite) || !v.some(Boolean))
    throw new AppError("VALIDATION_ERROR");
}
type Filter = Partial<Partition> & { sourceId?: string };
function where(s: Partition): Partition {
  return partition.parse(s);
}
function filter(f: Filter) {
  return {
    must: Object.entries(f).map(([key, value]) => ({ key, match: { value } })),
  };
}
export const searchBreadth = 2048;
const indexKeys = [...fields, "sourceId"];
export function qdrant(config: Settings) {
  const client = new QdrantClient({
    url: config.QDRANT_URL,
    apiKey: config.QDRANT_API_KEY,
    checkCompatibility: false,
    timeout: 10000,
    maxConnections: 32,
  });
  const name = config.QDRANT_COLLECTION;
  const gate = new Gate();
  const schema = async () => {
    const info = await client.getCollection(name);
    const params = info.config.params;
    const vectors = params.vectors;
    if (
      !vectors ||
      !("dense" in vectors) ||
      vectors.dense?.size !== 384 ||
      vectors.dense.distance !== "Cosine" ||
      !params.on_disk_payload ||
      params.replication_factor !== 1 ||
      info.config.quantization_config ||
      !info.config.hnsw_config.m
    )
      throw new AppError("CONFLICT");
    return info.payload_schema;
  };
  return {
    async init() {
      await gate.run(async () => {
        if (!(await client.collectionExists(name)).exists)
          await client.createCollection(name, {
            vectors: { dense: { size: 384, distance: "Cosine" } },
            replication_factor: 1,
            on_disk_payload: true,
          });
        const indexes = await schema();
        for (const key of indexKeys) {
          const type = key === "knowledgeVersion" ? "integer" : "keyword";
          if (!indexes[key])
            await client.createPayloadIndex(name, {
              field_name: key,
              field_schema: type,
              wait: true,
            });
          else if (indexes[key].data_type !== type)
            throw new AppError("CONFLICT");
        }
      }, 10000);
    },
    async put(points: Point[]) {
      await gate.run(
        () =>
          client.upsert(name, {
            wait: true,
            points: points.map(({ payload, vector }) => ({
              id: uuid(payload),
              payload,
              vector: { dense: vector },
            })),
          }),
        10000,
      );
    },
    async find(f: Filter, v: number[], limit: number, excluded: string[] = []) {
      const data = await gate.run(
        () =>
          client.query(name, {
            filter: {
              ...filter(f),
              must_not: excluded.length
                ? [{ key: "sourceId", match: { any: excluded } }]
                : undefined,
            },
            using: "dense",
            query: v,
            limit,
            with_payload: true,
            params: { hnsw_ef: searchBreadth },
            timeout: 2,
          }),
        2000,
      );
      return data.points.map((p) => ({
        payload: p.payload as Payload,
        score: p.score,
      }));
    },
    async *manifest(s: Partition) {
      let offset: string | number | undefined;
      do {
        const page = await gate.run(
          () =>
            client.scroll(name, {
              filter: filter(where(s)),
              limit: 256,
              offset,
              with_payload: true,
              with_vector: false,
            }),
          2000,
        );
        for (const row of page.points) {
          const p = payload.safeParse(row.payload);
          if (
            !p.success ||
            uuid(p.data) !== row.id ||
            hash(p.data.content) !== p.data.contentHash
          )
            throw new AppError("CONFLICT", "Invalid indexed point");
          authorize(s, p.data);
          yield p.data;
        }
        const next = page.next_page_offset;
        if (next == null) break;
        if (typeof next !== "string" && typeof next !== "number")
          throw new AppError("CONFLICT");
        offset = next;
      } while (true);
    },
    async count(f: Filter) {
      return (
        await gate.run(
          () => client.count(name, { exact: true, filter: filter(f) }),
          2000,
        )
      ).count;
    },
    async remove(f: Filter) {
      await gate.run(
        () => client.delete(name, { wait: true, filter: filter(f) }),
        10000,
      );
    },
    async health() {
      return gate
        .run(async () => {
          const indexes = await schema();
          return indexKeys.every(
            (k) =>
              indexes[k]?.data_type ===
              (k === "knowledgeVersion" ? "integer" : "keyword"),
          );
        }, 2000)
        .catch(() => false);
    },
  };
}
const Legacy = model(
  "LegacyVector",
  new Schema({ _id: String, payload: Object, vector: [Number] }),
);
export function reference(mongo = false) {
  const rows = new Map<string, Point>();
  async function list(f: Filter) {
    if (mongo)
      return Legacy.find(
        Object.fromEntries(
          Object.entries(f).map(([k, v]) => ["payload." + k, v]),
        ),
      ).lean<Point[]>();
    return [...rows.values()].filter((p) =>
      Object.entries(f).every(([k, v]) => p.payload[k as keyof Payload] === v),
    );
  }
  return {
    async init() {
      if (mongo) await Legacy.init();
    },
    async put(points: Point[]) {
      for (const p of points) {
        const key = uuid(p.payload);
        if (mongo) await Legacy.replaceOne({ _id: key }, p, { upsert: true });
        else rows.set(key, structuredClone(p));
      }
    },
    async find(
      f: Partition,
      v: number[],
      limit: number,
      excluded: string[] = [],
    ) {
      const data = (await list(f)).filter(
        (row) => !excluded.includes(row.payload.sourceId),
      );
      const results = await createRetriever(
        data.map(({ payload: p, vector }, i) => ({
          ...f,
          id: String(i),
          input: p.title,
          output: p.content,
          embedding: vector,
        })),
      ).search({ ...f, embedding: v, limit });
      return results.map(({ id, score }) => ({
        payload: structuredClone(data[Number(id)].payload),
        score,
      }));
    },
    async count(f: Filter) {
      return (await list(f)).length;
    },
    async remove(f: Filter) {
      for (const p of await list(f)) {
        const key = uuid(p.payload);
        if (mongo) await Legacy.deleteOne({ _id: key });
        else rows.delete(key);
      }
    },
    async health() {
      return !mongo || Legacy.db.readyState === 1;
    },
  };
}
type Backend = ReturnType<typeof reference>;
export function scoped(db: Backend, owner: Partition, batch = 64): VectorStore {
  let closed = false;
  const bound = { ...owner };
  function verify(s: Partition) {
    if (closed) throw new AppError("DEPENDENCY_UNAVAILABLE");
    authorize(bound, s);
    return where(s);
  }
  function validate(s: Partition, p: Payload) {
    authorize(s, p);
    if (!payload.safeParse(p).success || hash(p.content) !== p.contentHash)
      throw new AppError("VALIDATION_ERROR");
  }
  if (!Number.isInteger(batch) || batch < 1 || batch > 256)
    throw new AppError("VALIDATION_ERROR");
  return {
    init: db.init,
    health: db.health,
    close() {
      closed = true;
    },
    async upsert(s, input) {
      verify(s);
      const points = structuredClone(Array.isArray(input) ? input : [input]);
      for (const p of points) {
        validate(bound, p.payload);
        checkVector(p.vector);
      }
      for (let i = 0; i < points.length; i += batch)
        await db.put(points.slice(i, i + batch));
    },
    async search(s, v, limit, excluded) {
      const f = verify(s);
      checkVector(v);
      if (!Number.isInteger(limit) || limit < 1 || limit > 100)
        throw new AppError("VALIDATION_ERROR");
      const hits = await db.find(f, v, limit, excluded);
      for (const h of hits) validate(bound, h.payload);
      return hits;
    },
    async count(s) {
      return db.count(verify(s));
    },
    async deleteVersion(s) {
      await db.remove(verify(s));
    },
    async deleteSource(s, source) {
      const f = verify(s);
      if (!id.safeParse(source).success) throw new AppError("VALIDATION_ERROR");
      await db.remove({ ...f, sourceId: source });
    },
    async deleteBot(s) {
      const { tenantId, botId } = verify(s);
      await db.remove({ tenantId, botId });
    },
  };
}
export async function deleteTenant(
  db: Backend,
  tenantId: string,
  approve: (tenant: string) => Promise<boolean>,
) {
  if (!id.safeParse(tenantId).success || !(await approve(tenantId)))
    throw new AppError("FORBIDDEN");
  await db.remove({ tenantId });
}
