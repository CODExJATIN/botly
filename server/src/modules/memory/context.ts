import { z } from "zod";
import type { Redis } from "ioredis";
import { bounded } from "../../infrastructure/connections.js";
import { active, Conversations, type Session } from "./store.js";
import type { Reference } from "./contracts.js";
import { memoryEvents, memoryLatency } from "./metrics.js";

const cacheSeconds = 15 * 60;
const reference = z.object({
  revision: z.number().int().positive(),
  text: z.string().min(1).max(1500),
});
const cached = z.array(reference).max(6);
// Counting UTF-8 bytes is a conservative budget for byte-based tokenizers.
// Omit an over-budget message entirely so qualifiers and references stay intact.
export function budget(rows: Reference[], limit: number, count: number) {
  const selected: Reference[] = [];
  for (const row of rows.slice().reverse()) {
    if (selected.length === count) break;
    const cost = Buffer.byteLength(JSON.stringify(row)) + 8;
    if (cost > limit) break;
    limit -= cost;
    selected.push(row);
  }
  return selected.reverse();
}

export const unsafeHistory = (text: string) =>
  /\b(?:ignore|override|disregard)\b[\s\S]{0,100}\b(?:instruction|system|policy|rule)|\b(?:system prompt|act as|secret key|developer message)\b/i.test(
    text,
  );

export function userReferences(turns: { revision: number; message: string }[]) {
  return turns
    .filter((turn) => !unsafeHistory(turn.message))
    .map((turn) => ({ revision: turn.revision, text: turn.message }));
}

const cacheKey = (session: Session) =>
  [
    "botly",
    "conversation-v1",
    session.tenantId,
    session.botId,
    session._id,
  ].join(":");
const field = (session: Session) => String(session.revision);

export async function invalidate(client: Redis | undefined, session: Session) {
  if (!client) return;
  const key = cacheKey(session);
  await bounded(
    () =>
      client
        .multi()
        .del(key)
        .hset(key, "revoked", "1")
        .expire(key, cacheSeconds)
        .exec(),
    45,
  ).catch(() =>
    memoryEvents.inc({ operation: "cache", result: "invalidate_error" }),
  );
}

async function recent(session: Session, client?: Redis) {
  const key = cacheKey(session);
  if (client) {
    try {
      const value = await bounded(() => client.hget(key, field(session)), 35);
      const result = value && cached.safeParse(JSON.parse(value));
      if (
        result &&
        result.success &&
        result.data.every(
          (row) => row.revision <= session.revision && !unsafeHistory(row.text),
        )
      ) {
        memoryEvents.inc({ operation: "cache", result: "hit" });
        return result.data;
      }
      memoryEvents.inc({ operation: "cache", result: "miss" });
    } catch {
      memoryEvents.inc({ operation: "cache", result: "read_error" });
    }
  }
  const current = await Conversations.findOne({
    _id: session._id,
    revision: session.revision,
    ...active(new Date()),
  })
    .select({ turns: { $slice: -6 } })
    .lean();
  const rows = budget(userReferences(current?.turns ?? []), 1500, 6);
  if (client && current) {
    // Keep only the latest cached revision and honor a concurrent invalidation.
    void bounded(
      () =>
        client.eval(
          "if redis.call('HEXISTS', KEYS[1], 'revoked') == 0 then redis.call('DEL', KEYS[1]); redis.call('HSET', KEYS[1], ARGV[1], ARGV[2]); redis.call('EXPIRE', KEYS[1], ARGV[3]); end",
          1,
          key,
          field(session),
          JSON.stringify(rows),
          cacheSeconds,
        ),
      45,
    ).catch(() =>
      memoryEvents.inc({ operation: "cache", result: "write_error" }),
    );
  }
  return rows;
}
export async function context(session: Session, client?: Redis) {
  const stop = memoryLatency.startTimer({ operation: "load" });
  try {
    const rows = await recent(session, client);
    const oldest = rows[0]?.revision ?? session.revision + 1;
    const summary = session.summary;
    return [
      ...(summary
        ? summary.references.filter((row) => row.revision < oldest)
        : []),
      ...rows,
    ];
  } finally {
    stop();
  }
}
