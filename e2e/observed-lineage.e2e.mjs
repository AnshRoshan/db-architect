// Actual production Explorer against a fresh disposable loopback application
// metadata PostgreSQL. Synthetic DDL is parsed by import, never executed on a
// source database. Local evidence files contain fictional declarations only.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { chromium } from "playwright";
import { runCatalogBrowserScenarios } from "./project-catalog.browser.mjs";
import { runWorkloadWindowsBrowserScenarios } from "./workload-windows.e2e.mjs";

const pgRoot=process.env.OBSERVED_LINEAGE_PG_ROOT;
assert.ok(pgRoot&&existsSync(path.join(pgRoot,"bin","initdb"))&&existsSync(path.join(pgRoot,"bin","pg_ctl")),"Use an isolated local PostgreSQL installation, not an existing database");
assert.ok(existsSync(".next/BUILD_ID"),"Run production build first");
const executable=process.env.CHROMIUM_EXECUTABLE;
assert.ok(executable&&existsSync(executable),"Use the exact installed Chromium executable");
const dir=await fs.mkdtemp(path.join(os.tmpdir(),"dba-observed-lineage-fixture-"));await fs.chmod(dir,0o700);
const password=()=>randomBytes(24).toString("base64url"),dbPass=password(),secret=password()+password();
const childEnv={PATH:process.env.PATH??"/usr/bin:/bin",HOME:dir,LANG:"C.UTF-8",LC_ALL:"C.UTF-8",LD_LIBRARY_PATH:path.join(pgRoot,"lib")};
const pg=(bin,args)=>execFileSync(path.join(pgRoot,"bin",bin),args,{env:childEnv,stdio:"ignore"});
async function freePort(){const s=net.createServer();s.listen(0,"127.0.0.1");await once(s,"listening");const port=s.address().port;await new Promise(resolve=>s.close(resolve));return port;}
const pgPort=await freePort();let appPort=await freePort();while(appPort===pgPort)appPort=await freePort();
const base="http://127.0.0.1:"+appPort,appUrl="postgresql://fixture_admin:"+dbPass+"@127.0.0.1:"+pgPort+"/postgres";
const data=path.join(dir,"data");let browser=null,app=null,log=null,started=false;
const checks=[],external=[],unexpected=[],localRequests=[],errors=[];let localOnly=false,transformScan=null,transformSaving=false,transformSaveRequests=0;
const timeout=30000, namespace="fixture-private-external-namespace", schema="https://openlineage.io/spec/1-0-5/OpenLineage.json#/definitions/RunEvent";
const hidden="PRIVATE_LINEAGE_SENTINEL";
const declared=(state,at,sets={})=>({schemaURL:schema,eventType:state,eventTime:at,producer:"https://example.invalid/"+hidden,
  run:{runId:"12345678-1234-4321-a123-123456789abc",facets:{raw:hidden}},job:{namespace:hidden,name:hidden,facets:{sql:hidden}},...sets});
const ref=name=>({namespace,name,facets:{private:hidden}});
const events=(database,output="sales.orders")=>[
  declared("START","2026-01-01T02:00:00Z",{inputs:[ref(database+".raw.orders")]}),
  declared("COMPLETE","2026-01-01T02:02:00Z",{outputs:[ref(database+"."+output)]})
];
const ddl=output=>`CREATE SCHEMA raw;\nCREATE SCHEMA sales;\nCREATE TABLE raw.orders(id integer PRIMARY KEY);\nCREATE TABLE sales.${output}(id integer PRIMARY KEY);`;
const status=(name)=>{checks.push(name);console.log("PASS "+name);};
const deniedApi=(method,pathname)=>!((method==="GET"&&(/^\/api\/v1\/(auth|projects|dashboard|scans\/[^/]+)$/.test(pathname)))||
  (method==="POST"&&/^\/api\/v1\/(auth|projects|import)$/.test(pathname)));
