// Single source of truth for product status. Mirrored in docs/SPEC.md.
export type Status = "shipped" | "in_progress" | "next" | "planned";
export type Priority = "P0" | "P1" | "P2" | "P3";

export interface SpecItem { id: string; area: string; title: string; status: Status; priority: Priority; notes: string }
export interface TopItem { rank: number; title: string; why: string; status: Status; scope: string[] }

export const TOP_10: TopItem[] = [
  { rank: 1, title: "Cross-engine Transformation Studio", status: "shipped", why: "Teams rarely stay on one database. Converting schema + data between engines safely is the highest-value, least-served need.", scope: ["PG/MySQL/SQLite ↔ MongoDB schema conversion", "Embed-vs-reference decisions", "Live data preview", "ETL script + runbook"] },
  { rank: 2, title: "Database Selection Advisor", status: "shipped", why: "Choosing the engine is the most expensive decision. An explainable, workload-driven recommendation prevents the wrong one.", scope: ["10 engines scored on 21 capabilities", "Polyglot suggestions", "Prefill from a scanned schema", "Migration-path hints"] },
  { rank: 3, title: "MySQL support (the most common engine after PostgreSQL)", status: "shipped", why: "MySQL runs a large share of production web workloads.", scope: ["DDL import incl. dumps", "Live read-only introspection", "MySQL-specific rules", "Online-DDL-aware migrations"] },
  { rank: 4, title: "SQLite support", status: "shipped", why: "The most deployed database in the world; ubiquitous in mobile, edge and local-first apps.", scope: ["DDL import", "SQLite-aware analysis and migrations", "Transform source/target"] },
  { rank: 5, title: "SQL Server support", status: "next", why: "Dominant in enterprises; large migration-to-PostgreSQL demand.", scope: ["T-SQL DDL import", "sys.* introspection", "T-SQL migration generation"] },
  { rank: 6, title: "Workload evidence ingestion", status: "in_progress", why: "Offline PostgreSQL EXPLAIN JSON diagnostics are available; broader workload context must precede index recommendations.", scope: ["Shipped: local EXPLAIN plan diagnostics", "Next: pg_stat_statements / slow logs", "Planned: additional engines", "Verified finding-evidence upgrades"] },
  { rank: 7, title: "Background job queue & workers", status: "next", why: "Scans currently run inside the request. Large databases need async, cancellable, recoverable jobs.", scope: ["Queue + worker process", "Progress streaming", "Cancellation & retries", "Per-tenant quotas"] },
  { rank: 8, title: "Redis key-model analysis", status: "shipped", why: "Redis is the most common cache/secondary store; its implicit key schema is rarely documented.", scope: ["SCAN-based key-pattern sampling", "TTL & memory hot-spot analysis", "Key-schema documentation"] },
  { rank: 9, title: "Portable schema review & CI/CD drift detection", status: "in_progress", why: "Reproduce structural review without granting a CI job source database access.", scope: ["Shipped: offline PostgreSQL fixture review CLI", "Planned: trusted capture manifests", "Planned: drift alerts and PR integration"] },
  { rank: 10, title: "Verified AI references + data-quality evidence", status: "in_progress", why: "Import existing quality evidence without source database access; live profiling and stronger provider reference validation remain planned.", scope: ["Shipped: local paired dbt test status evidence", "Planned: evidence validation for provider explanations", "Planned: bounded data profiling"] },
];

