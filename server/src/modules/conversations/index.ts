import { groundedFormat, groundedHeader } from "../grounding/contracts.js";
import { Router } from "express";
import { rateLimit, ipKeyGenerator } from "express-rate-limit";
import { z } from "zod";
import { chat, type Providers } from "./service.js";
import { AppError } from "../../shared/errors.js";
import { keyOf } from "../../shared/http.js";
export type { Providers };
export function chatRoutes(providers: Providers) {
  const router = Router();
  const limit = (windowMs: number, count: number, includeIp = false) =>
    rateLimit({
      windowMs,
      limit: count,
      legacyHeaders: false,
      standardHeaders: true,
      keyGenerator: (req) =>
        (includeIp ? ipKeyGenerator(req.ip ?? "127.0.0.1") + ":" : "") +
        keyOf(req),
      handler: (_req, _res, next) => next(new AppError("RATE_LIMIT")),
    });
  router.post(
    "/botResponse",
    limit(86400000, 500),
    limit(3600000, 100, true),
    async (req, res) => {
      const { userMessage } = z
        .object({ userMessage: z.string().trim().min(1).max(8000) })
        .parse(req.body);
      const result = await chat(
        providers,
        keyOf(req),
        userMessage,
        req.get("X-Conversation-Token"),
        res.locals.timings,
        req.get(groundedHeader) === groundedFormat,
      );
      res
        .set("X-Conversation-Token", result.token)
        .status(201)
        .json({
          statusCode: 201,
          success: true,
          message: "bot response",
          data: result.reply,
          ...(result.meta ? { meta: result.meta } : {}),
        });
    },
  );
  return router;
}
