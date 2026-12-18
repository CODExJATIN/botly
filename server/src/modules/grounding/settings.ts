import { z } from "zod";
export const groundingSettings = {
  GROUNDING_ENABLED: z
    .enum(["false", "true"])
    .default("false")
    .transform((value) => value === "true"),
  GROUNDING_MODEL_PATH: z.string().min(1).default(".cache/reranker"),
};
