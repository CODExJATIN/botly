import { env } from "../../config/env.js";
import type { ChatBot } from "../bots/repository.js";
import { validateAnswer } from "../grounding/citations.js";
import type { GroundingDeps, GroundingInput } from "../grounding/pipeline.js";
import { candidates, restricted } from "../grounding/policy.js";
import { profile } from "../grounding/profile.js";
import {
  embeddingVersions,
  lexicalVersion,
  snapshot,
} from "../hybrid/contracts.js";
import { localRewrite } from "../memory/rewrite.js";
import type { Source } from "../rag/contracts.js";
import { hydrate, refsFor } from "./evidence.js";
import {
  answerEntry,
  canonicalQuery,
  type deliveryCache,
  deliveryKey,
  references,
  vector,
} from "./cache.js";
import { deliveryEvents } from "./metrics.js";

export function cachedGrounding(
  cache: ReturnType<typeof deliveryCache> | undefined,
  bot: ChatBot,
  model: string,
  manual: Source[],
  input: GroundingInput,
  deps: GroundingDeps,
  onCommit: (write: () => Promise<void>) => void,
) {
  if (!cache || !env.DELIVERY_CACHE_ENABLED || !bot.deliveryCache) return;
  const query = canonicalQuery(input.message);
  if (
    input.resolved ||
    input.memoryOutcome ||
    input.history.length ||
    restricted(input.message, input.topics) ||
    localRewrite(input.message, []).outcome !== "standalone" ||
    !bot.deliveryFaqs?.includes(query)
  ) {
    deliveryEvents.inc({ operation: "answer", result: "bypass" });
    return;
  }
  const scope = { tenantId: input.tenantId, botId: input.botId };
  const key = deliveryKey(
    { ...scope, env: env.NODE_ENV },
    {
      knowledge: snapshot(bot),
      config: bot.configVersion,
      grounding: profile.version,
      index: bot.hybridActive,
      verified: bot.verifiedIndex,
      collection: env.QDRANT_COLLECTION,
      model,
      provider: env.LLM_PROVIDER,
      modelOverrides: [
        env.GEMINI_MODEL,
        env.MISTRAL_MODEL,
        env.OPENROUTER_MODEL,
      ],
      fallback: env.DELIVERY_FALLBACK_ENABLED,
      embedding: embeddingVersions.minilm,
      lexical: lexicalVersion,
    },
    query,
  );
  const encoder = deps.encoder;
  const retrieval = deps.retriever;
  let degraded = false;
  const markDegraded = () => {
    degraded = true;
  };
  deps.degraded = markDegraded;
  deps.encoder = {
    embedBatch: encoder.embedBatch.bind(encoder),
    async embed() {
      const hit = await cache.get("embedding", key, vector);
      if (hit) return hit;
      return cache.coalesce("embedding", key, async () => {
        const embedding = await encoder.embed(query);
        await deps.fresh();
        await cache.set("embedding", key, vector.parse(embedding));
        return embedding;
      });
    },
  };
  deps.retriever = {
    async search(request) {
      const hit = await cache.get("retrieval", key, references);
      if (hit) {
        const rows = await hydrate(scope, bot, manual, hit);
        if (rows) return rows;
      }
      const load = async () => {
        let incomplete = false;
        const rows = await retrieval.search({
          ...request,
          degraded() {
            incomplete = true;
          },
        });
        await deps.fresh();
        if (!incomplete && rows.length) {
          const entry = references.safeParse(refsFor(rows));
          if (entry.success) await cache.set("retrieval", key, entry.data);
        }
        return { rows, incomplete };
      };
      // Keep a streaming client's cancellation scoped to its own retrieval.
      const { rows, incomplete } = request.signal
        ? await load()
        : await cache.coalesce("retrieval", key, load);
      if (incomplete) markDegraded();
      return rows;
    },
  };
  deps.verified = (completion, rows, embedding) => {
    if (degraded) return;
    const entry = answerEntry.safeParse({
      completion,
      evidence: refsFor(rows),
      embedding,
    });
    if (entry.success)
      onCommit(async () => {
        await deps.fresh();
        await cache.set("answer", key, entry.data);
      });
  };
  return {
    degrade: markDegraded,
    async answer() {
      const hit = await cache.get("answer", key, answerEntry);
      if (!hit) return;
      await deps.fresh();
      const rows = await hydrate(scope, bot, manual, hit.evidence);
      if (!rows || candidates(query, rows, input.topics).length !== rows.length)
        return;
      const evidence = (await deps.decorate(rows)).map((row, index) => ({
        ...row,
        id: "e" + (index + 1),
      }));
      const verified = validateAnswer(hit.completion, evidence, input.topics);
      await deps.fresh();
      if (verified)
        return {
          ...verified,
          model: "verified-cache",
          embedding: hit.embedding,
          hits: rows.length,
          invalid: 0,
        };
    },
  };
}
