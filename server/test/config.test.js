import { test, expect } from "vitest";
import { settings } from "../src/config/env.js";
test("invalid configuration only identifies field names", () => {
  for (const value of [
    { JWT_SECRET: "private" },
    { MONGODB_URL: "private" },
    { CORS_ORIGIN: "private" },
    { LLM_PROVIDER: "gemini", GEMINI_API_KEY: undefined },
  ]) {
    expect(() => settings({ ...process.env, ...value })).toThrow(
      /^Invalid configuration fields: [A-Z_, ]+$/,
    );
  }
});
