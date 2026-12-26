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
const timeout=30000,scope=page.getByLabel("Workload source scope"),report=page.getByLabel("Workload plan summary"),operators=page.getByLabel("Plan operators"),comparison=page.getByLabel("Plan comparison summary");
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
const candidate=JSON.stringify([{Plan:{"Node Type":"Hash Join","Plan Rows":200,"Total Cost":130,Plans:[
  {"Node Type":"Index Scan",Schema:"sales","Relation Name":"orders","Plan Rows":200,"Actual Rows":0,"Actual Loops":0,"Filter":"PRIVATE_SECOND_FILTER"},
  {"Node Type":"Seq Scan",Schema:"sales","Relation Name":"order_items","Plan Rows":100},
  {"Node Type":"Index Scan",Schema:"sales","Relation Name":"order_items","Index Name":"order_items_order_idx","Plan Rows":1},
  {"Node Type":"PRIVATE_SECOND_OPERATOR",Schema:"PRIVATE_SECOND_SCHEMA","Relation Name":"PRIVATE_SECOND_RELATION"},
]},"Planning Time":0.8,"Query Text":"PRIVATE_SECOND_QUERY"}]);
const file=(content)=>({name:"PRIVATE_FILENAME_MARKER.json",mimeType:"application/json",buffer:Buffer.from(content)});
const importPlan=(content)=>page.getByLabel("Import PostgreSQL EXPLAIN JSON").setInputFiles(file(content));
const importSecond=(content)=>page.getByLabel("Import second PostgreSQL EXPLAIN JSON").setInputFiles(file(content));
async function compareCandidate(){
  await importSecond(candidate);
  await withText(comparison,"Same selected snapshot");
  await withText(comparison,"Partial evidence / correspondence");
  await shown(comparison.getByRole("button",{name:"Compare scans for sales.orders"}));
  await withText(comparison.getByLabel("Selected scan comparison"),"No runtime delta: at least one node reports zero loops.");
  assert.equal(await comparison.getByLabel("Paired captured scans").getByRole("button").count(),1);
  await withText(comparison.getByLabel("Unpaired Plan A operators"),"Repeated relation; correspondence ambiguous");
  await withText(comparison.getByLabel("Unpaired Plan B operators"),"Repeated relation; correspondence ambiguous");
  assert.doesNotMatch(await page.locator("body").innerText(),/PRIVATE_/);
}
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
  await compareCandidate();
  await capture("workload-compare-dark");
  await page.getByRole("button",{name:"Plan A",exact:true}).click();
  await withText(report,"151.2 ms");
  await page.getByRole("button",{name:"Plan B",exact:true}).click();
  await shown(report.getByRole("button",{name:/n2 Index Scan sales.orders/}));
  await page.getByRole("button",{name:"Comparison",exact:true}).click();
  await shown(comparison);
  for(const [side,count] of [["A",4],["B",5]]){
    const event=page.waitForEvent("download");
    await page.getByRole("button",{name:`Download Plan ${side} sanitized summary`}).click();
    const item=await event;
    assert.equal(item.suggestedFilename(),`db-architect-workload-plan-${side.toLowerCase()}-summary.json`);
    const safe=await fs.readFile(await item.path(),"utf8");
    assert.doesNotMatch(safe,/PRIVATE_|"Query Text"|"Filter"|"Output"/);
    const parsed=JSON.parse(safe);
    assert.deepEqual(parsed.scope,projected.scope);
    assert.equal(parsed.nodes.length,count);
    await item.delete();
  }
  for(const width of [390,320]){
    await page.setViewportSize({width,height:844});await page.waitForTimeout(300);
    await shown(comparison);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`Unexpected comparison overflow at ${width} dark`);
    if(width===390)await capture("workload-compare-mobile-dark",true);
  }
  await page.setViewportSize({width:1440,height:980});
  await importSecond("PRIVATE_BAD_SECOND_JSON");
  await withText(page.getByRole("alert"),"Plan B: Invalid JSON");
  await shown(report);assert.equal(await comparison.count(),0);
  await importSecond("x".repeat(256*1024+1));
  await withText(page.getByRole("alert"),"Plan B: Plan file exceeds 256 KiB");
  await shown(report);assert.equal(await comparison.count(),0);
  await compareCandidate();
  await page.getByRole("button",{name:"Clear comparison"}).click();
  await shown(report);assert.equal(await comparison.count(),0);
  await compareCandidate();
  assert.equal(calls.length,before,"Two-plan import, comparison, per-plan inspection/download and refusal must not call APIs");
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
  await importPlan(fixture);await withText(report,"Imported · unverified");
  await compareCandidate();
  const version=page.getByLabel("Select schema version");
  const mongo=await version.locator("optgroup[label='commerce-content'] option").first().getAttribute("value");
  assert.ok(mongo);await version.selectOption(mongo);
  await withText(scope,"No eligible attached PostgreSQL version selected");
  assert.equal(await report.count(),0);assert.equal(await comparison.count(),0);
  assert.equal(await page.getByRole("button",{name:"Import EXPLAIN JSON"}).isDisabled(),true);
  await page.getByRole("button",{name:"Try synthetic plan"}).click();
  await withText(report,"Synthetic · fictional");
  const sql=await version.locator("optgroup[label='commerce-core'] option").first().getAttribute("value");
  assert.ok(sql);await version.selectOption(sql);await withText(scope,"commerce-core");
  assert.equal(await report.count(),0);
  await importPlan(fixture);await withText(report,"Imported · unverified");
  await compareCandidate();
  await page.evaluate(()=>localStorage.setItem("theme","light"));
  await page.reload();await withText(scope,"commerce-core");
  assert.equal(await report.count(),0,"Reload must not restore an imported plan");
  assert.equal(await comparison.count(),0,"Reload must not restore a comparison");
  assert.equal(await page.evaluate(()=>document.documentElement.classList.contains("light")),true);
  await importPlan(fixture);await withText(report,"Imported · unverified");
  await capture("workload-import-light");
  await compareCandidate();await capture("workload-compare-light");
  for(const width of [390,320]){
    await page.setViewportSize({width,height:844});await page.waitForTimeout(400);
    await shown(comparison);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`Unexpected comparison overflow at ${width} light`);
    if(width===390)await capture("workload-compare-mobile-light",true);
    await page.getByRole("button",{name:"Plan A",exact:true}).click();await shown(report);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`Unexpected inspector overflow at ${width}`);
    if(width===390)await capture("workload-mobile-light",true);
    await page.getByRole("button",{name:"Comparison",exact:true}).click();
  }
  assert.ok(!calls.some(c=>/\/api\/v1\/(ai|transform|connections|ask-data)(\/|$)/.test(c)));
  assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  console.log("PASS real Workload Plans browser: offline synthetic/imported plan, exact scope, unknown-field redaction, runtime/estimate diagnostics, local sanitized download, same-snapshot two-plan comparison, explicit partial/unpaired/zero-loop evidence, per-plan downloads, malformed/size refusal, source/reload reset, no feature API/provider calls, dark/light 1440/390/320.");
}finally{await browser.close();}
