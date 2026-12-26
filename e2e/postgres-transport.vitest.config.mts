import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "../src") } },
  test: {
    include: ["e2e/postgres-transport-source.test.ts"],
    environment: "node",
    globals: false,
    maxWorkers: 1,
    testTimeout: 30000,
  },
});