try{
  const pw=path.join(dir,"password");await fs.writeFile(pw,dbPass,{mode:0o600});
  const share=path.join(pgRoot,"share","postgresql");
  pg("initdb",["-D",data,...(existsSync(share)?["-L",share]:[]),"-U","fixture_admin","--auth-local=trust","--auth-host=scram-sha-256","--pwfile="+pw,"--no-locale","--encoding=UTF8"]);
  pg("pg_ctl",["-D",data,"-l",path.join(dir,"pg.log"),"-o","-h 127.0.0.1 -p "+pgPort+" -c unix_socket_directories=''","start"]);started=true;
  log=createWriteStream(path.join(dir,"app.log"),{flags:"a",mode:0o600});
  app=spawn(process.execPath,["node_modules/next/dist/bin/next","start","--hostname","127.0.0.1","--port",String(appPort)],{
    env:{PATH:childEnv.PATH,HOME:dir,LANG:"C.UTF-8",NODE_ENV:"production",NEXT_TELEMETRY_DISABLED:"1",DATABASE_URL:appUrl,DB_ARCHITECT_SECRET:secret},stdio:["ignore","pipe","pipe"]});
  app.stdout.pipe(log,{end:false});app.stderr.pipe(log,{end:false});
  let ready=false;for(let i=0;i<100;i++){if(app.exitCode!==null)throw Error("Disposable app exited");try{if((await fetch(base)).ok){ready=true;break;}}catch{/* boot */}await new Promise(r=>setTimeout(r,300));}assert.ok(ready);
  browser=await chromium.launch({executablePath:executable,headless:true,args:["--disable-dev-shm-usage","--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1"]});
  const context=await browser.newContext({viewport:{width:1440,height:980},reducedMotion:"reduce",acceptDownloads:true,serviceWorkers:"block"});
  await context.route("**/*",route=>{
    const r=route.request(),u=new URL(r.url());
    if(u.protocol==="blob:"||u.protocol==="data:")return route.continue();
    if(u.origin!==base){external.push(u.origin);return route.abort();}
    if(u.pathname.startsWith("/api/")){
      if(localOnly){localRequests.push(`${r.method()} ${u.pathname}`);return route.abort();}
      const transformPlan=transformScan&&r.method()==="POST"&&u.pathname==="/api/v1/transform"&&(()=>{try{
        const b=r.postDataJSON();
        if(b.scanId!==transformScan||b.action!=="plan")return false;
        if(!b.save)return true;
        return transformSaving&&b.save===true&&b.targetEngine==="mysql"&&++transformSaveRequests<=2;
      }catch{return false;}})();
      const transformConnections=transformScan&&r.method()==="GET"&&u.pathname==="/api/v1/connections";
      if(!transformPlan&&!transformConnections&&deniedApi(r.method(),u.pathname)){unexpected.push(`${r.method()} ${u.pathname}`);return route.abort();}
    }else if(r.method()!=="GET"&&r.method()!=="HEAD"){unexpected.push(r.method());return route.abort();}
    return route.continue();
  });
  const page=await context.newPage();page.on("pageerror",e=>errors.push(e.message));
  const project=page.getByLabel("Select project"),version=page.getByLabel("Select schema version");
  const receipt=page.getByRole("region",{name:"Capture receipt",exact:true});
  const summary=page.locator("summary").filter({hasText:"Observed lineage evidence"});
  const panel=summary.locator("xpath=..");
  const report=panel.getByRole("region",{name:"Observed lineage report"});
  const download=panel.getByRole("button",{name:"Download lineage summary"});
  const clear=panel.getByRole("button",{name:"Clear lineage evidence"});
  async function show(locator){await locator.waitFor({state:"visible",timeout});}
  async function hiddenLocator(locator){await locator.waitFor({state:"hidden",timeout});}
  async function api(url,body){
    const result=await page.evaluate(async({url,body})=>{const r=await fetch(url,body===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});return {status:r.status,data:await r.json()};},{url,body});
    assert.ok(result.status>=200&&result.status<300,`Synthetic fixture API failed: ${url.split("?")[0]} ${result.status}`);return result.data;
  }
  async function selectCapture(id,detail){
    localOnly=false;await version.selectOption(id);await show(receipt);
    await show(receipt.filter({hasText:detail.captureManifest.fingerprint.sha256.slice(0,12)}));await show(summary);
  }
  async function openPanel(){await show(summary);if(await panel.getAttribute("open")===null)await summary.click();}
  async function bind(){
    await openPanel();const input=panel.getByLabel("External dataset namespace"),confirm=panel.getByRole("checkbox"),file=panel.locator('input[type="file"]');
    await show(input);assert.ok(await file.isDisabled());await input.fill(namespace);await confirm.check();assert.ok(await file.isEnabled());return file;
  }
  async function importFile(items,name="evidence.json"){
    const file=await bind();await page.waitForLoadState("networkidle",{timeout});localOnly=true;
    await file.setInputFiles({name,mimeType:"application/json",buffer:Buffer.from(typeof items==="string"?items:JSON.stringify(items))});
  }
  async function exportReport(detail,expected){
    await show(report);assert.ok(await report.getByText(`${expected} direct links`,{exact:true}).count());
    const [artifact]=await Promise.all([page.waitForEvent("download",{timeout}),download.click()]);
    const raw=await fs.readFile(await artifact.path(),"utf8"),parsed=JSON.parse(raw);await artifact.delete();
    assert.equal(parsed.format,"db-architect.observed-lineage/v1");assert.equal(parsed.evidence,"external_report_unverified");
    assert.equal(parsed.scope.projectId,detail.captureManifest.scope.projectId);assert.equal(parsed.scope.scanId,detail.captureManifest.scope.scanId);
    assert.equal(parsed.scope.versionId,detail.version.id);assert.equal(parsed.scope.storeId,detail.captureManifest.scope.storeId);assert.equal(parsed.scope.receiptSha256,detail.captureManifest.sha256);
    assert.equal(parsed.directLinks,expected);assert.doesNotMatch(raw,new RegExp(`${hidden}|${namespace}|12345678-1234|example\\.invalid|facets|sampleValues|defaultValue`));
    return parsed;
  }
  await page.goto(base+"/app#explorer");await page.getByRole("button",{name:"Explore the demo workspace"}).click({timeout});await show(receipt);await show(summary);
  const demoProject=await project.inputValue();assert.ok(demoProject);
  const demo=await api(`/api/v1/dashboard?projectId=${demoProject}`),redis=demo.recentScans.find(s=>s.engine==="redis");assert.ok(redis);
  const p=(await api("/api/v1/projects",{name:"Observed lineage synthetic",engine:"postgres"})).project;assert.ok(p.id);
  const a=await api("/api/v1/import",{projectId:p.id,filename:"lineage_before.sql",engine:"postgres",database:"shop",storeName:"Lineage fixture",label:"Lineage before",content:ddl("orders")});
  const b=await api("/api/v1/import",{projectId:p.id,filename:"lineage_after.sql",engine:"postgres",database:"shop",dataStoreId:a.dataStoreId,label:"Lineage after",content:ddl("renewed_orders")});
  const da=await api(`/api/v1/scans/${a.scanId}`),db=await api(`/api/v1/scans/${b.scanId}`);
  assert.ok(da.captureManifest?.status==="ready"&&db.captureManifest?.status==="ready");assert.equal(da.version.model.database,"shop");assert.equal(db.version.model.database,"shop");
  // The real importer must have captured both declared objects before the
  // evidence reader is tested. A ready receipt can legitimately be partial.
  for(const [detail,output] of [[da,"orders"],[db,"renewed_orders"]]){
    const entities=detail.version.model.entities;
    assert.deepEqual(entities.map(e=>e.name).sort(),["raw.orders",`sales.${output}`]);
    assert.ok(entities.every(e=>e.kind==="table"&&/^[a-f0-9]{16}$/.test(e.id)));
    assert.ok(["raw","sales"].every(ns=>detail.version.model.namespaces.includes(ns)));
  }
  await page.reload();await show(project);await project.selectOption(p.id);await show(version);await selectCapture(a.scanId,da);
  await importFile(events(da.version.model.database));await show(report);
  assert.equal(await report.locator("p > b").first().innerText(),"2 direct links","Exact captured object binding must produce two direct links");
  const result=await exportReport(da,2);assert.deepEqual(result.runs[0].edges.map(e=>[e.direction,e.name]),[["input","raw.orders"],["output","sales.orders"]]);
  assert.equal(result.runs[0].status,"complete");for(const edge of result.runs[0].edges){const entity=da.version.model.entities.find(e=>e.name===edge.name);assert.ok(entity);assert.equal(edge.entityId,entity.id);}
  assert.doesNotMatch(await panel.innerText(),new RegExp(`${hidden}|${namespace}|12345678-1234|example\\.invalid`));
  status("actual Explorer import/receipt scope, exact bound object links, local minimized export");
  for(const width of [390,320]){await page.setViewportSize({width,height:900});await page.waitForTimeout(250);await show(report);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),`Observed lineage overflow at ${width}`);}
  await page.setViewportSize({width:1440,height:980});await clear.click();await hiddenLocator(report);assert.ok(await panel.locator('input[type="file"]').isDisabled());
  await importFile('[{"x":1,"\\u0078":2}]');await show(panel.getByRole("alert").filter({hasText:"Duplicate JSON keys"}));assert.equal(await download.count(),0);await clear.click();
  await importFile([events("shop")[1]]);await show(report);assert.equal((await exportReport(da,0)).runs[0].status,"incomplete");await clear.click();
  await importFile([events("shop")[0],declared("COMPLETE","2026-01-01T02:02:00Z",{outputs:[{namespace,name:"shop.sales.MISSING_PRIVATE_OBJECT"}]})]);await show(report);const unknown=await exportReport(da,1);assert.deepEqual(unknown.runs[0].unbound,{missingObject:1});assert.doesNotMatch(JSON.stringify(unknown),/MISSING_PRIVATE_OBJECT/);assert.doesNotMatch(await panel.innerText(),/MISSING_PRIVATE_OBJECT/);await clear.click();
  status("duplicate input refusal, incomplete lifecycle and unbound unknown object without privacy leak; mobile 390/320");
  // Pause a real browser File.arrayBuffer() only in this test. Switching scope
  // or clearing while the asynchronous file read is pending must never show
  // old-capture data in a new receipt. No production timing hooks required.
  await page.evaluate(()=>{
    const original=File.prototype.arrayBuffer;
    window.__lineageFixtureRead=null;window.__lineageFixtureSettled=false;
    File.prototype.arrayBuffer=function(){
      if(this.name!=="held-lineage.json")return original.call(this);
      window.__lineageFixtureSettled=false;
      return new Promise((resolve,reject)=>{window.__lineageFixtureRead=()=>original.call(this).then(buffer=>{
        resolve(buffer);queueMicrotask(()=>{window.__lineageFixtureSettled=true;});
      },reject);});
    };
  });
  await importFile(events("shop"),"held-lineage.json");await page.waitForFunction(()=>typeof window.__lineageFixtureRead==="function",undefined,{timeout});await show(panel.getByRole("status").filter({hasText:"Reading local events"}));
  await clear.click();await page.evaluate(()=>{const release=window.__lineageFixtureRead;window.__lineageFixtureRead=null;release();});await page.waitForFunction(()=>window.__lineageFixtureSettled===true,undefined,{timeout});await page.waitForTimeout(100);await hiddenLocator(report);assert.equal(await download.count(),0);
  await importFile(events("shop"),"held-lineage.json");await page.waitForFunction(()=>typeof window.__lineageFixtureRead==="function",undefined,{timeout});
  await selectCapture(b.scanId,db);await openPanel();await hiddenLocator(report);assert.ok(await panel.locator('input[type="file"]').isDisabled());
  await page.waitForLoadState("networkidle",{timeout});localOnly=true;
  await page.evaluate(()=>{const release=window.__lineageFixtureRead;window.__lineageFixtureRead=null;release();});await page.waitForFunction(()=>window.__lineageFixtureSettled===true,undefined,{timeout});await page.waitForTimeout(100);await hiddenLocator(report);assert.equal(await download.count(),0);
  await importFile(events("shop","sales.renewed_orders"));await show(report);const renewed=await exportReport(db,2);assert.ok(renewed.runs[0].edges.some(e=>e.name==="sales.renewed_orders"));assert.notEqual(renewed.scope.receiptSha256,result.scope.receiptSha256);
  status("delayed file read discarded on clear and exact capture switch; new receipt binds only new objects");
  // Hold a completed, genuine planning response after the request has reached
  // the isolated metadata app; simulate a transport that ignores abort.
  localOnly=false;transformScan=b.scanId;
  await page.evaluate(()=>{
    const original=window.fetch;
    window.__transformFixture={savedIds:[]};
    window.fetch=async function(input,init){
      const url=new URL(typeof input==="string"?input:input instanceof Request?input.url:input.href,location.href);
      if(url.origin!==location.origin||url.pathname!=="/api/v1/transform"||init?.method!=="POST")return original.call(this,input,init);
      const body=JSON.parse(init.body);
      const fixture=window.__transformFixture;
      const response=await original.call(this,input,{...init,signal:undefined});
      const bytes=await response.arrayBuffer();
      const parsed=JSON.parse(new TextDecoder().decode(bytes));
      if(body.save===true){
        // Capture an actual successful response from the disposable metadata
        // app, then lose only the first acknowledgement before the UI sees it.
        if(!response.ok||typeof parsed.saved?.scanId!=="string")throw Error("Synthetic transform save did not persist");
        fixture.savedIds.push(parsed.saved.scanId);
        if(fixture.savedIds.length===1)throw Error("Synthetic acknowledgement lost after successful save");
      }
      if(body.targetEngine==="mongodb"&&!fixture.held){
        fixture.held=true;
        return new Promise(resolve=>{fixture.release=()=>{resolve(new Response(bytes,{status:response.status,headers:response.headers}));queueMicrotask(()=>{fixture.delivered=true;});};});
      }
      if(body.targetEngine==="mysql")fixture.mysqlDdl=parsed.plan?.ddl;
      return new Response(bytes,{status:response.status,headers:response.headers});
    };
    window.__restoreTransformFixture=()=>{window.fetch=original;};
  });
  try {
    await page.getByRole("button",{name:"Transform",exact:true}).click();
    await page.waitForFunction(()=>typeof window.__transformFixture.release==="function",undefined,{timeout});
    await page.getByRole("button",{name:/MySQL/}).click();
    await page.waitForFunction(()=>typeof window.__transformFixture.mysqlDdl==="string",undefined,{timeout});
    await page.getByRole("button",{name:"Target schema",exact:true}).click();
    await show(page.getByText("MySQL DDL",{exact:true}));
    const expected=await page.evaluate(()=>window.__transformFixture.mysqlDdl);
    assert.equal(await page.locator("main pre").textContent(),expected);
    await page.evaluate(()=>window.__transformFixture.release());
    await page.waitForFunction(()=>window.__transformFixture.delivered,undefined,{timeout});
    await page.waitForTimeout(150);
    assert.equal(await page.locator("main pre").textContent(),expected);
    status("actual Transform planning response cannot overwrite newer target");

    // The original source capture and target are already established. Only
    // synthetic metadata saves for this exact scan and MySQL may pass the
    // fixture's existing network guard, capped at two intentional requests.
    const beforeDesigns=(await api("/api/v1/dashboard?projectId="+p.id)).recentScans.filter(s=>s.source==="transform");
    assert.equal(beforeDesigns.length,0);
    transformSaving=true;
    const save=page.getByRole("button",{name:/^Save as version$/});
    await save.click();
    const notice=page.getByRole("alert").filter({hasText:"Save could not be confirmed"});
    await show(notice);assert.match(await notice.innerText(),/may already be saved/);
    assert.ok(await save.isDisabled());
    assert.equal(transformSaveRequests,1);
    const [firstId]=await page.evaluate(()=>window.__transformFixture.savedIds);
    assert.ok(firstId&&firstId!==b.scanId);
    const persistedFirst=await api("/api/v1/scans/"+firstId);
    assert.equal(persistedFirst.version.model.engine,"mysql");
    const persistedDesigns=async()=>(await api("/api/v1/dashboard?projectId="+p.id)).recentScans.filter(s=>s.source==="transform").map(s=>s.id).sort();
    assert.deepEqual(await persistedDesigns(),[firstId]);

    await notice.getByRole("button",{name:/^Review saved versions$/}).click();
    await show(page.getByRole("heading",{name:/^Schema versions$/}));
    const designs=page.getByRole("button",{name:/Transform design/});
    await show(designs.filter({hasText:firstId.slice(0,8)}));
    assert.equal(await designs.count(),1);
    assert.equal(transformSaveRequests,1);
    assert.deepEqual(await persistedDesigns(),[firstId]);

    // Intentionally revisit the source and start a fresh design. History's
    // refresh may select the newest capture, so pin the original import.
    await version.selectOption(b.scanId);
    await page.getByRole("button",{name:/^Transform$/}).click();
    await page.getByRole("button",{name:/MySQL/}).click();
    await page.getByRole("button",{name:/^Target schema$/}).click();
    await show(page.getByText("MySQL DDL",{exact:true}));
    await show(save);
    assert.ok(await save.isEnabled());
    assert.equal(transformSaveRequests,1);
    await save.click();
    await show(page.getByRole("button",{name:/^Open target diagram$/}));
    const savedIds=await page.evaluate(()=>window.__transformFixture.savedIds);
    assert.equal(savedIds.length,2);assert.notEqual(savedIds[1],firstId);
    assert.equal(transformSaveRequests,2);
    assert.deepEqual(await persistedDesigns(),[...savedIds].sort());
    assert.equal((await api("/api/v1/scans/"+savedIds[1])).version.model.engine,"mysql");
    status("actual Transform save acknowledged by server but lost to browser: save blocked, History shows one persisted design, intentional fresh save creates a second");
  }finally{
    transformSaving=false;
    await page.evaluate(()=>window.__restoreTransformFixture());
    transformScan=null;
  }
  await page.getByRole("button",{name:"Explorer",exact:true}).click();
  localOnly=false;const redisDetail=await api(`/api/v1/scans/${redis.id}`);assert.equal(redisDetail.version.model.engine,"redis");
  await project.selectOption(demoProject);await show(version);await version.selectOption(redis.id);
  await show(page.locator("main").getByText(redisDetail.version.model.database,{exact:true}).first());await hiddenLocator(summary);
  status("non-PostgreSQL capture does not expose observed lineage panel");
  assert.deepEqual(localRequests,[],"No API requests are permitted during local file review/export");assert.deepEqual(unexpected,[]);assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  await context.close();console.log(`PASS observed lineage disposable production browser (${checks.length} focused scenarios); no source DB/provider calls, external traffic or retained raw evidence.`);
  await runCatalogBrowserScenarios(browser,base);
  await runWorkloadWindowsBrowserScenarios(browser,base);await browser.close();browser=null;
} finally {
  await browser?.close();
  if(app&&app.exitCode===null){const exited=once(app,"exit");app.kill("SIGTERM");await exited.catch(()=>undefined);}
  if(log)await new Promise(resolve=>log.end(resolve));
  if(started)try{pg("pg_ctl",["-D",data,"-m","fast","stop"])}catch{/* disposable cleanup */}
  await fs.rm(dir,{recursive:true,force:true});
}
