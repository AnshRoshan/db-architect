// Run only against a disposable loopback synthetic app. Reads local fictional
// dbt fixture files and exercises the actual upload/download entry point.
// QUALITY_APP=http://127.0.0.1:3200 CHROMIUM_EXECUTABLE=/path/to/chrome node e2e/dbt-quality-evidence.e2e.mjs
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {chromium} from "playwright";

const base=new URL(process.env.QUALITY_APP??"http://127.0.0.1:3200");
assert.equal(base.protocol,"http:");assert.equal(base.hostname,"127.0.0.1","Use only a disposable loopback app");
const manifest=JSON.parse(await fs.readFile(new URL("../examples/dbt-quality/manifest.json",import.meta.url),"utf8"));
const results=JSON.parse(await fs.readFile(new URL("../examples/dbt-quality/run_results.json",import.meta.url),"utf8"));
// Secret-bearing synthetic ignored fields are never shipped/displayed.
manifest.metadata.env={secret:"SECRET_DBT_ENV"};
manifest.nodes["model.shop.orders"].compiled_code="SECRET_DBT_SQL";
manifest.nodes["test.shop.orders_not_null.1"].test_metadata={kwargs:{secret:"SECRET_DBT_KWARGS"}};
results.results[0].message="SECRET_DBT_LOG";
results.results[0].adapter_response={secret:"SECRET_DBT_ADAPTER"};
results.results[0].failures=123456789;
function files(m=manifest,r=results,prefix="SECRET_FILENAME"){
  return [{name:prefix+"-manifest.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(m))},
    {name:prefix+"-results.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(r))}];
}
const browser=await chromium.launch(process.env.CHROMIUM_EXECUTABLE?{executablePath:process.env.CHROMIUM_EXECUTABLE}:{});
const context=await browser.newContext({viewport:{width:1440,height:980},reducedMotion:"reduce",colorScheme:"dark",acceptDownloads:true});
const calls=[],external=[],errors=[];
await context.route("**/*",route=>{
  const u=new URL(route.request().url());if(u.origin!==base.origin){external.push(u.origin);return route.abort();}return route.continue();
});
const page=await context.newPage();
page.on("pageerror",e=>errors.push(e.message));
page.on("request",r=>{const u=new URL(r.url());if(u.pathname.startsWith("/api/"))calls.push(`${r.method()} ${u.pathname}`);});
const summary=page.getByRole("region",{name:"Quality evidence summary"});
const input=page.getByLabel("Choose dbt manifest and run results JSON files"),versions=page.getByLabel("Select schema version");
const timeout=30000;
const show=l=>l.waitFor({state:"visible",timeout});
const has=(l,text)=>show(l.filter({hasText:text}));
async function api(url){return page.evaluate(async url=>{const r=await fetch(url,{cache:"no-store"});if(!r.ok)throw new Error("Fixture read failed");return r.json();},url);}
async function upload(pair=files()){
  await input.setInputFiles(pair);
  await show(summary);await has(summary,"Imported · unverified");
}
async function downloaded(){
  const before=calls.length;
  const [file]=await Promise.all([page.waitForEvent("download",{timeout}),summary.getByRole("button",{name:"Download summary"}).click()]);
  const text=await fs.readFile(await file.path(),"utf8"),doc=JSON.parse(text);
  assert.doesNotMatch(text,/SECRET_|test\.shop|model\.shop|60000000-0000-4000-8000-000000000006|123456789|compiled_code|adapter_response/);
  assert.equal(file.suggestedFilename().startsWith("db-architect-dbt-quality-"),true);
  assert.equal(calls.length,before,"Summary download must make no new API call");
  await file.delete();return doc;
}
async function shot(name){
  const dir=process.env.QUALITY_SCREEN_DIR;if(!dir)return;
  await fs.mkdir(dir,{recursive:true});await page.evaluate(()=>window.scrollTo(0,0));
  await page.screenshot({path:path.join(dir,name+".png"),animations:"disabled",fullPage:true});
}
async function responsive(width){
  await page.setViewportSize({width,height:900});await page.waitForTimeout(350);await show(summary);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`Quality Evidence overflow at ${width}`);
}
try{
  await page.goto(new URL("/app#quality-evidence",base).href);
  await page.getByRole("button",{name:"Explore the demo workspace"}).click({timeout});
  await show(page.getByText("No quality artifact pair loaded"));
  const projectId=await page.getByLabel("Select project").inputValue();
  const catalog=await api(`/api/v1/dashboard?projectId=${projectId}`);
  const pg=catalog.recentScans.find(s=>s.id===catalog.latestScanId);
  assert.equal(pg.engine,"postgres");
  const detail=await api(`/api/v1/scans/${pg.id}`);
  assert.equal(detail.captureManifest.status,"ready");
  await has(page.getByLabel("Quality evidence scope"),"commerce-core");
  const before=calls.length;
  await upload();assert.equal(calls.length,before,"Reading/analysis must be local");
  const report=await downloaded();
  assert.equal(report.format,"db-architect-dbt-quality/v1");assert.equal(report.evidence,"imported_unverified_reported_status");
  assert.equal(report.scope.projectId,projectId);assert.equal(report.scope.storeId,pg.dataStoreId);
  assert.equal(report.scope.scanId,pg.id);assert.equal(report.scope.versionId,pg.versionId);
  assert.equal(report.scope.captureReceiptSha256,detail.captureManifest.sha256);
  assert.equal(report.chronology,"predates_capture");
  assert.deepEqual(report.summary.statuses,{pass:1,fail:1,warn:1,error:1,skipped:1});
  assert.equal(report.summary.manifestTestsWithoutResult,1);assert.equal(report.summary.matched,5);
  assert.equal(report.summary.unassignedEntries,2);assert.equal(report.summary.ignoredNonDataTestEntries,2);
  assert.deepEqual(report.entities.map(e=>e.name),["auth.users","sales.orders"]);
  assert.doesNotMatch(await summary.innerText(),/SECRET_|test\.shop|model\.shop/);
  await page.getByLabel("Filter captured quality observations").selectOption("pass");
  assert.equal(await summary.getByText("sales.orders",{exact:true}).count(),1);
  assert.equal(await summary.getByText("auth.users",{exact:true}).count(),0);
  await page.getByLabel("Filter captured quality observations").selectOption("all");await shot("quality-dark");
  for(const width of [1280,390,320]){await responsive(width);if(width===390)await shot("quality-mobile-dark");}
  assert.equal(calls.length,before,"Filtering, resizing and export are local");

  // A mismatched invocation refuses the whole association and clears old report.
  const mismatch=structuredClone(results);mismatch.metadata.invocation_id="90000000-0000-4000-8000-000000000009";
  await input.setInputFiles(files(manifest,mismatch));
  await has(page.getByRole("alert"),"different invocations");
  assert.equal(await summary.count(),0);
  await upload();

  // Delay the two actual File reads, then switch the real capture selector.
  // Releasing the old read cannot install results in the unsupported scope or
  // after returning to the original scope.
  await page.evaluate(()=>{
    const original=File.prototype.arrayBuffer,waiting=[];
    File.prototype.arrayBuffer=function(){
      if(this.name.startsWith("hold-"))return new Promise((resolve,reject)=>waiting.push(()=>original.call(this).then(resolve,reject)));
      return original.call(this);
    };
    window.__releaseQualityFiles=()=>{File.prototype.arrayBuffer=original;for(const release of waiting)release();};
  });
  await input.setInputFiles(files(manifest,results,"hold"));
  await show(page.getByText("Reading locally…",{exact:true}));
  const mongo=catalog.recentScans.find(s=>s.engine==="mongodb");assert.ok(mongo);
  await versions.selectOption(mongo.id);await show(page.getByText("Select an exact PostgreSQL capture",{exact:true}));
  await page.evaluate(()=>window.__releaseQualityFiles());
  await page.waitForTimeout(200);assert.equal(await summary.count(),0);
  await versions.selectOption(pg.id);await show(page.getByText("No quality artifact pair loaded"));
  assert.equal(await summary.count(),0,"Old pending result must not reappear");

  // Switching theme/reloading never restores prior report or raw files.
  await page.setViewportSize({width:1440,height:980});
  await page.evaluate(()=>localStorage.setItem("theme","light"));await page.reload();
  await show(page.getByText("No quality artifact pair loaded"));
  assert.equal(await page.evaluate(()=>document.documentElement.classList.contains("light")),true);
  await upload();await shot("quality-light");
  for(const width of [390,320]){await responsive(width);if(width===390)await shot("quality-mobile-light");}
  assert.ok(!calls.some(c=>/\/api\/v1\/(ai|connections|transform|ask-data|migrations|import)(\/|$)/.test(c)));
  assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  console.log("PASS actual Quality Evidence paired local artifact import, exact receipt/scope and aggregate outcomes, no raw labels/SQL, local safe download/filter, pair mismatch and pending scope reset, dark/light desktop/mobile; no source/provider requests.");
}finally{await browser.close();}
