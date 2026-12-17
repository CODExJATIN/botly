import { connect, disconnect } from "../dist/config/database.js";
import { env } from "../dist/config/env.js";
import { Bot } from "../dist/modules/bots/repository.js";
import { runtime } from "../dist/infrastructure/runtime.js";
import { pilot } from "../dist/infrastructure/rollout.js";
const [ownerid, _id] = process.argv.slice(2);
if (!ownerid || !_id || !env.QDRANT_ENABLED)
  throw Error("Require tenant and bot IDs and enabled Qdrant");
const services = runtime(env);
try {
  await connect();
  const bot = await Bot.findOne({ ownerid, _id }).lean();
  if (!bot) throw Error("No matching bot");
  const scope = {
    tenantId: String(bot.ownerid),
    botId: String(bot._id),
    knowledgeVersion: bot.knowledgeVersion ?? 0,
    embeddingVersion: "minilm-v1",
  };
  const verifiedIndex = await pilot(
    services,
    scope,
    bot.websitecontext.map((row, i) => ({
      ...scope,
      id: String(row._id ?? i),
      input: row.input,
      output: row.output,
      embedding: row.embedding,
    })),
  );
  const result = await Bot.updateOne(
    {
      ownerid,
      _id,
      knowledgeVersion: bot.knowledgeVersion ?? { $exists: false },
    },
    { $set: { verifiedIndex } },
  );
  if (!result.matchedCount) throw Error("Knowledge changed");
  console.log("Pilot verified");
} finally {
  services.close();
  await disconnect();
}
