// Actual app/browser against explicit disposable loopback metadata PG only.
// RECEIPT_DISPOSABLE_METADATA=1 RECEIPT_APP=http://127.0.0.1:PORT RECEIPT_METADATA_URL=... CHROMIUM_EXECUTABLE=/path/to/chrome node e2e/capture-receipt.e2e.mjs
// DDL strings are fictional imports; never executed. Metadata-only test mutations
// exercise old/partial/duplicate capture rows in the isolated app fixture.
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {chromium} from "playwright";
import pg from "pg";

const base=new URL(process.env.RECEIPT_APP??"http://127.0.0.1:3200");
assert.equal(base.protocol,"http:");assert.equal(base.hostname,"127.0.0.1","Disposable loopback app required");
assert.equal(process.env.RECEIPT_DISPOSABLE_METADATA,"1");
const metadata=new URL(process.env.RECEIPT_METADATA_URL??"postgresql://invalid@invalid/postgres");
assert.equal(metadata.protocol,"postgresql:");assert.equal(metadata.hostname,"127.0.0.1");
assert.equal(metadata.username,"test_architect");assert.equal(metadata.pathname,"/postgres");
const pool=new pg.Pool({connectionString:metadata.href,max:1});
const browser=await chromium.launch(process.env.CHROMIUM_EXECUTABLE?{executablePath:process.env.CHROMIUM_EXECUTABLE}:{});
const context=await browser.newContext({viewport:{width:1440,height:1000},reducedMotion:"reduce",colorScheme:"dark",acceptDownloads:true});
const external=[],errors=[],calls=[];
await context.route("**/*",route=>{
  const u=new URL(route.request().url());
  if(u.origin!==base.origin){external.push(u.origin);return route.abort();}
  return route.continue();
});
const page=await context.newPage();
page.on("pageerror",e=>errors.push(e.message));
page.on("request",r=>{const u=new URL(r.url());if(u.pathname.startsWith("/api/"))calls.push(`${r.method()} ${u.pathname}`);});
const receipt=page.getByRole("region",{name:"Capture receipt",exact:true});
const unavailable=page.getByRole("region",{name:"Capture receipt unavailable"});
const version=page.getByLabel("Select schema version"),project=page.getByLabel("Select project");
const timeout=30000;
async function show(l){await l.waitFor({state:"visible",timeout});}
async function has(l,text){await show(l.filter({hasText:text}));}
async function download(expected){
  await show(receipt);const before=calls.length;
  const [file]=await Promise.all([page.waitForEvent("download",{timeout}),receipt.getByRole("button",{name:"Download receipt"}).click()]);
  const raw=await fs.readFile(await file.path(),"utf8"),doc=JSON.parse(raw);
  assert.equal(doc.format,"db-architect.capture-receipt");
  assert.equal(doc.evidence,"app_reported_unverified_metadata");
  const {sha256,...body}=doc;
  assert.equal(sha256,createHash("sha256").update(JSON.stringify(body)).digest("hex"));
  assert.equal(raw,JSON.stringify(doc)+"\n");
  assert.equal(doc.scope.projectId,expected.projectId);assert.equal(doc.scope.scanId,expected.scanId);
  if(expected.versionId)assert.equal(doc.scope.versionId,expected.versionId);
  if(expected.storeId)assert.equal(doc.scope.storeId,expected.storeId);
  assert.doesNotMatch(raw,/SECRET_(?:DEFAULT|COMMENT|NOTE)|sampleValues|defaultValue|liveAnalysisBinding|connectionId|sourceMetadata|pgRelationOid/);
  assert.equal(calls.length,before,"Receipt download must be local; no extra API request");
  await file.delete();
  return doc;
}
async function api(url,body){
  const result=await page.evaluate(async({url,body})=>{
    const r=await fetch(url,body===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
    return {status:r.status,data:await r.json()};
  },{url,body});
  assert.ok(result.status>=200&&result.status<300,`Synthetic API ${url.split("?")[0]} failed: ${result.status}`);
  return result.data;
}
async function rawGet(scanId){
  return page.evaluate(async scanId=>{const r=await fetch(`/api/v1/scans/${scanId}`,{cache:"no-store"});return {status:r.status,data:await r.json()};},scanId);
}
function bounded(promise,label){let timer;return Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error(label)),timeout);})]).finally(()=>clearTimeout(timer));}
async function snap(name){
  const dir=process.env.RECEIPT_SCREEN_DIR;if(!dir)return;
  await fs.mkdir(dir,{recursive:true});await page.evaluate(()=>window.scrollTo(0,0));
  await page.screenshot({path:path.join(dir,name+".png"),animations:"disabled",fullPage:true});
}
const ddl=(type)=>`CREATE SCHEMA auth;
CREATE SCHEMA sales;
CREATE TABLE auth.accounts (tenant_id integer NOT NULL, account_id integer NOT NULL, PRIMARY KEY (tenant_id,account_id));
CREATE TABLE sales.orders (order_id integer PRIMARY KEY, tenant_id integer NOT NULL, account_id integer NOT NULL, amount ${type}, note text DEFAULT 'SECRET_DEFAULT', FOREIGN KEY (tenant_id,account_id) REFERENCES auth.accounts(tenant_id,account_id));
CREATE INDEX orders_account_idx ON sales.orders(tenant_id,account_id);
COMMENT ON TABLE sales.orders IS 'SECRET_COMMENT';
INSERT INTO sales.orders (note) VALUES ('SECRET_NOTE');`;
try{
  await page.goto(new URL("/app#explorer",base).href);
  await page.getByRole("button",{name:"Explore the demo workspace"}).click({timeout});
  await show(receipt);await has(receipt,"Producer contract v1");
  const demoProject=await project.inputValue();
  const catalog=await api(`/api/v1/dashboard?projectId=${demoProject}`);
  const demo=catalog.recentScans.find(s=>s.id===catalog.latestScanId);
  const demoReceipt=await download({projectId:demoProject,scanId:demo.id,versionId:demo.versionId,storeId:demo.dataStoreId});
  assert.equal(demoReceipt.fingerprint.status,"available");
  assert.ok(demoReceipt.fingerprint.counts.entities>10);
  assert.equal(demoReceipt.source.method,"postgres_ddl_subset");
  await receipt.getByText("Exact scope, checksum & evidence limits",{exact:true}).click();await snap("receipt-demo-dark");

  const p=(await api("/api/v1/projects",{name:"Capture receipt synthetic",engine:"postgres"})).project;
  const a=await api("/api/v1/import",{projectId:p.id,filename:"receipt_before.sql",label:"Receipt before",engine:"postgres",storeName:"Receipt store",content:ddl("numeric(12,2)")});
  const b=await api("/api/v1/import",{projectId:p.id,filename:"receipt_after.sql",label:"Receipt after",engine:"postgres",dataStoreId:a.dataStoreId,content:ddl("numeric(14,2)")});
  const da=await rawGet(a.scanId),db=await rawGet(b.scanId);
  assert.equal(da.status,200);assert.equal(db.status,200);
  assert.equal(da.data.captureManifest.fingerprint.status,"available");
  assert.equal(db.data.captureManifest.fingerprint.status,"available");
  assert.notEqual(da.data.captureManifest.fingerprint.sha256,db.data.captureManifest.fingerprint.sha256);
  assert.ok(da.data.captureManifest.coverage.warningCount>0);
  await page.reload();await show(project);await project.selectOption(p.id);await show(version);
  await version.selectOption(a.scanId);await show(receipt);await has(receipt,da.data.captureManifest.fingerprint.sha256.slice(0,12));
  assert.deepEqual(await download({projectId:p.id,scanId:a.scanId,versionId:da.data.version.id,storeId:a.dataStoreId}),da.data.captureManifest);
  await version.selectOption(b.scanId);await show(receipt);await has(receipt,db.data.captureManifest.fingerprint.sha256.slice(0,12));
  assert.deepEqual(await download({projectId:p.id,scanId:b.scanId,versionId:db.data.version.id,storeId:b.dataStoreId}),db.data.captureManifest);

  // Actual delayed authorized response from the older selection cannot become
  // a downloadable receipt after the user switches back to the newer capture.
  let release,markHeld,markFinished;
  const held=new Promise(r=>markHeld=r),gate=new Promise(r=>release=r),finished=new Promise(r=>markFinished=r);
  const pattern=`**/api/v1/scans/${a.scanId}`;
  await page.route(pattern,async route=>{
    const response=await route.fetch();markHeld();await gate;
    await route.fulfill({response});markFinished();
  });
  await version.selectOption(a.scanId);
  try{
    await bounded(held,"Older detail request not held");
    await version.selectOption(b.scanId);await has(receipt,db.data.captureManifest.fingerprint.sha256.slice(0,12));
  }finally{release();}
  await bounded(finished,"Older detail response not released");await page.unroute(pattern);await page.waitForTimeout(200);
  assert.equal((await download({projectId:p.id,scanId:b.scanId})).sha256,db.data.captureManifest.sha256);

  // Consider only app metadata in this explicit disposable fixture; no source
  // database statements are run. Simulate a legacy marker and covered limits.
  await pool.query("UPDATE schema_versions SET model=(model #- '{sourceMetadata,captureProducer}') || jsonb_build_object('catalog', coalesce(model->'catalog','{}'::jsonb) || jsonb_build_object('excludedNamespaces',jsonb_build_array('external'))) WHERE scan_id=$1 AND project_id=$2",[a.scanId,p.id]);
  await pool.query("UPDATE schema_scans SET status='partial' WHERE id=$1 AND project_id=$2",[a.scanId,p.id]);
  await page.getByRole("button",{name:"Refresh project and capture"}).click();
  await version.selectOption(a.scanId);await has(receipt,"Producer revision unknown");await has(receipt,"Partial processing");
  const legacy=await download({projectId:p.id,scanId:a.scanId});
  assert.equal(legacy.source.producer,null);assert.equal(legacy.scope.terminalStatus,"partial");
  assert.equal(legacy.coverage.excluded.count,1);assert.equal(legacy.coverage.status,"reported_limits");
  assert.equal(legacy.fingerprint.sha256,da.data.captureManifest.fingerprint.sha256);

  await receipt.getByText("Exact scope, checksum & evidence limits",{exact:true}).click();await snap("receipt-dark");
  for(const width of [1280,390,320]){
    await page.setViewportSize({width,height:900});await page.waitForTimeout(400);await show(receipt);
    if(!await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)){
      await snap(`receipt-overflow-${width}`);
      console.log("overflow geometry",await page.evaluate(()=>({viewport:innerWidth,document:document.documentElement.scrollWidth,elements:[...document.querySelectorAll("main *")].map(e=>({tag:e.tagName,cls:typeof e.className==="string"?e.className.slice(0,100):"",right:Math.round(e.getBoundingClientRect().right),width:Math.round(e.getBoundingClientRect().width)})).filter(e=>e.right>innerWidth+2&&e.width>0).slice(0,16)})));
      assert.fail(`Capture receipt overflow at ${width}`);
    }
    if(width===390)await snap("receipt-mobile-dark");
  }
  await page.setViewportSize({width:1440,height:1000});
  await page.evaluate(()=>localStorage.setItem("theme","light"));await page.reload();await show(project);
  await project.selectOption(p.id);await show(version);await version.selectOption(a.scanId);
  await has(receipt,"Producer revision unknown");assert.equal(await page.evaluate(()=>document.documentElement.classList.contains("light")),true);
  await receipt.getByText("Exact scope, checksum & evidence limits",{exact:true}).click();await snap("receipt-light");
  for(const width of [390,320]){
    await page.setViewportSize({width,height:900});await page.waitForTimeout(400);await show(receipt);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`Light receipt overflow at ${width}`);
    if(width===390)await snap("receipt-mobile-light");
  }
  // A duplicate version is not arbitrarily served to a direct scan read, and
  // the catalogue guard drops the receipt entirely for that selection.
  await pool.query("INSERT INTO schema_versions(scan_id,project_id,version,label,engine,model) SELECT scan_id,project_id,version+1,'ambiguous synthetic version',engine,model FROM schema_versions WHERE scan_id=$1 AND project_id=$2",[a.scanId,p.id]);
  const duplicate=await rawGet(a.scanId);assert.equal(duplicate.status,409);assert.deepEqual(duplicate.data,{error:"Capture linkage is inconsistent or ambiguous."});
  await page.getByRole("button",{name:"Refresh project and capture"}).click();
  await page.getByRole("button",{name:"Download receipt"}).waitFor({state:"hidden",timeout});
  assert.equal(await receipt.count(),0);
  // Unsupported engine is explicit, not the previous PG receipt.
  await project.selectOption(demoProject);await show(version);
  const mongo=catalog.recentScans.find(s=>s.engine==="mongodb");
  assert.ok(mongo);await version.selectOption(mongo.id);await has(unavailable,"currently supports PostgreSQL");
  assert.equal(await page.getByRole("button",{name:"Download receipt"}).count(),0);
  assert.ok(!calls.some(c=>/\/api\/v1\/(ai|connections|transform|ask-data|migrations)(\/|$)/.test(c)));
  assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  console.log("PASS actual capture receipt: demo/import producer, bounded private local JSON and SHA-256, exact version/scope, stale response refusal, legacy partial/exclusion evidence, duplicate version and unsupported engine refusal, dark/light desktop/mobile; no source/provider requests.");
}finally{await browser.close();await pool.end();}
