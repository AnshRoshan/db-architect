/**
 * Export only the closed PostgreSQL → SQLite invoice fixture. This is not an
 * adapter, a schema uploader, or an executor. It never accepts credentials.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type fixtureSchema from "../../examples/migration-proof/pg-sqlite-invoices-v1.json";
import { parseSqlDdl } from "../../src/lib/dsl";
import { planTransform, transformRows } from "../../src/lib/transform";

const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
export function buildSyntheticTransformProof() {
  const fixtureBytes = readFileSync(new URL("../../examples/migration-proof/pg-sqlite-invoices-v1.json", import.meta.url));
  const fixture: typeof fixtureSchema = JSON.parse(fixtureBytes.toString("utf8"));
  const source = parseSqlDdl(fixture.sourceSql, "proof_fixture", "postgres").model;
  const plan = planTransform(source, "sqlite");
  if (fixture.contract !== "db-architect.synthetic-fixture/v1" || fixture.id !== "pg-sqlite-invoices/v1" ||
      source.engine !== "postgres" || plan.targetEngine !== "sqlite" || plan.runtime.kind !== "sql_to_sql") {
    throw new Error("Unsupported synthetic proof scope");
  }
  const target = plan.targetModel.entities.map((table) => ({
    name: table.name,
    columns: table.fields.map((c) => [c.name, c.type.toLowerCase(), c.nullable]),
    pk: table.constraints.find((c) => c.kind === "primary_key")?.columns ?? [],
    unique: table.constraints.filter((c) => c.kind === "unique").map((c) => c.columns),
    fk: table.constraints.filter((c) => c.kind === "foreign_key").map((c) => [c.columns, c.referencedEntity, c.referencedColumns]),
  })).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  // Only the generated-at timestamp on the known second header line is volatile.
  // Refuse a changed format instead of accidentally stripping meaningful SQL.
  const ddlLines = plan.ddl.split("\n");
  const stamp = /^-- Generated \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z — review before applying$/;
  if (!stamp.test(ddlLines[1] ?? "")) throw new Error("Unexpected generated DDL header");
  ddlLines[1] = "-- Generated <timestamp> — review before applying";
  const mapping = { runtime: plan.runtime, target, mappings: plan.mappings };
  return {
    format: "db-architect.synthetic-transform-packet/v1" as const,
    fixtureId: fixture.id,
    scope: { sourceEngine: "postgres", targetEngine: "sqlite", family: "sql_to_sql" },
    identity: {
      // Bytes, not a claim that two differently serialized fixtures are identical.
      fixtureSha256: hash(fixtureBytes),
      mappingSha256: hash(JSON.stringify(mapping)),
      normalizedDdlSha256: hash(ddlLines.join("\n")), // identity only; no SQL leaves this process
    },
    target, sourceRows: fixture.rows, transformedRows: transformRows(plan, fixture.rows),
    lossyFields: plan.mappings.filter((m) => m.lossy || m.action === "drop")
      .map((m) => ({ entity: m.sourceEntity, field: m.sourceField, action: m.action })),
  };
}
