import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { readChatStream } from "../src/lib/chat-delivery.mjs";

const origin = "http://127.0.0.1:3217";
const api = "http://127.0.0.1:18417";
const widgetOrigin = "http://127.0.0.1:3218";
const authorization = "Bearer " + process.env.OPERATOR_TOKEN;
const question = "How do I fix E402?";
const reply = "Rinse the inlet filter.";
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.BOTLY_CHROMIUM,
});
let widget, widgetExit;
try {
  const context = await browser.newContext();
  async function call(path, data, status = 200) {
    const host = path.startsWith("/operator") ? api : origin;
    const headers = { Origin: origin, Authorization: authorization };
    const response = data === undefined
      ? await context.request.get(host + path, { headers })
      : await context.request.post(host + path, { headers, data });
    assert.equal(response.status(), status, path);
    return response.json();
  }
  await call("/frontend-api/auth/register", { email: randomUUID() + "@delivery.invalid", password: randomUUID() });
  await call("/frontend-api/botForm", {
    botName: "Delivery fixture", model: "Gemini", botType: "FAQ Bot", description: "Grounded streaming fixture",
    targetAudience: "Test", responseStyle: "Short", websiteUrl: origin, capabilities: ["support"],
    manualContext: [{ input: question, output: reply }],
  }, 201);
  const { data: [bot] } = await call("/frontend-api/getBot");
  const pathname = "/" + bot.ownerid + "/" + bot._id;
  // The browser fixture marks the grounding pilot with its deterministic reranker.
  await call("/operator/grounding" + pathname, { mode: "pilot" });
  await call("/operator/delivery" + pathname, { stream: true });

  const page = await context.newPage();
  await page.goto(origin + "/playground");
  await page.getByRole("combobox").selectOption(bot._id);
  const widgetDir = fileURLToPath(new URL("../../npm-module", import.meta.url));
  widget = spawn(process.execPath, ["node_modules/vite/bin/vite.js", "--host", "127.0.0.1", "--port", "3218", "--strictPort"], {
    cwd: widgetDir, env: { ...process.env, VITE_API_URL: api, VITE_BOTLY_API_KEY: bot.apikey }, stdio: "ignore",
  });
  widgetExit = once(widget, "exit");
  for (let i = 0; ; i++) {
    if (await fetch(widgetOrigin, { signal: AbortSignal.timeout(250) }).then((r) => r.ok, () => false)) break;
    assert(i < 40, "Widget preview failed to start");
    await wait(250);
  }
  const widgetPage = await context.newPage();
  await widgetPage.goto(widgetOrigin);
  await widgetPage.getByRole("button", { name: "Open chat" }).click();
  for (const target of [page, widgetPage]) {
    const input = target.getByPlaceholder("Type your message...");
    await input.fill(question);
    await input.press("Enter");
    const stop = target.getByRole("button", { name: "Stop", exact: true });
    await stop.waitFor();
    assert.equal(await target.getByRole("link", { name: "Source 1", exact: true }).count(), 0);
    await stop.click();
    await target.getByText("Response stopped.", { exact: true }).waitFor();
    await input.fill(question);
    await input.press("Enter");
    await target.getByRole("link", { name: "Source 1", exact: true }).waitFor();
    await target.getByText(/Rinse the inlet filter\./).waitFor();
  }

  const progressTimes = [];
  const verifiedTimes = [];
  const baselineTimes = [];
  const headers = { apikey: bot.apikey, "Content-Type": "application/json", "X-Botly-Response-Format": "grounded-v1" };
  const body = JSON.stringify({ userMessage: question });
  for (let i = 0; i < 7; i++) {
    let start = performance.now();
    const streamed = await fetch(origin + "/bot-api/botResponse/stream", { method: "POST", headers, body });
    let firstProgress, firstVerified;
    const result = await readChatStream(streamed.body, {
      progress: () => { firstProgress ??= performance.now() - start; },
      delta: () => { firstVerified ??= performance.now() - start; },
    });
    assert.equal(result.reply, reply);
    assert(firstProgress < firstVerified);
    start = performance.now();
    const legacy = await fetch(origin + "/bot-api/botResponse", { method: "POST", headers, body });
    assert.equal((await legacy.json()).data, reply);
    if (i > 1) {
      baselineTimes.push(performance.now() - start);
      progressTimes.push(firstProgress);
      verifiedTimes.push(firstVerified);
    }
  }
  const progressP95 = Math.max(...progressTimes);
  const verifiedP95 = Math.max(...verifiedTimes);
  const baselineP95 = Math.max(...baselineTimes);
  assert(progressP95 <= 250, "First progress P95 exceeded 250 ms");
  assert(verifiedP95 <= baselineP95 * 1.1, "Verified text P95 regressed by more than 10%");
  await call("/operator/delivery" + pathname, { stream: false });
  const disabled = await fetch(origin + "/bot-api/botResponse/stream", { method: "POST", headers, body });
  assert.equal(disabled.status, 404);
  assert.equal((await disabled.json()).code, "STREAM_DISABLED");
  console.log(JSON.stringify({ playground: true, widget: true, stop: true, citations: true, rollback: true,
    providerDelayMs: 750, samples: progressTimes.length, progressP95, verifiedP95, baselineP95 }));
} finally {
  await browser.close();
  if (widget) {
    widget.kill("SIGTERM");
    await widgetExit;
  }
}
