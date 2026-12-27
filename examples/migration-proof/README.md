# Try a migration proof without a database account

Can a relational transformation preserve a tenant-scoped invoice key and still lose money precision? **Yes.** This fixed, fictional PostgreSQL → SQLite example lets you see both outcomes in one offline report. It is a regression fixture for the transformation engine, not an import tool or a migration approval.

## Run it

From the repository root, with the pinned Bun and frozen project dependencies installed, plus Python 3.8+ with standard-library `sqlite3`:

```sh
bun --no-install --no-env-file scripts/prove-sqlite-migration.ts
```

There are no arguments. The CLI writes one JSON document to stdout on completed checks and does not save files. It does not use a database URL, provider key, customer rows or the application's stores. The only SQL database opened is a temporary SQLite **in-memory** connection. The connection closes at the end of each run.

- Exit **0**: every listed fixture check behaved as expected, **not** that the entire migration is safe.
- Exit **1**: at least one fixture invariant failed or the planned rows/shape could not be verified. A hard failure returns a short error instead of partially passing evidence.
- Exit **2**: unsupported invocation, missing runner or incomplete planning. This is not a successful proof.

## What is tested

The [fixture](pg-sqlite-invoices-v1.json) defines three fictional invoices and four lines. Two tenants deliberately share invoice number 7 and receipt code A. The project's existing DDL parser, transformation planner and row converter produce the actual target projection and converted rows. A [small independent oracle](../../scripts/migration-proof/sqlite-fixture.py) creates a fixed reference schema. It compares the planned column order/type/nullability, ordered PK/unique/FK columns and referenced table to SQLite's own metadata, then inserts the converted rows with bound parameters.

| Evidence | Why it matters |
| --- | --- |
| Source vs stored counts **and** tuples of ordered key columns for both tables | A row may disappear or be replaced by a different valid row without violating a database constraint. |
| Nullable memo and scoped unique values, exact timestamp **text** | A blank string is not NULL. Preserving an offset literal is not evidence that two engines compare instants the same way. |
| Amounts match an independent bound SQLite numeric cast of the original literals; the two exactly representable small amounts retain their source decimal values | The deliberate high-precision gap cannot mask corruption of any invoice amount. |
| Foreign keys enabled and no stored orphans | A child must match the parent in the **same** tenant. |
| Rejections of duplicate PK, required NULL, scoped UNIQUE collision and cross-tenant orphan | Each deliberately invalid insert must fail for the expected constraint. Savepoints isolate the probes. |
| Deliberately deleted but otherwise valid line | SQLite accepts the deletion, but the source and stored identities no longer agree. |

## How to read the report

`db-architect.synthetic-transform-proof/v1` is scoped to fixture `pg-sqlite-invoices/v1` and family `sql_to_sql`. Read **checks and gaps together**. In the reference fixture, all 15 structural/value/negative checks pass while:

- `decimal-exactness: observed_loss`: one high-precision source decimal does not equal the stored SQLite numeric value. This is a measured difference, not an estimated risk.
- `timezone-semantic-equivalence: not_proven`: the offset-bearing timestamp strings survived, but no real PostgreSQL session, timezone conversion, DST or engine comparison was exercised.
- `generated-ddl-etl-and-live-source: not_executed`: generated SQL/ETL is **never executed** or sent to the oracle. The fixed reference DDL is not a substitute for a generated-script rehearsal.

`productionReadiness` is always `requires_manual_review`. Full dataset reconciliation, SQL/ETL executability, indexes outside the fixture, collation, permissions, triggers, CASCADE behavior, performance, cutover and rollback are not covered.

The report records the SQLite runtime version and SHA-256 identities for the **exact fixture file bytes**, **target projection + runtime mapping**, **fixed reference DDL bytes**, **oracle source bytes**, and **generated DDL with only its volatile generated-at timestamp replaced**. A changed DDL header format is refused, not silently normalized away. These fingerprints identify the scope; they are not signatures or proof of production equivalence. There is no timestamp or raw source row in the report. The same checkout and SQLite runtime produce repeatable report bytes.

To exercise the deliberate corruption cases as well:

```sh
bun --no-install --no-env-file run test tests/synthetic-transform-proof.test.ts
```

Those tests independently alter the converter output (missing line, equal-count identity swap, NULL→blank, changed timestamp, corrupted small or high-precision amount, invalid cross-tenant reference) and target projection (composite key order). Each counterexample must actually fail. For reviewing changes **between two PostgreSQL schema snapshots**, use the separate [offline schema-change review](../../docs/OFFLINE_REVIEW.md).
