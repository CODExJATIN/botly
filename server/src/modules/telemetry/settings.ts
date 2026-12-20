import { z } from "zod";

const rates = z
  .object({
    input: z.number().min(0).max(1000),
    output: z.number().min(0).max(1000),
  })
  .strict();
export const telemetrySettings = {
  RAG_ANALYTICS_ENABLED: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
  RAG_ANALYTICS_RETENTION_DAYS: z.coerce
    .number()
    .int()
    .min(7)
    .max(90)
    .default(30),
  RAG_PROVIDER_RATES_JSON: z
    .string()
    .optional()
    .transform((value, context) => {
      if (!value) return {};
      try {
        return z
          .object({
            gemini: rates.optional(),
            mistral: rates.optional(),
            openrouter: rates.optional(),
          })
          .strict()
          .parse(JSON.parse(value));
      } catch {
        context.addIssue({
          code: "custom",
          message: "invalid USD rates per million tokens",
        });
        return z.NEVER;
      }
    }),
};
export const latencyBins = [
  25, 50, 100, 250, 500, 1000, 2000, 4000, 8000, 30000,
] as const;
export const periods = ["24h", "7d", "30d"] as const;
