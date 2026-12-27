// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseTsqlDdl, TsqlImportError, TSQL_IMPORT_MAX_BYTES } from "@/lib/tsql-ddl";
import { SCHEMA_MODEL_VERSION } from "@/lib/schema-model";

const schema = readFileSync(new URL("../examples/sqlserver-offline/schema.sql", import.meta.url), "utf8");
const golden = JSON.parse(readFileSync(new URL("../examples/sqlserver-offline/schema.expected.json", import.meta.url), "utf8"));
const opts = { database: "synthetic", importedAt: new Date("2026-01-01T00:00:00.000Z") };
const parse = (text: string) => parseTsqlDdl(text, opts);
const tbl = (name: string, fields = "id int NOT NULL, CONSTRAINT pk PRIMARY KEY (id)") => `CREATE TABLE dbo.${name} (${fields});`;

describe("offline SQL Server DDL canonical import", () => {
  it("preserves explicitly declared schema, bracket escapes, double quotes, ordered keys and column modifiers", () => {
    const model = parse(schema);
    expect(model.engine).toBe("sqlserver");
    expect(model.schemaModelVersion).toBe(SCHEMA_MODEL_VERSION);
    expect(model.database).toBe("synthetic");
    expect(model.namespaces).toEqual(["Sales.Data"]);
    expect(model.catalog?.namespaces).toEqual([{ name: "Sales.Data", owner: "owner", tables: 2, views: 0 }]);
    const parent = model.entities.find(e => e.shortName === "Account]Ledger")!;
    const child = model.entities.find(e => e.shortName === "Order")!;
    expect(parent.namespace).toBe("Sales.Data");
    expect(parent.name).toBe("[Sales.Data].[Account]]Ledger]");
    expect(child.name).toBe("[Sales.Data].[Order]");
    expect(parent.engine).toBe("sqlserver");
    expect(parent.fields).toEqual([
      expect.objectContaining({ name: "Tenant ID", type: "int", nullable: false, isPrimaryKey: true, isUnique: false }),
      expect.objectContaining({ name: "Account.ID", type: "bigint", nullable: false, identity: "IDENTITY(100,2)", isPrimaryKey: true, isUnique: false }),
      expect.objectContaining({ name: "Display Name", type: "nvarchar(120)", nullable: true, defaultValue: "N'comma, semicolon; and ''quote'''" }),
    ]);
    expect(parent.constraints).toContainEqual(expect.objectContaining({ name: "PK Account", kind: "primary_key", columns: ["Tenant ID", "Account.ID"] }));
    expect(child.constraints).toContainEqual(expect.objectContaining({ name: "FK Order Account", kind: "foreign_key", columns: ["Tenant ID", "Account.ID"], referencedEntity: parent.name, referencedColumns: ["Tenant ID", "Account.ID"], onDelete: "NO ACTION", onUpdate: "CASCADE" }));
    expect(child.indexes).toEqual([expect.objectContaining({ name: "IX Order Account", columns: ["Tenant ID", "Account.ID"], includeColumns: ["Amount"], sortOrders: ["ASC", "DESC"], method: "nonclustered", unique: false })]);
    expect(model.relationships).toEqual([expect.objectContaining({ fromEntity: child.name, fromColumns: ["Tenant ID", "Account.ID"], toEntity: parent.name, toColumns: ["Tenant ID", "Account.ID"], cardinality: "one-to-many", optionality: "optional", provenance: "explicit" })]);
    expect(model.sourceMetadata.source).toBe("sql-ddl:sqlserver:offline");
    expect(model.sourceMetadata.sampleSize).toBeNull();
    expect(model.warnings.join(" ")).toMatch(/collation/i);
    expect(parse(schema)).toEqual(model);
    expect(model).toEqual(golden);
  });

  it("does not collapse dotted or delimiter-like identities, or falsely mark composite-key components unique", () => {
    const model = parse(`CREATE TABLE [x.y].[z] ([a::b] int NOT NULL, b int NOT NULL, CONSTRAINT pk PRIMARY KEY ([a::b], b));
      CREATE TABLE [x].[y.z] (id int NOT NULL, CONSTRAINT pk PRIMARY KEY (id));`);
    expect(new Set(model.entities.map(e => e.id)).size).toBe(2);
    expect(new Set(model.entities.map(e => e.name)).size).toBe(2);
    const composite = model.entities.find(e => e.namespace === "x.y")!;
    expect(composite.fields.every(f => !f.isUnique)).toBe(true);
    expect(model.entities.find(e => e.namespace === "x")!.fields[0].isUnique).toBe(true);
  });

  it("preserves distinct composite mappings and quoted punctuation instead of delimiter hashing", () => {
    const model = parse(`CREATE TABLE dbo.parent ([a,b] int NOT NULL, a int NOT NULL, b int NOT NULL,
      CONSTRAINT pk_parent PRIMARY KEY ([a,b]), CONSTRAINT uq_parent UNIQUE (a,b));
      CREATE TABLE dbo.child ([a,b] int NOT NULL, a int NOT NULL, b int NOT NULL,
      CONSTRAINT fk_one FOREIGN KEY ([a,b]) REFERENCES dbo.parent([a,b]),
      CONSTRAINT fk_two FOREIGN KEY (a,b) REFERENCES dbo.parent(a,b));`);
    expect(model.relationships).toHaveLength(2);
    expect(new Set(model.relationships.map(r => r.id)).size).toBe(2);
    expect(model.relationships.map(r => r.fromColumns)).toEqual([["a,b"], ["a", "b"]]);
  });

  it("does not split GO or comment markers inside quoted identifiers or string defaults", () => {
    const model = parse(`/* outer /* inner */ still comment */ CREATE TABLE dbo.[GO] ([a;--b] varchar(80) NULL DEFAULT ('GO;--/*not a comment*/'));\r\nGO\r\n`);
    expect(model.entities[0].shortName).toBe("GO");
    expect(model.entities[0].fields[0].name).toBe("a;--b");
    expect(model.entities[0].fields[0].defaultValue).toBe("'GO;--/*not a comment*/'");
  });

  it.each([
    [tbl("t", "id int"), "ambiguous_nullability"],
    [tbl("t", "id int NULL, CONSTRAINT pk PRIMARY KEY (id)"), "invalid_reference"],
    [tbl("t") + tbl("T"), "ambiguous_identity"],
    [tbl("t", "id int NOT NULL, ID int NOT NULL"), "ambiguous_identity"],
    [tbl("t", "id int IDENTITY(1,0) NOT NULL"), "unsupported_clause"],
    [tbl("t", "id decimal(1,0) IDENTITY(100,1) NOT NULL"), "unsupported_clause"],
    [tbl("t", "id nvarchar(4001) NOT NULL"), "unsupported_type"],
    [tbl("t", "id int NOT NULL DEFAULT (GETDATE())"), "unsupported_clause"],
    [tbl("t", "id int NOT NULL, CONSTRAINT ck CHECK (id > 0)"), "unsupported_clause"],
    [tbl("t", "id int NOT NULL, CONSTRAINT fk FOREIGN KEY (id) REFERENCES dbo.Missing(id)"), "invalid_reference"],
    [tbl("Source") + tbl("child", "id int NOT NULL, CONSTRAINT fk FOREIGN KEY (id) REFERENCES dbo.source(id)"), "ambiguous_identity"],
    [tbl("t") + tbl("child", "id int NOT NULL, other int NOT NULL, CONSTRAINT fk FOREIGN KEY (id,other) REFERENCES dbo.t(id)"), "invalid_reference"],
    [tbl("t") + tbl("child", "id bigint NOT NULL, CONSTRAINT fk FOREIGN KEY (id) REFERENCES dbo.t(id)"), "invalid_reference"],
    [tbl("t") + tbl("child", "id int NULL, CONSTRAINT fk FOREIGN KEY (id) REFERENCES dbo.t(id) ON DELETE SET DEFAULT"), "invalid_reference"],
    [tbl("t", "id varchar(max) NOT NULL, CONSTRAINT pk PRIMARY KEY (id)"), "unsupported_type"],
    [tbl("t", "id int NOT NULL, extra int NOT NULL") + "CREATE CLUSTERED INDEX ix ON dbo.t(id) INCLUDE(extra);", "unsupported_clause"],
    ["CREATE TABLE t (id int NOT NULL);", "qualified_name_required"],
    ['CREATE TABLE dbo."t" (id int NOT NULL);', "quoted_identifier_mode_required"],
    ["SET QUOTED_IDENTIFIER OFF; " + tbl("t"), "unsupported_statement"],
    ["CREATE TYPE dbo.custom FROM int NOT NULL;", "unsupported_statement"],
    [tbl("t") + "ALTER TABLE dbo.t DROP COLUMN id;", "unsupported_statement"],
    [tbl("t") + "INSERT INTO dbo.t VALUES (7);", "unsupported_statement"],
    ["CREATE TABLE dbo.[unterminated (id int NOT NULL);", "invalid_syntax"],
    ["CREATE TABLE dbo.t (id int NOT NULL,", "invalid_syntax"],
    [" ".repeat(TSQL_IMPORT_MAX_BYTES + 1), "input_limit"],
  ])("refuses unsupported or ambiguous input without echoing raw source", (text, code) => {
    try {
      parse(text);
      expect.unreachable("expected refusal");
    } catch (e) {
      expect(e).toBeInstanceOf(TsqlImportError);
      expect((e as TsqlImportError).code).toBe(code);
      expect((e as Error).message).toBe(code);
    }
  });
});

