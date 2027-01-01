<div align="center">

<a href="https://anshroshan.github.io/db-architect/"><img src="website/assets/mark.svg" width="58" height="58" alt="DB Architect"></a>

# DB Architect

**Every schema. Every datastore. One architecture.**

Database-agnostic architecture intelligence for understanding captured database
systems, reviewing proposed changes, and making evidence-backed design decisions.

**[Website](https://anshroshan.github.io/db-architect/) · [Architecture](https://anshroshan.github.io/db-architect/architecture.html) · [Get started](https://anshroshan.github.io/db-architect/start.html)**

[![CI](https://github.com/AnshRoshan/db-architect/actions/workflows/ci.yml/badge.svg)](https://github.com/AnshRoshan/db-architect/actions/workflows/ci.yml)
[![CodeQL](https://github.com/AnshRoshan/db-architect/actions/workflows/codeql.yml/badge.svg)](https://github.com/AnshRoshan/db-architect/actions/workflows/codeql.yml)
[MIT License](LICENSE) · Self-hosted · [Next.js](https://nextjs.org) · [TypeScript](https://www.typescriptlang.org) · [Bun](https://bun.sh)

<a href="https://anshroshan.github.io/db-architect/"><img src="docs/assets/readme/architecture-hero.png" width="600" alt="Original Blender 3D illustration: relational disks, document sheets and key-value blocks connect to a canonical model and an evidence review pack. Fictional metadata; no source rows or execution."></a>

<sub>Capture the structure · Connect the system · Review the evidence</sub>

**[Quickstart](#getting-started) · [Features](#features) · [Engine support](#supported-engines) · [Security](#security)**

**[Own a feature](https://github.com/AnshRoshan/db-architect/issues/41) · [Help wanted](https://github.com/AnshRoshan/db-architect/issues?q=is%3Aissue+is%3Aopen+label%3A%22help+wanted%22) · [Contributor guide](CONTRIBUTING.md)**

</div>

---

## About

DB Architect is an architecture and change-review workbench, not a migration
executor or a general BI tool. Import or capture supported database metadata,
map the system of datastores and declared relationships, inspect findings, and
prepare a change for review. The emphasis is on the structure and evidence
you can defend, rather than guessing at behavior the capture cannot establish.

| <img src="docs/assets/readme/capture.svg" width="26" height="26" alt=""> **Capture** | <img src="docs/assets/readme/model.svg" width="26" height="26" alt=""> **Model** |
|---|---|
| Multi-schema metadata, exact captured relationships and key patterns.<br>[Capture details →](#discover-every-schema-not-just-public) | Canonical models, datastore roles and declared flows, interactive diagrams and bounded dependency paths.<br>[Model details →](#see-the-whole-system) |
| <img src="docs/assets/readme/review.svg" width="26" height="26" alt=""> **Review changes** | <img src="docs/assets/readme/workload.svg" width="26" height="26" alt=""> **Understand workloads** |
| Deterministic findings, migration impact review, review-only scripts and cross-engine plans.<br>[Review workflows →](#reviewable-migrations) | Offline PostgreSQL plan diagnostics and explainable, heuristic engine recommendations.<br>[Workload plans →](#workload-plans) |
| <img src="docs/assets/readme/assist.svg" width="26" height="26" alt=""> **Ask and explain** | <img src="docs/assets/readme/export.svg" width="26" height="26" alt=""> **Export evidence** |
| Keyless captured-schema questions and assistant; optional provider explanations are explicitly unverified.<br>[Ask Data →](#ask-data--datatalker) | HTML/Markdown/JSON reports, diagram exports and metadata-only AI handoff packs.<br>[Export artifacts →](#reports-and-artifacts) |

**Why DB Architect?**

| What engineers need | DB Architect's approach |
|---|---|
| Understand more than one database | Model a system of datastores, roles and declared flows |
| Capture beyond `public` | Select accessible schemas by name, glob or exclusion and preserve captured cross-schema foreign keys |
| Move beyond a diagram | Use the model for analysis, migration review and transformation |
| Explain why a finding exists | Deterministic rules with a rule id, severity, evidence level and stated limitations |
| Evaluate a design recommendation | Audit transparent scoring and documented tradeoffs |

**The design principles are non-negotiable:**

1. **Deterministic rules first, AI explains** — never the reverse.
2. **Evidence levels on every finding** — `schema`, `statistics`, `workload`,
   `sample`, or `heuristic` — with the limitations stated outright.
3. **Read-only by default** — migrations and ETL scripts are generated for
   review, never applied by the app. Workload plan diagnostics are offline.
   Metadata introspection and bounded, consent-gated previews are read-only;
   the separate PostgreSQL live COUNT pilot is default-off and requires a
   dedicated approved connection, current admin access and explicit review/consent.
4. **Metadata first** — schemas, shapes and key patterns are stored. Rows are
   not. Live previews are masked, bounded, consent-gated and never persisted.
5. **Engine-neutral core** — one canonical `SchemaModel`; engine specifics live
   in adapters, dialect generators and rule sets.

### Who it is for

- **Backend and platform engineers** who have to reason about a schema they did
  not design.
- **DBA and data engineers** planning a migration, a split, or a polyglot
  topology.
- **Engineering leads and architects** who need a defensible recommendation
  about where a workload should live.

---

## Getting started

### Local Docker demo (experimental)

The local synthetic demo passed its Linux hosted Docker smoke check. From a
checkout with Docker Engine 28+ and local Compose v2:

```sh
./deploy/local-demo/demo.sh up
```

Open **<http://localhost:3000>** and choose **Explore the demo workspace**.
This is a loopback-only synthetic demo, not a production installer. Do not add
real data or credentials or expose the port publicly. Follow [local demo setup,
requirements and cleanup](docs/LOCAL_DEMO.md); other host platforms need
independent verification. The manual Bun path remains available below.

### Requirements

For the manual setup:

- [Bun](https://bun.sh) 1.4+ (or Node.js 20.9+ with npm)
- PostgreSQL 14+ — application metadata database, required for the interactive demo, sign-in, workspaces and live features

### Install and run

```bash
git clone https://github.com/AnshRoshan/db-architect.git
cd db-architect

bun install --frozen-lockfile

cp .env.example .env.local     # set DATABASE_URL to your application metadata database
bun run dev
```

Open <http://localhost:3000>. See the [visual setup guide](https://anshroshan.github.io/db-architect/start.html) for the same steps.

> **Start with the synthetic demo:** Once `DATABASE_URL` points to your
> application metadata PostgreSQL database, open the demo workspace from the
> local landing page. It seeds sample PostgreSQL (8 schemas), MongoDB and Redis
> models; no separate source database or AI provider key is needed.
> The landing page itself can render without `DATABASE_URL`, but the
> interactive demo, sign-in and workspaces cannot.

The application schema is **bootstrapped automatically** on first use — there is
no `drizzle-kit push` step to remember.

---

## Features

### Discover every schema, not just `public`

PostgreSQL introspection reads `pg_catalog` by OID, so cross-schema and
composite foreign keys are exact. Views, materialized views, partitioned tables
and enums keep their identity. Choose what to scan by name, list, glob
(`tenant_*`) or exclusion (`*, !audit`), and keep the foreign keys that leave
your selection — flagged rather than dropped.

### See the whole system

A database is rarely one schema and a system is rarely one database. DB
Architect models three levels:

```
project (the system)
  └─ datastore        name · engine · role · optional saved connection
       └─ version     one captured schema model, analysed and diagrammed
            └─ namespace   schema (PostgreSQL) · database (MySQL) · logical db (Redis)
                 └─ entity table · view · collection · key pattern
  └─ data flow        declared movement between two stores
```

Give each store a role — system of record, service database, read replica,
cache, sessions, queue, search index, analytics, archive — and inspect
cross-store signals such as modeled entities in more than one store, candidate
references without declared enforcement, sampled key patterns without TTL
coverage, or stores without a declared system of record. These signals are
bounded by the captured evidence; declared flows are not observed lineage.

### Evidence-backed analysis

Deterministic rules with a stable id, a severity, a confidence score, an
evidence level and a stated limitation. A heuristic is never dressed up as a
measured fact. Findings can be triaged, accepted or dismissed, and the audit
trail is kept.

### Diagrams you can work in

ELK-laid-out SVG with draggable nodes, schema colours, filters, relationship
highlighting, saved layouts, and true SVG and PNG export.

### Dependency & change impact

In Explorer, select a captured entity and open **Impact** to inspect its
direct declared references and dependents, ordered composite field mappings,
one bounded shortest path per reachable entity, and actual declared graph
cycles or self-references. Inferred links and missing/ambiguous boundaries stay
separate. This is local captured-schema evidence for reviewing possible change
dependencies, not verified database enforcement, data/column lineage, cascade
prediction or a migration execution plan. [Scope and limits](docs/DEPENDENCY_IMPACT.md).

In **Diff & Migrate → Compare**, two eligible captured versions from the same
attached store, project and supported engine can also show bounded before/after
declared dependents for exact changed entities. Ambiguous and rename-candidate
identities are refused or withheld, and incomplete capture evidence is explicit.
This is review context, not a migration safety gate or actual cascade prediction.
[Captured change-impact review](docs/MIGRATION_IMPACT.md).

### Cross-engine transformation

Moving between SQL and documents is a modelling decision, not a type
conversion. The studio explains each decision, flags lossy conversions with a
reason, and can preview target rows or documents from synthetic or explicitly
consented, bounded live samples that are not persisted.

| Direction | What the planner decides |
|---|---|
| SQL → SQL | Canonical type families, defaults, index and constraint naming |
| SQL → MongoDB | Embed vs. reference with reasons, junctions → id arrays, PK → `_id`, `$jsonSchema` validators |
| MongoDB → SQL | Nested objects flattened or JSON, arrays → child tables or native arrays, inferred references → deferred FKs with orphan checks |

Output is a plan, the DDL or `mongosh` script, a standalone ETL script, a
runbook and validation queries. A plan can be saved as a new schema version and
re-enter the diagram and analysis loop.

### Reviewable migrations

Dialect-correct `up`/`down` scripts with risk classification, online-DDL
patterns, static validation and hashes. Nothing auto-executes. MySQL's
non-transactional DDL is flagged; SQLite rebuilds are called out.

### Offline PostgreSQL review CLI

Compare two explicitly supplied versioned PostgreSQL metadata fixtures without
giving a CI job database credentials. The command emits a bounded deterministic
JSON change-review artifact with declared dependent paths and separate rule
observations. An optional review-required exit status is a review signal, not
a migration safety guarantee or observed live drift. Scope and coverage are
caller-supplied and unverified; no database connection, DDL, provider or upload.

[Run the fictional example and see the input/output contract](docs/OFFLINE_REVIEW.md).

### The Database Advisor

Describe the workload — data shape, consistency, scale, traffic, query mix,
volatility, latency, deployment, ecosystem, must-haves — and get a transparent
ranking of ten engines scored across 21 capabilities, with per-engine
strengths, honest watch-outs, a capability heat-map, polyglot suggestions and a
migration-path hint.

It is a **heuristic, not a benchmark**, and the UI says so.

### Redis has a schema too

Keys are sampled with `SCAN` (never `KEYS`), grouped into patterns, and
described by data type, value shape, TTL coverage, size and memory. Rules flag
missing TTLs, oversized keys, unstable key types and eviction risk.

### Ask Data / DataTalker

A native workspace for asking captured-schema questions, preparing review-only SQL and practising on a small independent synthetic dataset. Captured-schema and synthetic practice modes never execute SQL. An optional, default-off **PostgreSQL live COUNT pilot** requires a separate dedicated connection, deployment-approved source, current admin permissions and explicit one-use review/consent. No provider is called and no count values or source rows are stored by Ask Data. Open **Ask Data** in the workspace's Understand section. [Pilot setup and limitations](docs/ASK_DATA_LIVE.md).

### Workload Plans

Inspect one existing PostgreSQL EXPLAIN JSON artifact or compare two locally in the same captured version, bind exact qualified relation names, distinguish estimates and reported actual counters, and review conservative diagnostic signals. Raw plans, SQL, filters and parameters are not retained or sent to a server; no execution or automatic index advice. [Offline plan diagnostics](docs/WORKLOAD_PLANS.md).

### An evidence-aware assistant

Three modes — architecture review, query and index tuning, operations and
migrations — use captured metadata and findings, plus authorized project
architecture context when available. The built-in, keyless generator returns
captured object and rule references; its recommendations are not live
verification. With a provider key **and model ID** configured, the assistant
sends the question and metadata context to that provider. The explanation is
explicitly **unverified**: the application does not validate its claims or
references and does not attach fabricated citations. A failed or unusable
provider answer falls back to built-in rules, visibly labeled with the actual
engine and fallback. Each optional provider operation has a total 15-second
async deadline (request and response decoding); exceeding it aborts the
request where supported and falls back without retrying. No source rows are retrieved by this assistant.

### Reports and artifacts

HTML, Markdown and JSON reports containing the diagram, the inventory, the
findings and the analysis limitations — plus `schema.md`, `findings.json`,
`diagram.svg` and `migration-up.sql` for your pipeline.

### Portable AI handoff and Agent Skills

Export a metadata-only context pack (no rows, no credentials) for whichever AI
tool you already pay for: `SKILL.md`, `CLAUDE.md`, a Cursor `.mdc`, `AGENTS.md`,
a plain ChatGPT prompt pack, or raw context JSON. Then paste any proposal back
in and DB Architect parses it, diffs it against the real schema and verifies it
deterministically — review reported regressions before anything is applied. Handoff
works with zero API keys.

### Requirements-driven redesign

Describe the product brief, scale, latency, tenancy, consistency, compliance
and capability needs, and the redesign engine scores the system's actual
datastores against them and emits a concrete blueprint with deterministic
before/after verification of the captured model — engine choices, store roles,
schema changes and a generated migration to review.

## Supported engines

| Capability | PostgreSQL | MySQL | SQLite | MongoDB | Redis |
|---|---|---|---|---|---|
| Schema import | Yes | Yes | Yes | Yes | Yes (key dump) |
| Live read-only introspection | Accessible schemas | Many databases† | — (file) | Yes | Key-pattern sampling† |
| Analysis rules | Yes | Yes | Yes | Yes | Yes |
| Diagram | Yes | Yes | Yes | Yes | Yes |
| Migration generation | Yes | Yes (non-transactional DDL flagged) | Yes (rebuild guidance) | Yes | — |
| Transform source / target | Yes | Yes | Yes | Yes | — |
| Advisor | Yes | Yes | Yes | Yes | Yes |

† Disposable Linux fixtures verify [MySQL 8.4.13 metadata discovery and capture](docs/MYSQL_CONFORMANCE.md)
and [Redis 8.12.2 logical DB discovery and bounded key-shape sampling](docs/REDIS_CONFORMANCE.md).
These adapter tests do not verify remote TLS or the full application request path.
SQLite capture is import-only; its imported models support analysis and reviewable generation.

The advisor additionally scores SQL Server, DynamoDB, Elasticsearch/OpenSearch,
ClickHouse and Cassandra. Advisor coverage is not import, live capture or
migration support. Engines are added in order of real-world usage, and
the top few are finished before the next one starts.

---

## Security

Read-only by default. Credentials are sealed with AES-256-GCM and never
returned by an API. Passwords use scrypt; session tokens are 256-bit random
values stored only as SHA-256 hashes. Live introspection is blocked from
metadata, loopback and private ranges unless explicitly allowlisted. Workspace
operations enforce tenant scope and RBAC server-side.

Known limitations are documented rather than hidden — see
[SECURITY.md](SECURITY.md). Live metadata and preview permissions are separate
from the optional default-off PostgreSQL COUNT pilot. No migration or ETL plan
is automatically applied. Optional provider assistant explanations are
unverified; no source rows are retrieved by that assistant.

**Report a vulnerability [privately](https://github.com/AnshRoshan/db-architect/security/advisories/new), not in a public issue.**

## Roadmap

**[Explore the full community roadmap →](https://github.com/AnshRoshan/db-architect/issues/41)**

| Stage | Direction |
|---|---|
| **01 · Foundations** | Capture provenance, synthetic demo, adapter conformance, bounded scan jobs and guided review. |
| **02 · Review & interoperability** | Portable review artifacts and offline CI (building on the shipped offline PostgreSQL review CLI), transformation proof, evidence adapters and catalog. |
| **03 · Workload & collaboration** | Aggregate workload evidence, advisor calibration and scoped collaboration after the evidence model is reliable. |

These are proposed tracks, not a delivery promise. Check each issue's
dependencies, ownership label and acceptance criteria before starting.

<details>
<summary>Selected shipped and planned product milestones</summary>

| # | Item | Status |
|---|---|---|
| 1 | Cross-engine Transformation Studio | Shipped |
| 2 | Database Selection Advisor | Shipped |
| 3 | MySQL support | Shipped |
| 4 | SQLite support | Shipped |
| 5 | Redis key-model analysis | Shipped |
| 6 | Multi-schema PostgreSQL + multi-store architecture | Shipped |
| 7 | SQL Server support | Next |
| 8 | Offline PostgreSQL EXPLAIN JSON diagnostics; broader workload ingestion next | In progress |
| 9 | Background job queue and workers for async, cancellable, retried scans | Next |
| 10 | CI/CD drift detection and PR comments | Planned |

The in-app **Roadmap** view is generated from
[`src/lib/roadmap.ts`](src/lib/roadmap.ts); the table summarizes selected product milestones.

The [community roadmap (#41)](https://github.com/AnshRoshan/db-architect/issues/41)
separates proposed feature tracks from shipped capabilities and links their
dependencies and acceptance criteria.

</details>

## Contributing

**Want to own a feature?** Start with the
[community roadmap](https://github.com/AnshRoshan/db-architect/issues/41) or
[issues marked help wanted](https://github.com/AnshRoshan/db-architect/issues?q=is%3Aissue+is%3Aopen+label%3A%22help+wanted%22).
Comment on the existing issue with a small first milestone, how you would
test it, and any dependencies. Agree on scope before a large implementation;
maintainer-coordinated and design-first tracks need an agreed approach.

New ideas and focused fixes are welcome too. Read [CONTRIBUTING.md](CONTRIBUTING.md):
deterministic rules first, evidence on every finding, read-only by default, and
never reuse a rule id. Use synthetic examples, not production data or credentials.
Report security vulnerabilities [privately](SECURITY.md).

```bash
bun run check   # lint + typecheck + tests
```

## Documentation

- [`docs/SPEC.md`](docs/SPEC.md) — product definition, architecture, rule
  catalogue, security model and the honest list of known gaps
- [`CONTRIBUTING.md`](CONTRIBUTING.md) — how to add an engine, and the
  principles a change must not break
- [`SECURITY.md`](SECURITY.md) — threat model, reporting, known limitations
- [`SUPPORT.md`](SUPPORT.md) — where to ask for help
- [`docs/DEPENDENCY_IMPACT.md`](docs/DEPENDENCY_IMPACT.md) — bounded Explorer dependency evidence
- [`docs/MIGRATION_IMPACT.md`](docs/MIGRATION_IMPACT.md) — captured version change-impact review
- [`docs/OFFLINE_REVIEW.md`](docs/OFFLINE_REVIEW.md) — standalone bounded PostgreSQL metadata-fixture review CLI
- [`docs/WORKLOAD_PLANS.md`](docs/WORKLOAD_PLANS.md) — offline PostgreSQL plan diagnostics
- [`docs/ASK_DATA_LIVE.md`](docs/ASK_DATA_LIVE.md) — captured-schema questions and the opt-in COUNT pilot
- [`docs/WEBSITE.md`](docs/WEBSITE.md) — static project site (not a hosted database application)
- [`docs/LOCAL_DEMO.md`](docs/LOCAL_DEMO.md) — experimental loopback-only synthetic Docker setup and cleanup

---

## Developer reference

Expand the sections below for the existing implementation, configuration, scripts, API, tree and test reference.

### Tech stack

<details>
<summary>Framework, UI, language, storage and tooling</summary>

| Layer | Choice |
|---|---|
| Framework | Next.js 16 (App Router, Turbopack) |
| UI | React 19, Tailwind CSS 4, `framer-motion`, `lucide-react`, `next-themes` |
| Language | TypeScript 7 (`strict`), with the TS 6 API alongside for typescript-eslint |
| Data | PostgreSQL via Drizzle ORM; `pg`, `mysql2`, `mongodb`, `ioredis` clients |
| Diagram layout | ELK (`elkjs`) |
| Tests | Vitest + Testing Library (jsdom) + Playwright for E2E |
| Tooling | ESLint 10 flat config, `drizzle-kit`, Bun |

</details>

### Scripts

<details>
<summary>All development, quality and database tooling commands</summary>

| Command | What it does |
|---|---|
| `bun run dev` | Dev server on `:3000` |
| `bun run build` | Production build |
| `bun run start` | Serve the production build |
| `bun run lint` | ESLint across the repo |
| `bun run typecheck` | `tsc --noEmit` |
| `bun run test` | Vitest suite |
| `bun run test:watch` | Vitest in watch mode |
| `bun run check` | lint + typecheck + tests in one go |
| `bun run e2e` | HTTP-level end-to-end suite (needs a running app) |
| `bun run e2e:auth` | Browser-level auth flow (needs a running app) |
| [`bun --no-install --no-env-file run --silent review`](docs/OFFLINE_REVIEW.md) | Offline comparison of explicitly supplied, versioned PostgreSQL metadata fixtures |
| `bun run db:generate` / `db:push` / `db:studio` | Drizzle schema tooling |

The same commands work with `npm run` if you prefer npm.

</details>

### Configuration

<details>
<summary>Environment variables and their purposes</summary>

Most app settings live in `.env.local`. Set process-level TLS trust before Node
starts. See [`.env.example`](.env.example) for the annotated list.

| Variable | Required | Purpose |
|---|---|---|
| `DATABASE_URL` | Demo, sign-in, workspaces and live features | Application metadata PostgreSQL connection string |
| `DB_ARCHITECT_SECRET` | Production | Key that seals connection credentials (AES-256-GCM) |
| `DB_ARCHITECT_HOST_ALLOWLIST` | No | Hosts permitted past the textual host admission guard |
| `DB_ARCHITECT_PG_LOCAL_PLAINTEXT_PORTS` | Local-only opt-in | Exact approved PostgreSQL plaintext ports on literal 127.0.0.1 |
| `DB_ARCHITECT_MYSQL_LOCAL_PLAINTEXT_PORTS` | Local-only opt-in | Exact approved MySQL plaintext ports on literal 127.0.0.1 |
| `NODE_EXTRA_CA_CERTS` | Private TLS CA only | Approved CA certificate file, configured before Node starts |
| `ANTHROPIC_API_KEY` / `ANTHROPIC_MODEL` | No | Provider-backed assistant |
| `OPENAI_API_KEY` / `OPENAI_MODEL` | No | Provider-backed assistant |

PostgreSQL and MySQL architecture connections require verified TLS by default. Read the
[PostgreSQL](docs/POSTGRES_TRANSPORT.md) or [MySQL migration guide](docs/MYSQL_TRANSPORT.md) before
upgrading existing deployments. The dedicated Ask Data COUNT pilot has an
independent approval and pinned transport policy.

</details>

### API

<details>
<summary>REST endpoint reference</summary>

All endpoints live under `/api/v1`. Protected operations authenticate the
session issued at sign-in. Native API clients should send
`Authorization: Bearer <session token>` and `Content-Type: application/json`
for POST, PATCH and PUT; DELETE may be bodyless. Browser cookie-based writes
require same-origin request evidence. Sign-in, signup, demo and sign-out use
same-origin browser requests or non-browser JSON without an ambient session
cookie. If you use a script, prefer the bearer token over a cookie-only write.
The browser attaches its session token only to its own API origin.

| Endpoint | Purpose |
|---|---|
| `POST /api/v1/auth` | Sign up, sign in, demo sign-in |
| `GET/POST /api/v1/projects` | Workspaces |
| `GET/POST /api/v1/organizations` | Tenancy, members, roles |
| `GET/POST /api/v1/connections` | Saved connections |
| `POST /api/v1/connections/test` | Test a connection |
| `GET /api/v1/connections/schemas` | Discover schemas before scanning |
| `GET/POST /api/v1/scans` | Schema versions |
| `POST /api/v1/import` | Import a DDL / JSON / key dump |
| `GET/POST /api/v1/architecture` | Stores, roles, flows, cross-store links |
| `GET/POST /api/v1/findings` | Findings and their triage state |
| `GET/POST /api/v1/diffs` | Version-to-version diff |
| `GET/POST /api/v1/migrations` | Migration plans |
| `POST /api/v1/transform` | Cross-engine transformation plan |
| `GET /api/v1/dashboard` | Workspace overview |
| `GET/POST /api/v1/diagrams` | Saved diagram layouts |
| `GET /api/v1/reports` | HTML / Markdown / JSON reports |
| `POST /api/v1/ai` | Architecture assistant with actual answer origin, evidence status and capture scope |
| `GET /api/health` | Liveness and schema readiness |

</details>

### Project layout

<details>
<summary>Source modules and directories</summary>

```
src/
  app/
    page.tsx                 landing page
    app/page.tsx             workspace shell
    api/v1/**                REST surface
  components/
    app-shell/               sidebar, top bar, command palette
    views/                   dashboard, architecture, explorer, analysis, …
    motion.tsx               motion primitives
    ui.tsx                   shared design-system primitives
  db/
    schema.ts                Drizzle schema
    index.ts                 lazily-created pool
  lib/
    schema-model.ts          the canonical model
    dsl.ts                   SQL DDL / Mongo JSON / YAML parsing
    analysis.ts              deterministic rules
    architecture.ts          stores, roles, flows, cross-store links
    transform.ts             cross-engine planning and row transforms
    diff-migrate.ts          diff and migration generation
    advisor.ts               explainable engine scoring
    connectors.ts            adapter registry
    introspection.ts         MySQL / Mongo / guarded live access
    pg-introspection.ts      PostgreSQL via pg_catalog
    redis-model.ts           key-pattern inference
    redis-introspection.ts   live Redis sampling
  db/                        storage
docs/SPEC.md                 full specification and design rationale
tests/                       Vitest suite
e2e/                         HTTP and browser end-to-end scripts
```

</details>

### Testing

<details>
<summary>Unit, DOM and end-to-end verification</summary>

```bash
bun run test
```

The suite covers dialect detection and parsing (PostgreSQL, MySQL, SQLite,
MongoDB), analysis rules, every transform direction, ETL script syntax,
advisor rankings, migration safety, the architecture model, the Redis key
model, the grounded assistant, and DOM behaviour including session transport.

End-to-end scripts need a running app:

```bash
bun run dev
BASE_URL=http://127.0.0.1:3000 bun run e2e
```

</details>

## License

[MIT](LICENSE) © Ansh Roshan

---

<div align="center">
  <sub>Deterministic rules first. Evidence over guesswork. Review-only migrations and ETL; the explicitly approved live COUNT pilot is default-off.</sub>
</div>

## Product information

[About, privacy, terms, licensing, security, accessibility and support](PRODUCT-INFORMATION.md).
