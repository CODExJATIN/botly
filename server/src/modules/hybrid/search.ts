import { env } from "../../config/env.js";
import { AppError } from "../../shared/errors.js";
import {
  bounded,
  DependencyTimeout,
} from "../../infrastructure/connections.js";
import type {
  RetrievalProvider,
  RetrievedChunk,
  Scope,
} from "../rag/contracts.js";
import { indexFor, identityOf } from "./backfill.js";
import { hybridStore, scopedBot } from "./repository.js";
import {
  passageHash,
  servingModels,
  sameSnapshot,
  snapshot,
  type BotSearchState,
  type Generation,
} from "./contracts.js";
import { hybridEncoder } from "./encoder.js";
import { fuse, type Hit } from "./fusion.js";
import {
  branchFailures,
  branchLatency,
  overlap,
  routeOutcomes,
} from "./metrics.js";

type Embed = (text: string) => Promise<number[]>;
type Branches = {
  dense: (job: Generation, vector: number[]) => Promise<Hit[]>;
  sparse: (job: Generation, text: string) => Promise<Hit[]>;
};
const transient = (error: unknown) =>
  error instanceof AppError &&
  ["DEPENDENCY_UNAVAILABLE", "EMBEDDING_FAILED"].includes(error.code);
async function timed<T>(branch: "dense" | "bm25", run: () => Promise<T>) {
  const end = branchLatency.startTimer({ branch });
  try {
    return await bounded(run, 450);
  } catch (error) {
    branchFailures.inc({
      branch,
      reason: error instanceof DependencyTimeout ? "timeout" : "error",
    });
    throw error;
  } finally {
    end();
  }
}
export async function retrieveHybrid(
  job: Generation,
  text: string,
  embed: Embed,
  branches: Branches = indexFor(job.model),
  method: "hybrid" | "dense" = "hybrid",
  includeSource = false,
  degraded?: () => void,
) {
  const dense = timed("dense", async () =>
    branches.dense(job, await embed(text)),
  );
  const sparse =
    method === "hybrid"
      ? timed("bm25", () => branches.sparse(job, text))
      : Promise.resolve([]);
  const results = await Promise.allSettled([dense, sparse]);
  for (const result of results)
    if (result.status === "rejected" && !transient(result.reason))
      throw result.reason;
  if (
    results.every((result) => result.status === "rejected") ||
    (method === "dense" && results[0].status === "rejected")
  )
    throw new AppError("DEPENDENCY_UNAVAILABLE");
  if (results.some((result) => result.status === "rejected")) {
    degraded?.();
    routeOutcomes.inc({ outcome: "degraded" });
  }
  const lists = results.map((result) =>
    result.status === "fulfilled" ? result.value : [],
  );
  const unique = new Set(lists.flatMap((list) => list.map((hit) => hit.id)));
  if (unique.size)
    overlap.observe(
      lists[0].filter((hit) => lists[1].some((other) => hit.id === other.id))
        .length / unique.size,
    );
  const fused = method === "hybrid" ? fuse(lists) : lists[0].slice(0, 15);
  const rows = await hybridStore()
    .chunks.find({
      ...identityOf(job),
      id: { $in: fused.map((hit) => hit.id) },
      sourceId: { $nin: job.snapshot.deleted },
    })
    .toArray();
  const byId = new Map(rows.map((row) => [row.id, row]));
  return fused.map((hit): RetrievedChunk => {
    const row = byId.get(hit.id);
    if (!row || row.hash !== hit.hash || passageHash(row) !== row.hash)
      throw new AppError("CONFLICT", "Invalid hybrid evidence");
    return {
      id: row.id,
      input: row.input,
      output: row.output,
      score: hit.score,
      ...(includeSource
        ? {
            sourceId: row.sourceId,
            ...(row.location ? { location: row.location } : {}),
          }
        : {}),
    };
  });
}

let shadowCount = 0;
export function hybridRetrieval(
  scope: Scope,
  bot: BotSearchState,
  text: string,
  baseline: RetrievalProvider,
): RetrievalProvider {
  if (!env.HYBRID_SEARCH_ENABLED || (!bot.hybridActive && !bot.hybridShadow))
    return baseline;
  const captured = snapshot(bot);
  async function available(generation: string | null | undefined) {
    if (!generation) return null;
    const row = await hybridStore().generations.findOne({
      ...scope,
      generation,
      status: "verified",
    });
    return row && sameSnapshot(row.snapshot, captured) ? row : null;
  }
  async function current() {
    if (!sameSnapshot(snapshot(await scopedBot(scope)), captured))
      throw new AppError(
        "DEPENDENCY_UNAVAILABLE",
        "Knowledge changed during retrieval",
      );
  }
  async function query(
    generation: Generation,
    grounding = false,
    degraded?: () => void,
  ) {
    return retrieveHybrid(
      generation,
      text,
      async (message) => (await hybridEncoder(generation.model)).query(message),
      undefined,
      "hybrid",
      grounding,
      degraded,
    );
  }
  return {
    async search(request) {
      if (request.tenantId !== scope.tenantId || request.botId !== scope.botId)
        throw new AppError("FORBIDDEN");
      if (bot.hybridShadow && shadowCount < 8) {
        shadowCount++;
        setImmediate(() => {
          void available(bot.hybridShadow)
            .then(async (row) => {
              if (!row) return;
              await query(row);
              routeOutcomes.inc({ outcome: "shadow" });
            })
            .catch(() => routeOutcomes.inc({ outcome: "shadow_error" }))
            .finally(() => shadowCount--);
        });
      }
      request.signal?.throwIfAborted();
      const generation = await available(bot.hybridActive);
      if (generation && servingModels.has(generation.model)) {
        try {
          const results = await query(
            generation,
            request.grounding,
            request.degraded,
          );
          await current();
          routeOutcomes.inc({ outcome: "active" });
          return results.slice(
            0,
            Math.min(request.limit, request.grounding ? 15 : 3),
          );
        } catch (error) {
          if (!transient(error))
            throw new AppError(
              "DEPENDENCY_UNAVAILABLE",
              "Hybrid evidence could not be verified",
            );
          routeOutcomes.inc({ outcome: "fallback" });
        }
      }
      await current();
      if (bot.hybridActive) request.degraded?.();
      request.signal?.throwIfAborted();
      const results = await baseline.search(request);
      await current();
      return results;
    },
  };
}
