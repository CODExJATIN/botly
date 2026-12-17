import { Router, type RequestHandler } from "express";
import { z } from "zod";
import multer from "multer";
import { keyOf, endpoint } from "../../shared/http.js";
import { botInput, upload } from "../knowledge/index.js";
import { bots } from "./repository.js";
import * as service from "./service.js";
export { bots };
export const owner: RequestHandler = async (req, _res, next) => {
  await service.checkOwner(req.user.id, keyOf(req));
  next();
};
const text = z.string().trim().min(1);
const updates = z
  .object({
    botname: text,
    description: text,
    language: text,
    responsestyle: text,
    targetaudience: text,
    model: text,
    capabilities: z.array(text),
    restrictedtopics: z.array(text),
  })
  .partial()
  .strict()
  .refine((fields) => Object.keys(fields).length > 0);
export function botRoutes(encoder: service.Encoder) {
  const router = Router();
  router.get(
    "/getBot",
    endpoint(200, "user bots", (r) => bots.list(r.user.id).exec()),
  );
  router.post(
    "/botForm",
    endpoint(201, "Bot created successfully", (r) =>
      service.create(r.user.id, botInput.parse(r.body), encoder),
    ),
  );
  router.post(
    "/botTest",
    multer({ limits: { fileSize: 1024 * 1024, files: 1, fields: 4 } }).single(
      "file",
    ),
    endpoint(201, "Bot created successfully", (r) => upload(r.file)),
  );
  router.post(
    "/addContext",
    endpoint(200, "faqs updated", (r) =>
      service.append(r.user.id, keyOf(r), r.body, encoder),
    ),
  );
  router.post(
    "/revoke",
    endpoint(200, "apikey renewed", (r) =>
      service.rotate(r.user.id, text.parse(r.body?.oldApiKey)),
    ),
  );
  router.post(
    "/updateBot",
    endpoint(200, "Bot updated successfully", (r) =>
      service.update(r.user.id, keyOf(r), updates.parse(r.body)),
    ),
  );
  return router;
}
