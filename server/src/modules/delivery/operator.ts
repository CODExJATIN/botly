import { Router } from "express";
import { z } from "zod";
import { env } from "../../config/env.js";
import { AppError } from "../../shared/errors.js";
import { Bot } from "../bots/repository.js";
import { supportsLanguage } from "../grounding/profile.js";
import { operatorAuthorized } from "../hybrid/operator.js";
import { scopedBot } from "../hybrid/repository.js";
import { canonicalQuery } from "./cache.js";
import { selectVendor, vendor } from "./settings.js";

const scope = z.object({ tenantId: z.string(), botId: z.string() });
const selection = z
  .object({
    stream: z.boolean().optional(),
    cache: z.boolean().optional(),
    faqs: z.array(z.string().trim().min(1).max(800)).max(128).optional(),
    secondary: vendor.nullable().optional(),
    audit: z
      .string()
      .regex(/^[\w./-]{1,120}$/)
      .optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0);

export function deliveryRoutes() {
  const router = Router();
  router.use((req, _res, next) => {
    if (!operatorAuthorized(req.get("authorization"), env.OPERATOR_TOKEN))
      throw new AppError("FORBIDDEN");
    next();
  });
  router.get("/:tenantId/:botId", async (req, res) => {
    const bot = await scopedBot(scope.parse(req.params));
    res.json({
      stream: !!bot.deliveryStream,
      cache: !!bot.deliveryCache,
      faqs: bot.deliveryFaqs ?? [],
      secondary: bot.deliveryFallback ?? null,
      approvedSecondary: bot.deliverySecondary ?? null,
    });
  });
  router.post("/:tenantId/:botId", async (req, res) => {
    const bot = await scopedBot(scope.parse(req.params));
    const options = selection.parse(req.body);
    if (
      (options.stream || options.cache || options.secondary) &&
      (bot.groundingMode !== "pilot" || !supportsLanguage(bot.language))
    )
      throw new AppError(
        "CONFLICT",
        "Delivery requires a supported grounding pilot",
      );
    if (
      (options.stream && !env.DELIVERY_STREAM_ENABLED) ||
      (options.cache && !env.DELIVERY_CACHE_ENABLED) ||
      (options.secondary && !env.DELIVERY_FALLBACK_ENABLED)
    )
      throw new AppError("CONFLICT", "Delivery feature is disabled");
    if (options.secondary) {
      const keys = {
        gemini: env.GEMINI_API_KEY,
        mistral: env.MISTRAL_API_KEY,
        openrouter: env.OPENROUTER_API_KEY,
      };
      if (
        !options.audit ||
        options.secondary !== bot.deliverySecondary ||
        options.secondary === selectVendor(env.LLM_PROVIDER, bot.model) ||
        !keys[options.secondary]
      )
        throw new AppError(
          "CONFLICT",
          "Secondary requires tenant approval, a credential and audit reference",
        );
    }
    const flags = {
      deliveryStream: options.stream ?? bot.deliveryStream ?? false,
      deliveryCache: options.cache ?? bot.deliveryCache ?? false,
      deliveryFaqs: options.faqs
        ? [...new Set(options.faqs.map(canonicalQuery))]
        : bot.deliveryFaqs,
      deliveryFallback:
        options.secondary === undefined
          ? bot.deliveryFallback
          : options.secondary,
      ...(options.secondary ? { deliveryAudit: options.audit } : {}),
    };
    const update = await Bot.updateOne(
      {
        _id: bot._id,
        ownerid: bot.ownerid,
        configVersion: bot.configVersion ?? { $exists: false },
      },
      { $set: flags, $inc: { configVersion: 1 } },
    );
    if (!update.matchedCount)
      throw new AppError("CONFLICT", "Bot configuration changed");
    res.json({
      stream: flags.deliveryStream,
      cache: flags.deliveryCache,
      secondary: flags.deliveryFallback ?? null,
    });
  });
  return router;
}

export function deliveryApprovalRoutes() {
  const router = Router();
  router.post("/bots/:botId/delivery-provider", async (req, res) => {
    const ids = scope.parse({ tenantId: req.user.id, botId: req.params.botId });
    const bot = await scopedBot(ids);
    const { secondary } = z
      .object({ secondary: vendor.nullable() })
      .strict()
      .parse(req.body);
    const update = await Bot.updateOne(
      {
        _id: bot._id,
        ownerid: bot.ownerid,
        configVersion: bot.configVersion ?? { $exists: false },
      },
      {
        $set: { deliverySecondary: secondary },
        $unset: { deliveryFallback: 1, deliveryAudit: 1 },
        $inc: { configVersion: 1 },
      },
    );
    if (!update.matchedCount)
      throw new AppError("CONFLICT", "Bot configuration changed");
    res.json({ approvedSecondary: secondary });
  });
  return router;
}
