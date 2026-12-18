import {
  groundedAnswer,
  shadowGrounding,
  type GroundingDeps,
} from "../grounding/pipeline.js";
import { sourceLabels } from "../grounding/sources.js";
import { supportsLanguage } from "../grounding/profile.js";
import { localReranker } from "../grounding/reranker.js";
import { groundingOutcomes, invalidCitations } from "../grounding/metrics.js";
import { sameSnapshot, snapshot } from "../hybrid/contracts.js";
import { scopedBot } from "../hybrid/repository.js";
import type { GroundedMeta, Reranker } from "../grounding/contracts.js";
import { hybridRetrieval } from "../hybrid/search.js";
import { env } from "../../config/env.js";
import { publishedRetrieval } from "../ingestion/publication.js";
import { retrieval } from "../../infrastructure/rollout.js";
import type { Runtime } from "../../infrastructure/runtime.js";
import type { cache } from "../../infrastructure/cache.js";
import { createHash, randomBytes } from "node:crypto";
import { bots } from "../bots/index.js";
import {
  answer,
  type EmbeddingProvider,
  type LLMProvider,
} from "../rag/index.js";
import { AppError } from "../../shared/errors.js";
import { recent, record } from "./repository.js";
export type Providers = {
  runtime?: Runtime;
  reranker?: Reranker;
  cache?: ReturnType<typeof cache>;
  encoder: EmbeddingProvider;
  generator: (name: string) => LLMProvider;
};
let local: ReturnType<typeof localReranker> | undefined;
export async function chat(
  providers: Providers,
  apikey: string,
  message: string,
  credential: string | undefined,
  timings: Record<string, number>,
  rich = false,
) {
  const start = performance.now();
  const bot = await bots.byKey(apikey, !!providers.cache);
  if (!bot?.ownerid || !bot._id) throw new AppError("BOT_NOT_FOUND");
  if (credential !== undefined && !/^[a-f0-9]{64}$/.test(credential))
    throw new AppError("FORBIDDEN");
  const token = credential ?? randomBytes(32).toString("hex");
  const scope = { botId: String(bot._id), tenantId: String(bot.ownerid) };
  const conversationHash = createHash("sha256")
    .update([scope.tenantId, scope.botId, token].join(":"))
    .digest("hex");
  const filter = { apikey, conversationHash };
  const previous = credential ? await recent(filter) : null;
  if (credential && !previous) throw new AppError("FORBIDDEN");
  const history =
    previous?.chathistory.map((c) => c.sender + ": " + c.content) ?? [];
  const sources = bot.websitecontext.map((ctx, i) => ({
    ...scope,
    id: String(ctx._id ?? i),
    input: ctx.input,
    output: ctx.output,
    embedding: ctx.embedding,
  }));
  const partition = {
    ...scope,
    knowledgeVersion: bot.knowledgeVersion ?? 0,
    embeddingVersion: "minilm-v1" as const,
  };
  const model = providers.cache
    ? await providers.cache.resolve(partition, bot.configVersion ?? 0, () =>
        bots.model(apikey, bot),
      )
    : bot.model;
  const legacy = retrieval(
    providers.runtime,
    partition,
    sources,
    bot.verifiedIndex,
  );
  const baseline =
    env.INGESTION_V2_ENABLED && bot.ingestionVersion
      ? publishedRetrieval(
          scope,
          bot.ingestionVersion,
          bot.ingestionDeleted ?? [],
          legacy,
        )
      : legacy;
  const retriever = hybridRetrieval(scope, bot, message, baseline);
  const input = {
    ...scope,
    instructions: bot.prompt,
    message,
    history,
    topics: bot.restrictedtopics ?? [],
  };
  const generator = () => providers.generator(model);
  const enabled =
    env.GROUNDING_ENABLED &&
    supportsLanguage(bot.language) &&
    bot.groundingMode !== "off";
  let meta: GroundedMeta | undefined;
  let response: { text: string; model: string };
  let embedding: number[];
  let deps: GroundingDeps | undefined;
  if (
    enabled &&
    (bot.groundingMode === "pilot" || bot.groundingMode === "shadow")
  ) {
    const captured = snapshot(bot);
    deps = {
      encoder: providers.encoder,
      retriever,
      generator,
      reranker:
        providers.reranker ??
        (local ??= localReranker(env.GROUNDING_MODEL_PATH)),
      decorate: (evidence) =>
        sourceLabels(scope, captured.imported, captured.deleted, evidence),
      async fresh() {
        const current = await scopedBot(scope);
        if (
          !sameSnapshot(snapshot(current), captured) ||
          (current.configVersion ?? 0) !== (bot.configVersion ?? 0) ||
          current.hybridActive !== bot.hybridActive ||
          current.groundingMode !== bot.groundingMode ||
          !supportsLanguage(current.language)
        )
          throw new AppError(
            "DEPENDENCY_UNAVAILABLE",
            "Knowledge or policy changed during the answer",
          );
      },
    };
  }
  if (bot.groundingMode === "pilot" && deps) {
    try {
      const result = await groundedAnswer(deps, input, timings);
      groundingOutcomes.inc({ mode: "pilot", outcome: result.meta.outcome });
      invalidCitations.inc(result.invalid);
      if (!rich && result.hits === 0 && result.meta.outcome === "abstain")
        throw new AppError("NOT_FOUND", "No matching knowledge");
      response = result;
      embedding = result.embedding;
      meta = result.meta;
    } catch (error) {
      groundingOutcomes.inc({ mode: "pilot", outcome: "error" });
      throw error;
    }
  } else {
    if (deps)
      shadowGrounding(deps, input, (outcome) =>
        groundingOutcomes.inc({ mode: "shadow", outcome }),
      );
    ({ response, embedding } = await answer(
      {
        encoder: providers.encoder,
        retriever,
        generator: generator(),
      },
      input,
      timings,
    ));
  }
  await record(filter, {
    message,
    reply: response.text,
    embedding,
    model: response.model,
    elapsed: performance.now() - start,
  });
  return { token, reply: response.text, ...(rich && meta ? { meta } : {}) };
}
