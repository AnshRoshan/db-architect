# Feature verification map

Define the observable result and an important rejection case before implementing. Use the closest public surface below; these are starting points, not exhaustive evidence. Before merging, a reviewer independent of the implementation repeats the acceptance case on the tested commit using synthetic data. Record the command, result, and checks not run. For recurring failures, show a failing-before/passing-after regression.

## Required CI journey: isolated synthetic architecture demo

The **Production build** CI job now starts the built app on `127.0.0.1` with a fresh disposable application metadata PostgreSQL 17.12 service. This is the same version/image pinned in [the local demo](LOCAL_DEMO.md). The process gets only invented fixture credentials/sealing key; no external AI keys, source allowlist, or live Ask Data configuration. It exercises the actual Next HTTP routes, not a mock server. The existing architecture journey's opt-in mode explicitly omits live source discovery/scans instead of trying a connector and interpreting an unreachable database as success.

To reproduce with a **fresh disposable local metadata database only**, configure the application `DATABASE_URL` and a synthetic `DB_ARCHITECT_SECRET` as in [.env.example](../.env.example). Never point this test at a shared or production workspace: it creates demo metadata, changes demo architecture declarations temporarily, creates scratch projects/imports and deletes the scratch project. No source DDL is executed. Build and start the app with no provider credentials or live connector configuration:

```sh
bun install --frozen-lockfile
bun run build
bun run start --hostname 127.0.0.1 --port 3200
# In another terminal, against that local disposable app:
BASE_URL=http://127.0.0.1:3200 DB_ARCHITECT_E2E_DEMO_ONLY=1 node e2e/architecture.e2e.mjs
```

Pass condition: the home page and workspace respond; an anonymous workspace request is denied; demo sign-in yields its named seeded project; architecture exposes PostgreSQL (8 schemas), MongoDB and Redis; topology/findings follow declared changes; duplicate and self-flow requests and unsupported Redis migration/transform are rejected; synthetic offline imports, redesign/handoff/report and scratch cleanup succeed. `SKIP live connector discovery/scans: not verified` is an intentional evidence boundary, **not** a successful live-source test. The application metadata schema is bootstrapped automatically in the temporary database. Uploaded SQL and proposed DDL are parsed/generated for review only, not executed against any source. The HTTP test does not exercise browser interaction, production hosting, external provider calls, or real source credentials.

## Other surfaces

Run the relevant synthetic tests after `bun install --frozen-lockfile` at repository root. Select the actual acceptance surface, not just a file count.

| Surface | Evidence / next check |
| --- | --- |
| Schema parsing, findings, transforms and cross-store links | `bun run test tests/engine.test.ts tests/architecture.test.ts`; for HTTP persistence and reports use the isolated demo journey above. |
| Session transport, workspace scope and request admission | `bun run test tests/auth-session-token.test.ts tests/client-session.test.ts tests/workspace-scope.test.tsx tests/request-admission.test.ts`; authenticated browser signup/login/reload/logout requires the separate [auth journey](../e2e/auth.e2e.mjs) and Playwright with a disposable metadata database. Not verified by the HTTP gate. |
| Mongo metadata privacy and connector transport | `bun run test tests/mongo-privacy.test.ts tests/mongo-privacy-routes.test.ts tests/postgres-transport-routes.test.ts tests/mysql-transport.test.ts`. Live connector conformance requires a separate approved disposable **source** fixture; see [PostgreSQL](POSTGRES_TRANSPORT.md), [MySQL](MYSQL_CONFORMANCE.md) and [Redis](REDIS_CONFORMANCE.md). Not verified by the demo gate. |
| Local Docker demo build input closure | `python3 -B -m unittest discover -s deploy/local-demo -p test_demo_wrapper.py -v` checks wrapper contracts, the offline proof/source boundary and PR path trigger. The [real hosted container smoke](LOCAL_DEMO.md#build--verification-boundary) builds the narrow Docker context with compilation network disabled and proves local-only boot/recreation. A host-only build is not Docker evidence. |
| Offline PostgreSQL-to-SQLite proof | `bun --no-install --no-env-file scripts/prove-sqlite-migration.ts` and `bun run test tests/synthetic-transform-proof.test.ts` use the closed versioned fixture, report 15 structural/value/negative checks, and refuse arbitrary arguments. No source connections or production migration execution. |
| Migration impact, workload and external quality evidence | `bun run test tests/migration-impact.test.ts tests/workload-plan.test.ts tests/workload-comparison.test.ts tests/dbt-quality-evidence.test.ts`. Distinguish missing/unknown evidence from observed zero; proposed migrations require independent review. |
| Ask Data | `bun run test tests/ask-data.test.ts tests/ask-data-live-policy.test.ts tests/ask-data-live-route.test.ts`; the [separate live pilot](ASK_DATA_LIVE.md) requires deliberately approved source configuration. Never enable it for the demo gate. |

Report unrun connector/browser/deployment validation explicitly. For performance, use comparable workloads on the same machine and disclose sample count and variability; for a security boundary, test the rejection as well as the happy path. Do not equate a synthetic fixture result with production readiness or execute proposed DDL on a live database.
