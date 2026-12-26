# SQL Server adapter milestone 1: offline T-SQL subset

This is a **standalone, local, offline importer**, not an application engine registration.
It emits a SQL Server extension of canonical schema model v1: the same field, index,
constraint, relationship, namespace and source-metadata structures, with
`engine: "sqlserver"` and exact typed entities. The model is intentionally not accepted
by the existing persisted scan, connector, transform, migration or live-query APIs.
It uses no new dependency, database, credential, provider, data rows or network service.

## Try the synthetic fixture

Prerequisite: the project's existing Bun runtime. From a source checkout:

```sh
bun --no-install --no-env-file scripts/import-tsql.ts --file examples/sqlserver-offline/schema.sql --database synthetic
```

This reads only the named regular local file (up to 500,000 UTF-8 bytes). It prints
one JSON model on stdout and exits 0 on success. On refusal it prints
`{"error":"<code>"}` on stderr, exits 2, and emits no partial model, SQL text, or input
path in the error. Keep the output local: declared literal defaults are part of the
schema and can contain sensitive values. The database option is a caller-provided
label, not proof of a database's identity. The successful output has an import
timestamp; the fixture golden fixes that timestamp only to make regression tests
deterministic.

The sample declares the `Sales.Data` namespace, an account table whose name includes
an escaped bracket, and an order table. It includes a composite primary key, an
ordered composite foreign key, a declared identity sequence, literal defaults,
and a nonclustered index with ordered keys and an included field. The corresponding
canonical model is pinned in [schema.expected.json](../examples/sqlserver-offline/schema.expected.json).

## Verified input grammar

| Construct | Supported in this slice |
|---|---|
| Statements | Separate with semicolon or a standalone `GO` line (without a repetition count). Line comments, nested block comments and escaped quotes are lexed before separating statements. |
| Names | Two-part schema/table names only. Simple bare identifiers and escaped bracket identifiers; double-quoted identifiers only after an explicit `SET QUOTED_IDENTIFIER ON` statement. |
| Namespace/table | `CREATE SCHEMA name` with optional named `AUTHORIZATION`; `CREATE TABLE schema.table (...)`. Namespaces referenced by declared tables are represented without guessing ownership. |
| Columns | Explicit `NULL`/`NOT NULL` or primary-key-implied not-null. Bounded built-in scalar types; explicit char/varchar/nchar/nvarchar/binary/varbinary length (or MAX for variable types), explicit decimal/numeric precision and scale; date/time and integer types. Identity with optional integer seed/increment, and literal-only defaults (numeric, quoted text, Unicode text, NULL, optional surrounding parentheses). |
| Named constraints | Table-level named primary and unique constraints, optional explicit CLUSTERED/NONCLUSTERED modifier; named foreign keys in CREATE TABLE or simple ALTER TABLE ADD CONSTRAINT. Ordered source and referenced columns, explicit ON DELETE/UPDATE actions. |
| Indexes | CREATE [UNIQUE] [CLUSTERED/NONCLUSTERED] INDEX with column keys, ASC/DESC ordering and optional INCLUDE for non-clustered shapes. No expression/filter/storage options. |

This is a structural subset parser, **not a SQL Server syntax validator** or an
execution planner. It refuses unsupported statements and clauses rather than
silently importing a different schema. For example, strip unsupported environment
boilerplate only after checking that it is not part of the intended schema; do not
blindly remove constraints from a production script.

Explicitly not supported: live introspection, script execution, rows or INSERT,
UPDATE, DELETE, database USE/CREATE DATABASE, arbitrary SET values, DROP/ALTER
changes other than named ADD CONSTRAINT, unqualified or cross-database references,
user-defined types, unnamed/inline constraints, computed columns, CHECK constraints,
views, functions, triggers, programmable defaults, quoted-identifier OFF mode,
column collations, index filters/storage clauses, or general SSMS dump options.
There is no automatic dialect detection, database/catalog coverage claim, schema
migration generation, or validation of server-specific data-type/range semantics.

## Canonical identities and unknowns

- Exact namespace and short-name strings are retained. The qualified model name
  brackets/escapes components when needed, including literal dots and closing
  brackets. Model IDs are derived from framed tuples, so embedded delimiters
  do not collapse distinct structures.
- The importer does not guess the server's default schema, collation, or
  default column nullability. Unqualified names and ambiguous case-only
  duplicates/references are refused; this is a conservative exact-name subset,
  not a prediction of SQL Server's full Unicode collation behavior.
- A foreign key must reference an explicitly imported table and an exact ordered
  primary/unique key (or unique index), with equal column counts and identical
  normalized type spellings. Other valid SQL Server type coercions, key orderings
  and unresolved references are not asserted. SET DEFAULT requires explicit
  defaults; SET NULL requires nullable columns.
- Composite-key fields are not each marked individually unique. Explicit
  relationships preserve ordered pairs and distinguish optionality from
  non-nullability. The importer does not fabricate relationships from naming
  patterns or inferred statistics.
- Unsupported/malformed/case-ambiguous input refuses the entire import. A
  successful model retains warnings about unknown collation, catalog coverage
  and session defaults, and limitations recording that its evidence is supplied
  DDL only. No row estimates, runtime usage or live capabilities are invented.

## Conformance tests and next milestone

`tests/tsql-ddl.test.ts` exercises the golden schema and actual local CLI,
distinct identities, quote/comment handling, case-only collisions, unresolved or
incompatible references, unsupported syntax, malformed/oversize/unreadable and
invalid UTF-8 inputs. Run it with the existing test runner:

```sh
bun run test -- tests/tsql-ddl.test.ts
```

The global engine capability list remains unchanged on purpose. A later
separately-reviewed milestone can add application import, persistence and
disposable SQL Server metadata conformance after verifying all capability guards.
Live connectors, migration generation and production database access are not
authorized or implemented by this milestone.
