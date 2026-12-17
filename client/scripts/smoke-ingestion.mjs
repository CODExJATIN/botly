import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";

const origin = process.env.BOTLY_DASHBOARD_ORIGIN ?? "http://127.0.0.1:3217";
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.BOTLY_CHROMIUM,
});
try {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
  });
  const page = await context.newPage();
  const register = await context.request.post(
    origin + "/frontend-api/auth/register",
    {
      headers: { Origin: origin },
      data: {
        email: randomUUID() + "@fixture.invalid",
        password: randomUUID(),
      },
    },
  );
  assert.equal(register.status(), 200);
  const product = await context.request.post(origin + "/frontend-api/botForm", {
    headers: { Origin: origin },
    data: {
      botName: "Browser ingestion fixture",
      model: "Gemini",
      botType: "FAQ Bot",
      description: "Browser fixture",
      targetAudience: "Test",
      responseStyle: "short",
      websiteUrl: origin,
      capabilities: ["help"],
      manualContext: [{ input: "Old question", output: "Old answer" }],
    },
  });
  assert.equal(product.status(), 201);
  const open = async () => {
    await page.goto(origin + "/bots");
    await page
      .getByText("Browser ingestion fixture", { exact: true })
      .first()
      .click();
    const region = page.getByRole("region", { name: "Knowledge Base" });
    await region.waitFor();
    return region;
  };
  let region = await open();
  assert.equal(await region.getByText("No imports yet.").count(), 1);
  await region.getByRole("button", { name: "Add FAQ", exact: true }).focus();
  await page.keyboard.press("Enter");
  await region
    .getByRole("textbox", { name: "Question" })
    .fill("Where is the blue tent?");
  await region
    .getByRole("textbox", { name: "Answer" })
    .fill("The blue tent is beside the north entrance.");
  await region.getByRole("button", { name: "Import knowledge" }).click();
  await region
    .getByRole("status")
    .filter({ hasText: "Import submitted" })
    .waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  region = await open();
  await region
    .getByText(/completed · publish/)
    .first()
    .waitFor({ timeout: 30000 });
  assert(await region.getByText("Version 1", { exact: false }).count());
  await region.getByRole("button", { name: "Replace", exact: true }).click();
  await region
    .locator('input[type="file"]')
    .setInputFiles({
      name: "replacement.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("The blue tent is now near the entrance gate."),
    });
  await region.getByRole("button", { name: "Submit replacement" }).click();
  await region
    .getByText("Version 2", { exact: false })
    .first()
    .waitFor({ timeout: 30000 });
  page.once("dialog", (dialog) => void dialog.accept());
  await region.getByRole("button", { name: "Restore", exact: true }).click();
  await region
    .getByRole("status")
    .filter({ hasText: "Version restored" })
    .waitFor();
  page.once("dialog", (dialog) => void dialog.accept());
  await region.getByRole("button", { name: "Delete", exact: true }).click();
  await region.getByText("No sources yet.").waitFor();
  await delay(100);
  console.log(
    JSON.stringify({
      desktop: true,
      mobile: true,
      keyboard: true,
      manualFAQ: true,
      reload: true,
      replacement: true,
      rollback: true,
      deletion: true,
    }),
  );
} finally {
  await browser.close();
}
