import { analytics } from "./repository.js";
import { AppError } from "../../shared/errors.js";
import {
  calculateDistanceMatrix,
  estimateBestEps,
  dbscan,
} from "./clustering.js";
export async function dashboard(key: string) {
  const doc = await analytics.first(key);
  if (!doc) throw new AppError("NOT_FOUND");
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
  const requesttimestamps = docs.flatMap((d) => d.requesttimestamps ?? []);
  return {
    requesttimestamps,
    totalRequests: requesttimestamps.length,
    averageRating: average(ratings),
    avgResponseTime: average(
      docs.flatMap((d) => (d.responsetime ?? []).map((t) => t.time ?? 0)),
    ),
    ratingBreakdown: Object.fromEntries(
      [1, 2, 3, 4, 5].map((r) => [r, ratings.filter((n) => n === r).length]),
    ),
  };
}
export async function frequent(key: string) {
  const docs = await analytics.questions(key);
  const data = docs
    .flatMap((d) => d.chathistory ?? [])
    .filter((c) => c.sender === "user" && c.embedding?.length);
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
