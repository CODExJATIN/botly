import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import jwt from "jsonwebtoken";
import { OAuth2Client } from "google-auth-library";
import { env } from "../../config/env.js";
import { AppError } from "../../shared/errors.js";
import { accounts } from "./repository.js";
import { z } from "zod";

const google = new OAuth2Client();
const claims = { issuer: "botly-api", audience: "botly-workspace" };
const email = z.string().trim().toLowerCase().max(254).email();
export const loginInput = z.object({
  email,
  password: z.string().min(1).max(128),
});
export const registration = loginInput.extend({
  password: z.string().min(12).max(128),
});
type Credentials = z.infer<typeof loginInput>;
export type Profile = { id: string; email: string; username: string };
export function profile({ id, email, username }: Profile) {
  return { id, email, username };
}
export async function hashPassword(
  password: string,
  salt = randomBytes(16).toString("hex"),
) {
  const hash = await new Promise<Buffer>((resolve, reject) =>
    scrypt(
      password,
      salt,
      64,
      { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 ** 2 },
      (err, key) => (err ? reject(err) : resolve(key)),
    ),
  );
  return salt + ":" + hash.toString("hex");
}
export function issue(user: Profile & { sessionVersion: number }) {
  return jwt.sign({ version: user.sessionVersion }, env.JWT_SECRET, {
    ...claims,
    algorithm: "HS256",
    subject: user.id,
    expiresIn: "8h",
  });
}
function decode(token: unknown) {
  if (typeof token === "string")
    try {
      const result = jwt.verify(token, env.JWT_SECRET, {
        ...claims,
        algorithms: ["HS256"],
      });
      if (
        typeof result !== "string" &&
        result.sub &&
        typeof result.version === "number"
      )
        return { id: result.sub, version: result.version };
    } catch {
      return;
    }
}
export async function authenticate(token: unknown) {
  const session = decode(token);
  const user = session && (await accounts.byId(session.id));
  if (!user || user.sessionVersion !== session.version)
    throw new AppError("UNAUTHORIZED", "Sign in to continue.");
  return profile(user);
}
export async function logout(token: unknown) {
  const session = decode(token);
  if (session) await accounts.revoke(session.id, session.version);
}
async function create(
  address: string,
  credentials: { passwordHash: string } | { googleId: string },
) {
  const username =
    address.split("@")[0].slice(0, 32) + "-" + randomBytes(5).toString("hex");
  try {
    return await accounts.create({ username, email: address, ...credentials });
  } catch (e) {
    if (e instanceof Error && "code" in e && e.code === 11000)
      throw new AppError("CONFLICT", "Try your original sign-in method.");
    throw e;
  }
}
export async function register(input: Credentials) {
  return create(input.email, {
    passwordHash: await hashPassword(input.password),
  });
}
export async function login(input: Credentials) {
  const user = await accounts.byEmail(input.email);
  const digest = await hashPassword(
    input.password,
    user?.passwordHash?.split(":")[0],
  );
  if (
    !user?.passwordHash ||
    !timingSafeEqual(Buffer.from(user.passwordHash), Buffer.from(digest))
  )
    throw new AppError("UNAUTHORIZED", "Incorrect email or password.");
  return user;
}
export async function signInGoogle(idToken: string) {
  const audience = env.GOOGLE_CLIENT_ID;
  if (!audience)
    throw new AppError(
      "PROVIDER_UNAVAILABLE",
      "Google sign-in is unavailable.",
    );
  const payload = await google
    .verifyIdToken({ idToken, audience })
    .then((ticket) => ticket.getPayload())
    .catch(() => undefined);
  if (!payload?.sub || !payload.email_verified)
    throw new AppError("UNAUTHORIZED", "Google sign-in failed.");
  return (
    (await accounts.byGoogle(payload.sub)) ??
    create(email.parse(payload.email), { googleId: payload.sub })
  );
}
