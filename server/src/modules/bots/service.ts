import { revokeCredential } from "../memory/store.js";
import { randomUUID } from "node:crypto";
import { AppError } from "../../shared/errors.js";
import { analytics } from "../dashboard/index.js";
import { parse, prompt, type BotInput } from "../knowledge/index.js";
import { bots } from "./repository.js";
export type Encoder = { embedBatch(texts: string[]): Promise<number[][]> };
function missing(): never {
  throw new AppError("BOT_NOT_FOUND");
}
export async function checkOwner(owner: string, key: string) {
  if (!(await bots.owns(owner, key))) missing();
}
export async function rotate(owner: string, key: string) {
  const bot = await bots.byKey(key);
  if (!bot || String(bot.ownerid) !== owner) missing();
  const scope = { tenantId: owner, botId: String(bot._id) };
  // Fence existing summary and turn work before replacing the key, then
  // catch sessions admitted concurrently under the previous credential.
  await revokeCredential(scope, key);
  const next = randomUUID();
  if (!(await bots.update(owner, key, { apikey: next }))) missing();
  await Promise.all([
    analytics.rotate(key, next),
    revokeCredential(scope, key),
  ]);
  return next;
}
async function enrich(input: unknown, encoder: Encoder) {
  const entries = parse(input);
  const embeddings = await encoder.embedBatch(entries.map((e) => e.input));
  return entries.map((entry, i) => ({ ...entry, embedding: [embeddings[i]] }));
}
export async function create(
  ownerid: string,
  data: BotInput,
  encoder: Encoder,
) {
  const websitecontext = await enrich(
    data.manualContext?.length
      ? data.manualContext
      : data.jsonContext || data.csvContext,
    encoder,
  );
  const result = await bots.create({
    ownerid,
    websitecontext,
    apikey: randomUUID(),
    prompt: prompt(data),
    botname: data.botName,
    bottype: data.botType,
    language: data.language,
    model: data.model,
    description: data.description,
    targetaudience: data.targetAudience,
    responsestyle: data.responseStyle,
    capabilities: data.capabilities,
    restrictedtopics: data.restrictedTopics,
    websiteurl: data.websiteUrl,
  });
  return result.apikey;
}
export async function append(
  owner: string,
  key: string,
  input: unknown,
  encoder: Encoder,
) {
  await checkOwner(owner, key);
  const result = await bots.append(owner, key, await enrich(input, encoder));
  if (!result.matchedCount) missing();
  return {};
}
export async function update(
  owner: string,
  key: string,
  fields: Record<string, unknown>,
) {
  return (await bots.update(owner, key, fields)) ?? missing();
}
