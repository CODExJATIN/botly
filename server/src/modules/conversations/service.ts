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
  const { response, embedding } = await answer(
    {
      encoder: providers.encoder,
      retriever: hybridRetrieval(scope, bot, message, baseline),
      generator: providers.generator(model),
    },
    { ...scope, instructions: bot.prompt, message, history },
    timings,
  );
  await record(filter, {
    message,
    reply: response.text,
    embedding,
    model: response.model,
    elapsed: performance.now() - start,
  });
  return { token, reply: response.text };
}
