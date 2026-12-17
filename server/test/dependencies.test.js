import { it, expect, vi } from "vitest";
import { settings } from "../src/config/env.js";
import { Gate } from "../src/infrastructure/connections.js";
import { AppError } from "../src/shared/errors.js";
it.each([
  { VECTOR_PROVIDER: "shadow" },
  { QDRANT_ENABLED: "true" },
  { REDIS_QUEUE_ENABLED: "true" },
  { BOT_CONFIG_CACHE_ENABLED: "true" },
  { REDIS_CACHE_ENABLED: "true" },
  { METRICS_ENABLED: "true" },
  { QDRANT_VECTOR_SIZE: "64" },
  {
    REDIS_QUEUE_URL: "redis://:123@queue:6379",
    REDIS_CACHE_URL: "redis://:123@queue:6379/1",
  },
])("rejects contradictory settings %o", (flags) => {
  expect(() => settings({ ...process.env, ...flags })).toThrow();
});
it("rejects overload and bounds transient retries without retrying access errors", async () => {
  const gate = new Gate(1);
  const busy = gate.run(() => new Promise(() => {}), 15);
  await expect(gate.run(async () => true, 20)).rejects.toThrow();
  await expect(busy).rejects.toThrow();
  for (const [error, n] of [
    [new Error(), 3],
    [new AppError("FORBIDDEN"), 1],
    [{ status: 400 }, 1],
  ]) {
    const fn = vi.fn().mockRejectedValue(error);
    await expect(gate.run(fn, 1000)).rejects.toThrow();
    expect(fn).toHaveBeenCalledTimes(n);
  }
});
it("allows private Docker DNS names only on HTTP transports", () => {
  const config = {
    ...process.env,
    QDRANT_ENABLED: "true",
    QDRANT_API_KEY: "x".repeat(32),
    QDRANT_URL: "http://qdrant:6333",
  };
  expect(settings(config).QDRANT_URL).toBe(config.QDRANT_URL);
  expect(() =>
    settings({ ...config, QDRANT_URL: "ftp://qdrant:6333" }),
  ).toThrow();
});
