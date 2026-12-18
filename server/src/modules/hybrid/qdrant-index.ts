import { QdrantClient } from "@qdrant/js-client-rest";
import type { Settings } from "../../infrastructure/settings.js";
import { AppError } from "../../shared/errors.js";
import { Gate } from "../../infrastructure/connections.js";
import { searchBreadth } from "../../infrastructure/vectors.js";
import {
  digest,
  embeddingVersions,
  lexicalVersion,
  type ModelName,
  type Generation,
  type IndexedPassage,
} from "./contracts.js";
import { lexicalText, type Hit } from "./fusion.js";

const keywordField = "lexical";
const scopeFields = [
  "tenantId",
  "botId",
  "generation",
  "snapshotId",
  "embeddingVersion",
  "lexicalVersion",
  "sourceId",
] as const;
const tokenizer = {
  type: "text",
  tokenizer: "whitespace",
  lowercase: false,
  min_token_len: 1,
  max_token_len: 128,
  scoring: true,
} as const;
type Scope = Pick<Generation, "tenantId" | "botId" | "generation" | "snapshot">;
const versionedPoint = (generation: string, chunkId: string) => {
  const value = digest([generation, chunkId]);
  return [
    value.slice(0, 8),
    value.slice(8, 12),
    value.slice(12, 16),
    value.slice(16, 20),
    value.slice(20, 32),
  ].join("-");
};
export function hybridIndex(config: Settings, model: ModelName) {
  const name = config.QDRANT_COLLECTION + "_hybrid_" + model + "_v1";
  const client = new QdrantClient({
    url: config.QDRANT_URL,
    apiKey: config.QDRANT_API_KEY,
    checkCompatibility: false,
    timeout: 10000,
  });
  const gate = new Gate();
  let ready: Promise<void> | undefined;
  const scoped = (s: Scope) => {
    if (!s.tenantId || !s.botId || !s.generation)
      throw new AppError("FORBIDDEN");
    const values = {
      tenantId: s.tenantId,
      botId: s.botId,
      generation: s.generation,
      snapshotId: digest(s.snapshot),
      embeddingVersion: embeddingVersions[model],
      lexicalVersion,
    };
    return {
      values,
      filter: {
        must: Object.entries(values).map(([key, value]) => ({
          key,
          match: { value },
        })),
        ...(s.snapshot.deleted.length
          ? {
              must_not: [
                { key: "sourceId", match: { any: s.snapshot.deleted } },
              ],
            }
          : {}),
      },
    };
  };
  function init() {
    ready ??= gate
      .run(async () => {
        if (!(await client.collectionExists(name)).exists)
          await client.createCollection(name, {
            vectors: { dense: { size: 384, distance: "Cosine" } },
            on_disk_payload: true,
          });
        const info = await client.getCollection(name);
        const vectors = info.config.params.vectors;
        if (
          !vectors ||
          !("dense" in vectors) ||
          vectors.dense?.size !== 384 ||
          vectors.dense.distance !== "Cosine"
        )
          throw new AppError("CONFLICT", "Hybrid collection schema mismatch");
        for (const field of scopeFields) {
          const schema = info.payload_schema[field];
          if (!schema)
            await client.createPayloadIndex(name, {
              field_name: field,
              field_schema: "keyword",
              wait: true,
            });
          else if (schema.data_type !== "keyword")
            throw new AppError("CONFLICT");
        }
        const lexical = info.payload_schema[keywordField];
        if (!lexical)
          await client.createPayloadIndex(name, {
            field_name: keywordField,
            field_schema: tokenizer,
            wait: true,
          });
        else if (
          lexical.data_type !== "text" ||
          !lexical.params ||
          !("scoring" in lexical.params) ||
          !lexical.params.scoring ||
          !("tokenizer" in lexical.params) ||
          lexical.params.tokenizer !== tokenizer.tokenizer
        )
          throw new AppError("CONFLICT");
      }, 10000)
      .catch((error) => {
        ready = undefined;
        throw error;
      });
    return ready;
  }
  function decode(
    s: Scope,
    id: string | number,
    p: Record<string, unknown> | null | undefined,
    score: number,
  ): Hit {
    const { values } = scoped(s);
    if (
      !p ||
      Object.entries(values).some(([key, value]) => p[key] !== value) ||
      typeof p.chunkId !== "string" ||
      typeof p.sourceId !== "string" ||
      typeof p.hash !== "string" ||
      s.snapshot.deleted.includes(p.sourceId) ||
      id !== versionedPoint(s.generation, p.chunkId) ||
      !Number.isFinite(score)
    )
      throw new AppError("CONFLICT", "Invalid hybrid candidate");
    return { id: p.chunkId, hash: p.hash, score };
  }
  return {
    init,
    async put(s: Scope, rows: { chunk: IndexedPassage; vector: number[] }[]) {
      const { values } = scoped(s);
      const points = rows.map(({ chunk, vector }) => {
        if (
          chunk.tenantId !== s.tenantId ||
          chunk.botId !== s.botId ||
          chunk.generation !== s.generation ||
          s.snapshot.deleted.includes(chunk.sourceId)
        )
          throw new AppError("FORBIDDEN");
        if (
          vector.length !== 384 ||
          !vector.every(Number.isFinite) ||
          !vector.some(Boolean)
        )
          throw new AppError("VALIDATION_ERROR");
        return {
          id: versionedPoint(s.generation, chunk.id),
          vector: { dense: vector },
          payload: {
            ...values,
            chunkId: chunk.id,
            sourceId: chunk.sourceId,
            hash: chunk.hash,
            [keywordField]: lexicalText(
              [chunk.input, ...chunk.headings, chunk.output].join(" "),
            ),
          },
        };
      });
      if (points.length)
        await gate.run(
          () => client.upsert(name, { wait: true, points }),
          10000,
        );
    },
    async dense(s: Scope, vector: number[]) {
      const { filter } = scoped(s);
      if (
        vector.length !== 384 ||
        !vector.every(Number.isFinite) ||
        !vector.some(Boolean)
      )
        throw new AppError("VALIDATION_ERROR");
      const result = await gate.run(
        () =>
          client.query(name, {
            query: vector,
            using: "dense",
            filter,
            limit: 20,
            with_payload: true,
            params: { hnsw_ef: searchBreadth },
          }),
        350,
      );
      return result.points.map((p) => decode(s, p.id, p.payload, p.score));
    },
    async sparse(s: Scope, text: string) {
      const { filter } = scoped(s);
      const prepared = lexicalText(text);
      if (!prepared) return [];
      const result = await gate.run(
        () =>
          client.query(name, {
            query: { text: prepared },
            using: keywordField,
            filter,
            limit: 20,
            with_payload: true,
            params: { idf: { corpus: filter } },
          }),
        350,
      );
      return result.points.map((p) => decode(s, p.id, p.payload, p.score));
    },
    async *manifest(s: Scope) {
      const { filter } = scoped(s);
      let offset: string | number | undefined;
      do {
        const result = await gate.run(
          () =>
            client.scroll(name, {
              filter,
              offset,
              limit: 256,
              with_payload: true,
              with_vector: false,
            }),
          2000,
        );
        for (const p of result.points) yield decode(s, p.id, p.payload, 0);
        const next = result.next_page_offset;
        if (next == null) break;
        if (typeof next !== "string" && typeof next !== "number")
          throw new AppError("CONFLICT");
        offset = next;
      } while (true);
    },
  };
}
