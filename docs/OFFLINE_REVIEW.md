# Offline PostgreSQL schema-change review (v1)

Compare two explicitly supplied structural fixtures without granting a CI job database credentials. The command produces a bounded deterministic JSON artifact for design review; it does not run DDL, connect to a database, make provider calls, upload the input, or create application captures. It uses the existing canonical model, schema diff, schema findings and declared dependency impact engine. Unlike the application's authenticated Compare flow, this command has **no** app project, scan or store IDs. All scope and coverage assertions are supplied by the caller and are unverified.

## Try the fictional example

With the repository's pinned Bun 1.4.4 and frozen dependencies installed:

```sh
bun --no-install --no-env-file run --silent review \
  --before examples/offline-review/before.json \
  --after examples/offline-review/after.json > review.json
```

The two fixtures are fictional. They include changed numeric precision, dropped and added columns/tables/keys, multiple distinct ordered composite FK mappings from `sales.orders` to `auth.accounts`, and indirect declared dependents. The checked-in [golden report](../examples/offline-review/review.json) is the exact report-only output. The command writes one compact UTF-8 JSON document to stdout; shell redirection is optional and is the caller's choice. `--silent` suppresses package-runner command echo; `--no-env-file` prevents automatic dotenv loading and `--no-install` disables Bun runtime auto-install. Only supply explicitly authorized, sanitized metadata files. The result contains table and field names, the declared scope label and structural types/keys; review it for sensitivity before sharing. No inputs or output are persisted by the CLI itself.

## Input contract

Both input files are regular UTF-8 JSON files, using format `db-architect.pg-review-input`, integer version `1`, engine `postgres`. All shown keys are mandatory, except that arrays may be empty as documented. Unknown fields, duplicate object keys (including escaped equivalents), malformed or ambiguous identities, unsupported values, and nonmatching scope are refused, not silently discarded. Do not supply arbitrary SQL, DDL or a raw database dump. The application's existing import parser is not a full PostgreSQL parser and is deliberately not exposed as a CI gate. A future trusted export/manifest implementation is tracked in #43; this small format is not that capture provenance contract.

```json
{
  "format": "db-architect.pg-review-input",
  "version": 1,
  "engine": "postgres",
  "scope": {
    "store": "sample_shop",
    "includedNamespaces": ["public"],
    "excludedNamespaces": [],
    "coverage": "complete_subset"
  },
  "entities": [
    {
      "name": "public.orders",
      "kind": "table",
      "fields": [
        {"name": "order_id", "type": "integer", "nullable": false}
      ],
      "indexes": [],
      "constraints": [
        {"name": "orders_pkey", "kind": "primary_key", "columns": ["order_id"]}
      ]
    }
  ]
}
```

- `scope.store` is a simple logical label, **not** a connection URL, server identity or proof of the same database. Included and excluded namespace sets must be distinct, explicitly listed, and exactly equal between the inputs (order does not matter). Every supplied table must be in an included namespace. Include an empty namespace explicitly if its supported table set is empty.
- `coverage`: `complete_subset` means the caller asserts that the supplied metadata covers this format's supported structural subset in the included namespaces. It is not verified or complete database evidence. `partial` and `unknown` are valid but visibly review-required. Both sides report their own coverage.
- Identifiers use lower-case ASCII `[a-z_][a-z0-9_]{0,62}`; table names are exactly `namespace.table`. No quoted identifiers, arbitrary names/SQL fragments, raw comments or metadata. Entities may be an explicitly supplied empty array; tables have one or more fields. Fields, named indexes and constraints are unique in their table, and supplied index names are unique within their namespace. An entity or stable identifier collision is refused.
- Supported field types: `smallint`, `integer`, `bigint`, `text`, `boolean`, `uuid`, `date`, `timestamp`, `timestamptz`, `json`, `jsonb`, `bytea`, `real`, `double precision`, `numeric`, `varchar`, `inet`, `cidr`, `interval`; also `varchar(n)` / `char(n)` for 1–9999 and `numeric(p,s)` for 1–1000 precision and 0–p scale. Types are exact canonical literal spellings. No arbitrary type definitions, defaults, generated expressions, arrays or definitions are accepted.
- Ordinary plain btree indexes have exactly `name`, ordered `columns`, `unique` (boolean), `method` (literal `btree`). Named primary/unique constraints have `name`, `kind` (`primary_key` or `unique`) and ordered `columns`. At most one primary key, all its supplied fields nonnullable. Foreign keys add `referencedEntity`, ordered `referencedColumns`, `onDelete` and `onUpdate` (exact `NO ACTION`, `RESTRICT`, `CASCADE`, `SET NULL` or `SET DEFAULT`). Both column lists must have equal lengths; contained fields must resolve exactly. A reference outside the supplied entity set is permitted only in an explicitly excluded namespace and recorded as unresolved evidence. Multiple distinct same-endpoint mappings are retained; identical mappings are ambiguous and refused. No inferred relationships are created. This validates the represented metadata shape, not PostgreSQL DDL validity, FK target uniqueness/type compatibility, privileges or live constraints.

## Artifact and review policy

