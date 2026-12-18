import mongoose from "mongoose";
import { createHash, randomUUID } from "node:crypto";
import { env } from "../../config/env.js";
import { AppError } from "../../shared/errors.js";
import { Dashboard } from "../dashboard/repository.js";
import type { Scope } from "../rag/contracts.js";
import type { Identity, Summary, Turn } from "./contracts.js";

export type Session = Identity & {
  _id: string;
  revision: number;
  turns: Turn[];
  bytes: number;
  createdAt: Date;
  idleUntil: Date;
  absoluteUntil: Date;
  purgeAt: Date;
  legacy?: string;
  revoked?: Date;
  erased?: boolean;
  lease?: { id: string; until: Date };
  summary?: Summary;
};

const schema = new mongoose.Schema<Session>(
  {
    _id: String,
    tenantId: String,
    botId: String,
    credentialVersion: String,
    digest: String,
    revision: Number,
    createdAt: Date,
    idleUntil: Date,
    absoluteUntil: Date,
    purgeAt: Date,
    legacy: String,
    revoked: Date,
    erased: Boolean,
    lease: { type: mongoose.Schema.Types.Mixed },
    summary: { type: mongoose.Schema.Types.Mixed },
    turns: { type: mongoose.Schema.Types.Mixed, default: [] },
    bytes: Number,
  },
  { versionKey: false, collection: "conversation_sessions" },
);
schema.index(
  { tenantId: 1, botId: 1, credentialVersion: 1, digest: 1 },
  { unique: true },
);
schema.index({ purgeAt: 1 }, { expireAfterSeconds: 0 });
export const Conversations = mongoose.model("ConversationSession", schema);

const hour = 3600_000;
const day = 24 * hour;
const add = (date: Date, milliseconds: number) =>
  new Date(+date + milliseconds);
export const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const credentialVersion = (key: string) => hash(key);
export const identity = (
  scope: Scope,
  key: string,
  token: string,
): Identity => {
  const version = credentialVersion(key);
  return {
    ...scope,
    credentialVersion: version,
    digest: hash([scope.tenantId, scope.botId, version, token]),
  };
};
export const active = (now: Date) => ({
  revoked: { $exists: false },
  idleUntil: { $gt: now },
  absoluteUntil: { $gt: now },
  purgeAt: { $gt: now },
});
export function revokeCredential(scope: Scope, key: string) {
  return Conversations.updateMany(
    {
      ...scope,
      credentialVersion: credentialVersion(key),
      revoked: { $exists: false },
    },
    { $set: { revoked: new Date() }, $unset: { lease: 1, summary: 1 } },
  );
}
export function expired(
  session: Pick<Session, "revoked" | "idleUntil" | "absoluteUntil" | "purgeAt">,
  now: Date,
) {
  return (
    !!session.revoked ||
    session.idleUntil <= now ||
    session.absoluteUntil <= now ||
    session.purgeAt <= now
  );
}
const metadata = { turns: 0 };
export const findSession = (filter: Identity) =>
  Conversations.findOne(filter).select(metadata).lean();

function deadlines(createdAt: Date, last: Date) {
  return {
    idleUntil: add(last, env.CONVERSATION_IDLE_HOURS * hour),
    absoluteUntil: add(createdAt, env.CONVERSATION_LIFETIME_DAYS * day),
    purgeAt: add(last, env.CONVERSATION_RETENTION_DAYS * day),
  };
}

const size = (turn: Turn) => Buffer.byteLength(JSON.stringify(turn)) + 4096;
// Leave space for BSON overhead and atomic metadata. Each turn is committed by
// a single MongoDB update, including on standalone MongoDB.
const maxSessionBytes = 8 * 1024 ** 2;

export async function createSession(
  filter: Identity,
  now = new Date(),
  seed?: { createdAt: Date; last: Date; turns: Turn[]; legacy: string },
) {
  const initial = {
    ...filter,
    _id: randomUUID(),
    createdAt: seed?.createdAt ?? now,
    ...deadlines(seed?.createdAt ?? now, seed?.last ?? now),
    revision: seed?.turns.length ?? 0,
    turns: seed?.turns ?? [],
    bytes: seed?.turns.reduce((total, turn) => total + size(turn), 0) ?? 0,
    legacy: seed?.legacy,
  };
  try {
    return (await Conversations.create(initial)).toObject();
  } catch (error) {
    if (!(
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === 11000
    ))
      throw error;
    const existing = await findSession(filter);
    if (!existing) throw error;
    return existing;
  }
}

