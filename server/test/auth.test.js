import { test, beforeAll as before, afterAll as after, vi } from "vitest";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import mongoose from "mongoose";
import request from "supertest";
import { OAuth2Client } from "google-auth-library";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import { User } from "../src/modules/auth/repository.js";
import { Bot } from "../src/modules/bots/repository.js";

const origin = "http://localhost:3000";
process.env.CORS_ORIGIN = origin;
process.env.JWT_SECRET = randomBytes(48).toString("hex");
process.env.GOOGLE_CLIENT_ID = "test.apps.googleusercontent.com";
import { createApp } from "../src/app.js";
const app = createApp({}, () => {});
const api = request(app);
const post = (path) => api.post("/frontend-api/" + path).set("Origin", origin);
const session = (cookie) =>
  api.get("/frontend-api/auth/session").set("Cookie", cookie);
const credentials = {
  email: "Test@EXAMPLE.com",
  password: "long password for testing",
};
let db;
before(async () => {
  db = await MongoMemoryServer.create();
  await mongoose.connect(db.getUri());
  await User.init();
});
after(async () => {
  await mongoose.disconnect();
  await db?.stop();
});

test("password sessions, cookie flags, owner checks and revocation", async () => {
  await api.post("/frontend-api/auth/register").send(credentials).expect(403);
  await post("auth/register")
    .send({ ...credentials, password: "short" })
    .expect(400);
  const result = await post("auth/register").send(credentials).expect(200);
  assert.equal(result.body.user.email, "test@example.com");
  assert.equal(result.body.user.passwordHash, undefined);
  const cookie = result.headers["set-cookie"][0];
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
  await session(cookie.split(";")[0] + "invalid").expect(401);
  await session(cookie).expect(200);
  await post("auth/register").send(credentials).expect(409);
  await post("auth/login")
    .send({ ...credentials, password: "wrong" })
    .expect(401);
  await post("auth/login").send(credentials).expect(200);
  await api.get("/frontend-api/getBot").expect(401);
  await Bot.collection.insertOne({
    ownerid: new mongoose.Types.ObjectId(),
    apikey: "other",
  });
  const list = await api
    .get("/frontend-api/getBot")
    .set("Cookie", cookie)
    .expect(200);
  assert.deepEqual(list.body.data, []);
  await post("revoke")
    .set("Cookie", cookie)
    .send({ oldApiKey: "other" })
    .expect(404);
  await post("getMFAQs")
    .set("Cookie", cookie)
    .set("apikey", "other")
    .expect(404);
  await post("auth/logout").set("Cookie", cookie).expect(204);
  await session(cookie).expect(401);
});

test("Google binds by subject, verifies audience and rejects email collisions", async () => {
  let payload = {
    sub: "google-id",
    email: "google@example.com",
    email_verified: false,
  };
  let checked;
  vi.spyOn(OAuth2Client.prototype, "verifyIdToken").mockImplementation(
    async (options) => {
      checked = options;
      if (options.idToken !== "valid") throw Error("invalid");
      return { getPayload: () => payload };
    },
  );
  const login = (credential = "valid") =>
    post("auth/google").send({ credential });
  await login("invalid").expect(401);
  await login().expect(401);
  assert.equal(checked.audience, process.env.GOOGLE_CLIENT_ID);
  payload.email_verified = true;
  const first = await login().expect(200);
  const second = await login().expect(200);
  assert.equal(first.body.user.id, second.body.user.id);
  payload.sub = "different";
  await login().expect(409);
});

test("legacy migration preserves IDs and prevents credential replacement", async () => {
  const { spawnSync } = await import("node:child_process");
  const legacy = mongoose.connection.useDb("legacy");
  const users = legacy.collection("users");
  await users.createIndex({ clerkid: 1 }, { unique: true });
  const { insertedId } = await users.insertOne({
    email: "Old@Example.com",
    username: "old",
    clerkid: "old-user",
  });
  const env = { ...process.env, MONGODB_URL: db.getUri("legacy") };
  const run = (args = []) =>
    spawnSync(process.execPath, ["scripts/migrate-users.js", ...args], {
      env,
      encoding: "utf8",
      input: credentials.password,
    });
  const migration = run();
  assert.equal(migration.status, 0, migration.stderr);
  const email = "old@example.com";
  const first = run([email]);
  assert.equal(first.status, 0, first.stderr);
  const user = await users.findOne({ _id: insertedId });
  assert.equal(user.email, email);
  assert.ok(user.passwordHash && user.passwordHash !== credentials.password);
  assert.notEqual(run([email]).status, 0);
  await users.insertMany([
    { email: "a@example.com", username: "a" },
    { email: "b@example.com", username: "b" },
  ]);
});
