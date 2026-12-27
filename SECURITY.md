# Security Policy

## Supported versions

DB Architect is under active development. Security fixes land on `main` and are
released with the next tag.

| Version | Supported |
|---|---|
| `main` / latest release | Yes |
| Older commits and forks | No — upgrade to the latest release |

## Reporting a vulnerability

Please **do not open a public issue** for a security problem.

Report it privately through GitHub Security Advisories:

**[Report a vulnerability](https://github.com/AnshRoshan/db-architect/security/advisories/new)**

Include:

- the affected version or commit,
- a description of the issue and its impact,
- reproduction steps or a proof of concept,
- any suggested remediation.

You can expect an acknowledgement within a few days. If a fix is warranted we
will agree a disclosure timeline with you, and credit you in the advisory unless
you prefer to stay anonymous.

## Threat model in one paragraph

DB Architect reads database *metadata*. It is designed so that a compromised
or careless deployment does not become a data-exfiltration path: connections are
read-only, live previews are masked, bounded and consent-gated, and stored
credentials are encrypted with AES-256-GCM. The application database holds
workspace, session and finding data — not your rows.

## Security properties the code maintains

- **Read-only by default.** Analysis never writes to a source database. Migrations
  and ETL scripts are generated as artifacts and are never executed by the app.
- **Encrypted credentials.** Connection passwords are sealed with AES-256-GCM.
  No API response ever returns a secret. Set `DB_ARCHITECT_SECRET` in production
  — the `DATABASE_URL` digest fallback exists only for local development.
- **SSRF protection.** Connection hosts in metadata, loopback and private ranges
  are rejected unless explicitly allowlisted via `DB_ARCHITECT_HOST_ALLOWLIST`.
  The application's own database is treated as an explicitly trusted target.
- **Password storage.** User passwords are hashed with scrypt. Session tokens are
  256-bit random values, stored only as SHA-256 hashes, and issued as HTTP-only
  cookies.
- **Request admission.** Unsafe API body methods require JSON. Ambient-cookie
  browser mutations require same-origin request evidence; native protected
  clients can send an explicit bearer session, whose validity and project
  permissions are still independently verified by the route. Public auth
  actions never trust a token-shaped header as origin proof. The client
  transports its own token only to its own API origin, without following
  redirects for auto-injected credentials.
- **Tenant isolation.** Every query is scoped to the caller's organisation and
  project. RBAC (`owner`, `admin`, `architect`, `developer`, `viewer`) is
  enforced server-side on every request.
- **Audit logging.** Sensitive operations, including `transform.preview_live`,
  are written to the audit log.
- **Data minimisation.** Schemas, shapes and key patterns are persisted. Rows are
  not. Live previews are masked and never stored.

## MongoDB connection privacy

MongoDB connections use the pinned Node.js driver **7.9.1**, fixing
[CVE-2026-129930 (credential-bearing error disclosure)](https://github.com/mongodb/node-mongodb-native/security/advisories/GHSA-779g-w5r4-wr2x),
[CVE-2026-129929 (PLAIN NUL credential handling)](https://github.com/mongodb/node-mongodb-native/security/advisories/GHSA-prmg-mvj2-c4f7),
and the earlier [CVE-2026-126835 (OIDC callback/environment combination)](https://github.com/mongodb/node-mongodb-native/security/advisories/GHSA-c5cf-gf4q-92vj).
The application validates URI syntax/options locally before saving and uses opaque
endpoint labels rather than displaying URI components. Mongo client construction,
connection, operations and cleanup cross a fixed-message error boundary; driver
logging and command monitoring are disabled for these application connections.
Only allowlisted boolean/numeric test status and fixed messages are returned or
stored. Connection labels and the separately supplied database name remain
workspace metadata; don't include credentials in labels.

Previously saved Mongo display fields or test results may predate this policy.
The API now hides all legacy URI-derived display fields and filters old test
results without decrypting credentials during listing. An authorized saved
Mongo test, rotation or revocation replaces those fields with opaque values;
there is no automatic bulk rewrite of historical application metadata or logs.
If a historical credential disclosure is suspected, use normal incident-response
and credential rotation procedures. This is a driver/privacy-boundary fix, not
a general MongoDB egress/SSRF redesign or a guarantee about independently run
generated ETL scripts.

The synthetic regression can be run after `bun run check` and
`bun run build`, using a separately installed local PostgreSQL distribution
and Chromium (never an existing or customer database):

```sh
MONGO_PRIVACY_TEST_PG_ROOT=/path/to/local/postgres \
CHROMIUM_EXECUTABLE=/path/to/chromium node e2e/mongo-privacy.e2e.mjs
```

It creates a disposable loopback application metadata database, fictional URI
markers and a TCP sentinel proving that offline create/rotate and malformed
legacy requests do not connect to a Mongo source. It checks Connect UI, API,
stored metadata/audit and application-log redaction, then removes the fixture.

## Request admission verification

The production request-admission regression uses a disposable loopback
application metadata database and local Chromium. It never connects to a
customer database, a provider or an external browser destination. After the
normal checks and production build, run:

```sh
REQUEST_ADMISSION_PG_ROOT=/path/to/local/postgres \
CHROMIUM_EXECUTABLE=/path/to/chromium node e2e/request-admission.e2e.mjs
```

## Known limitations

These are documented rather than hidden. Please do not report them as
vulnerabilities — report only if you find a way around the mitigation.

- **Connector trust policies differ.** Architecture PostgreSQL connections require
  verified TLS (chain and configured host identity) unless the operator explicitly
  approves a literal 127.0.0.1 plaintext port. Legacy PostgreSQL `prefer` and
  `require` aliases no longer permit unverified TLS or automatic fallback. See
  [PostgreSQL transport and migration guidance](docs/POSTGRES_TRANSPORT.md).
  [MySQL verified transport](docs/MYSQL_TRANSPORT.md) requires a matching DNS name
  (no literal IP in verified mode) and has its own explicit loopback-port approval.
  MongoDB and Redis have separate deployment-specific TLS settings. The dedicated Ask Data COUNT
  pilot uses its independent pinned source policy. The architecture host guard
  is textual, not DNS pinning or a complete SSRF/egress boundary.
- **Cross-store links are name-based heuristics.** A link is a candidate, never
  a constraint, and the UI labels it as such.
- **Live adapter checks have a narrow scope.** A disposable [Redis 8.12.2
  fixture](docs/REDIS_CONFORMANCE.md) verifies restricted-ACL discovery and bounded
  key-shape sampling. The scanner reads some values to infer shape; its ACL is
  not metadata-only. A separate [MySQL 8.4.13 fixture](docs/MYSQL_CONFORMANCE.md)
  verifies discovery and selected schema capture. These Linux loopback tests do
  not establish remote TLS, full application authorization or production safety.
- **`DB_ARCHITECT_SECRET` falls back to a `DATABASE_URL` digest** when unset.
  Always set it explicitly in a deployment.

## Out of scope

- Vulnerabilities in third-party dependencies with no reachable code path in
  this application — report those to the upstream project.
- Findings from automated scanners without a demonstrated impact.
- Denial of service caused by intentionally pointing the app at a hostile
  database.
