import { Router, type RequestHandler } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import * as service from "./service.js";
import { env } from "../../config/env.js";
import { AppError } from "../../shared/errors.js";
declare module "express-serve-static-core" {
  interface Request {
    user: service.Profile;
  }
}
const cookie = "botly_session";
const options = {
  httpOnly: true,
  secure: env.NODE_ENV === "production",
  sameSite: "lax",
  path: "/frontend-api",
} as const;
export const requireSession: RequestHandler = async (req, _res, next) => {
  req.user = await service.authenticate(req.cookies[cookie]);
  next();
};
export const auth = Router();
auth.get("/config", (_req, res) =>
  res.json({ googleClientId: env.GOOGLE_CLIENT_ID || null }),
);
auth.get("/session", requireSession, (req, res) =>
  res.json({ user: req.user }),
);
auth.post("/logout", async (req, res) => {
  await service.logout(req.cookies[cookie]);
  res.clearCookie(cookie, options).sendStatus(204);
});
auth.use(
  rateLimit({
    windowMs: 900000,
    limit: 25,
    handler: (_req, _res, next) => next(new AppError("RATE_LIMIT")),
  }),
);
function signIn(
  run: (input: unknown) => ReturnType<typeof service.login>,
): RequestHandler {
  return async (req, res) => {
    const user = await run(req.body);
    res
      .cookie(cookie, service.issue(user), { ...options, maxAge: 28800000 })
      .json({ user: service.profile(user) });
  };
}
auth.post(
  "/login",
  signIn((data) => service.login(service.loginInput.parse(data))),
);
auth.post(
  "/register",
  signIn((data) => service.register(service.registration.parse(data))),
);
auth.post(
  "/google",
  signIn((data) =>
    service.signInGoogle(
      z.object({ credential: z.string().min(1) }).parse(data).credential,
    ),
  ),
);
