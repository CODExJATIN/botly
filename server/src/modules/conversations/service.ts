import {
  groundedAnswer,
  shadowGrounding,
  type GroundingDeps,
} from "../grounding/pipeline.js";
import { sourceLabels } from "../grounding/sources.js";
import { supportsLanguage } from "../grounding/profile.js";
import { configuredReranker } from "../grounding/reranker.js";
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
import { bots } from "../bots/index.js";
import {
  answer,
  type EmbeddingProvider,
  type LLMProvider,
} from "../rag/index.js";
import { AppError } from "../../shared/errors.js";
import { controlLegacy, legacyHash, recent, record } from "./repository.js";
import {
  control,
  openSession,
  scopeOf,
  tokenFor,
  withTurn,
} from "../memory/session.js";
import { context } from "../memory/context.js";
import { active, Conversations, hash } from "../memory/store.js";
import { route, type RewriteProvider } from "../memory/rewrite.js";
import { memoryEvents } from "../memory/metrics.js";
import type { ChatBot } from "../bots/repository.js";
export type Providers = {
  runtime?: Runtime;
  reranker?: Reranker;
  rewriteProvider?: RewriteProvider;
  cache?: ReturnType<typeof cache>;
  encoder: EmbeddingProvider;
  generator: (name: string) => LLMProvider;
};
export async function chat(
  providers: Providers,
  apikey: string,
  message: string,
  credential: string | undefined,
  timings: Record<string, number>,
  rich = false,
  idempotency?: string,
) {
  const start = performance.now();
  const bot = await bots.byKey(apikey, !!providers.cache);
  if (!bot?.ownerid || !bot._id) throw new AppError("BOT_NOT_FOUND");
  const token = tokenFor(credential);
  const scope = scopeOf(bot);
  const conversationHash = legacyHash(scope, token);
  const filter = { apikey, conversationHash };
  const started = performance.now();
  const { session, mode } = await openSession(
    bot,
    apikey,
    token,
    !!credential,
    conversationHash,
  );
  timings.conversation = performance.now() - started;
  if (!session) {
    if (idempotency)
      throw new AppError(
        "VALIDATION_ERROR",
        "Idempotency requires a durable conversation",
      );
    const previous = credential ? await recent(filter) : null;
    if (credential && !previous) throw new AppError("FORBIDDEN");
    const history =
      previous?.chathistory.map((c) => c.sender + ": " + c.content) ?? [];
    const answer = await respond(
      providers,
      bot,
      apikey,
      message,
      history,
      timings,
      rich,
    );
    await record(filter, {
      message,
      ...answer,
      elapsed: performance.now() - start,
    });
    return {
      token,
      reply: answer.reply,
      ...(rich && answer.meta ? { meta: answer.meta } : {}),
    };
  }

  const { turn, committed } = await withTurn(
    session,
    apikey,
    message,
    rich,
    hash([
      snapshot(bot),
      bot.configVersion,
      bot.hybridActive,
      bot.groundingMode,
      mode,
    ]),
    idempotency,
    async () => {
      let resolution: Awaited<ReturnType<typeof route>> | undefined;
      let history: string[] = [];
      if (mode === "pilot") {
        const rows = await context(session, providers.runtime?.memoryCache);
        resolution = await route(
          message,
          rows,
          bot.restrictedtopics ?? [],
          bot.memoryProvider ? providers.rewriteProvider : undefined,
        );
        memoryEvents.inc({ operation: "pilot", result: resolution.outcome });
      } else {
        const current = await Conversations.findOne({
          _id: session._id,
          revision: session.revision,
          ...active(new Date()),
        })
          .select({ turns: { $slice: -3 } })
          .lean();
        history =
          current?.turns.flatMap((row) => [
            "user: " + row.message,
            "bot: " + row.reply,
          ]) ?? [];
        if (mode === "shadow")
          observeShadow(
            message,
            session,
            bot.restrictedtopics ?? [],
            providers.runtime,
          );
      }
      const answer = await respond(
        providers,
        bot,
        apikey,
        message,
        history,
        timings,
        rich,
        resolution,
      );
      return { message, ...answer, duration: performance.now() - start };
    },
  );
  if (committed && mode === "pilot")
    void providers.runtime?.summaries?.schedule({
      id: session._id,
      revision: turn.revision,
    });
  return {
    token,
    reply: turn.reply,
    ...(rich && turn.meta ? { meta: turn.meta } : {}),
  };
}

let shadowWork = 0;
function observeShadow(
  message: string,
  session: import("../memory/store.js").Session,
  topics: string[],
  runtime?: Runtime,
) {
  if (shadowWork >= 2) return;
  shadowWork++;
  setImmediate(() => {
    void context(session, runtime?.memoryCache)
      .then((rows) => route(message, rows, topics))
      .then(
        (result) =>
          memoryEvents.inc({ operation: "shadow", result: result.outcome }),
        () => memoryEvents.inc({ operation: "shadow", result: "error" }),
      )
      .finally(() => shadowWork--);
  });
}

export async function closeConversation(
  apikey: string,
  token: string | undefined,
  deletion: boolean,
  runtime?: Runtime,
) {
  if (await control(apikey, token, deletion, runtime)) return;
  const bot = await bots.byKey(apikey);
  if (
    !bot ||
    !token ||
    !(await controlLegacy(
      { apikey, conversationHash: legacyHash(scopeOf(bot), token) },
      deletion,
    ))
  )
    throw new AppError("CONVERSATION_RESTART");
}

async function respond(
  providers: Providers,
  bot: ChatBot,
  apikey: string,
  message: string,
  history: string[],
  timings: Record<string, number>,
  rich: boolean,
  resolution?: Awaited<ReturnType<typeof route>>,
) {
  const scope = scopeOf(bot);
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
  const resolved =
    resolution?.outcome === "resolved" ? resolution.query : undefined;
  const retriever = hybridRetrieval(scope, bot, resolved ?? message, baseline);
  const memoryOutcome =
    resolution?.outcome === "restricted" || resolution?.outcome === "clarify"
      ? resolution.outcome
      : undefined;
  const input = {
    ...scope,
    instructions: bot.prompt,
    message,
    resolved,
    memoryOutcome,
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
        providers.reranker ?? configuredReranker(env.GROUNDING_MODEL_PATH),
      decorate: (evidence) =>
        sourceLabels(scope, captured.imported, captured.deleted, evidence),
      async fresh() {
        const current = await scopedBot(scope);
        if (
          !sameSnapshot(snapshot(current), captured) ||
          (current.configVersion ?? 0) !== (bot.configVersion ?? 0) ||
          current.hybridActive !== bot.hybridActive ||
          current.groundingMode !== bot.groundingMode ||
          current.apikey !== apikey ||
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
  return { reply: response.text, model: response.model, embedding, meta };
}
