# Workload Plans: offline PostgreSQL plan diagnostics

DB Architect's Workload Plans view is an independent, metadata-first diagnostic tool. It complements Schema Analysis's existing deterministic findings and the declared-workload Database Advisor. It does not change the database, collect runtime telemetry, promote persisted findings to workload evidence or execute queries. The separate optional live COUNT pilot is unchanged.

## Use an existing artifact

1. In Understand → **Workload Plans**, select an attached PostgreSQL datastore and its completed or partial captured version. This exact authorized project/store/scan/version is the binding context. Unattached, missing, stale, non-PostgreSQL or mismatched snapshots cannot import.
2. Choose a local, already-exported PostgreSQL **EXPLAIN FORMAT JSON** document. Use a file you are authorized to inspect. It must be a one-element array with an object containing a Plan tree, at most 256 KiB, 160 nodes and 21 levels (root plus 20 child levels). SQL, plain text plans, multi-statement/multiple-plan wrappers, malformed metric/child shapes and excessive size/depth/count are refused. The tool does not run EXPLAIN or ANALYZE or instruct you to execute an underlying statement.
3. Review the operator tree and exact captured name matches. The file must provide both Schema and Relation Name for an exact case-sensitive match against the selected canonical metadata. An absent schema, unknown/ambiguous object or unsupported operator is explicit, never guessed from an alias/search path. The display uses only allowlisted operator labels and captured entity/index names, never unmatched imported strings. Supported numeric counters must be finite, nonnegative and ≤1 trillion (loops are nonnegative integers ≤1 billion); approximate row totals beyond the safe integer range are unavailable. A match proves only matching names; the artifact's source, age, privileges, originating role and schema version are **unverified**.
4. Select an operator to inspect the planner and, if available, reported actual fields and conservative signals. Filter by scans, joins, signals or unmatched relations. Switch the selected source or version, clear the plan or leave the view to discard the result. Asynchronous file reads cannot attach a report to a different selection.
5. Optional **Download sanitized summary** creates a local JSON download only after explicit action, containing the fixed format/version/origin, selected metadata scope (IDs and labels), known operator labels, name matches, validated numeric metrics, signals and limitations. Selected metadata scope IDs and labels, exact matched schema/table/index names and reported metrics may be sensitive; review before sharing it. It does not include the original file name, plan JSON, SQL, query/parameter text, filter/index/join expressions, settings, worker/JIT/trigger details or unknown identifiers.

The separate **Try synthetic plan** example uses an independently authored fictional workshop schema and illustrative runtime values, not the currently selected datastore and not measured in this application.

## Compare two existing plans

After importing Plan A, choose **Compare a second plan** to import Plan B under the same selected project/store/scan/version. Each file must satisfy the existing parser limits; at most two sanitized reports (320 operators combined) remain in memory. Replacing Plan A, clearing both, changing the selected capture or leaving the view discards the pair, including pending reads. Replacing or clearing Plan B leaves Plan A available; a malformed B never silently reuses a previous comparison. The independent synthetic example is not a comparison input.

- The comparison separates root estimated rows/cost (unitless) from supplied top-level reported planning/execution time (milliseconds). A signed B − A delta is only arithmetic on available same-field values; missing fields stay unavailable. No percentages, speedup claim, ranking, or addition of inclusive node costs/timings/rows.
- A correspondence requires exactly one bound node per captured entity in each artifact, identical captured identity/name/kind, and supported relation-bearing scan operators (sequential, sample, index, index-only, bitmap heap, TID, TID range, foreign). The reported scan type may differ. Any repeated bound entity, ambiguous or missing name, unsupported captured object kind or scan, unknown operator, join or other non-scan stays unpaired. No positional, alias or fuzzy matching; unpaired is not evidence that work was added or removed.
- A paired detail shows estimates and reported per-loop rows, loops, approximate output across loops and optional inclusive elapsed time separately. If either node did not execute (zero loops), runtime deltas are withheld; absent or out-of-range approximate values are unavailable. No sum of inclusive metrics. Partial field/identity coverage is explicit. Captured index names are shown only if exactly matched; an absent match does not establish an index was unused.
- Both artifacts are unverified. A common selected capture and qualified names prove neither the same database, query, data, privileges, planner settings, chronology, workload conditions nor comparable provenance. Differences are not causal findings, proof of performance, health, or index advice.
- Switch between Comparison, Plan A and Plan B to inspect the full original sanitized projections. Explicit per-plan sanitized summary downloads use the same privacy boundary as the single-plan inspector and warn that scope IDs/labels, captured object/index names and metrics may be sensitive. There is no combined export, saved comparison, upload, API or live EXPLAIN. Raw input and file names are not kept.

## Evidence semantics

- **Estimated:** PostgreSQL planner rows per invocation and startup/total cost (unitless; not milliseconds). Missing fields stay unavailable, not zero. A large estimated row count is not an observed scan.
- **Reported runtime:** Actual Rows and Actual Loops must both be present; timing may be absent (e.g., timing disabled). Actual Rows and actual elapsed node time are per-loop averages. Approximate output rows across loops = actual rows per loop × loops, subject to safe numeric bounds and PostgreSQL rounding. Zero loops are reported as not executed. Do not add node rows, timings or costs across a plan; they overlap and include children.
- **Mixed:** Some nodes lack actual counters or only top-level reported execution time is present. Unverified reported fields are not independently measured by DB Architect. Top-level Planning Time and Execution Time, if supplied, remain separate. An execution-time field cannot imply query frequency, P95, throughput, disk reads, or causality.
- Fixed conservative checks (review signals, not severity/rules): per-loop estimate versus actual output differs by ≥100 rows and ≥10× (or one side zero); sequential scan emits ≥10,000 reported approximate total output rows or, if actual counters are absent or report zero loops (not executed), ≥10,000 estimated per invocation; repeated operator loops ≥100; inclusive reported elapsed ≥100 ms per loop; explicit modification operator. These are investigation prompts, not recommendations to create/drop indexes, alter schema, run queries or make production changes. A no-signal artifact is not proof of health.

All raw input is read once into a transient browser variable and discarded following parsing. The parser constructs a new bounded structural projection; it never retains arbitrary raw fields, query strings, unrecognized labels or input identifiers. No fetch, API endpoint, credential access, provider invocation, localStorage/sessionStorage, persisted result, server log, analytics event, or auto-upload is used by this view. Explicit sanitized summary download is the only export.

For database-wide counters rather than individual plans, see [Compare database activity windows](./WORKLOAD_WINDOWS.md).

## Later work

Sanitized pg_stat_statements aggregates/time windows, verified capture provenance, MySQL slow logs, MongoDB explain/profiler, catalog/lineage and governed quality profiling require dedicated parsers and evidence provenance. Persisted workload-derived findings need source identity, retention/permissions, capture consent, time windows and verified metrics before upgrading evidence. Keep plan advising separate from migration execution and the default-off count pilot.


## Verification

Run `bun run check` and `bun run build`. Against a disposable, loopback-only DB Architect demo instance (with its own synthetic application metadata database), run:

```sh
WORKLOAD_APP=http://127.0.0.1:3200 CHROMIUM_EXECUTABLE=/path/to/chromium \
  node e2e/workload-plans.e2e.mjs
```

The browser regression uses only fictional plan strings and the existing synthetic demo, blocks all external requests, verifies a local sanitized download and exact scope reset, checks malformed/oversized input, two-plan comparison, missing/repeated operator correspondence, stale scope and dark/light desktop/mobile layouts, and asserts no import/diagnostics/provider API calls. Do not point the test at a real/customer deployment.
