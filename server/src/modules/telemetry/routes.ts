import { Router } from "express";
import { z } from "zod";
import { env } from "../../config/env.js";
import { Bot } from "../bots/repository.js";
import { AppError } from "../../shared/errors.js";
import { periods } from "./settings.js";
import { rollup } from "./store.js";

export function telemetryRoutes() {
  const router = Router();
  router.get("/bots/:botId/rag-analytics", async (req, res) => {
    if (!env.RAG_ANALYTICS_ENABLED || !/^[a-f0-9]{24}$/i.test(req.params.botId))
      throw new AppError("NOT_FOUND");
    const scope = {
      tenantId: req.user.id,
      botId: req.params.botId.toLowerCase(),
    };
    if (!(await Bot.exists({ _id: scope.botId, ownerid: scope.tenantId })))
      throw new AppError("NOT_FOUND");
    const period = z.enum(periods).default("24h").parse(req.query.period);
    res.json(await rollup(scope, period));
  });
  return router;
}