export const SPEC_ITEMS: SpecItem[] = [
  { id: "ask-data", area: "Data intelligence", title: "Ask Data / DataTalker — captured schema and reviewable query planning", status: "shipped", priority: "P1", notes: "Native, deterministic guided questions, scoped schema evidence, PostgreSQL/MySQL/SQLite table SELECT proposals and two isolated in-memory practice recipes. No external AI, SQL execution in metadata/practice modes, or stored result rows." },
  { id: "ask-data-live-count", area: "Data intelligence", title: "Opt-in read-only PostgreSQL COUNT pilot", status: "shipped", priority: "P1", notes: "Default off; dedicated immutable-purpose credentials, operator-pinned TLS endpoint and table allowlist, fresh captured relation identity, admin-only one-use review, strict read-only limits and audited transient aggregate. No arbitrary SQL." },
  { id: "ask-data-live", area: "Data intelligence", title: "Broader consent-gated read-only query capability", status: "planned", priority: "P2", notes: "Additional aggregate recipes, dialects, semantic data policies and separately reviewed provider-assisted NL-to-SQL. Requires parser/allowlist, profiling budgets and stronger governance; the COUNT pilot grants no generic query permission." },

  { id: "AUTH-1", area: "Platform", title: "Accounts, sessions, password hashing", status: "shipped", priority: "P0", notes: "scrypt, HTTP-only sessions, 7-day expiry." },
  { id: "AUTH-2", area: "Platform", title: "Workspaces, projects, 5-role RBAC", status: "shipped", priority: "P0", notes: "Enforced server-side per request; tenant isolation verified." },
  { id: "AUTH-3", area: "Platform", title: "Password reset by email, SSO", status: "planned", priority: "P2", notes: "Needs outbound email provider." },
  { id: "CONN-1", area: "Connections", title: "Encrypted saved connections (test/scan/rotate/revoke)", status: "shipped", priority: "P0", notes: "AES-256-GCM; secrets never returned by APIs." },
  { id: "CONN-2", area: "Connections", title: "SSRF guard with explicit allowlist", status: "shipped", priority: "P0", notes: "DB_ARCHITECT_HOST_ALLOWLIST for private networks." },
  { id: "CONN-3", area: "Connections", title: "SSH tunnel / private link", status: "planned", priority: "P3", notes: "" },
  { id: "ENG-1", area: "Engines", title: "PostgreSQL import + live introspection", status: "shipped", priority: "P0", notes: "" },
  { id: "ENG-2", area: "Engines", title: "MongoDB import + bounded sampling", status: "shipped", priority: "P0", notes: "BSON class detection; array element shapes." },
  { id: "ENG-3", area: "Engines", title: "MySQL import + live introspection", status: "shipped", priority: "P0", notes: "Hosted disposable MySQL 8.4.13 adapter conformance: scoped metadata, composite keys and declared mappings; not remote TLS or full application verification." },
  { id: "ENG-4", area: "Engines", title: "SQLite import", status: "shipped", priority: "P1", notes: "File-based — DDL import only." },
  { id: "ENG-5", area: "Engines", title: "SQL Server adapter", status: "next", priority: "P1", notes: "" },
  { id: "ENG-6", area: "Engines", title: "Redis key-model adapter", status: "shipped", priority: "P2", notes: "SCAN-based sampling, key patterns, TTL coverage, big keys. Live path type-checked; model builder covered by tests (no Redis server in CI sandbox)." },
  { id: "ENG-7", area: "Engines", title: "Multi-schema PostgreSQL (discovery, selection, cross-schema FKs)", status: "shipped", priority: "P0", notes: "pg_catalog introspection; views, matviews, partitions, enums, extensions. MySQL: several databases as one store." },
  { id: "ARCH-1", area: "Architecture", title: "Datastores, roles and declared data flows", status: "shipped", priority: "P0", notes: "A project is a system of stores; every schema version belongs to one." },
  { id: "ARCH-2", area: "Architecture", title: "Cross-store link inference and architecture rules", status: "shipped", priority: "P0", notes: "References, duplicated entities, cached copies; ARCH-001…010." },
  { id: "ARCH-3", area: "Architecture", title: "Observed data flows (replication lag, CDC topics)", status: "planned", priority: "P2", notes: "Flows are declared today, not measured." },
  { id: "ARCH-4", area: "Architecture", title: "Captured dependency & change impact", status: "shipped", priority: "P1", notes: "Explorer Impact: exact declared relationship mappings, direct references and dependents, bounded shortest paths and graph cycles. Inferred links separate. No verified migration impact, actual data or column lineage, source execution or complete constraint inventory." },
  { id: "ARCH-5", area: "Architecture", title: "Versioned capture receipt (PostgreSQL)", status: "shipped", priority: "P1", notes: "Existing authorized Explorer detail: app-reported method/revision, exact capture IDs, unknown/reported limited coverage, bounded subset fingerprint and local JSON receipt. No attestation, raw metadata export, source execution or full engine-neutral manifest." },
  { id: "ANA-3", area: "Analysis", title: "Schema-level rules (cycles, shared kernel, tenant schemas)", status: "shipped", priority: "P1", notes: "PG-SCHEMA-001…006." },
  { id: "VIS-1", area: "Visualization", title: "Interactive SVG diagram (ELK layout, drag, collapse, export)", status: "shipped", priority: "P0", notes: "Layouts persist per scan." },
  { id: "VIS-2", area: "Visualization", title: "Diagram for transformed target designs", status: "shipped", priority: "P1", notes: "Save a plan as a schema version, then open it." },
  { id: "ANA-1", area: "Analysis", title: "Deterministic rules with evidence & limitations", status: "shipped", priority: "P0", notes: "PG, MySQL, SQLite, Mongo rule sets." },
  { id: "ANA-2A", area: "Analysis", title: "Offline PostgreSQL EXPLAIN JSON diagnostics", status: "shipped", priority: "P1", notes: "Bounded local import, exact captured-name matches, estimated/reported fields, operator tree and conservative signals. Unverified artifact; no SQL execution, raw plan retention, or automatic finding upgrades." },
  { id: "ANA-4", area: "Analysis", title: "Offline dbt quality evidence (paired v12/v6 artifacts)", status: "shipped", priority: "P1", notes: "Local reported data-test status aggregates for exact selected PG metadata with unmatched and contradictory evidence separate. No DBT execution, persisted finding upgrades, row counts, verified provenance or quality guarantee." },
  { id: "ANA-2", area: "Analysis", title: "Broader runtime/workload evidence (pg_stat_statements, slow logs)", status: "next", priority: "P1", notes: "Sanitized aggregate telemetry, provenance, time windows and cross-engine plan dialects; no automatic persisted finding-evidence upgrades today." },
  { id: "DIFF-1", area: "Migrations", title: "Schema diff with rename candidates", status: "shipped", priority: "P0", notes: "" },
  { id: "DIFF-2", area: "Migrations", title: "Migration generation: PG, MySQL, SQLite, Mongo", status: "shipped", priority: "P0", notes: "Transaction-safe index handling; MySQL non-transactional DDL flagged." },
  { id: "DIFF-3", area: "Migrations", title: "Editable scripts, static validation, history, hashes", status: "shipped", priority: "P1", notes: "Nothing is ever executed by the product." },
  { id: "DIFF-4", area: "Migrations", title: "Dry-run against a disposable database", status: "planned", priority: "P2", notes: "Requires sandbox provisioning." },
  { id: "DIFF-5", area: "Migrations", title: "Captured migration change-impact review", status: "shipped", priority: "P1", notes: "Existing Compare response: bounded before/after declared dependents for exact changed entities in one attached store and engine. Ambiguous/renamed identities are refused, incomplete evidence visible. No actual cascade, execution, lineage or migration safety assurance." },
  { id: "DIFF-6", area: "Migrations", title: "Portable offline PostgreSQL schema review", status: "shipped", priority: "P1", notes: "CLI over two strict, versioned caller-supplied metadata fixtures: bounded deterministic JSON, declared paths, independent rule observations, explicit optional review gate. No source DB, DDL, providers, live provenance or automatic drift detection." },
  { id: "TRF-1", area: "Transformation", title: "Schema conversion across PG/MySQL/SQLite/Mongo", status: "shipped", priority: "P0", notes: "Canonical type map with lossy-conversion flags." },
  { id: "TRF-2", area: "Transformation", title: "Embed-vs-reference & junction handling (SQL→Mongo)", status: "shipped", priority: "P0", notes: "Growth-aware heuristics with explanations." },
  { id: "TRF-3", area: "Transformation", title: "Document flattening & child tables (Mongo→SQL)", status: "shipped", priority: "P0", notes: "Arrays, nested objects, inferred references → deferred FKs." },
  { id: "TRF-4", area: "Transformation", title: "Live data preview (masked, bounded, never stored)", status: "shipped", priority: "P0", notes: "Synthetic or consented live sample." },
  { id: "TRF-5", area: "Transformation", title: "Generated ETL scripts + runbook + validation queries", status: "shipped", priority: "P0", notes: "Idempotent, batched, source read-only." },
  { id: "TRF-6", area: "Transformation", title: "In-product execution of ETL", status: "planned", priority: "P3", notes: "Deliberately out of scope until approval workflows exist." },
  { id: "ADV-1", area: "Advisor", title: "Workload-based database recommendation", status: "shipped", priority: "P0", notes: "10 engines × 21 capabilities, explainable." },
  { id: "ADV-2", area: "Advisor", title: "Profile derivation from a scanned schema", status: "shipped", priority: "P1", notes: "" },
  { id: "REP-1", area: "Reports", title: "HTML / Markdown / JSON reports", status: "shipped", priority: "P0", notes: "" },
  { id: "REP-2", area: "Reports", title: "PDF export", status: "planned", priority: "P3", notes: "" },
  { id: "AI-1", area: "AI", title: "Evidence-aware assistant (multi-schema + multi-store)", status: "shipped", priority: "P1", notes: "Built-in captured/rule references; optional provider explanations explicitly unverified with no application citations." },
  { id: "AI-2", area: "AI", title: "Portable AI Handoff, Agent Skills (SKILL.md / CLAUDE.md / .mdc) & Round-Trip Verification", status: "shipped", priority: "P0", notes: "Export zero-row context & Skills for ChatGPT/Claude/Cursor/Codex; verify AI proposals deterministically with regression catching." },
  { id: "RED-1", area: "Architecture", title: "Requirements-driven Architecture & Database Redesign Studio", status: "shipped", priority: "P0", notes: "Product brief + SLOs → gap analysis, target topology, synthesized DDL/RLS/partitioning and phased cutover plan." },
  { id: "OPS-1", area: "Operations", title: "Async scan queue, cancellation, retries", status: "next", priority: "P1", notes: "Scans are currently synchronous." },
  { id: "OPS-2", area: "Operations", title: "Self-healing schema bootstrap + health endpoint", status: "shipped", priority: "P0", notes: "" },
  { id: "OPS-3", area: "Operations", title: "Unit/golden tests (vitest)", status: "shipped", priority: "P0", notes: "Parsers, transform, advisor, migrations, ETL syntax." },
  { id: "OPS-4", area: "Operations", title: "Rate limiting, quotas, metrics export", status: "planned", priority: "P2", notes: "" },
];

export type Support = "full" | "partial" | "planned" | "none";
export const MATRIX_ENGINES = ["PostgreSQL", "MySQL", "SQLite", "MongoDB", "SQL Server", "Redis"] as const;
export const SUPPORT_MATRIX: { capability: string; values: Support[] }[] = [
  { capability: "Schema import (DDL / JSON / YAML)", values: ["full", "full", "full", "full", "planned", "none"] },
  { capability: "Live read-only introspection", values: ["full", "full", "none", "full", "planned", "planned"] },
  { capability: "Analysis rules", values: ["full", "full", "full", "full", "planned", "planned"] },
  { capability: "Diagram", values: ["full", "full", "full", "full", "planned", "planned"] },
  { capability: "Migration generation", values: ["full", "full", "full", "full", "planned", "none"] },
  { capability: "Transform source", values: ["full", "full", "full", "full", "planned", "none"] },
  { capability: "Transform target", values: ["full", "full", "full", "full", "planned", "none"] },
  { capability: "Advisor recommendation", values: ["full", "full", "full", "full", "full", "full"] },
];
