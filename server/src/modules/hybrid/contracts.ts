import type { Location } from "../ingestion/store.js";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { Scope } from "../rag/contracts.js";

export const modelName = z.enum(["minilm", "e5"]);
export type ModelName = z.infer<typeof modelName>;
export const embeddingVersions = {
  minilm: "minilm-hybrid-qa-v1",
  e5: "multilingual-e5-small-q8-v1",
} as const;
// E5 missed the paired quality gate and is available for shadow evaluation only.
export const servingModels = new Set<ModelName>(["minilm"]);
export const lexicalVersion = "unicode-identifiers-v1";
export type Snapshot = {
  legacy: number;
  imported: number;
  epoch: number;
  deleted: string[];
};
export type Generation = Scope & {
  generation: string;
  snapshot: Snapshot;
  model: ModelName;
  status: "pending" | "building" | "verified" | "failed";
  checkpoint: number;
  count: number;
  attempts: number;
  digest?: string;
  error?: string;
  lease?: string;
  leaseUntil?: Date;
  nextRun: Date;
  createdAt: Date;
};
export type Passage = {
  id: string;
  sourceId: string;
  input: string;
  output: string;
  headings: string[];
  location?: Location;
};
export type IndexedPassage = Scope &
  Passage & { generation: string; hash: string };
export type BotSearchState = {
  knowledgeVersion?: number;
  ingestionVersion?: number;
  ingestionEpoch?: number;
  ingestionDeleted?: string[];
  hybridActive?: string | null;
  hybridPrevious?: string | null;
  hybridShadow?: string | null;
  hybridRollout?: "pilot" | "expanded" | null;
};
export const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
export function snapshot(bot: BotSearchState): Snapshot {
  return {
    legacy: bot.knowledgeVersion ?? 0,
    imported: bot.ingestionVersion ?? 0,
    epoch: bot.ingestionEpoch ?? 0,
    deleted: [...(bot.ingestionDeleted ?? [])].sort(),
  };
}
export function sameSnapshot(a: Snapshot, b: Snapshot) {
  return digest(a) === digest(b);
}
export function passageHash(p: Passage) {
  return digest([
    p.id,
    p.sourceId,
    p.input,
    p.output,
    p.headings,
    ...(p.location ? [p.location] : []),
  ]);
}
