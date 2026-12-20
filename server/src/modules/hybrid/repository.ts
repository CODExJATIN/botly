import mongoose from "mongoose";
import { Bot } from "../bots/repository.js";
import { AppError } from "../../shared/errors.js";
import { store as ingestion } from "../ingestion/store.js";
import {
  digest,
  type Generation,
  type IndexedPassage,
  type Passage,
  type Snapshot,
} from "./contracts.js";
import type { Scope } from "../rag/contracts.js";

export function hybridStore() {
  const db = mongoose.connection.db!;
  return {
    generations: db.collection<Generation>("hybrid_generations"),
    chunks: db.collection<IndexedPassage>("hybrid_chunks"),
  };
}
export async function hybridIndexes() {
  const { generations, chunks } = hybridStore();
  await Promise.all([
    generations.createIndex(
      { tenantId: 1, botId: 1, generation: 1 },
      { unique: true },
    ),
    generations.createIndex({ status: 1, nextRun: 1, leaseUntil: 1 }),
    chunks.createIndex(
      { tenantId: 1, botId: 1, generation: 1, id: 1 },
      { unique: true },
    ),
  ]);
}
export const botFilter = (scope: Scope) => ({
  _id: scope.botId,
  ownerid: scope.tenantId,
});
export async function scopedBot(scope: Scope) {
  const valid = (value: string) => /^[a-f0-9]{24}$/.test(value);
  if (!valid(scope.tenantId) || !valid(scope.botId))
    throw new AppError("NOT_FOUND");
  const bot = await Bot.findOne(botFilter(scope)).lean();
  if (!bot) throw new AppError("NOT_FOUND");
  return bot;
}
export function snapshotFilter(bot: Awaited<ReturnType<typeof scopedBot>>) {
  return {
    _id: bot._id,
    ownerid: bot.ownerid,
    knowledgeVersion: bot.knowledgeVersion ?? { $exists: false },
    ingestionVersion: bot.ingestionVersion ?? { $exists: false },
    ingestionEpoch: bot.ingestionEpoch ?? { $exists: false },
  };
}
export async function passages(
  scope: Scope,
  bot: Awaited<ReturnType<typeof scopedBot>>,
  source: Snapshot,
) {
  const legacy: Passage[] = bot.websitecontext.map((row, index) => {
    const sourceId = "legacy:" + String(row._id ?? index);
    return {
      id: digest(sourceId),
      sourceId,
      input: row.input,
      output: row.output,
      headings: [],
    };
  });
  const imported = source.imported
    ? await ingestion()
        .chunks.find(
          {
            ...scope,
            version: source.imported,
            sourceId: { $nin: source.deleted },
          },
          {
            projection: {
              chunkId: 1,
              sourceId: 1,
              title: 1,
              content: 1,
              headings: 1,
              location: 1,
            },
          },
        )
        .sort({ chunkId: 1 })
        .toArray()
    : [];
  return [
    ...legacy,
    ...imported.map((row) => ({
      id: digest(["imported", row.chunkId]),
      sourceId: row.sourceId,
      input: row.title,
      output: row.content,
      headings: row.headings,
      ...(row.location ? { location: row.location } : {}),
    })),
  ];
}
