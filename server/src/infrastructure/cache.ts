import type { Redis } from "ioredis";
import { z } from "zod";
import { authorize, hash, type Partition } from "./vectors.js";
import { AppError } from "../shared/errors.js";
import { Gate } from "./connections.js";

type Event = "hits" | "misses" | "errors";
const value = z.object({ model: z.string().min(1) }).strict();
export function cache(
  client: Redis,
  environment: string,
  observe: (event: Event) => void,
) {
  const gate = new Gate();
  function key(owner: Partition, s: Partition, version: number) {
    authorize(owner, s);
    if (!Number.isSafeInteger(version) || version < 0)
      throw new AppError("VALIDATION_ERROR");
    return (
      "bot-config:" +
      hash(
        JSON.stringify([
          environment,
          s.tenantId,
          s.botId,
          s.knowledgeVersion,
          s.embeddingVersion,
          version,
        ]),
      )
    );
  }
  const run = <T>(fn: () => Promise<T>) => gate.run(fn, 100);
  async function get(owner: Partition, s: Partition, version: number) {
    const k = key(owner, s, version);
    try {
      const raw = await run(() => client.get(k));
      if (raw !== null) {
        const parsed = value.safeParse(JSON.parse(raw));
        if (parsed.success) {
          observe("hits");
          return parsed.data;
        }
        throw new Error();
      }
      observe("misses");
    } catch {
      observe("errors");
    }
    return null;
  }
  async function set(
    owner: Partition,
    s: Partition,
    version: number,
    model: string,
    ttl = 300,
  ) {
    const k = key(owner, s, version);
    if (!Number.isSafeInteger(ttl) || ttl <= 0)
      throw new AppError("VALIDATION_ERROR");
    const raw = JSON.stringify(value.parse({ model }));
    await run(() => client.set(k, raw, "EX", ttl)).catch(() =>
      observe("errors"),
    );
  }
  return {
    get,
    set,
    async resolve(s: Partition, version: number, load: () => Promise<string>) {
      const hit = await get(s, s, version);
      if (hit) return hit.model;
      const model = await load();
      void set(s, s, version, model).catch(() => observe("errors"));
      return model;
    },
    async invalidate(owner: Partition, s: Partition, version: number) {
      const k = key(owner, s, version);
      await run(() => client.del(k));
    },
    async health() {
      return run(() => client.ping()).then(
        (x) => x === "PONG",
        () => false,
      );
    },
    close() {
      client.disconnect();
    },
  };
}
export async function redisReady(client: Redis, queue: boolean) {
  const [, policy, , aof] = await Promise.all(
    ["maxmemory-policy", "appendonly"].map(
      async (k) => (await client.config("GET", k)) as string[],
    ),
  ).then((values) => values.flat());
  return (
    policy === (queue ? "noeviction" : "allkeys-lru") &&
    aof === (queue ? "yes" : "no")
  );
}
