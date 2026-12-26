// Run only against a fresh disposable local app + metadata PostgreSQL fixture.
// SCOPE_DISPOSABLE_METADATA=1 SCOPE_APP=http://127.0.0.1:PORT SCOPE_METADATA_URL=... CHROMIUM_EXECUTABLE=/path/to/chrome node e2e/workspace-scope.e2e.mjs
// Metadata rows below simulate failed and duplicate captures; no source DB or provider is contacted.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import pg from "pg";
import fs from "node:fs/promises";
import path from "node:path";

const base = new URL(process.env.SCOPE_APP ?? "http://127.0.0.1:3200");
assert.equal(base.protocol, "http:");
assert.equal(base.hostname, "127.0.0.1", "Use only the disposable loopback app");
assert.equal(process.env.SCOPE_DISPOSABLE_METADATA, "1", "Explicit disposable metadata harness required");
const metadata = new URL(process.env.SCOPE_METADATA_URL ?? "postgresql://invalid@invalid/postgres");
assert.equal(metadata.protocol, "postgresql:");
assert.equal(metadata.hostname, "127.0.0.1");
assert.equal(metadata.username, "test_architect");
assert.equal(metadata.pathname, "/postgres");
const pool = new pg.Pool({ connectionString: metadata.href, max: 1 });
const browser = await chromium.launch(process.env.CHROMIUM_EXECUTABLE ? { executablePath: process.env.CHROMIUM_EXECUTABLE } : {});
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: "reduce", colorScheme: "dark" });
const external=[], errors=[], calls=[];
await context.route("**/*", route => {
  if (new URL(route.request().url()).origin !== base.origin) { external.push(route.request().url()); return route.abort(); }
  return route.continue();
});
const page = await context.newPage();
page.on("pageerror", error=>errors.push(error.message));
page.on("request", request=>{const u=new URL(request.url());if(u.pathname.startsWith("/api/"))calls.push(`${request.method()} ${u.pathname}`);});
const timeout=30000;
const version=page.getByLabel("Select schema version"), project=page.getByLabel("Select project"), scope=page.getByLabel("Workspace capture scope");
const evidence=page.getByRole("region",{name:"Selected capture evidence"});
const metrics=page.getByRole("region",{name:"Project-wide metrics"});
const show=async locator=>locator.waitFor({state:"visible",timeout});
const has=async(locator,text)=>show(locator.filter({hasText:text}));
const metric=async(label,value)=>has(evidence.locator(`[data-metric="${label}"]`),new RegExp(`^${value}$`));
async function call(url,body) {
  const result = await page.evaluate(async ({url,body})=>{const r=await fetch(url,body===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});return {status:r.status,data:await r.json()};},{url,body});
  assert.ok(result.status>=200&&result.status<300,`Synthetic API ${url.split("?")[0]} returned ${result.status}`);
  return result.data;
}
async function snap(name) {
  const dir=process.env.SCOPE_SCREEN_DIR;if(!dir)return;
  await fs.mkdir(dir,{recursive:true});await page.evaluate(()=>window.scrollTo(0,0));await page.screenshot({path:path.join(dir,name+".png"),animations:"disabled"});
}
async function overflow(width) {
  await page.setViewportSize({width,height:900});
  await show(project);await show(version);await show(scope);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`Unexpected horizontal overflow at ${width}`);
  const selectBounds=await Promise.all([project.boundingBox(),version.boundingBox()]);
  for(const box of selectBounds) assert.ok(box && box.x>=0 && box.x+box.width<=width+1 && box.width>80 && box.y<200,`Scope selector not reachable at ${width}`);
}
async function refresh() { await page.getByRole("button",{name:"Refresh project and capture"}).click(); }
async function fixture(projectId, name, tables, storeName) {
  return call("/api/v1/import",{projectId,filename:`${name}.sql`,label:name,engine:"postgres",storeName,content:Array.from({length:tables},(_,i)=>`CREATE TABLE public.${name}_${i} (id INTEGER PRIMARY KEY);`).join("\n")});
}
try {
  await page.goto(new URL("/app#dashboard",base).href);
  await page.getByRole("button",{name:"Explore the demo workspace"}).click({timeout});
  await has(scope,"commerce-core");await has(evidence,"PostgreSQL core");
  assert.equal(await version.inputValue(),"");
  const demoVersion=(await call(`/api/v1/dashboard?projectId=${await project.inputValue()}`)).latestScanId;
  const demo=(await call(`/api/v1/scans/${demoVersion}`)).version.model;
  await metric("Entities",demo.entities.length);
  await overflow(1440);await snap("scope-demo-desktop");

  // Two equal visible project names; the real API's unique project IDs are the selection keys.
  const p1=(await call("/api/v1/projects",{name:"Scope synthetic duplicate",engine:"postgres"})).project;
  const a=(await fixture(p1.id,"scope_first",1,"First captured store"));
  const b=(await fixture(p1.id,"scope_second",2,"Second captured store"));
  const da=await call(`/api/v1/scans/${a.scanId}`),db=await call(`/api/v1/scans/${b.scanId}`);
  assert.notEqual(da.scan.dataStoreId,db.scan.dataStoreId);
  const p2=(await call("/api/v1/projects",{name:"Scope synthetic duplicate",engine:"postgres"})).project;
  const c=await fixture(p2.id,"scope_other_project",3,"Other project store");
  // Test-only metadata mutations in this dedicated disposable cluster. The
  // source schemas were imported from synthetic CREATE TABLE strings above.
  await pool.query("UPDATE data_stores SET name='Same visible datastore' WHERE project_id=$1",[p1.id]);
  await pool.query("UPDATE schema_scans SET status='partial' WHERE id=$1 AND project_id=$2",[b.scanId,p1.id]);
  const inserted=await pool.query("INSERT INTO schema_scans(project_id,data_store_id,engine,source,status,progress,error,created_at) SELECT $1,$2,'postgres','upload','failed',0,'synthetic failed attempt',clock_timestamp() FROM generate_series(1,61) RETURNING id",[p1.id,da.scan.dataStoreId]);
  const failedId=inserted.rows[60].id;
  // All 60 newest attempts failed, yet the valid capture remains selectable.
  const catalog=await call(`/api/v1/dashboard?projectId=${p1.id}`);
  assert.equal(catalog.latestScanId,b.scanId);
  assert.equal(catalog.stats.capturedVersions,2);
  assert.equal(catalog.recentScans.filter(s=>s.status==="failed").length,60);
  assert.ok(catalog.recentScans.some(s=>s.id===a.scanId&&s.versionId===da.version.id));
  assert.ok(catalog.recentScans.some(s=>s.id===b.scanId&&s.versionId===db.version.id));
  assert.ok(catalog.stores.every(s=>s.versions===1));

  await page.reload();await show(project);
  await project.selectOption(p1.id);await has(scope,"scope_second");await has(scope,"Partial capture");await metric("Entities",2);
  assert.equal(await version.inputValue(),"");
  const projectLabels=await project.locator("option").evaluateAll((els,ids)=>els.filter(e=>ids.includes(e.value)).map(e=>e.textContent),[p1.id,p2.id]);
  assert.equal(new Set(projectLabels).size,2);
  const storeLabels=await version.locator("optgroup").evaluateAll(els=>els.filter(e=>e.label.startsWith("Same visible datastore")).map(e=>e.label));
  assert.equal(storeLabels.length,2);assert.equal(new Set(storeLabels).size,2);
  assert.equal(await metrics.locator('[data-metric="Datastores"]').innerText(),"2");
  assert.equal(await metrics.locator('[data-metric="Captured versions"]').innerText(),"2");
  await version.selectOption(a.scanId);await has(scope,"scope_first");await metric("Entities",1);assert.equal(await version.inputValue(),a.scanId);
  // A new capture becomes Latest without silently changing the pinned selection.
  const newer=await fixture(p1.id,"scope_newer",4,"Third captured store");
  await refresh();await has(scope,"scope_first");await metric("Entities",1);
  await version.selectOption("");await has(scope,"scope_newer");await metric("Entities",4);
  // An unavailable attempt never reuses the previous model or its metrics.
  const fresh=await call(`/api/v1/dashboard?projectId=${p1.id}`);
  const failed=fresh.recentScans.find(s=>s.status==="failed")?.id??failedId;
  await version.selectOption(failed);await has(scope,"Capture failed");await has(evidence,"No verified capture data");assert.equal(await evidence.locator('[data-metric="Entities"]').count(),0);
  await version.selectOption(b.scanId);await metric("Entities",2);
  // Introduce a duplicate version only in fixture metadata; exact ID of an
  // ambiguous snapshot is refused, rather than choosing either version.
  await pool.query("INSERT INTO schema_versions(scan_id,project_id,version,label,engine,model) SELECT scan_id,project_id,version+1,'ambiguous synthetic version',engine,model FROM schema_versions WHERE scan_id=$1 AND project_id=$2",[b.scanId,p1.id]);
  await refresh();await has(scope,"Capture unavailable");await has(evidence,"No verified capture data");assert.equal(await version.inputValue(),b.scanId);
  await version.selectOption("");await has(scope,"scope_newer");await metric("Entities",4);

  // Actual responsive controls are accessible, not hidden or duplicated, and
  // can change both project and capture on each mobile viewport.
  for(const width of [390,320,1440]) {
    await overflow(width);assert.equal(await page.getByLabel("Select project").count(),1);assert.equal(await page.getByLabel("Select schema version").count(),1);
    await project.selectOption(p2.id);await has(scope,"scope_other_project");await metric("Entities",3);assert.equal(await version.inputValue(),"");
    assert.equal(await evidence.locator('[data-metric="Entities"]').innerText(),"3");
    await project.selectOption(p1.id);await has(scope,"scope_newer");await metric("Entities",4);
    await version.selectOption(a.scanId);await has(scope,"scope_first");await metric("Entities",1);await snap(`scope-${width}`);
  }
  // A store can legitimately be reused for a newer engine while its immutable
  // PostgreSQL history remains captured. Simulate a later failed MySQL scan
  // and mutable current-store engine on the same exact disposable store ID.
  await pool.query("UPDATE data_stores SET engine='mysql' WHERE id=$1 AND project_id=$2",[da.scan.dataStoreId,p1.id]);
  await pool.query("INSERT INTO schema_scans(project_id,data_store_id,engine,source,status,progress,error) VALUES ($1,$2,'mysql','upload','failed',0,'synthetic newer attempt')",[p1.id,da.scan.dataStoreId]);
  await refresh();await has(scope,"store now MySQL");await metric("Entities",1);
  assert.equal(await version.inputValue(),a.scanId);
  const historical=await call(`/api/v1/dashboard?projectId=${p1.id}`);
  const historyRow=historical.recentScans.find(s=>s.id===a.scanId),store=historical.stores.find(s=>s.id===da.scan.dataStoreId);
  assert.equal(historyRow.engine,"postgres");assert.equal(historyRow.storeEngine,"mysql");assert.equal(store.captureEngine,"postgres");assert.equal(store.engine,"mysql");
  await has(evidence,"captured PostgreSQL (store now MySQL)");
  await page.locator('nav[aria-label="Main"]').getByRole("button",{name:"Explorer",exact:true}).click();
  await has(page.locator("main"),"scope_first_0");
  await page.getByRole("tab",{name:"Impact",exact:true}).click();
  await has(page.locator("main"),"Dependency & change impact unavailable");
  await page.locator('nav[aria-label="Main"]').getByRole("button",{name:/^Ask Data/}).click();
  await has(page.getByLabel("Ask Data scope"),"PostgreSQL");
  await page.getByRole("button",{name:"Summarize this schema"}).click();
  await has(page.locator("main"),"Schema evidence");
  assert.ok(!calls.some(c=>/\/api\/v1\/(ai|transform|connections|ask-data)(\/|$)/.test(c)),"No source DB, live query, transform or provider API may be called");
  assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  console.log("PASS actual workspace: latest outside 60 failed attempts, pinned/latest/new capture, duplicate version refusal, duplicate project/store labels, exact metrics, historical capture/current engine separation, desktop/390/320 selectors, no source/provider requests.");
} finally { await context.close();await browser.close();await pool.end(); }
