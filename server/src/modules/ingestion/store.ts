import mongoose from "mongoose";

export type Scope = { tenantId: string; botId: string };
export const documentFormats = ["pdf", "docx"] as const;
export const webFormats = ["website", "sitemap"] as const;
export type Format =
  | "faq"
  | "csv"
  | "json"
  | "txt"
  | "md"
  | (typeof documentFormats)[number]
  | (typeof webFormats)[number];
export type Location = { page?: number; publicUrl?: string };
export type State =
  | "pending"
  | "queued"
  | "processing"
  | "verifying"
  | "retrying"
  | "completed"
  | "failed"
  | "cancelled";
export type Input = {
  format: Format;
  name: string;
  blob: string;
  checksum: string;
};
export type Job = Scope & {
  jobId: string;
  sourceId: string;
  input: Input;
  fingerprint: string;
  reservation?: string;
  reservedUntil: Date;
  status: State;
  stage: string;
  progress: number;
  attempt: number;
  totalChunks: number;
  processedChunks: number;
  duplicatesSkipped: number;
  startedAt?: Date;
  stageMs?: Record<string, number>;
  batchMs?: number;
  nextRun: Date;
  createdAt: Date;
  updatedAt: Date;
  lease?: string;
  leaseUntil?: Date;
  candidate?: number;
  base?: number;
  epoch?: number;
  error?: string;
  operation: "create" | "replace";
};
export type Source = Scope &
  Input & {
    sourceId: string;
    revision: number;
    chunkCount: number;
    createdAt: Date;
  };
export type Version = Scope & {
  version: number;
  base: number;
  jobId: string;
  sources: { sourceId: string; revision: number }[];
  verified: boolean;
  publishedAt?: Date;
  count: number;
  digest: string;
  createdAt: Date;
};
export type Chunk = Scope & {
  version: number;
  sourceId: string;
  chunkId: string;
  ordinal: number;
  title: string;
  content: string;
  embeddingInput: string;
  hash: string;
  vector?: number[];
  headings: string[];
  location?: Location;
  format: Format;
  createdAt: Date;
};

export const activeStates: State[] = [
  "pending",
  "queued",
  "processing",
  "verifying",
  "retrying",
];
export function store() {
  const db = mongoose.connection.db!;
  return {
    jobs: db.collection<Job>("ingestion_jobs"),
    sources: db.collection<Source>("knowledge_sources"),
    versions: db.collection<Version>("knowledge_versions"),
    chunks: db.collection<Chunk>("knowledge_chunks"),
    locks: db.collection<{ _id: string; token: string; until: Date }>(
      "ingestion_locks",
    ),
  };
}
export async function indexes() {
  const { jobs, sources, versions, chunks } = store();
  await Promise.all([
    jobs.createIndex({ tenantId: 1, botId: 1, jobId: 1 }, { unique: true }),
    jobs.createIndex(
      { tenantId: 1, botId: 1, reservation: 1 },
      {
        unique: true,
        sparse: false,
        partialFilterExpression: { reservation: { $type: "string" } },
      },
    ),
    jobs.createIndex({ status: 1, nextRun: 1, leaseUntil: 1 }),
    jobs.createIndex({ tenantId: 1, status: 1 }),
    sources.createIndex(
      { tenantId: 1, botId: 1, sourceId: 1, revision: 1 },
      { unique: true },
    ),
    versions.createIndex(
      { tenantId: 1, botId: 1, version: 1 },
      { unique: true },
    ),
    chunks.createIndex(
      { tenantId: 1, botId: 1, version: 1, chunkId: 1 },
      { unique: true },
    ),
    chunks.createIndex({ tenantId: 1, botId: 1, hash: 1 }),
  ]);
}
