# Captured migration change-impact review

Open **Diff & Migrate**, select two captured versions, then choose **Compare**. The existing schema diff remains unchanged. The additional review groups changed captured entities and shows declared dependents in the source (Before) and target (After) snapshots separately. It helps you find captured dependencies to review rather than asserting that a proposed migration is safe.

## Exact capture and evidence

Both scan-detail reads are independently authorized by the existing Compare route. The loaded scan and version IDs/project links must match those authorized selections. The additional review requires different terminal (completed or partial) captured versions in the same explicitly attached datastore, project and supported engine (PostgreSQL, MySQL, SQLite or MongoDB), with matching scan, store, version and model engines. Cross-store, unattached, cross-engine, unsupported, non-terminal or inconsistent captures do not receive an impact review. Existing permitted schema diffs remain available where the extra review is unavailable; inconsistent authorized scan/version linkage is rejected before any diff is returned.

The review groups fixed diff change kinds by exact names present in the captured models. Existing changed entities must resolve uniquely by name and ID on both sides, with matching captured kind. Add/drop entity groups can show a single present side and an explicit absent counterpart; absence is only absence in the selected capture. A name/ID/kind conflict or missing expected identity refuses the pair. Rename candidates are not confirmed identities; the exact uniquely resolved source can be reviewed independently, but the target is withheld rather than matched by similarity or candidate labels (including groups nominated as possible target names). Exact metadata matches do not establish the same live relation.

For each eligible side use the same validated direct declared relationship graph as [Explorer Impact](DEPENDENCY_IMPACT.md). Review exact ordered referring → referenced field pairs for direct declarations, and one deterministic shortest reverse-dependency path for distinct reached entities whose shortest path has two or more hops. Root self-reference counts as a direct declaration, not another reached entity. No inferred or user-confirmed direct link is traversed; its count is separately identified. No count delta, severity assignment, migration safety score or inferred actual impact is produced. Partial captures, excluded namespaces, capture warnings, refused mappings, depth/reach and presentation limits are visible. This is not a complete FK/constraint inventory: new relational derivation retains distinct ordered mappings sharing endpoints, with identical mappings represented once, but historical captures may have omitted mappings. Application queries, views, other stores, jobs and CDC/ETL may hide actual dependencies. No data/column lineage, cascade prediction, row impact or migration validation is implied.

## Bounded minimal response

The review is derived on the server from both already authorized captured models **during the existing Compare request**; there is no new endpoint, follow-up fetch, source connection, provider call, persisted impact report or new full-model response. The response remains private/no-store; only the additional fixed change kinds, exact captured entity/field names, selected capture identities, bounded graph counts and paths and fixed refusal reasons are projected. Existing diff rows retain their existing contract. No raw comments, metadata, credentials, defaults, sample rows, query text or unknown endpoint labels are added to the review.

At most 20,000 diff/change candidate rows are considered; up to 16 exact changed-entity groups are shown, with destructive diff entries first and a cumulative graph-work cap that can reduce the number of groups. Each side inherits the Explorer graph limits (including eight hops and 240 reached entities); the smaller review projection displays up to eight direct mappings (up to eight ordered pairs per mapping) and ten indirect shortest paths, with supplied counts and projection truncation flags. Each group has a 12,000-byte response budget and the complete review a 200,000-byte budget. Entire omitted groups/entries are indicated, with no identifier shortening or fabricated paths. Use Explorer Impact on the selected capture for its larger individual graph view.

Changing the source/target/project or opening history invalidates the active review and outstanding Compare responses. A refresh of the selected scan summaries must still match the ready review’s known project, datastore, engine, terminal status and version ordinal; otherwise that review is discarded. Generate and edit/save remain their existing independent review-only script workflows; they do not run this review as a gate or validate scripts against a database. Click Compare again for evidence tied to the current versions. Do not treat the review as authorization to execute scripts.

## Verification

Run `bun run check` and `bun run build`. Against a disposable loopback-only synthetic test instance with its own application metadata database:

```sh
MIGRATION_IMPACT_APP=http://127.0.0.1:3200 CHROMIUM_EXECUTABLE=/path/to/chromium \
  node e2e/migration-impact.e2e.mjs
```

The browser test creates only fictional imported captures in the isolated metadata database, compares real direct and indirect declared paths, checks scope and stale response refusal, confirms existing review-only generation UI is independent, and verifies no additional impact API calls or external browser requests and desktop/mobile dark/light layouts. Never point the test at a customer deployment.