export async function migrate(
  filter: Identity,
  apikey: string,
  conversationHash: string,
  now = new Date(),
) {
  const doc = await Dashboard.findOne({
    apikey,
    conversationHash,
    conversationMigrated: { $ne: true },
    conversationCredentialRevoked: { $ne: true },
  }).lean();
  if (!doc || expired(deadlines(doc.createdAt, doc.updatedAt), now))
    return null;
  const turns: Turn[] = [];
  for (let i = 1; i < doc.chathistory.length; i += 2) {
    const user = doc.chathistory[i - 1];
    const bot = doc.chathistory[i];
    if (user.sender !== "user" || bot.sender !== "bot") continue;
    turns.push({
      revision: turns.length + 1,
      message: user.content,
      reply: bot.content,
      at: user.timestamp ?? doc.createdAt,
      duration: 0,
      model: "legacy",
      embedding: Array.isArray(user.embedding?.[0])
        ? Array.from(user.embedding[0])
        : [],
    });
  }
  const session = await createSession(filter, now, {
    turns,
    createdAt: doc.createdAt,
    last: doc.updatedAt,
    legacy: String(doc._id),
  });
  return session;
}

export async function finishMigration(session: Session, apikey: string) {
  if (!session.legacy) return;
  const result = await Dashboard.updateOne(
    {
      _id: session.legacy,
      apikey,
      conversationMigrated: { $ne: true },
      conversationCredentialRevoked: { $ne: true },
    },
    {
      $set: {
        conversationMigrated: true,
        conversationSessionId: session._id,
        chathistory: [],
      },
    },
    { timestamps: false },
  );
  if (
    result.matchedCount ||
    (await Dashboard.exists({
      _id: session.legacy,
      apikey,
      conversationSessionId: session._id,
      conversationCredentialRevoked: { $ne: true },
    }))
  )
    return;
  await revoke(session);
  await erase(session);
  throw new AppError("CONVERSATION_RESTART");
}

const conflict = () =>
  new AppError("CONFLICT", "Conversation changed or has a request in progress");
export async function acquire(session: Session, now = new Date()) {
  const lease = randomUUID();
  // Longer than the configured generation/repair bounds. Leases recover from process loss.
  const match = await Conversations.updateOne(
    {
      _id: session._id,
      revision: session.revision,
      ...active(now),
      $or: [
        { "lease.until": { $exists: false } },
        { "lease.until": { $lte: now } },
      ],
    },
    { $set: { lease: { id: lease, until: add(now, 5 * 60_000) } } },
  );
  if (!match.matchedCount) throw conflict();
  return lease;
}
export function release(id: string, lease: string) {
  return Conversations.updateOne(
    { _id: id, "lease.id": lease },
    { $unset: { lease: 1 } },
  );
}
export async function commit(session: Session, lease: string, turn: Turn) {
  const bytes = size(turn);
  if (session.bytes + bytes > maxSessionBytes)
    throw new AppError(
      "CONFLICT",
      "Conversation storage is full. Start a new conversation.",
    );
  const result = await Conversations.updateOne(
    {
      _id: session._id,
      revision: session.revision,
      "lease.id": lease,
      "lease.until": { $gt: turn.at },
      ...active(turn.at),
    },
    {
      $push: { turns: turn },
      $inc: { revision: 1, bytes },
      $set: {
        idleUntil: add(turn.at, env.CONVERSATION_IDLE_HOURS * hour),
        purgeAt: add(turn.at, env.CONVERSATION_RETENTION_DAYS * day),
      },
      $unset: { lease: 1 },
    },
  );
  if (!result.matchedCount) throw conflict();
}
export async function replay(
  id: string,
  request: NonNullable<Turn["request"]>,
  now = new Date(),
) {
  const found = await Conversations.findOne({ _id: id, ...active(now) })
    .select({ turns: { $elemMatch: { "request.key": request.key } } })
    .lean();
  const turn = found?.turns?.[0];
  if (!turn) return;
  if (turn.request?.digest !== request.digest)
    throw new AppError(
      "CONFLICT",
      "Idempotency key was used with different content",
    );
  return turn;
}

export async function revoke(session: Session, now = new Date()) {
  await Conversations.updateOne(
    { _id: session._id, revoked: { $exists: false } },
    { $set: { revoked: now }, $unset: { lease: 1 } },
  );
  if (session.legacy)
    await Dashboard.updateOne(
      { _id: session.legacy },
      { $set: { conversationMigrated: true } },
    );
}

export async function erase(session: Session) {
  if (session.legacy)
    await Dashboard.updateOne(
      { _id: session.legacy },
      {
        $set: { conversationMigrated: true, chathistory: [] },
      },
    );
  await Conversations.updateOne(
    { _id: session._id, revoked: { $exists: true } },
    {
      $set: { erased: true, turns: [], bytes: 0 },
      $unset: { summary: 1 },
    },
  );
}
