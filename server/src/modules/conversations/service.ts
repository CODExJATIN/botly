import { createHash, randomBytes } from "node:crypto";
import { bots } from "../bots/index.js";
import {
  answer,
  createRetriever,
  type EmbeddingProvider,
  type LLMProvider,
} from "../rag/index.js";
import { AppError } from "../../shared/errors.js";
import { recent, record } from "./repository.js";
export type Providers = {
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
  const bot = await bots.byKey(apikey);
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
  const { response, embedding } = await answer(
    {
      encoder: providers.encoder,
      retriever: createRetriever(sources),
      generator: providers.generator(bot.model),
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
