import { it, expect, vi, beforeAll, afterAll } from "vitest";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import request from "supertest";
import { createApp } from "../src/app.js";
import { Dashboard } from "../src/modules/dashboard/repository.js";
import { Bot } from "../src/modules/bots/repository.js";
import { User } from "../src/modules/auth/repository.js";
import { env } from "../src/config/env.js";
import jwt from "jsonwebtoken";
const events = [];
const embed = vi.fn(async () => [1, 0]);
const generate = vi.fn(async () => ({ model: "mock", text: "reply" }));
const providers = {
  encoder: { embed, embedBatch: async (texts) => texts.map(() => [1, 0]) },
  generator: () => ({ generate }),
};
const api = request(createApp(providers, (e) => events.push(e)));
const origin = "http://localhost:3000";
const path = "/frontend-api/";
const header = "X-Conversation-Token";
const form = {
  botName: "Demo",
  model: "Gemini",
  botType: "FAQ Bot",
  description: "test",
  targetAudience: "all",
  responseStyle: "short",
  websiteUrl: origin,
  capabilities: ["help"],
  manualContext: [{ input: "question", output: "answer" }],
};
let db, cookie, key, other;
const post = (route, session = cookie) =>
  api.post(path + route).set({ Origin: origin, Cookie: session });
const get = (route, session = cookie) =>
  api.get(path + route).set({ Cookie: session, apikey: key });
const chat = (apikey, message = "canary-prompt", token) =>
  api
    .post("/bot-api/botResponse")
    .set({
      Origin: origin,
      apikey,
      ...(token !== undefined ? { [header]: token } : {}),
    })
    .send({ userMessage: message });
beforeAll(async () => {
  await api.get("/health/live").expect(200);
  await api.get("/health/ready").expect(503);
  db = await MongoMemoryServer.create();
  await mongoose.connect(db.getUri());
  await User.init();
  await api.get("/health/ready").expect(200);
  await api.get(path + "auth/config").expect(200);
  const register = async (email) =>
    (
      await api
        .post(path + "auth/register")
        .set("Origin", origin)
        .send({ email, password: "canary-password" })
        .expect(200)
    ).headers["set-cookie"][0].split(";")[0];
  cookie = await register("owner@example.org");
  other = await register("visitor@example.org");
  key = (await post("botForm").send(form).expect(201)).body.data;
});
afterAll(async () => {
  await mongoose.disconnect();
  await db?.stop();
});
it("preserves existing records and chat contracts without shared IP history", async () => {
  await Dashboard.collection.insertOne({
    ipaddress: "::ffff:127.0.0.1",
    apikey: key,
    chathistory: [{ sender: "user", content: "legacy" }],
  });
  const first = await chat(key).expect(201);
  const token = first.headers[header.toLowerCase()];
  expect(first.headers["access-control-expose-headers"]).toContain(header);
  expect(first.body).toEqual({
    data: "reply",
    message: "bot response",
    statusCode: 201,
    success: true,
  });
  expect(generate.mock.lastCall[0].history).toEqual([]);
  const second = await chat(key, "another").expect(201);
  expect(generate.mock.lastCall[0].history).toEqual([]);
  expect(second.headers[header.toLowerCase()]).not.toBe(token);
  await chat(key, "resume", token).expect(201);
  expect(generate.mock.lastCall[0].history).toEqual([
    "user: canary-prompt",
    "bot: reply",
  ]);
  await chat(key, "bad", "invalid").expect(403);
  const otherKey = (
    await post("botForm", other)
      .send({
        ...form,
        jsonContext: JSON.stringify(form.manualContext),
        manualContext: [],
      })
      .expect(201)
  ).body.data;
  await chat(otherKey, "cross", token).expect(403);
  await chat("unknown").expect(404);
  expect(JSON.stringify(events)).not.toContain(token);
});
it("retains import, edit and analytics contracts", async () => {
  const upload = await post("botTest")
    .attach("file", Buffer.from("input,output\na,b\n"), "test.csv")
    .expect(201);
  expect(upload.body.data).toEqual([{ input: "a", output: "b" }]);
  await post("addContext")
    .set("apikey", key)
    .send(upload.body.data)
    .expect(200);
  const updated = await post("updateBot")
    .set("apikey", key)
    .send({ botname: "changed" })
    .expect(200);
  expect(updated.body.data.botname).toBe("changed");
  const list = await get("getBot").expect(200);
  expect(list.body.data).toHaveLength(1);
  expect(list.body.data[0].websitecontext[0]).not.toHaveProperty("embedding");
  await get("getDashboard").expect(200);
  await post("addRatings").set("apikey", key).send({ rating: 4 }).expect(200);
  const agg = await get("getRefinedDashboard").expect(201);
  expect(agg.body.data.averageRating).toBe(4);
  const faqs = await post("getMFAQs").set("apikey", key).expect(201);
  expect(faqs.body.data[0].count).toBeGreaterThan(1);
});
it("prevents unauthorized management and session replay", async () => {
  const expired = jwt.sign({ version: 0 }, env.JWT_SECRET, {
    expiresIn: -1,
    issuer: "botly-api",
    audience: "botly-workspace",
  });
  await get("getBot", "botly_session=" + expired).expect(401);
  for (const route of ["getDashboard", "getRefinedDashboard"])
    await get(route, other).expect(404);
  for (const [route, body] of Object.entries({
    getMFAQs: {},
    addRatings: { rating: 4 },
    updateBot: { description: "cross" },
    addContext: form.manualContext,
    revoke: { oldApiKey: key },
  })) {
    await post(route, other).set("apikey", key).send(body).expect(404);
    await post(route, "").set("apikey", key).send(body).expect(401);
  }
  await post("updateBot")
    .set("apikey", key)
    .send({ ownerid: "attacker" })
    .expect(400);
  await post("botForm")
    .send({ ...form, manualContext: [], jsonContext: "{" })
    .expect(400);
  await post("botTest").expect(400);
  await post("addRatings").set("apikey", key).send({ rating: 9 }).expect(400);
});
it("rejects bad requests before inference and logs only timing metadata", async () => {
  const before = embed.mock.calls.length;
  await chat(key, " ").expect(400);
  await chat(key, "x".repeat(20000)).expect(413);
  const error = await api.post("/bot-api/botResponse").send({}).expect(400);
  expect(error.body.requestId).toBe(error.headers["x-request-id"]);
  expect(error.body.stack).toBeUndefined();
  expect(embed.mock.calls.length).toBe(before);
  expect(new Set(events.map((e) => e.requestId)).size).toBe(events.length);
  for (const secret of ["canary-password", "canary-prompt", cookie, key])
    expect(JSON.stringify(events)).not.toContain(secret);
  expect(events.some((e) => e.stages.generation >= 0)).toBe(true);
});
it("rotates keys without losing historical analytics", async () => {
  const changed = await post("revoke").send({ oldApiKey: key }).expect(200);
  expect(changed.body.data).not.toEqual(key);
  await chat(key).expect(404);
  key = changed.body.data;
  await get("getDashboard").expect(200);
  expect(await Bot.countDocuments({ apikey: key })).toBe(1);
});

