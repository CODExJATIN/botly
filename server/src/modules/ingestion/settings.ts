import { z } from "zod";

const flag = z
  .enum(["true", "false"])
  .default("false")
  .transform((value) => value === "true");
const integer = (max: number, initial: number) =>
  z.coerce.number().int().min(1).max(max).default(initial);

export const ingestionSettings = {
  INGESTION_V2_ENABLED: flag,
  INGESTION_DOCUMENTS_ENABLED: flag,
  INGESTION_WORKER_ENABLED: flag,
  INGESTION_DASHBOARD_ENABLED: flag,
  INGESTION_BATCH_SIZE: integer(64, 16),
  INGESTION_WORKER_CONCURRENCY: integer(16, 2),
  INGESTION_MAX_FILE_SIZE_MB: integer(10, 5),
  INGESTION_MAX_BOT_CHUNKS: integer(50000, 20000),
  INGESTION_MAX_CHUNKS: integer(20000, 10000),
  INGESTION_MAX_ATTEMPTS: integer(3, 3),
  INGESTION_MAX_RECORDS: integer(10000, 5000),
  INGESTION_MAX_MANUAL: integer(500, 500),
  INGESTION_MAX_SOURCES: integer(200, 100),
  INGESTION_TENANT_CONCURRENCY: integer(20, 3),
  INGESTION_TENANT_PENDING: integer(100, 20),
  INGESTION_BLOB_DIR: z.string().min(1).default(".data/ingestion"),
};
