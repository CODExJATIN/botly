import { telemetrySettings } from "../modules/telemetry/settings.js";
import { deliverySettings } from "../modules/delivery/settings.js";
import { memorySettings } from "../modules/memory/settings.js";
import { groundingSettings } from "../modules/grounding/settings.js";
import { hybridSettings } from "../modules/hybrid/settings.js";
import { ingestionSettings } from "../modules/ingestion/settings.js";
import { infrastructure, validate } from "../infrastructure/settings.js";
import { z } from "zod";
import { config } from "dotenv";
if (process.env.NODE_ENV !== "test") config({ path: "src/.env", quiet: true });
const key = z.preprocess(
  (v) => (v === "" ? undefined : v),
  z.string().trim().min(1).optional(),
);
const schema = z
  .object({
    ...infrastructure,
    ...ingestionSettings,
    ...hybridSettings,
    ...groundingSettings,
    ...memorySettings,
    ...deliverySettings,
    ...telemetrySettings,
    NODE_ENV: z
      .enum(["production", "development", "test"])
      .default("development"),
    PORT: z.coerce.number().int().min(1).max(65535).default(8001),
    HOST: z.string().min(1).default("0.0.0.0"),
    JWT_SECRET: z.string().trim().min(32),
    MONGODB_URL: z.string().regex(/^mongodb(\+srv)?:\/\/[^/\s]+/),
    CORS_ORIGIN: z
      .string()
      .transform((s) => s.split(",").map((x) => x.trim()))
      .pipe(
        z.array(
          z.url().refine((s) => /^https?:/.test(s) && new URL(s).origin === s),
        ),
      ),
    GOOGLE_CLIENT_ID: z.string().optional(),
    GEMINI_API_KEY: key,
    MISTRAL_API_KEY: key,
    OPENROUTER_API_KEY: key,
    LLM_PROVIDER: z
      .enum(["bot", "gemini", "mistral", "openrouter"])
      .default("bot"),
    LLM_TIMEOUT_MS: z.coerce.number().int().min(100).max(120000).default(15000),
    LLM_ATTEMPTS: z.coerce.number().int().min(1).max(3).default(2),
    GEMINI_MODEL: key,
    MISTRAL_MODEL: key,
    OPENROUTER_MODEL: key,
    MODEL_PATH: z.string().min(1).default(".cache/minilm"),
  })
  .superRefine((v, ctx) => {
    validate(v, ctx);
    for (const field of [
      "DELIVERY_STREAM_ENABLED",
      "DELIVERY_CACHE_ENABLED",
      "DELIVERY_FALLBACK_ENABLED",
    ] as const) {
      if (v[field] && (!v.OPERATOR_TOKEN || !v.GROUNDING_ENABLED))
        ctx.addIssue({
          code: "custom",
          path: [field],
          message: "requires grounding and operator authentication",
        });
    }
    if (
      v.CONVERSATION_IDLE_HOURS > v.CONVERSATION_LIFETIME_DAYS * 24 ||
      v.CONVERSATION_LIFETIME_DAYS > v.CONVERSATION_RETENTION_DAYS
    )
      ctx.addIssue({
        code: "custom",
        path: ["CONVERSATION_LIFETIME_DAYS"],
        message: "idle expiry must fit within lifetime and retention",
      });
    if (
      v.CONVERSATION_MEMORY_ENABLED &&
      (!v.OPERATOR_TOKEN || !v.GROUNDING_ENABLED)
    )
      ctx.addIssue({
        code: "custom",
        path: ["CONVERSATION_MEMORY_ENABLED"],
        message: "requires grounding and operator authentication",
      });
    if (v.GROUNDING_ENABLED && !v.OPERATOR_TOKEN)
      ctx.addIssue({
        code: "custom",
        path: ["GROUNDING_ENABLED"],
        message: "requires operator authentication",
      });
    if (
      v.HYBRID_SEARCH_ENABLED &&
      (!v.QDRANT_ENABLED || !v.REDIS_QUEUE_ENABLED || !v.OPERATOR_TOKEN)
    )
      ctx.addIssue({
        code: "custom",
        path: ["HYBRID_SEARCH_ENABLED"],
        message: "requires Qdrant, queue Redis, and operator authentication",
      });
    for (const field of [
      "INGESTION_DOCUMENTS_ENABLED",
      "INGESTION_WORKER_ENABLED",
      "INGESTION_DASHBOARD_ENABLED",
    ] as const)
      if (v[field] && !v.INGESTION_V2_ENABLED)
        ctx.addIssue({
          code: "custom",
          path: [field],
          message: "requires ingestion",
        });
    if (
      v.INGESTION_WORKER_ENABLED &&
      (!v.REDIS_QUEUE_ENABLED || !v.QDRANT_ENABLED)
    )
      ctx.addIssue({
        code: "custom",
        path: ["INGESTION_WORKER_ENABLED"],
        message: "requires queue and vectors",
      });
    const fields = {
      gemini: "GEMINI_API_KEY",
      mistral: "MISTRAL_API_KEY",
      openrouter: "OPENROUTER_API_KEY",
    } as const;
    const enabled = v.LLM_PROVIDER;
    if (enabled !== "bot" && !v[fields[enabled]])
      ctx.addIssue({
        code: "custom",
        path: [fields[enabled]],
        message: "missing",
      });
    if (
      enabled === "bot" &&
      v.NODE_ENV === "production" &&
      !v.GEMINI_API_KEY &&
      !v.MISTRAL_API_KEY &&
      !v.OPENROUTER_API_KEY
    )
      ctx.addIssue({
        code: "custom",
        path: ["LLM_PROVIDER"],
        message: "no keys",
      });
  });
export function settings(input: NodeJS.ProcessEnv) {
  const result = schema.safeParse(input);
  if (!result.success)
    throw Error(
      "Invalid configuration fields: " +
        result.error.issues.map((i) => i.path[0]).join(", "),
    );
  return result.data;
}
export const env = settings(process.env);
