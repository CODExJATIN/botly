import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";

const url = process.env.INGESTION_API_ORIGIN;
const origin = "http://localhost:3000";
const authorization = "Bearer " + process.env.OPERATOR_TOKEN;
let cookie = "";
async function api(path, body, expected = 200) {
  const response = await fetch(url + path, {
    method: body ? "POST" : "GET",
    signal: AbortSignal.timeout(5000),
    headers: {
      Origin: origin,
      Authorization: authorization,
      Cookie: cookie,
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  assert.equal(response.status, expected, path.split("/").at(-1));
  if (response.headers.has("set-cookie"))
    cookie = response.headers.getSetCookie()[0].split(";")[0];
  return response.json();
}
await api("/frontend-api/auth/register", {
  email: randomUUID() + "@fixture.invalid",
  password: randomUUID(),
});
await api(
  "/frontend-api/botForm",
  {
    botName: "Hybrid smoke",
    model: "Gemini",
    botType: "FAQ Bot",
    description: "Hybrid test fixture",
    targetAudience: "Test",
    responseStyle: "short",
    websiteUrl: origin,
    capabilities: ["FAQ"],
    manualContext: [
      { input: "Where is gate SKU-12A?", output: "Use the north entrance." },
    ],
  },
  201,
);
const {
  data: [bot],
} = await api("/frontend-api/getBot");
const path = "/operator/hybrid/" + bot.ownerid + "/" + bot._id;
const { generation } = await api(path + "/reindex", { model: "minilm" }, 202);
let row;
const start = performance.now();
do {
  row = (await api(path)).jobs.find((job) => job.generation === generation);
  if (row.status === "verified") break;
  assert.notEqual(row.status, "failed", row.error);
  assert(performance.now() - start < 30000, "Reindex did not finish");
  await pause(250);
} while (true);
assert.equal(row.count, 1);
await api(path + "/rollout", { action: "shadow", generation });
await api(path + "/rollout", { action: "pilot", generation });
assert.equal((await api(path)).active, generation);
await api(path + "/rollout", { action: "off" });
assert.equal((await api(path)).active, null);
console.log(
  JSON.stringify({
    reindexVerified: true,
    shadow: true,
    pilot: true,
    off: true,
    elapsedMs: performance.now() - start,
  }),
);
