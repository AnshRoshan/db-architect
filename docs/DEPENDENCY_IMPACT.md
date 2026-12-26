# Captured dependency & change impact

Use **Explorer → select an entity → Impact**. The tool answers which **captured declarations** directly reference the selected entity, which entities it references, and which other captured entities can be reached through those declared edges. This is evidence to review before a change, not a guarantee of migration safety or a data-lineage product.

## Selected capture

The lens uses only the schema model already returned by the authorized scan-detail route. The exact current project, scan, captured version (including their links), engine and associated datastore must agree, and the capture must be completed or partial. A legacy explicitly unattached capture is shown as such; a missing or mismatched attached store is refused. Changing project or version clears the selection/view rather than reusing the previous capture. Within the same capture, the Impact tab remains available while selecting a different entity. No new endpoint, source query, credential resolution, stored result, analytics, provider or generated migration is used.

## Graph and evidence

- A **declared** edge is an existing canonical `relationships` entry with explicit provenance, unique exact captured endpoint name and ID, and equally sized nonempty ordered field arrays that resolve uniquely to captured top-level fields on each endpoint. Direction is referring object → referenced object, not data movement; the reverse view shows dependents. A declaration may come from an imported model or a live metadata capture and is **not** proof of enforced or validated integrity. Field pairs (including composite keys) are direct mappings only; do not infer transitive column lineage.
- In each direction the tool displays the validated direct mappings (including self-references), then one deterministic shortest path per distinct reached entity. A path includes the intermediate entities and their exact ordered direct mappings. The root is excluded from reached-entity counts. Alternate paths are not enumerated; paths are not assertions that rows, jobs or queries would change. Incoming traversal follows declared edges in reverse without reversing the edge's actual field direction.
- Actual strongly connected groups of the validated directed graph, including explicit self-loops, are shown when they intersect either inspected neighborhood. A converging acyclic path is not a cycle. No claim is made about runtime recursion, cascading deletions, constraint validation, locking, query plans, or whether a change will actually affect another object.
- Inferred-schema, inferred-sample and user-confirmed mappings with exact endpoints and ordered fields are displayed separately **only when directly touching the selected entity**. They are never traversed as declared edges or used to detect declared cycles. Unknown provenance, invalid mappings, unresolved or ambiguous endpoints, duplicate relation IDs and duplicate mappings are refused/omitted with fixed reasons. Unknown identifiers and raw field contents are not echoed in refusal explanations.
- Only canonical relationship entries are considered. New relational derivation retains distinct ordered FK mappings sharing endpoints; identical mappings share one graph edge while constraint records are retained. Historical snapshots may have omitted distinct mappings, so inspect the captured Constraints tab and re-capture if needed. This lens does not reconstruct omitted relationships, interpret views or expressions, observe applications or CDC/ETL, infer cross-store dependencies, or prove a complete constraint inventory. An empty result is not proof there are no dependencies. Partial captures, excluded namespaces, warnings, omissions and display limits are visible.

## Bounded analysis

The browser refuses input models exceeding 3,000 captured entity entries, 12,000 relationship entries, 200,000 top-level field entries, or 2,000,000 normalized mapping characters; direct field mappings support up to 64 ordered pairs with bounded identifiers. Refusals do not sample or silently shorten the input graph. Per direction, traversal visits at most 240 distinct other entities and 8 hops, with explicit node/depth limits. The direct declaration/non-authoritative panels show at most 80 mappings with counts; cycle groups show at most 12 groups and 24 members each with totals; the nearby refused mapping panel shows at most 32 with its count. The graph uses iterative traversals, not recursive enumeration of all paths. No raw rows, samples, comments, expressions or credentials are retained in the report; only bounded captured names/IDs, exact field mappings, fixed provenance/issue labels and counts remain temporarily in memory.

Later work can integrate dependency evidence into exact same-source migration diffs, improve canonical multi-constraint capture, and add separately reviewed view/ETL lineage with explicit source provenance. Do not misrepresent inferred relationships as measured lineage or execute migrations automatically.

## Verification

Run `bun run check` and `bun run build`. Against a disposable loopback-only demo workspace with its own synthetic application metadata database:

```sh
IMPACT_APP=http://127.0.0.1:3200 CHROMIUM_EXECUTABLE=/path/to/chromium \
  node e2e/dependency-impact.e2e.mjs
```

The test uses only the fictional demo, verifies real direct/transitive paths and cycle/self-reference behavior, source resets, both themes/mobile, and no extra data, provider or dependency-analysis API calls. Do not point the test at a customer deployment.
