import { timingSafeEqual } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { env } from "../../config/env.js";
import { AppError } from "../../shared/errors.js";
import { Bot } from "../bots/repository.js";
import { exclusive } from "../ingestion/admission.js";
import {
  modelName,
  sameSnapshot,
  snapshot,
  type Generation,
} from "./contracts.js";
import { hybridStore, scopedBot, snapshotFilter } from "./repository.js";
import { enqueue, identityOf, lockName } from "./backfill.js";
import type { Scope } from "../rag/contracts.js";

export function operatorAuthorized(
  header: string | undefined,
  token: string | undefined,
) {
  if (!token) return false;
  const actual = Buffer.from(header ?? "");
  const expected = Buffer.from("Bearer " + token);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
const mode = z.enum(["off", "shadow", "pilot", "expanded", "rollback"]);
type Mode = z.infer<typeof mode>;
const view = (row: Generation) => ({
  generation: row.generation,
  model: row.model,
  status: row.status,
  checkpoint: row.checkpoint,
  count: row.count,
  attempts: row.attempts,
  error: row.error ?? null,
  createdAt: row.createdAt,
});
async function eligible(
  scope: Scope,
  generation: string | undefined | null,
  current: ReturnType<typeof snapshot>,
) {
  const row = generation
    ? await hybridStore().generations.findOne({
        ...scope,
        generation,
        status: "verified",
      })
    : null;
  if (!row || !sameSnapshot(row.snapshot, current))
    throw new AppError("CONFLICT", "No verified index for this snapshot");
  return row;
}
export async function setRollout(
  scope: Scope,
  action: Mode,
  generation?: string,
) {
  return exclusive(lockName(scope), async () => {
    const bot = await scopedBot(scope);
    const captured = snapshot(bot);
    let active = bot.hybridActive ?? null;
    let previous = bot.hybridPrevious ?? null;
    let shadow = bot.hybridShadow ?? null;
    let rollout = bot.hybridRollout ?? "pilot";
    if (action === "off") {
      active = null;
      shadow = null;
    } else if (action === "shadow") {
      shadow = (await eligible(scope, generation, captured)).generation;
    } else {
      const row = await eligible(
        scope,
        action === "rollback" ? previous : generation,
        captured,
      );
      if (row.model === "e5" && !env.HYBRID_E5_ACTIVATION_ENABLED)
        throw new AppError("CONFLICT", "E5 activation is disabled");
      if (row.generation !== active) {
        previous = active;
        active = row.generation;
      }
      shadow = null;
      rollout = action === "expanded" ? "expanded" : "pilot";
    }
    const result = await Bot.updateOne(snapshotFilter(bot), {
      $set: {
        hybridActive: active,
        hybridPrevious: previous,
        hybridShadow: shadow,
        hybridRollout: rollout,
      },
    });
    if (!result.matchedCount)
      throw new AppError("CONFLICT", "Knowledge changed during activation");
    return { active, previous, shadow, rollout };
  });
}

export function hybridRoutes() {
  const router = Router();
  if (!env.HYBRID_SEARCH_ENABLED) return router;
  router.use((req, _res, next) => {
    if (!operatorAuthorized(req.get("authorization"), env.OPERATOR_TOKEN))
      throw new AppError("FORBIDDEN");
    next();
  });
  const base = "/:tenantId/:botId";
  const scope = (params: Record<string, string | string[]>): Scope => ({
    tenantId: z.string().parse(params.tenantId),
    botId: z.string().parse(params.botId),
  });
  router.get(base, async (req, res) => {
    const s = scope(req.params);
    const bot = await scopedBot(s);
    const captured = snapshot(bot);
    const recent = await hybridStore()
      .generations.find(s)
      .sort({ createdAt: -1 })
      .limit(30)
      .toArray();
    const active =
      recent.find((row) => row.generation === bot.hybridActive) ??
      (await hybridStore().generations.findOne({
        ...s,
        generation: bot.hybridActive ?? "",
      }));
    res.json({
      active:
        active?.status === "verified" && sameSnapshot(active.snapshot, captured)
          ? active.generation
          : null,
      shadow: bot.hybridShadow ?? null,
      previous: bot.hybridPrevious ?? null,
      jobs: recent.map(view),
    });
  });
  router.post(base + "/reindex", async (req, res) => {
    const { model } = z.object({ model: modelName }).strict().parse(req.body);
    res.status(202).json(await enqueue(scope(req.params), model));
  });
  router.post(base + "/retry/:generation", async (req, res) => {
    const s = scope(req.params);
    const generation = z.string().uuid().parse(req.params.generation);
    const replacement = await exclusive(lockName(s), async () => {
      const bot = await scopedBot(s);
      const { generations } = hybridStore();
      const row = await generations.findOne({
        ...s,
        generation,
        status: "failed",
      });
      if (!row) throw new AppError("NOT_FOUND");
      if (!sameSnapshot(row.snapshot, snapshot(bot))) return row.model;
      if (
        await generations.findOne({
          ...s,
          status: { $in: ["pending", "building"] },
        })
      )
        throw new AppError("CONFLICT");
      await generations.updateOne(
        { ...identityOf(row), status: "failed" },
        {
          $set: { status: "pending", attempts: 0, nextRun: new Date() },
          $unset: { error: "" },
        },
      );
      return null;
    });
    res
      .status(202)
      .json(replacement ? await enqueue(s, replacement) : { generation });
  });
  router.post(base + "/rollout", async (req, res) => {
    const { action, generation } = z
      .object({ action: mode, generation: z.string().uuid().optional() })
      .strict()
      .parse(req.body);
    res.json(await setRollout(scope(req.params), action, generation));
  });
  return router;
}
