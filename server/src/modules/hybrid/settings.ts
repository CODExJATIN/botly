import { z } from "zod";
const flag = z
  .enum(["false", "true"])
  .default("false")
  .transform((value) => value === "true");
export const hybridSettings = {
  HYBRID_SEARCH_ENABLED: flag,
  HYBRID_E5_ACTIVATION_ENABLED: flag,
  HYBRID_E5_MODEL_PATH: z.string().min(1).default(".cache/e5"),
  HYBRID_REINDEX_BATCH: z.coerce.number().int().min(1).max(64).default(32),
  HYBRID_REINDEX_PAUSE_MS: z.coerce.number().int().min(0).max(1000).default(25),
};
