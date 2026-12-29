#!/usr/bin/env bun
// The only inputs are the versioned repository fixture and fixed local runner.
// Do not add a connection, file, SQL or shell argument to this command.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { buildSyntheticTransformProof } from "./migration-proof/synthetic-transform-proof";

if (process.argv.length !== 2) {
  console.error("Usage: bun --no-install --no-env-file scripts/prove-sqlite-migration.ts (no arguments)");
  process.exit(2);
}
try {
  const runner = fileURLToPath(new URL("./migration-proof/sqlite-fixture.py", import.meta.url));
  const proc = spawnSync(process.platform === "win32" ? "python" : "python3", ["-I", "-B", runner], {
    input: JSON.stringify(buildSyntheticTransformProof()), encoding: "utf8",
    timeout: 10_000, maxBuffer: 128 * 1024, shell: false, windowsHide: true,
  });
  if (proc.error || proc.signal || !proc.stdout) {
    console.error("Proof not completed: Python 3.8+ with standard-library sqlite3 is required.");
    process.exit(2);
  }
  process.stdout.write(proc.stdout);
  process.exitCode = proc.status ?? 2;
} catch {
  console.error("Proof not completed: the versioned transformation fixture could not be planned.");
  process.exitCode = 2;
}
