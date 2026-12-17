import { z } from "zod";
const flag = z
  .enum(["true", "false"])
  .default("false")
  .transform((v) => v === "true");
const redis = z
  .url()
  .refine((s) => /^rediss?:/.test(s) && !!new URL(s).password)
  .optional();
export const infrastructure = {
  VECTOR_PROVIDER: z.enum(["legacy", "shadow", "qdrant"]).default("legacy"),
  VECTOR_FALLBACK_ENABLED: flag,
  QDRANT_ENABLED: flag,
  QDRANT_URL: z.url({ protocol: /^https?$/ }).optional(),
  QDRANT_API_KEY: z.string().min(16).optional(),
  QDRANT_COLLECTION: z
    .string()
    .regex(/^[a-zA-Z0-9_-]+$/)
    .default("botly_knowledge_minilm_v1"),
  QDRANT_VECTOR_SIZE: z.coerce
    .number()
    .int()
    .refine((n) => n === 384)
    .default(384),
  VECTOR_BATCH_SIZE: z.coerce.number().int().min(1).max(256).default(64),
  REDIS_CACHE_ENABLED: flag,
  REDIS_QUEUE_ENABLED: flag,
  BOT_CONFIG_CACHE_ENABLED: flag,
  REDIS_CACHE_URL: redis,
  REDIS_QUEUE_URL: redis,
  METRICS_ENABLED: flag,
  OPERATOR_TOKEN: z.string().min(32).optional(),
};
export const schema = z.object(infrastructure);
export type Settings = z.infer<typeof schema>;
export function validate(v: Settings, ctx: z.RefinementCtx) {
  const require = (ok: unknown, field: keyof Settings) => {
    if (!ok)
      ctx.addIssue({
        code: "custom",
        path: [field],
        message: "invalid dependency",
      });
  };
  if (v.VECTOR_PROVIDER !== "legacy")
    require(v.QDRANT_ENABLED, "QDRANT_ENABLED");
  if (v.QDRANT_ENABLED) require(v.QDRANT_URL && v.QDRANT_API_KEY, "QDRANT_URL");
  if (v.BOT_CONFIG_CACHE_ENABLED)
    require(v.REDIS_CACHE_ENABLED, "REDIS_CACHE_ENABLED");
  if (v.REDIS_CACHE_ENABLED) require(v.REDIS_CACHE_URL, "REDIS_CACHE_URL");
  if (v.REDIS_QUEUE_ENABLED) require(v.REDIS_QUEUE_URL, "REDIS_QUEUE_URL");
  if (v.REDIS_CACHE_URL && v.REDIS_QUEUE_URL) {
    const [a, b] = [v.REDIS_CACHE_URL, v.REDIS_QUEUE_URL].map(
      (url) => new URL(url),
    );
    require(a.host !== b.host && a.password !== b.password, "REDIS_QUEUE_URL");
  }
  if (v.METRICS_ENABLED) require(v.OPERATOR_TOKEN, "OPERATOR_TOKEN");
}
