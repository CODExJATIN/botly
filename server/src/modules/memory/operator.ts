import { Router } from "express";
import { z } from "zod";
import { env } from "../../config/env.js";
import { AppError } from "../../shared/errors.js";
import { Bot } from "../bots/repository.js";
import { supportsLanguage } from "../grounding/profile.js";
import { operatorAuthorized } from "../hybrid/operator.js";
import { scopedBot } from "../hybrid/repository.js";

export function memoryRoutes() {
  const router = Router();
  if (!env.CONVERSATION_MEMORY_ENABLED) return router;
  const scope = z.object({ tenantId: z.string(), botId: z.string() });
  router.use((req, _res, next) => {
    if (!operatorAuthorized(req.get("authorization"), env.OPERATOR_TOKEN))
      throw new AppError("FORBIDDEN");
    next();
  });
  router.get("/:tenantId/:botId", async (req, res) => {
    const bot = await scopedBot(scope.parse(req.params));
    res.json({
      mode: bot.memoryMode ?? "off",
      provider: bot.memoryProvider ?? false,
    });
  });
  router.post("/:tenantId/:botId", async (req, res) => {
    const bot = await scopedBot(scope.parse(req.params));
    const { mode, provider } = z
      .object({
        mode: z.enum(["off", "shadow", "pilot"]),
        provider: z.boolean().default(false),
      })
      .strict()
      .parse(req.body);
    if (
      mode !== "off" &&
      (bot.groundingMode !== "pilot" || !supportsLanguage(bot.language))
    )
      throw new AppError(
        "CONFLICT",
        "Conversation memory requires a supported grounding pilot",
      );
    if (provider && (mode !== "pilot" || !env.CONVERSATION_REWRITE_VENDOR))
      throw new AppError(
        "CONFLICT",
        "No rewrite provider is configured for this pilot",
      );
    const result = await Bot.updateOne(
      {
        _id: bot._id,
        ownerid: bot.ownerid,
        configVersion: bot.configVersion ?? { $exists: false },
      },
      {
        $set: { memoryMode: mode, memoryProvider: provider },
        $inc: { configVersion: 1 },
      },
    );
    if (!result.matchedCount)
      throw new AppError("CONFLICT", "Bot configuration changed");
    res.json({ mode, provider });
  });
  return router;
}
