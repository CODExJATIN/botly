import type { Request, RequestHandler } from "express";
import { AppError } from "./errors.js";
export function keyOf(req: Request) {
  const value = req.get("apikey")?.trim();
  if (!value || value.length > 256)
    throw new AppError("VALIDATION_ERROR", "API key required");
  return value;
}
export function endpoint(
  statusCode: number,
  message: string,
  run: (req: Request) => Promise<unknown>,
): RequestHandler {
  return async (req, res) => {
    const data = await run(req);
    res.status(statusCode).json({ statusCode, success: true, message, data });
  };
}
