import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";

const url = process.env.INGESTION_API_ORIGIN;
const origin = "http://localhost:3000";
const compose = (...args) => {
  const command = spawnSync(
    "docker",
    ["compose", "--profile", "ingestion", ...args],
    { stdio: ["ignore", 2, 2], timeout: 30000 },
  );
  assert.equal(command.status, 0, "Compose operation failed");
};
let cookie = "";
async function call(path, data) {
  const response = await fetch(url + "/frontend-api/" + path, {
    headers: {
      Origin: origin,
      Cookie: cookie,
      "Content-Type": "application/json",
    },
    method: data ? "POST" : "GET",
    body: data && JSON.stringify(data),
    signal: AbortSignal.timeout(5000),
  });
  assert(response.ok, "Recovery API request failed with " + response.status);
  if (response.headers.has("set-cookie"))
    cookie = response.headers.getSetCookie()[0].split(";")[0];
  return response.json();
}
async function wait(get, condition, ms) {
  const start = performance.now();
  do {
    const value = await get();
    if (condition(value))
      return { elapsedMs: performance.now() - start, value };
    if (value.status === "failed")
      throw Error("Recovery job failed: " + value.error);
    await pause(200);
  } while (performance.now() - start < ms);
  throw Error("Recovery condition did not converge");
}
await call("auth/register", {
  email: randomUUID() + "@recovery.invalid",
  password: randomUUID(),
});
await call("botForm", {
  botName: "Recovery fixture",
  model: "Gemini",
  botType: "FAQ Bot",
  description: "Recovery",
  targetAudience: "Test",
  responseStyle: "short",
  websiteUrl: origin,
  capabilities: ["support"],
  manualContext: [{ input: "Original", output: "Previous answer" }],
});
const bot = (await call("getBot")).data[0];
const path = "bots/" + bot._id;
compose("stop", "-t", "3", "queue");
const first = await call(path + "/knowledge/sources", [
  { input: "Queue offline", output: "Will dispatch later" },
]);
const job = (id) => call(path + "/ingestion/jobs/" + id);
assert.equal((await job(first.jobId)).status, "pending");
compose("start", "queue");
const redisRecovery = await wait(
  () => job(first.jobId),
  (x) => x.status === "completed",
  30000,
);
const second = await call(
  path + "/knowledge/sources",
  Array.from({ length: 450 }, (_, n) => ({
    input: "Recovery question " + n,
    output: "Synthetic answer " + n,
  })),
);
await wait(
  () => job(second.jobId),
  (x) => x.processedChunks >= 16 && x.status === "processing",
  30000,
);
compose("kill", "-s", "SIGKILL", "worker");
const before = (await call(path + "/knowledge/versions")).find((x) => x.active);
assert(before);
assert.notEqual((await job(second.jobId)).status, "completed");
compose("start", "worker");
const restarted = await wait(
  () => job(second.jobId),
  (x) => x.attempt >= 2,
  30000,
);
await wait(
  () => job(second.jobId),
  (x) => x.status === "completed",
  30000,
);
const versions = await call(path + "/knowledge/versions");
assert.equal(versions.filter((x) => x.active).length, 1);
assert.equal(versions[0].active, true);
assert.equal(versions.length, 2);
assert(versions[0].version > before.version);
console.log(
  JSON.stringify({
    redisRecoveryMs: redisRecovery.elapsedMs,
    workerReclaimMs: restarted.elapsedMs,
    firstVersion: before.version,
    activeVersion: versions[0].version,
  }),
);