describe("offline T-SQL local CLI", () => {
  const script = fileURLToPath(new URL("../scripts/import-tsql.ts", import.meta.url));
  const file = fileURLToPath(new URL("../examples/sqlserver-offline/schema.sql", import.meta.url));
  const run = (args: string[]) => {
    const bun = spawnSync("bun", ["--no-install", "--no-env-file", script, ...args], { encoding: "utf8" });
    // The hosted matrix runs the documented Bun command. An existing local
    // TS loader allows the identical CLI source to be exercised without
    // installing another runtime on a limited test computer.
    if (bun.error && (bun.error as NodeJS.ErrnoException).code === "ENOENT") return spawnSync(process.execPath, ["--import", "tsx", script, ...args], { encoding: "utf8" });
    return bun;
  };
  it("prints only the canonical JSON shape from the named local fixture", () => {
    const result = run(["--file", file, "--database", "synthetic"]);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    const model = JSON.parse(result.stdout);
    expect(Number.isFinite(Date.parse(model.sourceMetadata.importedAt))).toBe(true);
    model.sourceMetadata.importedAt = golden.sourceMetadata.importedAt;
    expect(model).toEqual(golden);
  }, 15_000);
  it.each([
    ["C1 control", "\u0085"],
    ["bidi override", "\u202e"],
    ["bidi isolate", "\u2066"],
  ])("refuses a database label containing a %s without emitting the label or a partial model", (_kind, control) => {
    const result = run(["--file", file, "--database", `synthetic${control}label`]);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(JSON.parse(result.stderr)).toEqual({ error: "invalid_identifier" });
  }, 15_000);
  it("refuses malformed/unsupported/unreadable and binary inputs without emitting source or paths", () => {
    const dir = mkdtempSync(join(tmpdir(), "tsql-fixture-"));
    try {
      const malformed = join(dir, "do-not-echo.sql"), binary = join(dir, "binary.sql"), large = join(dir, "large.sql");
      writeFileSync(malformed, "CREATE TABLE private_marker.t (id int NOT NULL); UPDATE private_marker.t SET id=5;");
      writeFileSync(binary, Buffer.from([0xff, 0xfe, 0xff]));
      writeFileSync(large, " ".repeat(TSQL_IMPORT_MAX_BYTES + 1));
      for (const [path, code] of [[malformed, "unsupported_statement"], [binary, "invalid_encoding"], [large, "input_limit"], [dir, "input_unavailable"], [join(dir, "missing.sql"), "input_unavailable"]]) {
        const result = run(["--file", path]);
        expect(result.status).toBe(2);
        expect(result.stdout).toBe("");
        expect(JSON.parse(result.stderr)).toEqual({ error: code });
        expect(result.stderr).not.toContain("private_marker");
        expect(result.stderr).not.toContain(dir);
      }
      expect(JSON.parse(run(["--database", "without-file"]).stderr)).toEqual({ error: "invalid_arguments" });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 15_000);
});
