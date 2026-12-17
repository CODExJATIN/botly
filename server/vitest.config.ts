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
      thresholds: {
        lines: 85,
        "src/modules/ingestion/**/*.ts": { lines: 90 },
        "src/modules/ingestion/{chunking,parsing}.ts": { lines: 95 },
        "src/modules/ingestion/queue.ts": { lines: 90 },
        "src/infrastructure/**/*.ts": { lines: 90 },
        "src/modules/rag/**/*.ts": { lines: 90 },
      },
    },
  },
});
