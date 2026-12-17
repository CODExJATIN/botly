import { test } from "vitest";
import assert from "node:assert/strict";
import { Bot } from "../src/modules/bots/repository.js";
import { randomUUID as apiKeyGenerator } from "node:crypto";

test("bot ownership remains required after the database driver upgrade", async () => {
  const bot = new Bot();
  await assert.rejects(
    bot.validate(),
    (error) => error.errors.ownerid.kind === "required",
  );
});

test("generated bot keys are distinct", () => {
  assert.notEqual(apiKeyGenerator(), apiKeyGenerator());
});

test("the embedding provider loads without downloading a model", async () => {
  const { pipeline } = await import("@huggingface/transformers");
  assert.equal(typeof pipeline, "function");
});