it("runs the published Node SDK against the local contract", async () => {
  const { Botly } = await import("botlyapi");
  const axios = (await import("axios")).default;
  const original = axios.defaults.adapter;
  try {
    axios.defaults.adapter = async (config) => {
      const response = await api
        .post(new URL(config.url).pathname)
        .set("apikey", config.headers.get("apikey"))
        .send(JSON.parse(config.data))
        .expect(201);
      return {
        status: response.status,
        data: response.body,
        config,
        headers: {},
      };
    };
    expect(await Botly("SDK question", key)).toBe("reply");
  } finally {
    axios.defaults.adapter = original;
  }
});

it("limits abusive requests before embedding", async () => {
  const before = embed.mock.calls.length;
  for (let n = 0; n < 100; n++) await chat("limit-key", "").expect(400);
  await chat("limit-key").expect(429);
  expect(embed.mock.calls.length).toBe(before);
});
it("keeps provider error content out of logs and responses", async () => {
  generate.mockRejectedValueOnce(Error("canary-provider"));
  const result = await chat(key).expect(500);
  expect(JSON.stringify([result.body, events])).not.toContain(
    "canary-provider",
  );
});

it("validates all OpenAPI operations and serves Swagger UI", async () => {
  const { default: SwaggerParser } =
    await import("@apidevtools/swagger-parser");
  const spec = (await api.get("/openapi.json").expect(200)).body;
  expect(spec.paths).toHaveProperty(["/bot-api/conversation/reset", "post"]);
  expect(spec.paths).toHaveProperty(["/bot-api/conversation", "delete"]);
  await SwaggerParser.validate(spec);
  await api.get("/docs/").expect(200, /Swagger UI/i);
});

it("checks allowed origins and returns stable IDs for all errors", async () => {
  await api
    .post("/bot-api/botResponse")
    .set({ Origin: "https://invalid.example", apikey: key })
    .send({ userMessage: "hello" })
    .expect(403);
  const wrong = await api.get("/missing").expect(404);
  expect(wrong.body.requestId).toEqual(wrong.headers["x-request-id"]);
  await api
    .post(path + "auth/login")
    .set("Origin", origin)
    .send({ email: "invalid" })
    .expect(400);
  await api
    .post(path + "auth/google")
    .set("Origin", origin)
    .send({})
    .expect(400);
  await post("revoke").send({}).expect(400);
});
