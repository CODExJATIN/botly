import { randomBytes } from "node:crypto";
import { env } from "../../config/env.js";
import { AppError } from "../../shared/errors.js";
import { Bot, bots, type ChatBot } from "../bots/repository.js";
import { supportsLanguage } from "../grounding/profile.js";
import type { Runtime } from "../../infrastructure/runtime.js";
import { invalidate } from "./context.js";
import {
  acquire,
  commit,
  createSession,
  erase,
  expired,
  findSession,
  finishMigration,
  hash,
  identity,
  migrate,
  release,
  replay,
  revoke,
  type Session,
} from "./store.js";
import type { Mode, Turn } from "./contracts.js";

export function tokenFor(credential?: string) {
  if (credential !== undefined && !/^[a-f0-9]{64}$/.test(credential))
    throw new AppError("FORBIDDEN");
  return credential ?? randomBytes(32).toString("hex");
}
export const scopeOf = (bot: ChatBot) => ({
  botId: String(bot._id),
  tenantId: String(bot.ownerid),
});
export function modeFor(bot: ChatBot): Mode {
  return env.CONVERSATION_MEMORY_ENABLED &&
    env.GROUNDING_ENABLED &&
    bot.groundingMode === "pilot" &&
    supportsLanguage(bot.language)
    ? (bot.memoryMode ?? "off")
    : "off";
}

export async function openSession(
  bot: ChatBot,
  key: string,
  token: string,
  exists: boolean,
  legacyHash: string,
  durable = false,
) {
  const mode = modeFor(bot);
  const scoped = identity(scopeOf(bot), key, token);
  let session = exists ? await findSession(scoped) : null;
  const now = new Date();
  if (!session && (durable || mode !== "off"))
    session = exists
      ? await migrate(scoped, key, legacyHash, now)
      : await createSession(scoped, now);
  if (
    (session && expired(session, now)) ||
    (!session && exists && mode !== "off")
  )
    throw new AppError("CONVERSATION_RESTART");
  if (session) await finishMigration(session, key);
  return { session, mode };
}

export async function withTurn<
  T extends Omit<Turn, "revision" | "request" | "at">,
>(
  session: Session,
  apikey: string,
  message: string,
  rich: boolean,
  evidenceVersion: string,
  idempotency: string | undefined,
  work: () => Promise<T>,
  signal?: AbortSignal,
) {
  const request = idempotency
    ? { key: hash(idempotency), digest: hash([message, rich]), evidenceVersion }
    : undefined;
  const checkKey = async () => {
    if (
      !(await Bot.exists({
        _id: session.botId,
        ownerid: session.tenantId,
        apikey,
      }))
    )
      throw new AppError("CONVERSATION_RESTART");
  };
  if (request) {
    const prior = await replay(session._id, request);
    if (prior) {
      await checkKey();
      if (prior.request?.evidenceVersion !== evidenceVersion)
        throw new AppError(
          "CONFLICT",
          "Knowledge or policy changed since the original request",
        );
      return { turn: prior, committed: false };
    }
  }
  const lease = await acquire(session);
  try {
    const result = await work();
    signal?.throwIfAborted();
    await checkKey();
    signal?.throwIfAborted();
    const turn = {
      ...result,
      revision: session.revision + 1,
      request,
      at: new Date(),
    };
    await commit(session, lease, turn);
    return { turn, committed: true };
  } catch (error) {
    await release(session._id, lease).catch(() => {});
    throw error;
  }
}

export async function control(
  botKey: string,
  token: string | undefined,
  deletion: boolean,
  runtime?: Runtime,
) {
  if (!token) throw new AppError("FORBIDDEN");
  tokenFor(token);
  const bot = await bots.byKey(botKey);
  if (!bot?.ownerid) throw new AppError("BOT_NOT_FOUND");
  const session = await findSession(identity(scopeOf(bot), botKey, token));
  if (!session) return false;
  await revoke(session);
  await invalidate(runtime?.memoryCache, session);
  if (deletion) await erase(session);
  return true;
}
