import { defineConfig } from "vitest/config";
export default defineConfig({
  test: { include: ["scripts/conformance/mysql-tls.test.ts"], environment: "node", maxWorkers: 1 },
});
