import { z } from "zod";
const flag = z
  .enum(["true", "false"])
  .default("false")
  .transform((v) => v === "true");
export const memorySettings = {
  CONVERSATION_MEMORY_ENABLED: flag,
  CONVERSATION_IDLE_HOURS: z.coerce.number().int().min(1).max(168).default(24),
  CONVERSATION_LIFETIME_DAYS: z.coerce.number().int().min(1).max(30).default(7),
  CONVERSATION_RETENTION_DAYS: z.coerce
    .number()
    .int()
    .min(7)
    .max(90)
    .default(30),
  CONVERSATION_REWRITE_VENDOR: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.enum(["gemini", "openrouter", "mistral"]).optional(),
  ),
};
