import { Router } from "express";
import multer from "multer";
import { Readable } from "node:stream";
import { z } from "zod";
import { env } from "../../config/env.js";
import { AppError } from "../../shared/errors.js";
import { blobStorage } from "./blob.js";
import { admit, owned } from "./admission.js";
import type { Format, Scope } from "./store.js";

export const ingestionPath = "/bots/:botId";
export const blobs = blobStorage(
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
  const extensions = new Set(["csv", "json", "txt", "md"]);
  const upload = multer({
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
        void blobs
          .put(file.stream)
          .then(
            (result) =>
              done(null, { filename: result.blob, path: result.checksum }),
            done,
          );
      },
      _removeFile(_req, file, done) {
        void blobs.delete(file.filename).then(() => done(null), done);
      },
    },
  }).single("file");
  router.post(ingestionPath + "/knowledge/sources", upload, submit);
  router.put(ingestionPath + "/knowledge/sources/:sourceId", upload, submit);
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
    stored ??= await blobs.put(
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
    if (job.replayed) await blobs.delete(stored.blob);
    res.status(202).json({ jobId: job.jobId });
  } catch (error) {
    if (stored && (error instanceof AppError || error instanceof z.ZodError))
      await blobs.delete(stored.blob);
    throw error;
  }
};
