# DB Architect — Specification & Project Context

> Living document. The in-app **Roadmap** view renders the same data from `src/lib/roadmap.ts`.
> Update both when status changes. Last updated with: multi-engine foundation, Transformation Studio, Database Advisor, landing page.

## 1. Product definition

DB Architect is **database-agnostic** architecture intelligence. It converts a database's *actual* structure into
engineering knowledge: diagrams, evidence-backed findings, reviewable migrations, cross-engine transformation plans,
and an explainable answer to *"which database should this workload use?"*.

Principles (non-negotiable):

1. **Deterministic rules first, AI explains** — never the reverse.
2. **Evidence levels** on every finding (`schema | statistics | workload | sample | heuristic`) and explicit limitations.
3. **Read-only by default.** The product never executes migrations or ETL. It generates reviewable artifacts.
4. **Metadata first.** Schemas and shapes are stored; rows are not. Live previews are masked, bounded, consent-gated, audit-logged and never persisted.
5. **Engine-neutral core.** One canonical `SchemaModel`; engine specifics live in adapters, dialect generators and rule sets.
6. **Common engines first.** Add databases in order of real-world usage; finish the top few before starting the next.

## 2. Top 10 priorities

| # | Item | Status |
|---|------|--------|
| 1 | Cross-engine Transformation Studio | **Shipped** |
| 2 | Database Selection Advisor | **Shipped** |
| 3 | MySQL support | **Shipped** (disposable hosted MySQL 8.4.13 metadata adapter [conformance](MYSQL_CONFORMANCE.md); not full app or remote TLS verification) |
| 4 | SQLite support (import/analysis/migrations/transform) | **Shipped** |
| 5 | SQL Server support | Next |
| 6 | Offline PostgreSQL EXPLAIN JSON diagnostics; broader workload evidence ingestion | In progress |
| 7 | Background job queue & workers (async, cancellable, retried scans) | Next |
| 8 | Redis key-model analysis | **Shipped** (unit-tested key-model rules; bounded capture verified against [disposable Redis 8.12.2 on Linux](REDIS_CONFORMANCE.md)) |
| 9 | Portable schema review & CI/CD drift detection | In progress: offline PostgreSQL fixture CLI; trusted manifests, live drift alerts and PR integration planned. [Contract](OFFLINE_REVIEW.md) |
| 10 | Data-quality evidence + verified provider references | In progress: paired offline dbt status evidence; live profiling and provider reference verification planned. [Quality Evidence](DBT_QUALITY_EVIDENCE.md) |

## 3. Architecture

```
src/lib/
  engines.ts        engine registry, dialect detection (pure — safe for client bundles)
  schema-model.ts   canonical model, stable ids
  dsl.ts            YAML/JSON DSL, SQL DDL parser (PG/MySQL/SQLite dialects), Mongo JSON + shape inference
  type-map.ts       canonical type families, per-engine rendering, lossy flags, default mapping
  sql-dialects.ts   quoting, CREATE TABLE/INDEX, DDL generator, MySQL/SQLite migrations
  analysis.ts       deterministic rules (PG, MySQL, SQLite, Mongo)
  diff-migrate.ts   diff, PG/Mongo migrations, dispatcher, static validation
  transform.ts      plan + row transformation (SQL↔SQL, SQL→Mongo, Mongo→SQL), masking, sanitising
  etl-script.ts     standalone Node ETL generator (read-only source, idempotent target)
  synth.ts          deterministic synthetic data from a schema
  advisor.ts        explainable database-selection scoring (10 engines × 21 capabilities)
  connectors.ts     adapter registry (validate / test / introspect / sample)
  introspection.ts  MySQL, Mongo introspection + bounded read-only sampling, SSRF guard
  pg-introspection.ts   PostgreSQL via pg_catalog: schema discovery, selection (list/glob/exclusion), cross-schema FKs
  redis-model.ts        key → pattern inference and the Redis key model (pure; shared by import and live scan)
  redis-introspection.ts  live Redis sampling (SCAN, TYPE, TTL, MEMORY USAGE — read-only)
  architecture.ts   stores, roles, flows; schema dependency graph; cross-store links; ARCH rules (pure)
  auth.ts, secrets.ts, bootstrap.ts   sessions, RBAC, AES-256-GCM, self-healing schema
src/app/            "/" landing page · "/app" workspace · "/api/v1/*" REST
src/components/     connect-panel, transform-studio, advisor-panel, roadmap-panel, diagram-studio, …
src/components/views/  dashboard, architecture, explorer, analysis, assistant, reports, history
tests/              vitest golden/unit suite
e2e/                HTTP-level (architecture) and browser-level (auth) end-to-end scripts
```

