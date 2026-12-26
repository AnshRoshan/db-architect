// Actual production browser against a fresh disposable loopback synthetic demo.
// GUIDE_DISPOSABLE_METADATA=1 GUIDE_APP=http://127.0.0.1:PORT GUIDE_METADATA_URL=... CHROMIUM_EXECUTABLE=/path/to/chrome node e2e/guided-review.e2e.mjs
import { chromium } from "playwright";
import pg from "pg";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
const base=new URL(process.env.GUIDE_APP??"http://127.0.0.1:3200");
assert.equal(base.protocol,"http:");assert.equal(base.hostname,"127.0.0.1","Disposable loopback app required");
assert.equal(process.env.GUIDE_DISPOSABLE_METADATA,"1","Explicit disposable metadata fixture required for partial capture test");
const metadata=new URL(process.env.GUIDE_METADATA_URL??"postgresql://invalid@invalid/postgres");
assert.equal(metadata.protocol,"postgresql:");assert.equal(metadata.hostname,"127.0.0.1");assert.equal(metadata.username,"test_architect");assert.equal(metadata.pathname,"/postgres");
const pool=new pg.Pool({connectionString:metadata.href,max:1});
const browser=await chromium.launch(process.env.CHROMIUM_EXECUTABLE?{executablePath:process.env.CHROMIUM_EXECUTABLE}:{});
const context=await browser.newContext({viewport:{width:1440,height:980},reducedMotion:"reduce",colorScheme:"dark",acceptDownloads:true});
const external=[],errors=[],calls=[];
await context.route("**/*",route=>{const u=new URL(route.request().url());if(u.origin!==base.origin){external.push(u.origin);return route.abort();}return route.continue();});
const page=await context.newPage();page.on("pageerror",e=>errors.push(e.message));
page.on("request",r=>{const u=new URL(r.url());if(u.pathname.startsWith("/api/"))calls.push(`${r.method()} ${u.pathname}${u.search}`);});
const timeout=30000,guide=page.getByRole("region",{name:"Guided architecture review"}),progress=page.getByRole("region",{name:"Guided review progress"}),scope=page.getByLabel("Workspace capture scope"),versions=page.getByLabel("Select schema version");
const impact=page.getByLabel("Dependency and change impact");
const show=async locator=>locator.waitFor({state:"visible",timeout});
const has=async(locator,text)=>show(locator.filter({hasText:text}));
const nav=async name=>page.locator('nav[aria-label="Main"]').getByRole("button",{name:new RegExp(`^${name}`)}).click({timeout});
async function screenshot(name){const dir=process.env.GUIDE_SCREEN_DIR;if(dir){await fs.mkdir(dir,{recursive:true});await page.screenshot({path:path.join(dir,name+".png"),animations:"disabled"});}}
async function overflow(width){await page.setViewportSize({width,height:844});await show(versions);await page.waitForTimeout(300);const extent=await page.evaluate(()=>({width:document.documentElement.scrollWidth,viewport:innerWidth,overflow:[...document.querySelectorAll("body *")].map(e=>({tag:e.tagName,right:Math.round(e.getBoundingClientRect().right),className:typeof e.className==="string"?e.className.slice(0,150):"",text:(e.textContent??"").slice(0,90)})).filter(e=>e.right>innerWidth+2).slice(0,20)}));assert.ok(extent.width<=width,`Horizontal overflow at ${width}: ${JSON.stringify(extent)}`);}
async function call(url,body){const r=await page.evaluate(async ({url,body})=>{const res=await fetch(url,body===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});return{status:res.status,data:await res.json()};},{url,body});assert.ok(r.status>=200&&r.status<300,`Fixture API ${url.split("?")[0]} returned ${r.status}`);return r.data;}
async function openGuide(){const button=guide.getByRole("button",{name:"Start guided review"});await show(button);await button.focus();await page.keyboard.press("Enter");await has(progress,"0/3");}
try{
  await page.goto(new URL("/app#dashboard",base).href);await page.getByRole("button",{name:"Explore the demo workspace"}).click({timeout});
  await has(scope,"commerce-core");await has(guide,"sales.orders");await has(guide,"Duplicate indexes");
  const projectId=await page.getByLabel("Select project").inputValue();const dash=await call(`/api/v1/dashboard?projectId=${projectId}`),scanId=dash.latestScanId;
  const snapshot=await call(`/api/v1/scans/${scanId}`);const target=snapshot.findings.filter(f=>f.objectName==="sales.orders"&&f.title==="Duplicate indexes");assert.equal(target.length,1);
  const targetArticle=page.locator(`[data-finding-id="${target[0].id}"]`);
  await screenshot("guide-desktop-dark");await openGuide();await show(targetArticle.locator('[aria-expanded="true"]'));
  assert.equal(await page.evaluate(()=>document.activeElement?.closest('[data-finding-id]')?.getAttribute('data-finding-id')),target[0].id,"Keyboard navigation must focus the exact captured finding");
  await has(targetArticle,"sales.orders");await has(targetArticle,"Evidence");await has(progress,"0/3");
  await targetArticle.getByRole("button",{name:"Acknowledge finding evidence"}).click();await has(progress,"1/3");
  await targetArticle.getByRole("button",{name:"Inspect dependency impact"}).click();await has(impact,"sales.orders");await has(progress,"1/3");
  await show(page.getByRole("heading",{name:"orders",exact:true}));assert.ok(await page.evaluate(()=>document.activeElement?.textContent?.trim()==="orders"),"Exact entity detail must receive focus");
  await show(impact.getByRole("button",{name:"Inspect path to billing.invoice_lines"}));await impact.getByRole("button",{name:"Inspect path to billing.invoice_lines"}).click();await has(page.getByLabel("Selected declared path"),"2 hops");
  await has(progress,"1/3"); // opening a path is not acknowledgement
  for(const width of [390,320,1440]){await overflow(width);await show(impact);if(width!==1440)await screenshot(`guide-impact-dark-${width}`);}
  await impact.getByRole("button",{name:"Acknowledge dependency evidence"}).click();await has(progress,"2/3");
  await progress.getByRole("button",{name:"Prepare report"}).click();await show(page.getByRole("heading",{name:"Reports",exact:true}));await has(progress,"2/3");
  const downloadPromise=page.waitForEvent("download",{timeout});await page.getByRole("button",{name:/Markdown documentation/}).click();const download=await downloadPromise;
  assert.equal(download.suggestedFilename(),`db-architect-${scanId.slice(0,8)}.md`);const report=await fs.readFile(await download.path(),"utf8");assert.match(report,/DB Architect Report/);assert.match(report,/sales\.orders/);await has(progress,"3/3");
  await progress.getByRole("button",{name:"Finish guide"}).click();assert.equal(await progress.count(),0);

  await nav("Dashboard");await openGuide();await show(targetArticle.locator('[aria-expanded="true"]'));await targetArticle.getByRole("button",{name:"Acknowledge finding evidence"}).click();await has(progress,"1/3");
  const mongo=await versions.locator("optgroup[label='commerce-content'] option").first().getAttribute("value");assert.ok(mongo);await versions.selectOption(mongo);await has(scope,"commerce-content");assert.equal(await progress.count(),0);
  await versions.selectOption(scanId);await has(scope,"commerce-core");assert.equal(await progress.count(),0,"Returning to original capture must not restore guide progress");
  await nav("Dashboard");await openGuide();await has(progress,"0/3");await progress.getByRole("button",{name:"Cancel guide"}).click();assert.equal(await progress.count(),0);

  // Import a separate disposable offline schema with equal short names. The
  // normal import endpoint parses metadata; it never executes this DDL.
  const dupe=await call("/api/v1/import",{projectId,filename:"guide_duplicates.sql",label:"Guide duplicate fixture",engine:"postgres",storeName:"Guide synthetic duplicate fixture",content:"CREATE SCHEMA account;\nCREATE SCHEMA archive;\nCREATE TABLE account.users (id integer);\nCREATE TABLE archive.users (id integer);"});
  const duplicate=await call(`/api/v1/scans/${dupe.scanId}`);
  const global=duplicate.findings.find(f=>f.ruleId==="PG-SCHEMA-002");assert.ok(global,"Synthetic duplicate schema-name rule expected");
  const exact=duplicate.findings.find(f=>f.ruleId==="PG-CONST-001"&&f.objectName==="account.users");assert.ok(exact);
  await nav("Dashboard");await page.getByRole("button",{name:"Refresh project and capture"}).click();await versions.selectOption(dupe.scanId);await has(scope,"Guide duplicate fixture");
  await nav("Analysis");const globalArticle=page.locator(`[data-finding-id="${global.id}"]`);await show(globalArticle);await globalArticle.locator('button[aria-expanded]').click();
  await has(globalArticle,"This finding does not identify a single supported captured entity");assert.equal(await globalArticle.getByRole("button",{name:"Inspect captured entity"}).count(),0);
  const exactArticle=page.locator(`[data-finding-id="${exact.id}"]`);await show(exactArticle);await exactArticle.locator('button[aria-expanded]').click();await exactArticle.getByRole("button",{name:"Inspect captured entity"}).click();
  await show(page.getByRole("heading",{name:"users",exact:true}));assert.equal(await page.locator('button[title="account.users"]').getAttribute("aria-current"),"true");assert.notEqual(await page.locator('button[title="archive.users"]').getAttribute("aria-current"),"true");

  // Explicit test-only metadata update simulates a partial capture. No source
  // rows or schema are modified, and the guide may not claim completeness.
  await pool.query("UPDATE schema_scans SET status='partial' WHERE id=$1 AND project_id=$2",[scanId,projectId]);
  await nav("Dashboard");await page.getByRole("button",{name:"Refresh project and capture"}).click();await versions.selectOption(scanId);await has(scope,"Partial capture");await has(guide,"Partial capture");
  await page.evaluate(()=>localStorage.setItem("theme","light"));await page.reload();await versions.selectOption(scanId);await has(guide,"Partial capture");assert.equal(await page.evaluate(()=>document.documentElement.classList.contains("light")),true);assert.equal(await progress.count(),0);
  for(const width of [390,320,1440]){await overflow(width);await show(guide);await show(guide.getByRole("button",{name:"Start guided review"}));if(width!==1440)await screenshot(`guide-partial-light-${width}`);}
  assert.ok(!calls.some(c=>/\/api\/v1\/(ai|transform|connections|ask-data|migrations)(\/|\?|$)/.test(c)),"No provider/source/transform or execution API calls");
  assert.ok(!calls.some(c=>c.startsWith("PATCH /api/v1/findings")),"Guide acknowledgments must not triage findings");
  assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  console.log("PASS actual guided review: keyboard exact finding/entity focus, explicit 0→1→2→3 acknowledgments and prepared report, declared path, duplicate-name refusal, scope/cancel/reload reset, partial boundary, desktop/390/320 dark/light, zero feature/source/provider/triage calls.");
}finally{await context.close();await browser.close();await pool.end();}
