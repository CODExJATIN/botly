import express from "express";
import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import jwt from "jsonwebtoken";
import { OAuth2Client } from "google-auth-library";
import { rateLimit } from "express-rate-limit";
import { User } from "../models/user.models.js";

const derive = promisify(scrypt);
const google = new OAuth2Client();
const cookie = "botly_session";
const claims = { issuer: "botly-api", audience: "botly-workspace" };
const cookieOptions = () => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax",
  path: "/frontend-api",
});
export function signingKey() {
  const key = process.env.JWT_SECRET;
  if (!key || Buffer.byteLength(key) < 32)
    throw new Error("Set a random JWT_SECRET of at least 32 bytes");
  return key;
}

export async function hashPassword(
  password,
  salt = randomBytes(16).toString("hex"),
) {
  const hash = await derive(password, salt, 64, {
    N: 32768,
    r: 8,
    p: 3,
    maxmem: 64 * 1024 ** 2,
  });
  return salt + ":" + hash.toString("hex");
}

const profile = ({ id, email, username }) => ({ id, email, username });
function startSession(res, user) {
  const token = jwt.sign({ version: user.sessionVersion }, signingKey(), {
    ...claims,
    algorithm: "HS256",
    subject: user.id,
    expiresIn: "8h",
  });
  res.cookie(cookie, token, { ...cookieOptions(), maxAge: 8 * 3600000 });
  res.json({ user: profile(user) });
}

export async function requireSession(req, res, next) {
  let payload;
  try {
    payload = jwt.verify(req.cookies[cookie], signingKey(), {
      ...claims,
      algorithms: ["HS256"],
    });
  } catch {
    return res.status(401).json({ message: "Sign in to continue." });
  }
  const user = await User.findById(payload.sub);
  if (!user || user.sessionVersion !== payload.version)
    return res.status(401).json({ message: "Session expired." });
  req.user = user;
  next();
}

const normalize = (value) =>
  typeof value === "string" ? value.trim().toLowerCase() : "";
const validEmail = (email) =>
  email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
const conflict = (res) =>
  res
    .status(409)
    .json({
      message:
        "Unable to register this email. Try your original sign-in method.",
    });
async function register(res, email, credentials) {
  if (!validEmail(email))
    return res.status(400).json({ message: "Enter a valid email." });
  try {
    const username =
      email.split("@")[0].slice(0, 32) + "-" + randomBytes(5).toString("hex");
    const user = await User.create({ username, email, ...credentials });
    startSession(res, user);
  } catch (error) {
    if (error.code === 11000) return conflict(res);
    throw error;
  }
}

export const auth = express.Router();
auth.get("/config", (req, res) => res.json({ googleClientId: process.env.GOOGLE_CLIENT_ID || null }));
auth.use(express.json({ limit: "12kb" }));
auth.get("/session", requireSession, (req, res) =>
  res.json({ user: profile(req.user) }),
);
auth.post("/logout", async (req, res) => {
  res.clearCookie(cookie, cookieOptions());
  let payload;
  try {
    payload = jwt.verify(req.cookies[cookie], signingKey(), {
      ...claims,
      algorithms: ["HS256"],
    });
  } catch {
    return res.sendStatus(204);
  }
  await User.updateOne(
    { _id: payload.sub, sessionVersion: payload.version },
    { $inc: { sessionVersion: 1 } },
  );
  res.sendStatus(204);
});
auth.use(
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 25,
    standardHeaders: true,
    legacyHeaders: false,
    message: { message: "Too many attempts. Try again in 15 minutes." },
  }),
);
auth.post("/register", async (req, res) => {
  const { email, password } = req.body ?? {};
  if (
    typeof password !== "string" ||
    password.length < 12 ||
    password.length > 128
  )
    return res
      .status(400)
      .json({ message: "Use a password with 12–128 characters." });
  return register(res, normalize(email), {
    passwordHash: await hashPassword(password),
  });
});
auth.post("/login", async (req, res) => {
  const { email, password } = req.body ?? {};
  const fail = () =>
    res.status(401).json({ message: "Incorrect email or password." });
  if (typeof password !== "string" || password.length > 128) return fail();
  const user = await User.findOne({ email: normalize(email) }).select(
    "+passwordHash",
  );
  const digest = await hashPassword(
    password,
    user?.passwordHash?.split(":")[0],
  );
  if (
    !user?.passwordHash ||
    !timingSafeEqual(Buffer.from(digest), Buffer.from(user.passwordHash))
  )
    return fail();
  startSession(res, user);
});
auth.post("/google", async (req, res) => {
  const audience = process.env.GOOGLE_CLIENT_ID;
  if (!audience)
    return res
      .status(503)
      .json({ message: "Google sign-in is not configured." });
  let payload;
  try {
    const ticket = await google.verifyIdToken({
      idToken: req.body?.credential,
      audience,
    });
    payload = ticket.getPayload();
  } catch {
    return res.status(401).json({ message: "Google sign-in failed." });
  }
  if (!payload?.sub || payload.email_verified !== true)
    return res
      .status(401)
      .json({ message: "A verified Google account is required." });
  const user = await User.findOne({ googleId: payload.sub });
  if (user) return startSession(res, user);
  return register(res, normalize(payload.email), { googleId: payload.sub });
});
auth.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  res
    .status(error.status || 500)
    .json({ message: "Unable to process sign-in." });
});
