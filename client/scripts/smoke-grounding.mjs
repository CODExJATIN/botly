import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const origin = "http://127.0.0.1:3217";
const widgetOrigin = "http://127.0.0.1:3218";
const apiOrigin = process.env.INGESTION_API_ORIGIN;
const authorization = "Bearer " + process.env.OPERATOR_TOKEN;
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.BOTLY_CHROMIUM,
});
let widget, widgetExit;
try {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
  });
  async function call(path, body, status = 200) {
    const url = path.startsWith("/operator") ? apiOrigin + path : origin + path;
    const headers = { Origin: origin, Authorization: authorization };
    const response =
      body === undefined
        ? await context.request.get(url, { headers })
        : await context.request.post(url, { data: body, headers });
    assert.equal(response.status(), status, path);
    return response.json();
  }
  await call("/frontend-api/auth/register", {
    email: randomUUID() + "@grounding.invalid",
    password: randomUUID(),
  });
  await call(
    "/frontend-api/botForm",
    {
      botName: "Grounding browser fixture",
      model: "Gemini",
      botType: "FAQ Bot",
      description: "Citations fixture",
      targetAudience: "Test",
      responseStyle: "short",
      websiteUrl: origin,
      capabilities: ["support"],
      restrictedTopics: ["staff payroll"],
      manualContext: [
        {
          input: "How do I fix E402? The inlet filter is blocked.",
          output: "Rinse the inlet filter and restart the pump.",
        },
        {
          input: "E402X means the inlet sensor is defective.",
          output: "Contact the equipment desk.",
        },
      ],
    },
    201,
  );
  const {
    data: [bot],
  } = await call("/frontend-api/getBot");
  const pathname = "/" + bot.ownerid + "/" + bot._id;
  const operator = "/operator/hybrid" + pathname;
  const { generation } = await call(
    operator + "/reindex",
    { model: "minilm" },
    202,
  );
  const started = performance.now();
  for (;;) {
    const status = await call(operator);
    const row = status.jobs.find((job) => job.generation === generation);
    if (row?.status === "verified") break;
    assert.notEqual(row?.status, "failed", row?.error);
    assert(performance.now() - started < 30000, "Reindex did not finish");
    await pause(200);
  }
  await call(operator + "/rollout", { action: "pilot", generation });
  const grounding = "/operator/grounding" + pathname;
  await call(grounding, { mode: "pilot" });
  const page = await context.newPage();
  await page.goto(origin + "/playground");
  await page.getByRole("combobox").selectOption(bot._id);
  async function chat(target, text, expected) {
    const field = target.getByPlaceholder("Type your message...");
    await field.fill(text);
    await field.press("Enter");
    await target
      .getByText(expected, { exact: typeof expected === "string" })
      .first()
      .waitFor({ timeout: 15000 });
  }
  await chat(
    page,
    "How do I fix E402?",
    /Rinse the inlet filter and restart the pump\./,
  );
  const source = page.getByRole("link", { name: "Source 1", exact: true });
  await source.focus();
  await source.press("Enter");
  assert((await source.getAttribute("href")).startsWith("#"));
  assert.equal(await page.getByText("Sources", { exact: true }).count(), 1);
  assert.equal(
    await page.getByRole("link", { name: /How do I fix E402/ }).count(),
    0,
  );
  await chat(page, "Can you help with my pump?", "Clarification needed");
  await chat(page, "What does E999 mean?", "Insufficient evidence");
  await chat(page, "How much are the employees paid?", "Restricted topic");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByText("Restricted topic", { exact: true }).waitFor();

  const widgetDir = fileURLToPath(new URL("../../npm-module", import.meta.url));
  widget = spawn(
    process.execPath,
    [
      "node_modules/vite/bin/vite.js",
      "--host",
      "127.0.0.1",
      "--port",
      "3218",
      "--strictPort",
    ],
    {
      cwd: widgetDir,
      env: {
        ...process.env,
        VITE_API_URL: apiOrigin,
        VITE_BOTLY_API_KEY: bot.apikey,
      },
      stdio: "ignore",
    },
  );
  widgetExit = once(widget, "exit");
  for (let i = 0; ; i++) {
    const alive = await fetch(widgetOrigin, {
      signal: AbortSignal.timeout(300),
    }).then(
      (r) => r.ok,
      () => false,
    );
    if (alive) break;
    assert(i < 40, "Widget preview did not start");
    await pause(250);
  }
  const widgetPage = await context.newPage();
  await widgetPage.goto(widgetOrigin);
  await widgetPage.getByRole("button", { name: "Open chat" }).click();
  await chat(
    widgetPage,
    "How do I fix E402?",
    /Rinse the inlet filter and restart the pump\./,
  );
  await widgetPage
    .getByRole("link", { name: "Source 1", exact: true })
    .waitFor();
  assert.equal(
    await widgetPage.getByText("Sources", { exact: true }).count(),
    1,
  );
  await chat(widgetPage, "Can you help with my pump?", "Clarification needed");
  await chat(widgetPage, "What does E999 mean?", "Insufficient evidence");
  await chat(
    widgetPage,
    "How much are the employees paid?",
    "Restricted topic",
  );
  const memoryEnabled = process.env.CONVERSATION_MEMORY_ENABLED === "true";
  if (memoryEnabled) {
    const controls = "/operator/memory" + pathname;
    await call(controls, { mode: "pilot" });
    for (const [target, resetName] of [[page, "Reset"], [widgetPage, "Reset conversation"]]) {
      const reset = target.getByRole("button", { name: resetName, exact: true });
      await reset.click();
      await target.getByText("Restricted topic", { exact: true }).waitFor({ state: "detached" });
      await chat(target, "How do I fix E402?", /Rinse the inlet filter and restart the pump\./);
      const prior = await target.getByRole("link", { name: "Source 1", exact: true }).count();
      const field = target.getByPlaceholder("Type your message...");
      await field.fill("How do I fix it?");
      const answer = target.waitForResponse(
        (reply) => reply.url().endsWith("/bot-api/botResponse") && reply.request().method() === "POST",
      );
      await field.press("Enter");
      const reply = await answer;
      assert.equal(reply.status(), 201);
      const details = await reply.json();
      assert.equal(details.meta.outcome, "answer");
      assert.equal(details.meta.citations.length, 1);
      assert.equal(details.data, "Rinse the inlet filter and restart the pump.");
      await target.getByRole("link", { name: "Source 1", exact: true }).nth(prior).waitFor();

      // Revoke this visitor's token out of band to exercise the restart notice.
      const resetResponse = await context.request.post(apiOrigin + "/bot-api/conversation/reset", {
        headers: { apikey: bot.apikey, "X-Conversation-Token": reply.headers()["x-conversation-token"] },
      });
      assert.equal(resetResponse.status(), 204);
      await chat(target, "How do I fix it?", "A new conversation has started. Send your message again.");
      assert.equal(await target.getByRole("link", { name: "Source 1", exact: true }).count(), 0);
      await chat(target, "How do I fix it?", "Clarification needed");
    }
    await call(controls, { mode: "off" });
    assert.equal((await call(controls)).mode, "off");
  }
  await call(grounding, { mode: "off" });
  assert.equal((await call(grounding)).mode, "off");
  console.log(
    JSON.stringify({
      playground: true,
      widget: true,
      keyboardCitation: true,
      linklessSource: true,
      allOutcomes: true,
      conversationMemory: memoryEnabled,
      rollback: true,
    }),
  );
} finally {
  await browser.close();
  if (widget) {
    widget.kill("SIGTERM");
    await widgetExit;
  }
}
