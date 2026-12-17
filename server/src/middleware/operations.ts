import type { RequestHandler, ErrorRequestHandler } from "express";
import { randomUUID } from "node:crypto";
import { ZodError } from "zod";
import { MulterError } from "multer";
import { pino } from "pino";
import { AppError, status } from "../shared/errors.js";
export const logger = pino({
  redact: ["password", "apikey", "prompt", "cookie", "authorization"],
});
type Event = {
  requestId: string;
  status: number;
  totalMs: number;
  stages: Record<string, number>;
  method: string;
};
export function trace(
  write: (event: Event) => void = (event) => logger.info(event),
): RequestHandler {
  return (req, res, next) => {
    const requestId = randomUUID();
    const start = performance.now();
    res.locals.timings = {};
    res.set({ "X-Request-Id": requestId, "Cache-Control": "no-store" });
    // Only allow numeric timings and generated metadata. Never serialize request objects.
    res.once("finish", () =>
      write({
        requestId,
        status: res.statusCode,
        method: req.method,
        totalMs: performance.now() - start,
        stages: res.locals.timings,
      }),
    );
    next();
  };
}
export const errors: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) return next(error);
  const safe =
    error instanceof AppError
      ? error
      : error?.status === 413 || error?.code === "LIMIT_FILE_SIZE"
        ? new AppError("TOO_LARGE")
        : error instanceof ZodError ||
            error instanceof MulterError ||
            error?.status === 400
          ? new AppError("VALIDATION_ERROR")
          : new AppError("INTERNAL");
  const statusCode = status[safe.code];
  res
    .status(statusCode)
    .json({
      statusCode,
      success: false,
      code: safe.code,
      message: safe.message,
      requestId: res.get("X-Request-Id"),
    });
};
