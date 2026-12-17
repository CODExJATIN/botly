import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    setupFiles: ["./test/setup.js"],
    testTimeout: 30000,
    hookTimeout: 120000,
    restoreMocks: true,
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      thresholds: { lines: 80, "src/modules/rag/**/*.ts": { lines: 90 } },
    },
  },
});
