// Actual browser against a disposable loopback DB Architect demo instance only.
// WORKLOAD_APP=http://127.0.0.1:3200 CHROMIUM_EXECUTABLE=/path/to/chrome node e2e/workload-plans.e2e.mjs
import { chromium } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";

const base=new URL(process.env.WORKLOAD_APP??"http://127.0.0.1:3200");
assert.ok(["127.0.0.1","localhost","[::1]"].includes(base.hostname)&&base.protocol==="http:","Use only a loopback synthetic test instance");
const browser=await chromium.launch(process.env.CHROMIUM_EXECUTABLE?{executablePath:process.env.CHROMIUM_EXECUTABLE}:{});
const context=await browser.newContext({viewport:{width:1440,height:980},reducedMotion:"reduce",colorScheme:"dark",acceptDownloads:true});
const external=[],errors=[],calls=[];
await context.route("**/*",route=>{const url=new URL(route.request().url());if(url.origin!==base.origin){external.push(url.origin);return route.abort();}return route.continue();});
const page=await context.newPage();page.on("pageerror",e=>errors.push(e.message));page.on("request",r=>{const u=new URL(r.url());if(u.pathname.startsWith("/api/"))calls.push(`${r.method()} ${u.pathname}`);});
const timeout=30000,scope=page.getByLabel("Workload source scope"),report=page.getByLabel("Workload plan summary"),operators=page.getByLabel("Plan operators");
async function shown(l){await l.waitFor({state:"visible",timeout});}
async function withText(l,text){await shown(l.filter({hasText:text}));}
const screenDir=process.env.WORKLOAD_SCREEN_DIR;
async function capture(name,fullPage=false){
  if(!screenDir)return;
  await fs.mkdir(screenDir,{recursive:true});
  await page.evaluate(()=>window.scrollTo(0,0));
  await page.screenshot({path:path.join(screenDir,name+".png"),animations:"disabled",fullPage});
}
const fixture=JSON.stringify([{Plan:{"Node Type":"Nested Loop","Plan Rows":120,"Total Cost":230,"Actual Rows":24000,"Actual Loops":1,"Actual Total Time":145.4,Plans:[
  {"Node Type":"Seq Scan",Schema:"sales","Relation Name":"orders","Plan Rows":120,"Actual Rows":12000,"Actual Loops":1,"Actual Total Time":24.8,"Rows Removed by Filter":234,Filter:"PRIVATE_FILTER_MARKER"},
  {"Node Type":"Index Scan",Schema:"sales","Relation Name":"order_items","Index Name":"order_items_order_idx","Plan Rows":1,"Actual Rows":2,"Actual Loops":12000,"Actual Total Time":0.01},
  {"Node Type":"PRIVATE_UNKNOWN_OPERATOR",Schema:"PRIVATE_UNKNOWN_SCHEMA","Relation Name":"PRIVATE_UNKNOWN_RELATION",Output:["PRIVATE_OUTPUT_MARKER"]},
]},"Execution Time":151.2,"Planning Time":0.5,"Query Text":"PRIVATE_QUERY_MARKER"}]);
const estimate=JSON.stringify([{Plan:{"Node Type":"Seq Scan",Schema:"sales","Relation Name":"orders","Plan Rows":15000,"Total Cost":120}}]);
const file=(content)=>({name:"PRIVATE_FILENAME_MARKER.json",mimeType:"application/json",buffer:Buffer.from(content)});
const importPlan=(content)=>page.getByLabel("Import PostgreSQL EXPLAIN JSON").setInputFiles(file(content));
try{
  await page.goto(new URL("/app#workload-plans",base).href);
  await page.getByRole("button",{name:"Explore the demo workspace"}).click({timeout});
  await withText(scope,"commerce-core");
  await shown(page.getByRole("heading",{name:"Workload Plans",exact:true}));
  await shown(page.getByRole("button",{name:/Workload Plans/}));
  await capture("workload-empty-dark");
  const before=calls.length;
  await page.getByRole("button",{name:"Try synthetic plan"}).click();
  await withText(report,"Synthetic · fictional");
  await withText(report,"Independent workshop example");
  await capture("workload-synthetic-dark");
  assert.equal(calls.length,before);
  await importPlan(fixture);
  await withText(report,"Imported · unverified");
  await withText(report,"Mixed / partial fields");
  assert.match(await report.innerText(),/2 \/ 3/);
  assert.match(await report.innerText(),/151\.2 ms/);
  assert.doesNotMatch(await page.locator("body").innerText(),/PRIVATE_/);
  await shown(operators.getByRole("button",{name:/n2 Seq Scan sales.orders/}));
  await shown(operators.getByRole("button",{name:/n4 Other operator Unmatched relation/}));
  await operators.getByRole("button",{name:/n3 Index Scan sales.order_items/}).click();
  await withText(report,"Captured index name match: order_items_order_idx");
  assert.match(await report.innerText(),/24,000/);
  assert.match(await report.innerText(),/12,000/);
  await page.getByLabel("Filter operators").selectOption("unbound");
  assert.equal(await operators.getByRole("button").count(),1);
  await page.getByLabel("Filter operators").selectOption("all");
  await page.getByLabel("Find operator").fill("sales.orders");
  assert.equal(await operators.getByRole("button").count(),1);
  await page.getByLabel("Find operator").fill("");
  await operators.getByRole("button",{name:/n2 Seq Scan sales.orders/}).click();
  await capture("workload-import-dark");
  const downloadEvent=page.waitForEvent("download");
  await page.getByRole("button",{name:"Download sanitized summary"}).click();
  const download=await downloadEvent;
  assert.equal(download.suggestedFilename(),"db-architect-workload-summary.json");
  const content=await fs.readFile(await download.path(),"utf8");
  assert.doesNotMatch(content,/PRIVATE_|"Query Text"|"Filter"|"Output"/);
  const projected=JSON.parse(content);
  assert.equal(projected.format,"db-architect-workload-summary/v1");
  assert.equal(projected.origin,"imported");assert.equal(projected.summary.matchedNodes,2);
  assert.equal(projected.nodes[2].actual.approxOutputRows,24000);
  assert.ok(projected.scope.projectId&&projected.scope.storeId&&projected.scope.scanId&&projected.scope.versionId);
  await download.delete();
  assert.equal(calls.length,before,"Sample, import, diagnostics, filters and export must make no API calls");
  await importPlan("x".repeat(256*1024+1));
  await withText(page.getByRole("alert"),"exceeds 256 KiB");
  assert.equal(await report.count(),0);
  await importPlan("PRIVATE_BAD_JSON");
  await withText(page.getByRole("alert"),"Invalid JSON");
  assert.doesNotMatch(await page.locator("body").innerText(),/PRIVATE_BAD_JSON/);
  await importPlan(estimate);
  await withText(report,"Estimates only");
  await withText(report,"Large estimated sequential-scan output");
  assert.doesNotMatch(await report.innerText(),/Large reported sequential-scan output/);
  assert.equal(calls.length,before,"Rejected input and estimated plan must not call the network");
  const version=page.getByLabel("Select schema version");
  const mongo=await version.locator("optgroup[label='commerce-content'] option").first().getAttribute("value");
  assert.ok(mongo);await version.selectOption(mongo);
  await withText(scope,"No eligible attached PostgreSQL version selected");
  assert.equal(await report.count(),0);
  assert.equal(await page.getByRole("button",{name:"Import EXPLAIN JSON"}).isDisabled(),true);
  await page.getByRole("button",{name:"Try synthetic plan"}).click();
  await withText(report,"Synthetic · fictional");
  const sql=await version.locator("optgroup[label='commerce-core'] option").first().getAttribute("value");
  assert.ok(sql);await version.selectOption(sql);await withText(scope,"commerce-core");
  assert.equal(await report.count(),0);
  await importPlan(fixture);await withText(report,"Imported · unverified");
  await page.evaluate(()=>localStorage.setItem("theme","light"));
  await page.reload();await withText(scope,"commerce-core");
  assert.equal(await report.count(),0,"Reload must not restore an imported plan");
  assert.equal(await page.evaluate(()=>document.documentElement.classList.contains("light")),true);
  await importPlan(fixture);await withText(report,"Imported · unverified");
  await capture("workload-import-light");
  for(const width of [390,320]){
    await page.setViewportSize({width,height:844});await page.waitForTimeout(400);
    await shown(report);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`Unexpected horizontal overflow at ${width}`);
    if(width===390)await capture("workload-mobile-light",true);
  }
  assert.ok(!calls.some(c=>/\/api\/v1\/(ai|transform|connections|ask-data)(\/|$)/.test(c)));
  assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  console.log("PASS real Workload Plans browser: offline synthetic/imported plan, exact scope, unknown-field redaction, runtime/estimate diagnostics, local sanitized download, malformed/size refusal, source/reload reset, no feature API/provider calls, dark/light 1440/390/320.");
}finally{await browser.close();}
