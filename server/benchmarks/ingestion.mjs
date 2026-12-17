import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { cpus, totalmem } from "node:os";
const origin = "http://localhost:3000";
const url = process.env.INGESTION_API_ORIGIN ?? "http://127.0.0.1:8001";
const report = {
  sha: process.env.GITHUB_SHA,
  cpu: cpus()[0]?.model,
  cores: cpus().length,
  memory: totalmem(),
  batchSize: 16,
  workerConcurrency: 2,
  fixture: "deterministic short FAQs",
  scales: [],
};
let cookie = "";
async function api(path, options = {}) {
  const response = await fetch(url + "/frontend-api/" + path, {
    ...options,
    headers: { Origin: origin, Cookie: cookie, ...options.headers },
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok)
    throw new Error(path.split("/").at(-1) + " returned " + response.status);
  return response;
}
function json(value) {
  return {
    method: "POST",
    body: JSON.stringify(value),
    headers: { "Content-Type": "application/json" },
  };
}
const register = await api(
  "auth/register",
  json({
    email: randomUUID() + "@fixture.invalid",
    password: "benchmark-local-password",
  }),
);
cookie = register.headers.getSetCookie()[0].split(";")[0];
await api(
  "botForm",
  json({
    botName: "Ingestion fixture",
    model: "Gemini",
    botType: "FAQ Bot",
    description: "Fixture",
    targetAudience: "Test",
    responseStyle: "short",
    websiteUrl: origin,
    capabilities: ["support"],
    manualContext: [{ input: "Legacy FAQ", output: "Legacy answer" }],
  }),
);
const bot = (await (await api("getBot")).json()).data[0];
const base = "bots/" + bot._id;
const gates = { 100: 30000, 1000: 180000, 5000: 900000 };
const statusSamples = [];
for (const size of [100, 1000, 5000]) {
  const rows = Array.from({ length: size }, (_, index) => ({
    input: `Where is pickup point ${size}-${index}?`,
    output: `Pickup is at bay ${index} beside the main entrance.`,
  }));
  const fixture = JSON.stringify(rows);
  const form = new FormData();
  form.append("file", new Blob([fixture]), "benchmark.json");
  const began = performance.now();
  const accepted = await api(base + "/knowledge/sources", {
    method: "POST",
    headers: { "Idempotency-Key": randomUUID() },
    body: form,
  });
  const responseAt = performance.now();
  const { jobId } = await accepted.json();
  let status, pickupMs;
  do {
    const poll = performance.now();
    status = await (await api(base + "/ingestion/jobs/" + jobId)).json();
    statusSamples.push(performance.now() - poll);
    if (status.attempt > 0 && pickupMs === undefined)
      pickupMs = performance.now() - responseAt;
    if (status.status === "completed") break;
    assert.notEqual(
      status.status,
      "failed",
      status.error ?? "Processing failed",
    );
    assert(
      performance.now() - began < gates[size],
      "Publication deadline missed",
    );
    await pause(200);
  } while (true);
  const finished = performance.now() - began;
  report.scales.push({
    size,
    checksum: createHash("sha256").update(fixture).digest("hex"),
    submissionMs: responseAt - began,
    pickupMs,
    publicationMs: finished,
  });
  assert(finished <= gates[size]);
  assert(pickupMs <= 2000);
  if (size === 100) assert(responseAt - began <= 300);
}
statusSamples.sort((a, b) => a - b);
report.status = {
  samples: statusSamples.length,
  p95: statusSamples[Math.ceil(0.95 * statusSamples.length) - 1],
};
assert(report.status.p95 <= 150);
console.log(JSON.stringify(report, null, 2));
