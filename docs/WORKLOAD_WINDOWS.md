# Compare database activity windows

In **Workload Plans**, select an attached PostgreSQL capture and scroll to **Database activity windows**. Import [synthetic window A](../examples/workload-windows/window-a.json), then [synthetic window B](../examples/workload-windows/window-b.json). The transaction counter rose by 5 in A and 3 in B: B − A is −2, not a speedup. Deadlocks changed by 0 in A; an absent metric (for example, `temp_bytes`) is *unavailable*, not 0. Neither file is uploaded. Clear either window individually; changing capture, leaving the view or reloading clears both.

## File contract

The JSON envelope is an application format, **not** raw PostgreSQL output. It represents two operator-supplied cumulative snapshots of [`pg_stat_database`](https://www.postgresql.org/docs/current/monitoring-stats.html#MONITORING-PG-STAT-DATABASE-VIEW). It does not collect snapshots, connect to the source or verify their origin.

- Required top-level fields: `format: "db-architect.pg-stat-database-window"`, numeric `version: 1`, `source: "pg_stat_database"`, `database_oid` (integer 1–4294967295, supplied by the operator) and objects `start` and `end`.
- Each snapshot has an `at` timestamp, `stats_reset` (timestamp or explicitly null) and a `counters` object. Supply valid UTC dates with seconds and optionally 1–6 fractional digits, ending in `Z`. Do not truncate reset epochs to make windows match. Reset cannot follow observation. The window length must be positive and ≤30 days.
- Counter names: `xact_commit`, `xact_rollback`, `blks_read`, `blks_hit`, `tup_inserted`, `tup_updated`, `tup_deleted`, `temp_bytes`, `deadlocks`. Use canonical nonnegative bigint decimal **strings** (up to 9223372036854775807) for exact arithmetic. Null or omission means unavailable. Never supply query text, parameters, identifiers besides the numeric OID, rows or filenames in the payload.
- ≤16 KiB per file. Unknown fields, duplicate keys (including escaped spellings), unexpected arrays/types, out-of-range values and unsupported versions/sources are rejected. Importing a bad replacement clears that slot.

## Interpreting results and exporting

The displayed measurement is end minus start per counter. Unknown/changed reset makes the whole window unavailable. A missing endpoint or decreasing cumulative counter makes that counter unavailable. Coverage is available counter deltas out of nine, **not** how much application traffic was captured.

A cross-window difference is available only for the same selected project/store/scan/version, matching declared OID, identical known reset epoch, equal duration and non-overlapping windows. Touching endpoints are allowed. Otherwise both windows may be inspected independently without reporting a difference. For comparable windows, B − A is computed only when both counter deltas exist and the earlier cumulative end does not exceed the later cumulative start (touching observations must agree exactly). Conflicting or unavailable boundary evidence withholds only the affected difference; both within-window deltas remain visible. The chronology check is independent of A/B ordering and never verifies source identity. An OID is local to a cluster; selection and operator assertions do not authenticate a source, identify individual queries, establish workload equivalence, prove causation or justify index changes.

The manual summary download includes normalized UTC interval boundaries, within-window deltas, coverage, unavailable reasons and any eligible B − A differences. It excludes input files, filenames, original cumulative counters, OIDs, reset timestamps and capture IDs/labels. The minimum valid counter endpoints needed for continuity exist only in transient local memory tied to the loaded windows; no raw counter endpoint is rendered, exported or persisted. Counts and time ranges can still be sensitive; review before sharing. No external provider, network collection or browser persistence is used.