Output has format `db-architect.pg-review`, version 1, canonical model version, input format/version, engine, explicit unverified evidence, matched logical scope, separate before/after coverage and modeled counts, SHA-256 input fingerprints, bounded structural changes, independent declared-dependency review on each snapshot, independent before/after fixed finding observations, policy and limitations. It contains no raw SQL, generated migration, raw parser messages, free-text finding recommendation, score, application IDs, timestamps or input filenames.

The normalization sorts namespaces, tables, fields, indexes and constraints by exact names using locale-independent order; ordered key/column mappings are retained. Field declaration order is outside this contract. All allowlisted objects have a fixed field sequence. Input fingerprints are SHA-256 of compact UTF-8 `JSON.stringify` over that normalized fixture (not the original file bytes). Change/finding IDs are SHA-256 of their fixed projected records. The report's final `sha256` member hashes the entire compact report body without that member. Repeated identical inputs/policy using the same versioned implementation produce byte-identical output (plus one final newline); hashes identify normalized content, not a digital signature or proof of origin. If an implementation change alters the artifact semantics, bump the version and regenerate the golden.

| Exit | Meaning |
| --- | --- |
| 0 | A valid artifact was emitted. Default `report-only` never makes a valid artifact fail solely for review flags. With `require-review`, no configured review trigger was detected. Neither means a migration is safe. |
| 2 | Explicit `--policy require-review` requires review; the valid JSON report is still emitted. |
| 1 | Invalid/unsupported input, arguments, scope mismatch or inability to produce a bounded artifact. No report; one fixed JSON error code/message on stderr. |

To make the optional review-policy signal fail a local check while preserving the report:

```sh
bun --no-install --no-env-file run --silent review \
  --before examples/offline-review/before.json \
  --after examples/offline-review/after.json \
  --policy require-review > review.json
```

Review is required on any represented structural change, uncertain rename candidate, partial/unknown coverage, excluded namespaces/references, ambiguous/limited dependency projection, omitted findings/change groups/rows, or a normalized structural content change not represented by the diff. A quiet result is only `no_review_trigger_detected` in this declared subset. Existing schema findings alone do not block otherwise unchanged, complete-subset inputs; findings are independent rule observations, not verified violations, and workload-dependent rules remain labeled. Destructive flags are the existing diff engine's review hints, not a safety verdict. Unknown or unobserved evidence outside this subset cannot be inferred. Same-name matches are labeled `same_supplied_name` in this artifact, not live captures. Rename candidates are not matched identities. No dependency delta, lock/cascade prediction, row impact, performance gain, migration safety score or execution authorization is implied. Review generated migration scripts separately using your approved rollout process.

## Bounds and CI example

Each file is at most 512 KiB (bounded read including growth after opening), depth at most 12, up to 32 included and 32 excluded namespaces, 200 tables, 100 fields/64 indexes/64 constraints per table, 16 columns per key, 4,000 total fields, 1,500 total indexes and 1,500 total constraints. The JSON report has a 512 KiB limit including its final newline. At most 200 structural change rows / 120,000 bytes of change projection, and 80 distinct finding groups / 48,000 bytes per side are shown. Counts and omissions remain explicit. Impact uses the [existing smaller bounded grouping projection](MIGRATION_IMPACT.md) (up to 16 groups, cumulative graph-work cap, 8 hops, 240 reached entities, direct mapping and path limits, 200,000-byte projection). Unsupported input is rejected rather than interpreting arbitrary JSON/SQL, and a review that cannot fit the hard total budget is refused.

For a **fictional-fixture-only** smoke in a trusted GitHub repository, this example produces the review in job-local stdout/file without database credentials or privileged fork tokens:

```yaml
name: Offline schema review example
on:
  workflow_dispatch:
permissions:
  contents: read
jobs:
  review:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          persist-credentials: false
      - uses: oven-sh/setup-bun@v2
        with:
          bun-version: 1.4.4
      - run: bun install --frozen-lockfile
      - name: Review fictional fixtures
        run: |
          bun --no-install --no-env-file run --silent review \
            --before examples/offline-review/before.json \
            --after examples/offline-review/after.json > review.json
          test -s review.json
          cat review.json
```

For a normal pull request use an unprivileged `pull_request` workflow with read-only permissions and no secrets; never use `pull_request_target` to execute untrusted branch code or treat a modified checker as trusted enforcement. Use a trusted/pinned checker revision and independently authorized sanitized files for an actual organizational gate; pin reviewed third-party workflow actions to immutable commit SHAs in production. Avoid printing or uploading real metadata artifacts unless their audience is authorized. Dependency installation is the repository toolchain setup; review execution itself is offline. This is an interoperability example, not a new production CI or upload workflow.

## Regression checks

`bun run test -- tests/offline-review.test.ts tests/migration-impact.test.ts tests/migration-impact-route.test.ts` checks the parser/normalized hashes, exact actual Bun CLI output and exits, bounded/refused inputs, composite mappings, uncertain identity and the existing authenticated Compare grouping. `bun run check` and `bun run build` are the standard repository checks. All checked-in examples/tests are fictional. No source database, application setup or provider key is needed for the offline tests.
