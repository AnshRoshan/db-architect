// Actual Workload Plans in a fresh browser context against an explicitly
// disposable loopback metadata app. No source database or provider traffic.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

export async function runWorkloadWindowsBrowserScenarios(browser,baseUrl){
  const base=new URL(baseUrl);assert.ok(base.protocol==="http:"&&base.hostname==="127.0.0.1"&&base.port&&!base.username&&!base.password);
  const context=await browser.newContext({viewport:{width:1440,height:980},reducedMotion:"reduce",acceptDownloads:true,serviceWorkers:"block"});
  const external=[],unexpected=[],localRequests=[],errors=[];let setup=true,localOnly=false;
  const timeout=30000,hidden="PRIVATE_WORKLOAD_INPUT";
  await context.route("**/*",route=>{
    const r=route.request(),u=new URL(r.url());
    if(u.protocol==="blob:"||u.protocol==="data:")return route.continue();
    if(u.origin!==base.origin){external.push(u.origin);return route.abort();}
    if(u.pathname.startsWith("/api/")){
      if(localOnly){localRequests.push(`${r.method()} ${u.pathname}`);return route.abort();}
      const read=r.method()==="GET"&&/^\/api\/v1\/(auth|projects|dashboard|scans\/[^/]+)$/.test(u.pathname);
      const fixtureWrite=setup&&r.method()==="POST"&&/^\/api\/v1\/(auth|projects|import)$/.test(u.pathname);
      if(!read&&!fixtureWrite){unexpected.push(`${r.method()} ${u.pathname}`);return route.abort();}
    }else if(r.method()!=="GET"&&r.method()!=="HEAD"){unexpected.push(r.method());return route.abort();}
    return route.continue();
  });
  const page=await context.newPage();page.on("pageerror",e=>errors.push(e.message));
  const panel=page.getByRole("region",{name:"Database activity windows"}),source=page.getByRole("region",{name:"Workload source scope"});
  const project=page.getByLabel("Select project"),version=page.getByLabel("Select schema version");
  const table=panel.getByRole("table",{name:"Window counter deltas and neutral differences"});
  const status=panel.getByRole("status"),download=panel.getByRole("button",{name:"Download window summary"});
  const clearA=panel.getByRole("button",{name:"Clear window A"}),clearB=panel.getByRole("button",{name:"Clear window B"});
  const show=locator=>locator.waitFor({state:"visible",timeout}),absent=locator=>locator.waitFor({state:"hidden",timeout});
  const fixture=async id=>JSON.parse(await fs.readFile(new URL(`../examples/workload-windows/window-${id}.json`,import.meta.url),"utf8"));
  const a=await fixture("a"),b=await fixture("b");
  const conflict={...b,start:{...b.start,counters:{...b.start.counters,xact_commit:"9007199254740996"}},end:{...b.end,counters:{...b.end.counters,xact_commit:"9007199254740999"}}};
  async function api(url,body){
    const r=await page.evaluate(async({url,body})=>{const r=await fetch(url,body===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});return {status:r.status,data:await r.json()};},{url,body});
    assert.ok(r.status>=200&&r.status<300,`Synthetic fixture API failed: ${url.split("?")[0]} ${r.status}`);return r.data;
  }
  async function selectCapture(scan){
    localOnly=false;await version.selectOption(scan.scanId);await show(source.filter({hasText:scan.scanId.slice(0,8)}));await show(panel);await page.waitForLoadState("networkidle",{timeout});localOnly=true;
  }
  async function upload(side,content,name="PRIVATE_FILENAME.json"){
    await panel.getByLabel(`Import aggregate window ${side}`).setInputFiles({name,mimeType:"application/json",buffer:Buffer.from(typeof content==="string"?content:JSON.stringify(content))});
  }
  const cells=key=>panel.getByRole("row",{name:new RegExp(`^${key} `)}).getByRole("cell").allTextContents();
  async function expectComparison(n){await show(status.filter({hasText:`${n} of 9 counters comparable`}));}
  async function summary(){
    const [artifact]=await Promise.all([page.waitForEvent("download",{timeout}),download.click()]);assert.equal(artifact.suggestedFilename(),"workload-window-summary.json");
    const text=await fs.readFile(await artifact.path(),"utf8");await artifact.delete();
    assert.doesNotMatch(text,/PRIVATE_|database_oid|stats_reset|4242|2026-01-01|900719925474099|900719925474100|projectId|storeId|scanId|versionId/);
    const result=JSON.parse(text);assert.equal(result.provenance,"operator-supplied, unverified");return result;
  }
  await page.goto(new URL("/app#workload-plans",base).href);
  try{
    await page.getByRole("button",{name:"Explore the demo workspace"}).click({timeout});await show(source);
    const projects=await api("/api/v1/projects"),demo=projects.projects.find(p=>p.name==="Commerce platform");assert.ok(demo);
    const demoDash=await api(`/api/v1/dashboard?projectId=${demo.id}`),nonPg=demoDash.recentScans.find(s=>s.engine==="mongodb");assert.ok(nonPg);
    const p=(await api("/api/v1/projects",{name:"Workload windows synthetic",engine:"postgres"})).project;
    const before=await api("/api/v1/import",{projectId:p.id,filename:"workload_before.sql",engine:"postgres",database:"workload_fixture",storeName:"Workload fixture",label:"Workload before",content:"CREATE SCHEMA test;\nCREATE TABLE test.orders(id integer PRIMARY KEY);"});
    const after=await api("/api/v1/import",{projectId:p.id,filename:"workload_after.sql",engine:"postgres",database:"workload_fixture",dataStoreId:before.dataStoreId,label:"Workload after",content:"CREATE SCHEMA test;\nCREATE TABLE test.orders(id integer PRIMARY KEY, amount integer);"});
    assert.notEqual(before.scanId,after.scanId);assert.equal(before.dataStoreId,after.dataStoreId);
    for(const scan of [before,after]){const detail=await api(`/api/v1/scans/${scan.scanId}`);assert.equal(detail.version.model.engine,"postgres");assert.equal(detail.captureManifest?.status,"ready");assert.equal(detail.version.model.entities[0].name,"test.orders");}
    setup=false;await page.reload();await show(project);await project.selectOption(p.id);await show(version);await selectCapture(before);
    await upload("A",a);await upload("B",b);await expectComparison(3);
    assert.deepEqual(await cells("xact_commit"),["5","3","-2"]);assert.deepEqual(await cells("deadlocks"),["0","1","1"]);
    assert.deepEqual(await cells("temp_bytes"),["Counter missing at one or both snapshots","Counter missing at one or both snapshots","Unavailable"]);
    const good=await summary();assert.equal(good.comparison.differences.xact_commit,"-2");assert.equal(good.comparison.covered,3);
    await upload("B",conflict);await expectComparison(2);
    assert.deepEqual(await cells("xact_commit"),["5","3","Reported cumulative window boundaries conflict"]);
    const withheld=await summary();assert.equal(withheld.comparison.differences.xact_commit,undefined);assert.deepEqual(withheld.comparison.withheld,{xact_commit:"counter_boundary_conflict"});
    await upload("A",conflict);await upload("B",a);await expectComparison(2);assert.deepEqual(await cells("xact_commit"),["3","5","Reported cumulative window boundaries conflict"]);
    await upload("A",a);await upload("B",b);await expectComparison(3);
    console.log("PASS actual Workload Plans exact bigint deltas/zero/unavailable, contradictory chronological counter withheld in both directions, minimized exports");
    for(const width of [390,320]){
      await page.setViewportSize({width,height:900});await page.waitForTimeout(250);await show(table);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),`Workload windows overflow at ${width}`);
      const scroller=panel.getByRole("region",{name:"Window counter table scroll area"});await scroller.focus();
      assert.ok(await scroller.evaluate(e=>document.activeElement===e));
      if(await scroller.evaluate(e=>e.scrollWidth>e.clientWidth)){await scroller.press("ArrowRight");await page.waitForFunction(()=>document.activeElement?.scrollLeft>0,undefined,{timeout});}
    }
    await page.setViewportSize({width:1440,height:980});await upload("B",`{"x":1,"\\u0078":2,"${hidden}":true}`);await show(panel.getByRole("alert").filter({hasText:"Duplicate JSON fields"}));await absent(status);assert.doesNotMatch(await panel.innerText(),new RegExp(`${hidden}|PRIVATE_FILENAME`));
    await upload("B",b);await expectComparison(3);await clearA.click();await clearB.click();await absent(table);await absent(download);
    // A real file read completes after clear or exact capture switch. The only
    // hold is a document-local test stub; production code has no timing hook.
    await page.evaluate(()=>{
      const original=File.prototype.text;window.__workloadFixtureRead=null;window.__workloadFixtureSettled=false;
      File.prototype.text=function(){if(this.name!=="held-window.json")return original.call(this);window.__workloadFixtureSettled=false;
        return new Promise((resolve,reject)=>{window.__workloadFixtureRead=()=>original.call(this).then(text=>{resolve(text);queueMicrotask(()=>{window.__workloadFixtureSettled=true;});},reject);});};
    });
    const held=()=>page.waitForFunction(()=>typeof window.__workloadFixtureRead==="function",undefined,{timeout});
    async function release(){await page.evaluate(()=>{const r=window.__workloadFixtureRead;window.__workloadFixtureRead=null;r();});await page.waitForFunction(()=>window.__workloadFixtureSettled,undefined,{timeout});await page.waitForTimeout(150);}
    await upload("A",a,"held-window.json");await held();await clearA.click();await release();await absent(table);await absent(download);
    await upload("A",a,"held-window.json");await held();await selectCapture(after);await release();await absent(table);await absent(download);
    await upload("A",a);await upload("B",b);await expectComparison(3);assert.deepEqual(await cells("xact_commit"),["5","3","-2"]);
    console.log("PASS actual 390/320 narrow table keyboard containment, duplicate refusal, clear and stale file-read capture isolation");
    localOnly=false;await project.selectOption(demo.id);await show(version);await version.selectOption(nonPg.id);await show(source.filter({hasText:"No eligible attached PostgreSQL version selected"}));await absent(panel);
    await project.selectOption(p.id);await show(version);await selectCapture(before);await absent(table);await absent(download);
    console.log("PASS non-PostgreSQL exclusion and return to cleared PostgreSQL capture");
    assert.deepEqual(localRequests,[],"Imports and downloads must not contact any API");assert.deepEqual(unexpected,[]);assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
    console.log("PASS workload-window disposable production Chromium; no source DB/provider, external traffic, feature API calls or raw artifact persistence");
  } finally {await context.close();}
}

// Keep explicit standalone use possible against a deliberately disposable
// test app; the hosted gate imports this function and owns the app lifecycle.
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  assert.ok(process.env.WORKLOAD_APP&&process.env.CHROMIUM_EXECUTABLE,"Specify an explicitly disposable loopback test app and matching Chromium");
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_EXECUTABLE,headless:true,args:["--disable-dev-shm-usage","--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1"]});
  try{await runWorkloadWindowsBrowserScenarios(browser,process.env.WORKLOAD_APP);}finally{await browser.close();}
}
