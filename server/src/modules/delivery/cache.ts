import type { Redis } from "ioredis";
import { z } from "zod";
import { bounded } from "../../infrastructure/connections.js";
import { digest } from "../hybrid/contracts.js";
import { deliveryEvents } from "./metrics.js";
import { limits } from "./settings.js";

export const canonicalQuery = (text: string) =>
  text.normalize("NFC").trim().replace(/\s+/gu, " ");
export const reference = z
  .object({
    id: z.string().min(1).max(256),
    score: z.number().finite(),
    digest: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
export const references = z.array(reference).max(15);
export const vector = z.array(z.number().finite()).min(1).max(4096);
export const answerEntry = z
  .object({
    completion: z.string().min(1).max(16000),
    evidence: references.min(1).max(3),
    embedding: vector,
  })
  .strict();
type Tier = keyof typeof limits.ttl;

export function deliveryCache(redis: Redis) {
  let working = 0;
  const pending = new Map<string, Promise<unknown>>();
  const event = (tier: Tier, result: string) =>
    deliveryEvents.inc({ operation: tier, result });
  function cacheKey(tier: Tier, key: string) {
    return "botly:delivery:v1:" + tier + ":" + key;
  }
  async function io<T>(work: () => Promise<T>) {
    if (working >= 32) throw Error("Cache at capacity");
    working++;
    try {
      return await bounded(work, limits.cacheMs);
    } finally {
      working--;
    }
  }
  async function get<T>(tier: Tier, key: string, validator: z.ZodType<T>) {
    try {
      const raw = await io(() => redis.get(cacheKey(tier, key)));
      if (raw === null) {
        event(tier, "miss");
        return;
      }
      if (Buffer.byteLength(raw) > limits.maxEntryBytes)
        throw Error("Oversize entry");
      const parsed = validator.parse(JSON.parse(raw));
      event(tier, "hit");
      return parsed;
    } catch {
      event(tier, "read_error");
    }
  }
  async function set(tier: Tier, key: string, value: unknown) {
    const raw = JSON.stringify(value);
    if (Buffer.byteLength(raw) > limits.maxEntryBytes) return;
    await io(() =>
      redis.set(cacheKey(tier, key), raw, "EX", limits.ttl[tier]),
    ).catch(() => event(tier, "write_error"));
  }
  function coalesce<T>(tier: Tier, key: string, work: () => Promise<T>) {
    const id = cacheKey(tier, key);
    const existing = pending.get(id);
    if (existing) {
      event(tier, "joined");
      return existing as Promise<T>;
    }
    if (pending.size >= 32) return work();
    const operation = work().finally(() => pending.delete(id));
    pending.set(id, operation);
    return operation;
  }
  return { get, set, coalesce };
}

export function deliveryKey(scope: object, versions: object, approved: string) {
  return digest([scope, versions, canonicalQuery(approved)]);
}
