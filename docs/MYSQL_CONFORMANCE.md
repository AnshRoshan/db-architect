# Disposable MySQL adapter conformance

This is **hosted synthetic metadata-adapter conformance**, not a database
setup guide for production, an application deployment, or a test against
someone's database. It exercises the existing MySQL registry entry
`getAdapter("mysql")`, the same adapter used by connection/discovery and scan
routes, without starting the Next.js application or its PostgreSQL metadata
store. It does not verify route authorization, persisted scan records, browser
workflow, live row sampling or TLS configuration.

The dedicated [PR workflow](../.github/workflows/mysql-conformance.yml)
runs on a standard disposable GitHub-hosted Linux runner, with read-only
repository permissions and pinned official actions. It installs the existing
frozen Bun lock without lifecycle scripts and starts the official immutable
MySQL 8.4.13 image
(`mysql:8.4.13@sha256:40cbe63f35f4ebcf8261d4bf3eceabce8a7d0043fef38b36315206a0c91a60ea`).
The manifest has Linux amd64 and arm64 variants; the initial hosted run
tests standard Ubuntu alone. It performs no build, publish, release, hosted
deployment or provider request.

## What the disposable test checks

- A freshly generated dedicated container/network, sole dynamically assigned
  host port bound to numeric IPv4 loopback. No database files are mounted
  from the host, and non-loopback runner addresses must not accept the port.
  Cleanup removes only this created container, anonymous volumes and network.
- Random separate root and scanner passwords created in the job; root is
  restricted to the fixture's local container. The scanner receives only
  `REFERENCES` on three fictional databases and `SHOW VIEW` on one view,
  not global privileges, source-table SELECT, write or grant rights.
  Actual source-table SELECT attempts must be denied. No production or
  provider credentials, or application database URL, pass to the test process.
- The unmodified adapter rejects loopback absent explicit host allowlisting;
  the fixture process alone explicitly allowlists `127.0.0.1`. Authentication
  success and bad fixture login, real non-system database discovery and
  table/view counts, and all-missing selection refusal.
- A wildcard selection excluding one visible database and an inaccessible
  private database captures only the two selected fixture namespaces,
  preserving view kind, numeric precision, nullability, generated identity,
  ordered composite primary/unique keys and btree indexes. Cross-database
  composite FK mapping and referential actions must be accurate; an FK to an
  excluded entity remains a declared boundary reference rather than an
  invented captured table. No fixture row values or scanner credentials appear
  in the model.
- A **correct-result regression** for two independent declared composite FKs
  between the same source and target table: both constraints and both exact
  graph mappings must survive. An incomplete graph fails the job; it is not
  treated as an expected-failure success.

The fixture does not sample row contents, run application writes or send
credentials outside the runner. Setup SQL creates and seeds fictional rows
only inside the new container; the least-privilege adapter account cannot read
them. Test failures report fixed stages/assertion labels, not raw driver
errors, grants, passwords or model output.

## Scope and limitations

MySQL's schemas are databases. Live transformation previews qualify each sampled
entity by its recorded database namespace, not the connection's default database.
An empty or missing namespace is rejected instead of silently sampling the wrong
database. An imported model therefore needs the actual source namespace before
live preview. The mocked-driver regression verifies the exact query for this
boundary; the disposable metadata scanner still has no permission to read rows.

Visibility in discovery follows the scanner's metadata privileges. This verifies
selection of known permitted databases, not an inventory of all databases on
the server. Current MySQL captures do
not establish comprehensive excluded/missing namespace coverage; do not
infer complete evidence simply because selected entities were returned.
InnoDB row counts are estimates. The fixture does not assert expression or
prefix indexes, invisible/descending indexes, check definitions, stored
routines, triggers, partition details, view definitions, enforcement of
FK cascades, true observed lineage or workload measurements. No claim of full
MySQL dialect/DDL support is made.

The run deliberately disables TLS for an ephemeral, loopback-only fixture.
This is not a recommendation for remote connections; no TLS trust or remote
network security assertion is made. The service uses a dedicated ordinary
Docker bridge because an internal-only Docker endpoint cannot reliably
publish a host port. This is not a whole-runner egress guarantee or production
firewall configuration.

The workflow is path-filtered to the fixture, adapter implementation and
dependency inputs. It is intentionally separate from normal CI and does
not run a duplicate app build. The initial hosted run exposed a graph defect:
two distinct same-endpoint FK declarations survived as constraints but only
one appeared as a relationship. The shared derivation now preserves each
exact ordered mapping and retains existing ordinary IDs, using a deterministic
alternate only on ID collision. Exact duplicate mappings produce one graph
edge; constraint records are unchanged. Historical captured graphs are not
retroactively repaired. The unchanged regression passed in the
[disposable hosted MySQL 8.4.13 run](https://github.com/AnshRoshan/db-architect/actions/runs/51996369992),
including both independent composite mappings. This is actual Linux adapter
evidence, not universal deployment or database completeness assurance.

No local Docker daemon is necessary for source review or ordinary unit tests.
A failed conformance run remains a failure. The smoke does not change
production connector credentials, metadata schema, or authorization.

References: [Official MySQL container](https://hub.docker.com/_/mysql),
[MySQL information schema visibility](https://dev.mysql.com/doc/refman/8.4/en/information-schema-introduction.html),
[Docker port publishing](https://docs.docker.com/engine/network/port-publishing/).

The local fixture is explicitly approved for its one dynamically assigned plaintext port; this is not a remote deployment setting. After the existing metadata and composite-FK assertions, the same container requires TLS for its reader. Fresh Node processes run the native adapter against (1) a matching localhost certificate signed by an operator-trusted disposable CA, (2) the same certificate without that CA, and (3) a trusted certificate for an unrelated name. Only (1) may return a verified profile. No system trust or real database is used. See [MySQL transport and migration](MYSQL_TRANSPORT.md).
