import { canonicalSite } from "./website.js";
import {
  controlJob,
  jobById,
  jobView,
  listSources,
  listVersions,
} from "./control.js";
import { deleteSource, rollback } from "./publication.js";
import { store } from "./store.js";
import { Router } from "express";
import multer from "multer";
import { Readable } from "node:stream";
import { z } from "zod";
import { env } from "../../config/env.js";
import { AppError } from "../../shared/errors.js";
import { blobStorage } from "./blob.js";
import { admit, owned } from "./admission.js";
import { documentFormats, type Format, type Scope } from "./store.js";

export const ingestionPath = "/bots/:botId";
const blobs = () =>
  blobStorage(
    env.INGESTION_BLOB_DIR,
    env.INGESTION_MAX_FILE_SIZE_MB * 1024 ** 2,
  );
export function ingestionRoutes() {
  const router = Router();
  if (!env.INGESTION_V2_ENABLED) return router;
  router.use(ingestionPath, async (req, res, next) => {
    const scope: Scope = { tenantId: req.user.id, botId: req.params.botId };
    await owned(scope);
    res.locals.scope = scope;
    next();
  });
  const extensions = new Set([
    "csv",
    "json",
    "txt",
    "md",
    ...(env.INGESTION_DOCUMENTS_ENABLED ? documentFormats : []),
  ]);
  const upload = multer({
    preservePath: true,
    limits: {
      fileSize: env.INGESTION_MAX_FILE_SIZE_MB * 1024 ** 2,
      files: 1,
      fields: 0,
      parts: 2,
    },
    storage: {
      _handleFile(_req, file, done) {
        if (
          !extensions.has(
            file.originalname.split(".").at(-1)?.toLowerCase() ?? "",
          ) ||
          /[\\/\u0000-\u001f]/.test(file.originalname) ||
          file.originalname.length > 200
        )
          return done(new AppError("VALIDATION_ERROR"));
        void blobs()
          .put(file.stream)
          .then(
            (result) =>
              done(null, { filename: result.blob, path: result.checksum }),
            done,
          );
      },
      _removeFile(_req, file, done) {
        void blobs()
          .delete(file.filename)
          .then(() => done(null), done);
      },
    },
  }).single("file");
  router.post(ingestionPath + "/knowledge/sources", upload, submit);
  router.put(ingestionPath + "/knowledge/sources/:sourceId", upload, submit);
  if (env.INGESTION_DOCUMENTS_ENABLED) {
    router.post(ingestionPath + "/knowledge/website", submitWebsite);
    router.put(ingestionPath + "/knowledge/website/:sourceId", submitWebsite);
  }
  router.get(ingestionPath + "/knowledge/sources", async (_req, res) => {
    res.json({
      sources: await listSources(res.locals.scope),
      dashboardEnabled: env.INGESTION_DASHBOARD_ENABLED,
      ...(env.INGESTION_DOCUMENTS_ENABLED ? { documentsEnabled: true } : {}),
    });
  });
  router.get(
    ingestionPath + "/knowledge/sources/:sourceId",
    async (req, res) => {
      const source = (await listSources(res.locals.scope)).find(
        (item) => item.sourceId === req.params.sourceId,
      );
      if (!source) throw new AppError("NOT_FOUND");
      res.json(source);
    },
  );
  router.delete(
    ingestionPath + "/knowledge/sources/:sourceId",
    async (req, res) => {
      await deleteSource(
        res.locals.scope,
        z.string().uuid().parse(req.params.sourceId),
      );
      res.sendStatus(204);
    },
  );
  const jobPath = ingestionPath + "/ingestion/jobs";
  router.get(jobPath, async (_req, res) => {
    const jobs = await store()
      .jobs.find(res.locals.scope)
      .sort({ createdAt: -1 })
      .limit(100)
      .toArray();
    res.json(jobs.map(jobView));
  });
  router.get(jobPath + "/:jobId", async (req, res) => {
    res.json(
      jobView(
        await jobById(
          res.locals.scope,
          z.string().uuid().parse(req.params.jobId),
        ),
      ),
    );
  });
  for (const action of ["retry", "cancel"] as const)
    router.post(jobPath + "/:jobId/" + action, async (req, res) => {
      res.json(
        await controlJob(
          res.locals.scope,
          z.string().uuid().parse(req.params.jobId),
          action,
        ),
      );
    });
  router.get(ingestionPath + "/knowledge/versions", async (_req, res) =>
    res.json(await listVersions(res.locals.scope)),
  );
  router.post(
    ingestionPath + "/knowledge/versions/:version/rollback",
    async (req, res) => {
      res.json(
        await rollback(
          res.locals.scope,
          z.coerce.number().int().positive().parse(req.params.version),
        ),
      );
    },
  );
  return router;
}
const manual = z
  .array(
    z
      .object({
        input: z.string().trim().min(1),
        output: z.string().trim().min(1),
      })
      .strict(),
  )
  .min(1)
  .max(env.INGESTION_MAX_MANUAL);
const submit: import("express").RequestHandler = async (req, res) => {
  let stored = req.file && { blob: req.file.filename, checksum: req.file.path };
  try {
    const format: Format = req.file
      ? (req.file.originalname.split(".").at(-1)!.toLowerCase() as Format)
      : "faq";
    stored ??= await blobs().put(
      Readable.from([JSON.stringify(manual.parse(req.body))]),
    );
    const name = req.file?.originalname ?? "Manual FAQs";
    const key = z
      .string()
      .min(1)
      .max(128)
      .optional()
      .parse(req.get("Idempotency-Key"));
    const job = await admit(
      res.locals.scope,
      { ...stored, format, name },
      key,
      z.string().uuid().optional().parse(req.params.sourceId),
    );
    if (job.replayed) await blobs().delete(stored.blob);
    res.status(202).json({ jobId: job.jobId });
  } catch (error) {
    if (stored && (error instanceof AppError || error instanceof z.ZodError))
      await blobs().delete(stored.blob);
    throw error;
  }
};

const submitWebsite: import("express").RequestHandler = async (req, res) => {
  const input = z
    .object({
      url: z.string().trim().min(1).max(2048),
      sitemap: z.boolean().default(false),
    })
    .strict()
    .parse(req.body);
  const url = canonicalSite(input.url);
  const key = z
    .string()
    .min(1)
    .max(128)
    .optional()
    .parse(req.get("Idempotency-Key"));
  const target = z.string().uuid().optional().parse(req.params.sourceId);
  const stored = await blobs().put(Readable.from([url.href]));
  try {
    const job = await admit(
      res.locals.scope,
      {
        ...stored,
        format: input.sitemap ? "sitemap" : "website",
        name: url.host + url.pathname,
      },
      key,
      target,
    );
    if (job.replayed) await blobs().delete(stored.blob);
    res.status(202).json({ jobId: job.jobId });
  } catch (error) {
    if (error instanceof AppError || error instanceof z.ZodError)
      await blobs().delete(stored.blob);
    throw error;
  }
};
