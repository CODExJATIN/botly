import { Router } from "express";
import { z } from "zod";
import { env } from "../../config/env.js";
import { AppError } from "../../shared/errors.js";
import { Bot } from "../bots/repository.js";
import { operatorAuthorized } from "../hybrid/operator.js";
import { scopedBot } from "../hybrid/repository.js";
import { profile, supportsLanguage } from "./profile.js";
import { configuredReranker } from "./reranker.js";

export function groundingRoutes() {
  const router = Router();
  if (!env.GROUNDING_ENABLED) return router;
  router.use((req, _res, next) => {
    if (!operatorAuthorized(req.get("authorization"), env.OPERATOR_TOKEN))
      throw new AppError("FORBIDDEN");
    next();
  });
  const scope = z.object({ tenantId: z.string(), botId: z.string() });
  const path = "/:tenantId/:botId";
  router.get(path, async (req, res) => {
    const bot = await scopedBot(scope.parse(req.params));
    res.json({
      mode: bot.groundingMode ?? "off",
      profile: profile.version,
      supported: supportsLanguage(bot.language),
    });
  });
  router.post(path, async (req, res) => {
    const bot = await scopedBot(scope.parse(req.params));
    const { mode } = z
      .object({ mode: z.enum(["off", "shadow", "pilot"]) })
      .strict()
      .parse(req.body);
    if (mode !== "off") {
      if (!supportsLanguage(bot.language))
        throw new AppError(
          "CONFLICT",
          "Bot language has no approved grounding profile",
        );
      await configuredReranker(env.GROUNDING_MODEL_PATH).rank(
        "Can I open a support ticket?",
        [
          {
            id: "warmup",
            input: "Opening a support ticket",
            output: "Contact the support desk.",
            score: 1,
          },
        ],
      );
    }
    const result = await Bot.updateOne(
      {
        _id: bot._id,
        ownerid: bot.ownerid,
        configVersion: bot.configVersion ?? { $exists: false },
      },
      { $set: { groundingMode: mode }, $inc: { configVersion: 1 } },
    );
    if (!result.matchedCount)
      throw new AppError("CONFLICT", "Bot configuration changed");
    res.json({ mode, profile: profile.version });
  });
  return router;
}