### Repository layout and governance

| Path | Purpose |
|---|---|
| `README.md` | Product overview, quick start, engine matrix, API surface |
| `docs/SPEC.md` | This document — product definition, architecture, rules, known gaps |
| `CONTRIBUTING.md` | Principles a change must not break; how to add an engine; rule-id contract |
| `SECURITY.md` | Threat model, private reporting, known limitations |
| `CODE_OF_CONDUCT.md` | Contributor Covenant 2.1 |
| `SUPPORT.md` | Where to ask, debugging checklist |
| `.github/workflows/` | CI (lint, typecheck, test, build), CodeQL, release on tag |
| `.github/ISSUE_TEMPLATE/` | Structured bug and feature templates |
| `.github/dependabot.yml` | Grouped dependency updates for npm and GitHub Actions |

### Adapter interface

```ts
interface Adapter {
  engine; live;
  validate(cfg); credentials(cfg); display(cfg);
  test(creds); discover(creds); introspect(creds, opts); sample(creds, entity, limit, where?);
}
```

Adding an engine = parser + type-map rows + dialect/DDL + rule set + adapter + advisor entry + fixtures + tests.

## 4. Transformation Studio

**Directions:** relational ↔ relational (PG/MySQL/SQLite), relational → MongoDB, MongoDB → relational.
Same-engine changes use Diff & Migrate.

| Concern | Behaviour |
|---|---|
| Types | Canonical families; each rendering flagged `lossy` with a reason (e.g. `timestamptz → datetime(6)` drops the offset) |
| Defaults | `now()`, `gen_random_uuid()`, booleans translated; unsupported defaults dropped with a note |
| SQL → Mongo | Owned, bounded, single-parent children are **embedded**; growth-named (`*_log`, `*_events`, …) or shared tables stay collections; pure junctions become id arrays; PK → `_id`; NULL omitted; `$jsonSchema` validators; indexes carried over |
| Mongo → SQL | Nested objects flattened (depth-limited) or JSON; arrays → child tables (`(parent_id, position)` PK), JSON, or native PG arrays; inferred references become **deferred** FKs with orphan checks; mixed types → text with a warning |
| Names | Index/constraint names qualified with the table (schema-global in PG/SQLite) |
| Output | Decisions with reasons, field-level mapping, DDL/mongosh, ETL script, runbook, validation queries |
| Persistence | A plan can be saved as a new schema version → diagram, analysis, diff |
| Live preview | Synthetic (default) or saved connection; read-only txn; ≤10 rows/table; sensitive-looking text masked; keys preserved; explicit consent; audit-logged; never stored |

Known limits: views/procedures are not transformed; CHECK expressions are copied verbatim (PG-specific syntax is warned); Mongo→SQL schema reflects *sampled* shapes only.

## 5. Database Advisor

Inputs: data shape, consistency, scale, traffic, queries, schema volatility, latency, deployment, ecosystem, must-haves.
Scoring: `Σ weight(profile) × capability(engine)` normalised to 0–100, with explicit factors for embedded use,
ACID needs and licence policy. Output: ranking, per-engine strengths / watch-outs / best-for / avoid-when,
polyglot suggestions (search, cache, analytics, time-series, graph), capability heat-map, migration-path hint.
**It is a heuristic, not a benchmark**, and says so.

Engines scored: PostgreSQL, MySQL, SQLite, SQL Server, MongoDB, Redis, DynamoDB, Elasticsearch/OpenSearch, ClickHouse, Cassandra.

## 6. Engine support matrix

| Capability | PostgreSQL | MySQL | SQLite | MongoDB | SQL Server | Redis |
|---|---|---|---|---|---|---|
| Schema import | ✅ | ✅ | ✅ | ✅ | ⏳ | ✅ (key dump) |
| Live introspection | ✅ all schemas | ✅ many databases | — (file) | ✅ | ⏳ | ✅ ([bounded single-node adapter fixture](REDIS_CONFORMANCE.md)) |
| Analysis rules | ✅ | ✅ | ✅ | ✅ | ⏳ | ✅ |
| Diagram | ✅ | ✅ | ✅ | ✅ | ⏳ | ✅ |
| Migration generation | ✅ | ✅ (non-transactional DDL flagged) | ✅ (rebuild guidance) | ✅ | ⏳ | — |
| Transform source / target | ✅ | ✅ | ✅ | ✅ | ⏳ | — |
| Advisor | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |

