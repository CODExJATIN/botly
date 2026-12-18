import { bots } from "../bots/repository.js";
import { Conversations } from "../memory/store.js";
import { analytics } from "./repository.js";
import { AppError } from "../../shared/errors.js";
import {
  calculateDistanceMatrix,
  estimateBestEps,
  dbscan,
} from "./clustering.js";
async function scope(key: string) {
  const bot = await bots.byKey(key);
  return bot
    ? {
        tenantId: String(bot.ownerid),
        botId: String(bot._id),
        purgeAt: { $gt: new Date() },
        erased: { $ne: true },
      }
    : undefined;
}
const history = (turns: import("../memory/contracts.js").Turn[]) =>
  turns.flatMap((turn) => [
    {
      sender: "user",
      content: turn.message,
      embedding: [turn.embedding],
      timestamp: turn.at,
    },
    { sender: "bot", content: turn.reply, embedding: [], timestamp: turn.at },
  ]);
export async function dashboard(key: string) {
  const doc = await analytics.first(key);
  const filter = await scope(key);
  const session =
    filter &&
    (await Conversations.findOne(filter).sort({ createdAt: 1 }).lean());
  if (!doc && !session) throw new AppError("NOT_FOUND");
  if (session)
    return { ...doc, apikey: key, chathistory: history(session.turns) };
  return doc;
}
export async function rate(key: string, rating: number) {
  if (!(await analytics.rate(key, rating))) throw new AppError("NOT_FOUND");
  return {};
}
function average(ns: number[]) {
  return ns.length ? ns.reduce((sum, n) => sum + n, 0) / ns.length : null;
}
export async function summary(key: string) {
  const docs = await analytics.samples(key);
  const ratings = docs.flatMap((d) => d.ratings ?? []);
  const filter = await scope(key);
  const sessions = filter
    ? await Conversations.find(filter).select("turns").lean()
    : [];
  const turns = sessions.flatMap((s) =>
    s.turns.filter((t) => t.model !== "legacy"),
  );
  const requesttimestamps = [
    ...docs.flatMap((d) => d.requesttimestamps ?? []),
    ...turns.map((t) => t.at),
  ];
  return {
    requesttimestamps,
    totalRequests: requesttimestamps.length,
    averageRating: average(ratings),
    avgResponseTime: average([
      ...docs.flatMap((d) => (d.responsetime ?? []).map((t) => t.time ?? 0)),
      ...turns.map((t) => t.duration),
    ]),
    ratingBreakdown: Object.fromEntries(
      [1, 2, 3, 4, 5].map((r) => [r, ratings.filter((n) => n === r).length]),
    ),
  };
}
export async function frequent(key: string) {
  const docs = await analytics.questions(key);
  const filter = await scope(key);
  const sessions = filter
    ? await Conversations.find(filter).select("turns").lean()
    : [];
  const data = [
    ...docs.flatMap((d) => d.chathistory ?? []),
    ...sessions.flatMap((s) => history(s.turns)),
  ].filter((c) => c.sender === "user" && c.embedding?.[0]?.length);
  if (data.length < 2) return [];
  const distances = calculateDistanceMatrix(data);
  return dbscan(distances, estimateBestEps(distances))
    .map((group) => ({
      representative: data[group[0]].content,
      count: group.length,
    }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 10);
}
