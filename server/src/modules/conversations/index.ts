import { protocol } from "../delivery/contracts.js";
import { stream } from "../delivery/stream.js";
import type { Request } from "express";
import { groundedFormat, groundedHeader } from "../grounding/contracts.js";
import { Router } from "express";
import { rateLimit, ipKeyGenerator } from "express-rate-limit";
import { z } from "zod";
import {
  chat,
  closeConversation,
  streamingAvailable,
  type Providers,
} from "./service.js";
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
  function input(req: Request) {
    const { userMessage } = z
      .object({ userMessage: z.string().trim().min(1).max(8000) })
      .parse(req.body);
    const credential = req.get("X-Conversation-Token");
    const idempotency = req.get("Idempotency-Key");
    if (
      idempotency !== undefined &&
      (!credential || !/^[\w.-]{1,128}$/.test(idempotency))
    )
      throw new AppError(
        "VALIDATION_ERROR",
        "Provide a valid idempotency key and conversation token",
      );
    return { userMessage, credential, idempotency };
  }
  const daily = limit(86400000, 500);
  const hourly = limit(3600000, 100, true);
  router.get("/delivery", limit(3600000, 200, true), async (req, res) => {
    res.json({
      stream: (await streamingAvailable(keyOf(req))) ? protocol : null,
    });
  });
  router.post("/botResponse/stream", daily, hourly, async (req, res) => {
    const { userMessage, credential, idempotency } = input(req);
    const key = keyOf(req);
    await stream(res, async (delivery) => {
      const result = await chat(
        providers,
        key,
        userMessage,
        credential,
        res.locals.timings,
        true,
        idempotency,
        delivery,
      );
      if (!result.meta) throw new AppError("DEPENDENCY_UNAVAILABLE");
      return { token: result.token, reply: result.reply, meta: result.meta };
    });
  });
  router.post("/botResponse", daily, hourly, async (req, res) => {
    const { userMessage, credential, idempotency } = input(req);
    const result = await chat(
      providers,
      keyOf(req),
      userMessage,
      credential,
      res.locals.timings,
      req.get(groundedHeader) === groundedFormat,
      idempotency,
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
  });
  router.post(
    "/conversation/reset",
    limit(3600000, 100, true),
    async (req, res) => {
      await closeConversation(
        keyOf(req),
        req.get("X-Conversation-Token"),
        false,
        providers.runtime,
      );
      res.sendStatus(204);
    },
  );
  router.delete(
    "/conversation",
    limit(3600000, 100, true),
    async (req, res) => {
      await closeConversation(
        keyOf(req),
        req.get("X-Conversation-Token"),
        true,
        providers.runtime,
      );
      res.sendStatus(204);
    },
  );
  return router;
}