## 7. Security model

- Passwords: scrypt. Sessions: random 256-bit tokens, SHA-256 hashed at rest, HTTP-only, 7 days.
- RBAC (owner/admin/architect/developer/viewer) enforced server-side on every request; tenant-scoped queries.
- Connection credentials: AES-256-GCM; key from `DB_ARCHITECT_SECRET` (falls back to a `DATABASE_URL` digest for local dev — **set a dedicated secret in production**).
- SSRF: metadata/loopback/private ranges blocked; opt-in via `DB_ARCHITECT_HOST_ALLOWLIST`.
- TLS: `prefer` tries TLS then falls back only if unsupported; `require` enforces it. Certificate verification is currently relaxed (`rejectUnauthorized:false`) — tracked for hardening.
- Audit log for sensitive operations incl. `transform.preview_live`.

## 7b. Design system & motion

- **Session durability:** only a definitive `user:null`/401 from the identity endpoint signs you out — network flakes and failing feature endpoints never do; identity is re-probed once on boot failure with a 'still signed in' recovery screen; `ErrorBoundary` turns render exceptions into a recoverable screen instead of an invisible "logout". AuthScreen probes the fresh session (header+bearer, X-Auth-Check) before admitting; a login can't leave you on a stale credential.

- **Session transport:** login returns a 256-bit token that is *both* set as an HTTP-only `Secure; SameSite=None` cookie and stored client-side, then attached as `Authorization: Bearer` by a single fetch interceptor (`src/lib/client-session.ts`). Preview deployments embedded in iframes were losing Lax cookies, so sign-in "succeeded" while every later call returned 401. 401s now clear the token and return to the sign-in screen. Covered by 2 DOM tests.
- **App shell:** grouped, collapsible sidebar (`components/app-shell/sidebar.tsx`) with spring `layoutId` active indicator, inline theme control and user card; breadcrumb top bar with project switcher, version selector, search and add-schema; ⌘K command palette (`command-palette.tsx`) searching views, projects, schema versions and actions, with full keyboard navigation.
- **Theming:** `next-themes` (class strategy) + Tailwind v4 `@custom-variant dark`. Semantic tokens (`bg-canvas`, `bg-elevated`, `bg-muted`, `text-ink`, `text-ink-muted`, `border-line`) defined in `globals.css`; components never hardcode light colours. Toggle (`ThemeToggle`) in the landing nav, app header, sidebar and auth screen; uses the View Transitions API when available; persists to `localStorage`; defaults to system.
- **Motion:** `framer-motion` with `MotionConfig reducedMotion="user"` + a CSS `prefers-reduced-motion` guard. Primitives in `components/motion.tsx`: `Reveal`, `RevealGroup/Item` (scroll-triggered stagger), `CountUp`, `Tilt`, `Typewriter`, `Magnetic`, `ViewFade`. App shell: `layoutId` nav indicator, animated view transitions, spring toasts/dialogs, animated score ring, staggered cards, flowing selected edges in the diagram.
- **Hero:** `HeroScene` cycles introspect → findings → transform every ~9 s (schema draws itself, particles flow along FKs, findings spring in, a document types out). Static for reduced-motion users.
- **Tests:** `tests/ui.test.tsx` (jsdom) verifies the toggle cycle light→dark→system (class + persistence), the segmented radiogroup, motion primitives and landing scenes.

## 8. Testing

`bun run test` (`vitest run`) — 90 tests across 8 files: dialect detection, MySQL/SQLite/PG parsing (incl. regression for dropped DEFAULTs),
analysis relabelling, every transform direction, ETL scripts `node --check`ed for 8 engine pairs, advisor
rankings, migrations (transaction safety, MySQL non-transactional DDL), the multi-store architecture model
(stores, roles, flows, cross-store links), the Redis key model, the grounded assistant, redesign blueprints,
AI handoff export/round-trip verification, internal audit invariants, and UI/DOM behaviour
(incl. session transport).

End-to-end scripts live in `e2e/` and need a running app: `bun run e2e` (HTTP-level, multi-schema +
multi-datastore) and `bun run e2e:auth` (browser-level auth flow via Playwright).

MySQL metadata adapter conformance now runs against a disposable hosted MySQL server. Full MySQL application-route integration, live Mongo integration and load tests remain outside that suite.

## 9. Known gaps (honest list)

