// @vitest-environment node
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { buildSyntheticTransformProof } from "../scripts/migration-proof/synthetic-transform-proof";

const runner = fileURLToPath(new URL("../scripts/migration-proof/sqlite-fixture.py", import.meta.url));
const fixture = fileURLToPath(new URL("../examples/migration-proof/pg-sqlite-invoices-v1.json", import.meta.url));
const sha = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

function verify(packet: unknown) {
  const proc = spawnSync(process.platform === "win32" ? "python" : "python3", ["-I", "-B", runner], {
    encoding: "utf8", input: JSON.stringify(packet), timeout: 10_000, maxBuffer: 128 * 1024,
  });
  if (proc.error) throw new Error("Tests require Python 3.8+ with sqlite3: " + proc.error.message);
  expect(proc.signal).toBeNull();
  expect(proc.stderr).toBe("");
  const report: {
    fixtureChecksPassed: boolean; productionReadiness: string; identity?: Record<string, string>;
    error?: string; checks?: { id: string; outcome: string }[]; gaps?: { id: string; outcome: string }[];
  } = JSON.parse(proc.stdout);
  return { report, status: proc.status, stdout: proc.stdout };
}
const failures = (packet: ReturnType<typeof buildSyntheticTransformProof>) => {
  const { status, report } = verify(packet);
  expect(status).toBe(1);
  expect(report.fixtureChecksPassed).toBe(false);
  expect(report.productionReadiness).toBe("requires_manual_review");
  return report.checks?.filter(c => c.outcome === "fail").map(c => c.id);
};

describe("versioned synthetic PostgreSQL to SQLite fixture proof", () => {
  it("uses the actual planner and row converter; exports identities, not runnable SQL", () => {
    const packet = buildSyntheticTransformProof();
    expect(packet).toEqual(buildSyntheticTransformProof());
    expect(packet.identity.fixtureSha256).toBe(sha(fixture));
    for (const v of Object.values(packet.identity)) expect(v).toMatch(/^[0-9a-f]{64}$/);
    expect(packet.scope).toEqual({sourceEngine: "postgres", targetEngine: "sqlite", family: "sql_to_sql"});
    expect(packet.lossyFields).toEqual(expect.arrayContaining([
      {entity:"public.invoices",field:"amount",action:"convert"},
      {entity:"public.invoices",field:"issued_at",action:"convert"},
    ]));
    expect(JSON.stringify(packet)).not.toMatch(/CREATE TABLE|INSERT INTO/);
    expect(Object.keys(packet.transformedRows).sort()).toEqual(["main.invoice_lines", "main.invoices"]);
  });

  it("repeats exact proof bytes and distinguishes observed loss, unknowns and unexecuted artifacts", () => {
    const first = verify(buildSyntheticTransformProof());
    expect(first.status).toBe(0);
    expect(verify(buildSyntheticTransformProof()).stdout).toBe(first.stdout);
    expect(first.report.identity?.runnerSha256).toBe(sha(runner));
    expect(first.report.fixtureChecksPassed).toBe(true);
    expect(first.report.productionReadiness).toBe("requires_manual_review");
    expect(first.report.checks).toHaveLength(15);
    expect(first.report.checks?.every(c => c.outcome === "pass")).toBe(true);
    expect(first.report.gaps).toEqual([
      {id:"decimal-exactness",outcome:"observed_loss"},
      {id:"timezone-semantic-equivalence",outcome:"not_proven"},
      {id:"generated-ddl-etl-and-live-source",outcome:"not_executed"},
    ]);
    expect(first.stdout).not.toContain("12345678901234567890");
  }, 25_000);

  it("runs the public zero-argument CLI outside the repository and refuses an extra argument", () => {
    const script = fileURLToPath(new URL("../scripts/prove-sqlite-migration.ts", import.meta.url));
    // CI and the supported recipe use pinned Bun; Node+tsx is a local dev fallback.
    const bun = spawnSync("bun", ["--version"], {encoding: "utf8", timeout: 2_000}).status === 0;
    const prefix = bun ? ["--no-install", "--no-env-file"] : ["--import", import.meta.resolve("tsx")];
    const invoke = (...args: string[]) => spawnSync(bun ? "bun" : process.execPath, [...prefix, script, ...args], {
      cwd: tmpdir(), encoding: "utf8", timeout: 10_000, maxBuffer: 128 * 1024,
    });
    const result = invoke();
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe(verify(buildSyntheticTransformProof()).stdout);
    const rejected = invoke("--database");
    expect(rejected.status).toBe(2);
    expect(rejected.stdout).toBe("");
  }, 35_000);

  it("detects legal omissions and same-count identity substitutions, even when SQLite accepts both", () => {
    const omitted = buildSyntheticTransformProof();
    omitted.transformedRows["main.invoice_lines"].pop();
    expect(failures(omitted)).toEqual(expect.arrayContaining(["invoice_lines.cardinality", "invoice_lines.composite-identities"]));
    const substituted = buildSyntheticTransformProof();
    substituted.transformedRows["main.invoice_lines"][0].line_no = 42;
    expect(failures(substituted)).toEqual(["invoice_lines.composite-identities"]);
  }, 25_000);

  it("detects a wrong target key order in the actual plan projection", () => {
    const p = buildSyntheticTransformProof();
    p.target.find(t => t.name === "main.invoices")!.pk.reverse();
    expect(failures(p)).toEqual(["target-column-and-constraint-shape"]);
  }, 15_000);

  it("does not equate NULL with blank, or matching identities with matching timestamp text", () => {
    const p = buildSyntheticTransformProof();
    p.transformedRows["main.invoices"][0].memo = "";
    p.transformedRows["main.invoices"][0].issued_at = "2030-01-10";
    expect(failures(p)).toEqual(["nullable-and-unique-values", "timestamp-text-roundtrip"]);
  }, 15_000);

  it("does not let the known decimal loss hide a corrupted small or high-precision amount", () => {
    for (const tenant of [2, 1]) {
      const packet = buildSyntheticTransformProof();
      const row = packet.transformedRows["main.invoices"].find(r => r.tenant_id === tenant && r.invoice_no === 7)!;
      row.amount = 0;
      expect(failures(packet)).toEqual(["amount-conversion-and-representable-exactness"]);
    }
  }, 25_000);

  it("fails closed on orphaned rows, unknown fixture versions and malformed identity fields", () => {
    const invalid = buildSyntheticTransformProof();
    invalid.transformedRows["main.invoice_lines"][0].tenant_id = 42;
    for (const packet of [invalid, {...invalid, fixtureId: "unsupported/v2"}, {...invalid, identity: {}}]) {
      const {status, report} = verify(packet);
      expect(status).toBe(1);
      expect(report).toMatchObject({fixtureChecksPassed:false, error:"fixture_not_verified"});
    }
  }, 35_000);
});
