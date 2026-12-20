import {
  digest,
  passageHash,
  sameSnapshot,
  snapshot,
} from "../hybrid/contracts.js";
import { hybridStore } from "../hybrid/repository.js";
import { store } from "../ingestion/store.js";
import { env } from "../../config/env.js";
import type { ChatBot } from "../bots/repository.js";
import type { RetrievedChunk, Scope, Source } from "../rag/contracts.js";
import type { z } from "zod";
import type { reference } from "./cache.js";

type Reference = z.infer<typeof reference>;
const fingerprint = (row: Omit<RetrievedChunk, "score">) =>
  digest([
    row.id,
    row.sourceId,
    row.input,
    row.output,
    ...(row.location ? [row.location] : []),
  ]);
export const refsFor = (rows: RetrievedChunk[]): Reference[] =>
  rows.map(({ id, score, ...row }) => ({
    id,
    score,
    digest: fingerprint({ id, ...row }),
  }));

export async function hydrate(
  scope: Scope,
  bot: ChatBot,
  manual: Source[],
  refs: Reference[],
): Promise<RetrievedChunk[] | undefined> {
  const wanted = new Set(refs.map((row) => row.id));
  const current = new Map<string, Omit<RetrievedChunk, "score">>();
  for (const row of manual)
    if (wanted.has(row.id))
      current.set(row.id, { id: row.id, input: row.input, output: row.output });

  const captured = snapshot(bot);
  if (
    env.HYBRID_SEARCH_ENABLED &&
    bot.hybridActive &&
    current.size < wanted.size
  ) {
    const { generations, chunks } = hybridStore();
    const filter = { ...scope, generation: bot.hybridActive };
    const generation = await generations.findOne({
      ...filter,
      status: "verified",
    });
    if (generation && sameSnapshot(captured, generation.snapshot)) {
      for (const row of await chunks
        .find({
          ...filter,
          id: { $in: [...wanted] },
          sourceId: { $nin: captured.deleted },
        })
        .toArray()) {
        if (passageHash(row) !== row.hash) return;
        current.set(row.id, {
          id: row.id,
          input: row.input,
          output: row.output,
          sourceId: row.sourceId,
          ...(row.location ? { location: row.location } : {}),
        });
      }
    }
  }
  if (
    env.INGESTION_V2_ENABLED &&
    captured.imported &&
    current.size < wanted.size
  ) {
    const filter = { ...scope, version: captured.imported };
    const { versions, chunks } = store();
    if (await versions.findOne({ ...filter, verified: true })) {
      for (const row of await chunks
        .find({
          ...filter,
          chunkId: { $in: [...wanted].filter((id) => !current.has(id)) },
          sourceId: { $nin: captured.deleted },
        })
        .toArray())
        current.set(row.chunkId, {
          id: row.chunkId,
          input: row.title,
          output: row.content,
          sourceId: row.sourceId,
          ...(row.location ? { location: row.location } : {}),
        });
    }
  }
  const result: RetrievedChunk[] = [];
  for (const ref of refs) {
    const row = current.get(ref.id);
    if (!row || fingerprint(row) !== ref.digest) return;
    result.push({ ...row, score: ref.score });
  }
  return result;
}