- Scans run synchronously in the request (queue/worker is priority #7).
- Offline PostgreSQL EXPLAIN JSON diagnostics are available in Workload Plans; live workload collection, pg_stat_statements, slow logs and other engine imports are not implemented. Schema Analysis and index advice remain schema/heuristic evidence only.
- Architecture assistant has a keyless deterministic generator and optional Anthropic/OpenAI explanations. Provider claims and prose references are not independently validated: successful provider answers return `evidenceStatus: "provider-unverified"`, `grounded: false` and empty `citations`. Built-in answers return `evidenceStatus: "rule-grounded"`, `grounded: true` (meaning generated from captured metadata and rule findings, not proof of live behavior), and captured/rule references. Provider failures return the actual built-in result with `providerFallback: true`. `POST /api/v1/ai` includes the authorized `scope` (project, scan and version IDs); the workspace refuses mismatched scope. The optional provider receives the question, captured metadata/findings and authorized project architecture summary, not newly fetched source rows.
- No password reset email / SSO.
- Data-quality profiling (type histograms, orphan counts on live data) is planned.


## 10. Schemas, datastores and system architecture

A database is rarely one schema and a system is rarely one database. The model has three levels:

```
project (the system)
  └─ datastore        name · engine · role · optional saved connection        (data_stores)
       └─ version     one captured schema model, analysed and diagrammed      (schema_scans → schema_versions)
            └─ namespace   schema (PostgreSQL) · database (MySQL) · logical db (Redis)
                 └─ entity table · view · collection · keyspace
  └─ data flow        declared movement between two stores                    (data_flows)
```

**Many schemas in one database**

- *Discovery* (`POST /api/v1/connections/schemas`): every non-system schema with table/view counts, before anything is scanned. MySQL lists databases, Redis lists logical dbs.
- *Selection*: `*` (default for PostgreSQL), a list (`public, billing`), a glob (`tenant_*`) or exclusions (`*, !audit`). A saved connection remembers the last selection and can be re-scanned with a different one.
- *Introspection* reads `pg_catalog` by OID, so cross-schema and composite foreign keys are exact; views, materialized views, foreign and partitioned tables keep their kind (partitions fold into the parent); enums, extensions, comments, `INCLUDE` columns, expression/partial indexes, index scan counts and `reltuples` row estimates are captured. Foreign keys that leave the selection are kept and flagged.
- *DDL import* keeps schema-qualified names, registers `CREATE SCHEMA`, and understands `ALTER TABLE [ONLY] … ADD CONSTRAINT` (the form `pg_dump` uses for every key).
- *Rules* `PG-SCHEMA-001…006`: circular schema dependency, same table name in several schemas, shared-kernel schema, schema-per-tenant layout, one crowded schema with clear prefixes, foreign keys into an unscanned schema.

**Many databases in one system**

- Every import or scan becomes a version of a datastore: an explicit choice wins, then the saved connection it came from, then a store with the same engine and database name; otherwise a new store is created (first relational store → *system of record*, Redis → *cache*, others → *service database*). Designs saved from the Transformation Studio stay unattached.
- *Roles*: system of record, service database, read replica, cache, sessions, queue, search index, analytics, archive, other.
- *Flows* (declared, not observed): cache-aside, write-through, replication, CDC/outbox, batch ETL, events, dual write, reads-from.
- *Cross-store links* (inferred from names — candidates, never constraints): a field named after an entity that only exists in another store (`reference`), the same entity in two stores (`duplicate`, with field overlap), a Redis keyspace addressed by another store's identifier (`cache`). Key types are compared across stores.
- *Rules* `ARCH-001…010`: undeclared duplicate (001) / derived copy (002), incompatible key types (003), unenforceable references per store pair (004), no system of record (005), ephemeral store with keys that never expire (006), store without a schema (007), dual write or two-way flow (008), derived store without a source (009), isolated store (010).

**Redis key model**

Keys are grouped into patterns (`session:{session_id}`); each pattern is an entity with its data type, value shape (hash fields / JSON keys), TTL coverage, size and memory. Import a JSON key dump or plain `key type ttl size` lines, or sample live with `SCAN`. Values are inspected for shape and discarded. Rules `RD-TTL-001…003`, `RD-SIZE-001`, `RD-MEM-001`, `RD-TYPE-001`, `RD-NAME-001`, `RD-STRUCT-001`, `RD-EVICT-001/002`. Redis models are excluded from transformation and migration generation.

**Known limits**

- Cross-store links are name-based heuristics; confidence is shown and nothing is asserted as a constraint.
- Flows are documentation supplied by the user; replication lag and real traffic are not measured.
- Redis logical DB discovery and bounded key-shape sampling are verified against a disposable single-node Redis 8.12.2 fixture on Linux; TLS, cluster behavior and the full app request path are outside that [adapter test](REDIS_CONFORMANCE.md). MySQL multi-database metadata discovery and scoped capture are verified at the adapter boundary against disposable MySQL 8.4.13 ([scope](MYSQL_CONFORMANCE.md)). Live PostgreSQL multi-schema introspection is verified end to end (`e2e/architecture.e2e.mjs`).
- MongoDB is still sampled one database per datastore.

## 11. Requirements-driven Redesign Studio & Portable AI Handoff

**Redesign Studio (`src/lib/redesign.ts`, `/api/v1/redesign`, `RedesignView`)**
- Accepts structured product requirements (goal, scale, latency SLO, tenancy, consistency, compliance, capabilities, target engine, ops profile) plus a free-text product brief whose signals are extracted deterministically.
- Audits the project's actual datastores, schemas, findings and cross-store topology to produce a grounded Gap Analysis, Target System Architecture (stores + roles + data flows), synthesized target `SchemaModel` (fixing missing PKs, duplicate/invalid indexes, float money, 32-bit growth PKs, schema cycles; adding `tenant_id` + PostgreSQL RLS, monthly `PARTITION BY RANGE`, Redis TTL policies, or cross-engine conversion via `planTransform`), real Before vs. After deterministic scores, DDL/migration artifacts, and a four-phase zero-downtime cutover roadmap.
- Blueprints can be persisted (`redesign_blueprints`), materialized as an immutable `schema_versions` snapshot, or applied to Architecture (stores & flows).

**Portable AI Handoff, Agent Skills & Round-Trip Verification (`src/lib/handoff.ts`, `/api/v1/handoff`, `HandoffView`)**
- Designed for teams who use ChatGPT Plus, Claude Pro, Claude Code, Cursor, Codex or Gemini without configuring API keys inside DB Architect.
- **Export** (metadata-only � 0 rows, 0 credentials, token-budgeted): ChatGPT/Claude Prompt Pack (with `db-architect/proposal/v1` round-trip output contract), Agent Skill (`SKILL.md` with YAML frontmatter), `CLAUDE.md`, `.cursor/rules/db-architect.mdc`, `AGENTS.md`, and canonical JSON (`db-architect/context/v1`).
- **Round-trip Verify**: Accepts raw AI replies (prose + fenced `db-architect-proposal`, fenced SQL DDL, YAML/JSON DSL, MongoDB JSON, or Redis key dumps), parses them into a canonical `SchemaModel`, runs `validateModel` + `analyzeModel` + `diffModels` + `generateMigration` + `analyzeArchitecture`, reports fixed findings and catches new regressions introduced by the AI before saving or applying anything.


## Ask Data / DataTalker — native data workbench

**Implemented:** The workspace's **Ask Data** view is separate from the existing Architecture assistant. It receives only the selected authorized scan's canonical model through the existing authenticated `GET /api/v1/scans/{id}` route, which enforces tenant/project RBAC. The client guards the exact project and scan identity, resets local answers when the scope changes, and never reconnects to a database in the captured-schema workbench. Guided natural-language questions and typed recipes cover captured inventory, fields/types, recorded keys and relationships. For PostgreSQL, MySQL and SQLite tables, the planner generates structured, identifier-quoted **review-only** SELECT proposals for counts, grouped counts, an explicit one-to-five-field projection, and grouped counts using complete declared FK pairings. Inferred relationships are not promoted into SQL joins. Unknown or ambiguous entities/fields, unsupported engines/object kinds, unrestricted questions and execution requests produce explicit clarification/refusal. Output tables are bounded; labels distinguish metadata, SQL proposals and limitations.

**Synthetic practice:** Two independently authored recipes use a small fixed fictional workshop-order dataset. Run sample explicitly evaluates a count or grouped sum in browser memory; the corresponding SQL is shown for learning but is never executed. These results are not associated with the selected source, and no real rows, SQL engine, provider, or persistence participate.

**Narrow opt-in pilot:** One exact, server-compiled PostgreSQL COUNT on a deployment-approved ordinary table is implemented behind a default-off capability. Dedicated immutable-purpose credentials cannot be reused by legacy discovery, testing or transformation preview. Strict TLS-pinned metadata capture, exact current scope/role/credential generation, one-use review and consent, durable audit, bounded read-only execution, and a transient aggregate result are required. See [pilot setup and limits](ASK_DATA_LIVE.md).

**Not implemented:** general-purpose live query execution; external-provider NL-to-SQL in Ask Data; customer data profiling; cross-store execution or cross-database joins; general SQL parsing/validation; unrestricted business question answering. A query proposal is not execution authorization, isn't a proven valid statement against a running database and can still be expensive or reveal data if someone later runs it elsewhere. This feature does not change the existing Architecture assistant's separate provider configuration or Transformation Studio preview contract.

### Future broader live read-only architecture (planned beyond the COUNT pilot)

1. Establish a separate query service and audited capability (not reuse the migration/ETL/preview executors). Enforce server-side identity, tenant/project/store/connection-bound permissions and an explicit per-query review/consent step, with read-only viewer/admin policy defined before enabling it. Never treat a client-generated query or a source receipt as authority.
2. Resolve saved connection IDs server-side through encrypted credentials and existing SSRF/network allowlists; pin validated destinations, enforce TLS policy and least-privilege accounts. Require read-only/transaction controls in each supported dialect, not just a string-prefix check.
3. Validate statements with a real dialect-aware parser and strict allowlist; deny writes, multiple statements, unsafe functions/procedures, external access, locks, side effects and unbounded operations. Validate every referenced relation/field against the authorized current schema; detect drift and require review. Parameterize values; don't concatenate user/provider inputs into executable SQL.
4. Use bounded execution: explicit result cap and byte limit, engine-specific statement and lock deadlines, cancellation, concurrency and per-tenant quotas, resource estimates and operator-configured restrictions. Review aggregate/input scan cost, not just result LIMIT; handle partial errors and negative tests.
5. Keep row data ephemeral and minimized; mask sensitive fields, avoid unnecessary projection, disable persistence/export/provider sharing by default. Separate any future external model policy from execution; send minimum metadata only with opt-in. Audit query intent, principal, source/version, validation, duration/row count and outcome without storing row values or credentials. Enforce response and audit retention rules.
6. Verify threat model, RBAC/SSRF regression, dialect and adversarial validation, bounded executor and source-drift isolation on synthetic service containers before any live opt-in. Only then consider optional quality profiling, saved analytical definitions, semantic metrics and lineage; preserve metadata-first behavior and never execute migrations or ETL automatically.


## Capture receipts

The PostgreSQL Explorer receipt derives exact authorized capture scope, app-reported producer and known/unknown coverage, bounded structural subset fingerprint and a local JSON checksum. It is not verified provenance or completeness. See [Capture receipts](CAPTURE_RECEIPTS.md).

## Captured dependency and change impact

Implemented in Explorer's Impact tab: validated declared referring-to-referenced mappings, direct dependencies and reverse dependents, bounded deterministic shortest paths, ordered composite field pairs, actual graph cycles/self-loops, separate non-authoritative inferred links, and visible partial/ambiguous/missing evidence. The input is the already authorized current captured project/store/scan/version only, not an independent source connection. No API, query execution, live traffic, inferred transitive lineage, cascade prediction, migration assurance or data/column-level provenance. New relational derivation preserves distinct ordered mappings sharing endpoints, with identical mappings represented once and captured constraint declarations retained. Historical captures may omit mappings; this is not a complete constraint inventory. See [Dependency impact scope and limits](DEPENDENCY_IMPACT.md).

## Workload Plans: offline PostgreSQL plan diagnostics

Implemented browser-only import of one or two bounded, standard single-plan EXPLAIN JSON artifacts in the same selected capture, exact qualified-name binding to the selected captured PostgreSQL version, normalized operator tree, planner estimates, supplied actual rows/loops/time and conservative signals. The raw file is immediately discarded after parsing; query text, expressions, parameters, unknown identifiers and raw plans are not retained, logged, uploaded or sent to any provider. A separate fictional example is available without a source and cannot be mixed into a comparison. Plan comparison uses only unique matching captured relation-bearing scans, keeps ambiguous and other operators unpaired, separates estimates and supplied runtime counters, and treats signed changes as arithmetic rather than verified performance conclusions. The optional explicit per-plan local download contains only sanitized summary metrics, fixed labels and exact captured name matches. The artifact is unverified and cannot itself promote persisted schema findings to workload evidence. No EXPLAIN execution, live collection, index recommendation or production changes. See [Workload Plans scope and limits](WORKLOAD_PLANS.md).
