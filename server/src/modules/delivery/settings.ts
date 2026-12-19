import { z } from "zod";

const flag = z
  .enum(["true", "false"])
  .default("false")
  .transform((s) => s === "true");
export const vendors = ["gemini", "mistral", "openrouter"] as const;
export const vendor = z.enum(vendors);
export type Vendor = z.infer<typeof vendor>;
export const deliverySettings = {
  DELIVERY_STREAM_ENABLED: flag,
  DELIVERY_CACHE_ENABLED: flag,
  DELIVERY_FALLBACK_ENABLED: flag,
};
export const limits = {
  heartbeatMs: 15000,
  streamMs: 30000,
  cacheMs: 45,
  maxEntryBytes: 64 * 1024,
  ttl: { embedding: 3600, retrieval: 300, answer: 300 },
  generationMs: 8000,
  providerAttemptMs: 4000,
  attempts: 2,
} as const;

export function selectVendor(override: string, model: string) {
  const name = override === "bot" ? model.toLowerCase() : override;
  const parsed = vendor.safeParse(name === "deepseek" ? "openrouter" : name);
  return parsed.success ? parsed.data : undefined;
}
