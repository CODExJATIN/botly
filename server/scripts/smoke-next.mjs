// Run only against a disposable preview without generation credentials.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
const origin = "http://127.0.0.1:3217";
let cookie = "";
async function check(route, expected, body, headers = {}) {
  const res = await fetch(origin + route, {
    method: body ? "POST" : "GET",
    redirect: "error",
    headers: { origin, cookie, "Content-Type": "application/json", ...headers },
    body: body && JSON.stringify(body),
  });
  console.log(route, res.status);
  assert.equal(res.status, expected);
  if (res.headers.has("set-cookie"))
    cookie = res.headers.get("set-cookie").split(";")[0];
  if (res.headers.get("content-type")?.includes("application/json"))
    return res.json();
}
for (const page of [
  "/",
  "/bots",
  "/create-bot",
  "/playground",
  "/docs/getting-started",
])
  await check(page, 200);
const config = await check("/frontend-api/auth/config", 200);
assert(Object.hasOwn(config, "googleClientId"));
await check("/frontend-api/auth/register", 200, {
  email: randomBytes(8).toString("hex") + "@example.invalid",
  password: randomBytes(20).toString("hex"),
});
const { data: apikey } = await check("/frontend-api/botForm", 201, {
  botName: "Sample",
  botType: "FAQ Bot",
  description: "shop",
  targetAudience: "visitors",
  model: "Gemini",
  responseStyle: "polite",
  capabilities: ["support"],
  websiteUrl: origin,
  manualContext: [{ input: "Price?", output: "42 credits" }],
});
await check(
  "/frontend-api/addContext",
  200,
  [{ input: "Color?", output: "green" }],
  { apikey },
);
assert.equal(
  (await check("/frontend-api/getBot", 200)).data[0].websitecontext.length,
  2,
);
const error = await check(
  "/bot-api/botResponse",
  502,
  { userMessage: "Price?" },
  { apikey },
);
assert.equal(error.code, "PROVIDER_UNAVAILABLE");
await check("/frontend-api/auth/logout", 204, {});
await check("/frontend-api/getBot", 401);
