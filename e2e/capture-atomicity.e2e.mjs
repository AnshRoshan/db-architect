// Actual production app + the disposable metadata service in CI only.
// The imported SQL is parsed as fictional schema text, never executed.
// Temporary constraints simulate required and optional metadata write faults.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import pg from "pg";

assert.equal(process.env.DB_ARCHITECT_CAPTURE_ATOMICITY_FIXTURE, "1");
assert.equal(process.env.GITHUB_ACTIONS, "true");
assert.equal(process.env.RUNNER_ENVIRONMENT, "github-hosted");
const base = new URL(process.env.BASE_URL);
assert.equal(base.href, "http://127.0.0.1:3200/");
const url = new URL(process.env.DATABASE_URL);
assert.equal(url.protocol, "postgresql:");
assert.equal(url.hostname, "127.0.0.1");
assert.equal(url.username, "dbarchitect_ci");
assert.equal(url.password, "synthetic-ci-only");
assert.equal(url.pathname, "/db_architect_ci_demo");
assert.equal(url.search, "");
assert.equal(url.hash, "");
assert.ok(url.port);

const db = new pg.Client({ connectionString: url.href, statement_timeout: 20000 });
const observer = new pg.Client({ connectionString: url.href, statement_timeout: 20000 });
let token, projectId, inTransaction = false, versionConstraint = false, diagramConstraint = false;
async function api(route, body, expectedStatus = 201) {
  const response = await fetch(new URL("/api/v1/" + route, base), {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) },
    redirect: "error",
    signal: AbortSignal.timeout(45000),
    body: JSON.stringify(body),
  });
  assert.equal(response.status, expectedStatus, route + " unexpected response status");
  return response.json();
}
const importBody = (database, label) => ({
  projectId,
  database,
  filename: "fictional.sql",
  label,
  content: "CREATE TABLE orders (id integer PRIMARY KEY, amount numeric);",
});
async function inventory(client) {
  return (await client.query(
    `select (select count(*)::int from data_stores where project_id=$1) stores,
      (select count(*)::int from schema_scans where project_id=$1) scans,
      (select count(*)::int from schema_versions where project_id=$1) versions,
      (select count(*)::int from analysis_runs where project_id=$1) runs,
      (select count(*)::int from analysis_findings f join schema_scans s on s.id=f.scan_id where s.project_id=$1) findings,
      (select count(*)::int from diagram_layouts d join schema_scans s on s.id=d.scan_id where s.project_id=$1) diagrams`, [projectId])).rows[0];
}
const pending = [];
try {
  await db.connect();
  await observer.connect();
  const signup = await api("auth", {
    action: "signup",
    email: "capture-" + randomUUID() + "@fixture.test",
    password: randomUUID(),
    name: "Synthetic capture owner",
    workspace: "Disposable capture fixture",
  });
  token = signup.token;
  assert.ok(token);
  projectId = (await api("projects", { name: "Synthetic capture fixture" })).project.id;
  assert.match(projectId, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i);
  assert.deepEqual(await inventory(observer), { stores: 0, scans: 0, versions: 0, runs: 0, findings: 0, diagrams: 0 });

  // Hold the project lock until two actual HTTP capture transactions wait.
  // Prior implementations bypassed the lock and could publish partial state.
  await db.query("begin");
  inTransaction = true;
  await db.query("select id from projects where id=$1 for no key update", [projectId]);
  for (const label of ["First synthetic import", "Second synthetic import"]) {
    const promise = api("import", importBody("same_fixture_database", label));
    promise.catch(() => {}); // drained below even when an assertion fails
    pending.push(promise);
  }
  let waiting = false;
  for (let i = 0; i < 100; i++) {
    const { rows } = await observer.query(
      "select count(*)::int n from pg_stat_activity where datname=current_database() and wait_event_type='Lock' and lower(query) like '%for no key update%'");
    if (rows[0].n >= 2) { waiting = true; break; }
    await pause(100);
  }
  assert.ok(waiting, "Both imports must wait on the project lock");
  assert.deepEqual(await inventory(observer), { stores: 0, scans: 0, versions: 0, runs: 0, findings: 0, diagrams: 0 });
  await db.query("commit");
  inTransaction = false;
  const [first, second] = await Promise.all(pending);
  assert.equal(first.dataStoreId, second.dataStoreId);
  assert.notEqual(first.scanId, second.scanId);
  const versions = (await observer.query("select version from schema_versions where project_id=$1 order by version", [projectId])).rows;
  assert.deepEqual(versions, [{ version: 1 }, { version: 2 }]);
  const completed = (await observer.query("select status, progress from schema_scans where project_id=$1", [projectId])).rows;
  assert.deepEqual(completed, [{ status: "completed", progress: 100 }, { status: "completed", progress: 100 }]);
  const before = await inventory(observer);
  assert.equal(before.stores, 1); assert.equal(before.runs, 2);
  assert.equal(before.diagrams, 2, "Baseline fixture must exercise actual layout insertion");
  console.log("PASS: concurrent captures wait, publish terminal scans, allocate distinct versions and reuse a datastore");

  // A required schema-version write must fail after datastore and scan insertion.
  await db.query("alter table schema_versions add constraint capture_fixture_fail_version check (label is distinct from 'synthetic fault') not valid");
  versionConstraint = true;
  await api("import", importBody("new_fault_fixture_database", "synthetic fault"), 500);
  assert.deepEqual(await inventory(observer), before, "Required failure must roll back all earlier metadata");
  await db.query("alter table schema_versions drop constraint capture_fixture_fail_version");
  versionConstraint = false;
  console.log("PASS: required write failure leaves no datastore, scan or downstream metadata");

  // Existing diagram rows are exempt; all new default layouts fail only during
  // this disposable fixture. The app must recover via the savepoint.
  await db.query("alter table diagram_layouts add constraint capture_fixture_fail_diagram check (name <> 'default') not valid");
  diagramConstraint = true;
  const third = await api("import", importBody("same_fixture_database", "Layout fault fixture"));
  assert.equal(third.dataStoreId, first.dataStoreId);
  const after = await inventory(observer);
  assert.equal(after.diagrams, before.diagrams);
  assert.equal(after.stores, before.stores);
  assert.equal(after.scans, before.scans + 1);
  assert.equal(after.versions, before.versions + 1);
  assert.equal(after.runs, before.runs + 1);
  const scan = (await observer.query("select s.status,s.progress,v.version from schema_scans s join schema_versions v on v.scan_id=s.id where s.id=$1", [third.scanId])).rows;
  assert.deepEqual(scan, [{ status: "completed", progress: 100, version: 3 }]);
  console.log("PASS: optional diagram write failure preserves mandatory terminal capture and version sequence");
} finally {
  if (inTransaction) await db.query("rollback");
  await Promise.allSettled(pending);
  if (versionConstraint) await db.query("alter table schema_versions drop constraint capture_fixture_fail_version");
  if (diagramConstraint) await db.query("alter table diagram_layouts drop constraint capture_fixture_fail_diagram");
  await Promise.allSettled([db.end(), observer.end()]);
}
