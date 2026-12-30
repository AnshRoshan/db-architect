// Independent catalog scenarios in a fresh browser context, sharing only the
// disposable production app/metadata cluster booted by observed-lineage.e2e.
// Synthetic schemas are parsed by the existing import endpoint, never executed
// on a source database. All setup writes stop before catalog interaction.
import assert from "node:assert/strict";

export async function runCatalogBrowserScenarios(browser,base){
  const context=await browser.newContext({viewport:{width:1440,height:980},reducedMotion:"reduce",serviceWorkers:"block"});
  const unexpected=[],external=[],errors=[];let setup=true;
  const timeout=30000,hidden="PRIVATE_CATALOG_SENTINEL",shared="Shared catalog ledger";
  await context.route("**/*",route=>{
    const r=route.request(),u=new URL(r.url());
    if(u.origin!==base){external.push(u.origin);return route.abort();}
    if(u.pathname.startsWith("/api/")){
      const read=r.method()==="GET"&&/^\/api\/v1\/(auth|projects|dashboard|scans\/[^/]+)$/.test(u.pathname);
      const fixtureWrite=setup&&r.method()==="POST"&&/^\/api\/v1\/(auth|projects|import|architecture)$/.test(u.pathname);
      if(!read&&!fixtureWrite){unexpected.push(`${r.method()} ${u.pathname}`);return route.abort();}
    }else if(r.method()!=="GET"&&r.method()!=="HEAD"){unexpected.push(r.method());return route.abort();}
    return route.continue();
  });
  const page=await context.newPage();page.on("pageerror",e=>errors.push(e.message));
  const project=page.getByLabel("Select project"),version=page.getByLabel("Select schema version");
  const receipt=page.getByRole("region",{name:"Capture receipt",exact:true});
  const scope=page.getByRole("region",{name:"Catalog scope",exact:true});
  const results=page.getByRole("region",{name:"Catalog results",exact:true});
  const add=scope.getByLabel(/Add datastore/),search=results.getByLabel("Qualified name or type"),inventory=results.getByLabel("Inventory");
  const exact=results.getByRole("checkbox",{name:"Exact, case-sensitive match"});
  const label=id=>`${shared} · store ${id}`;
  const open=id=>results.getByRole("button",{name:`Open app.orders in Explorer for ${label(id)}`,exact:true});
  const remove=id=>scope.getByRole("button",{name:`Remove ${label(id)}`,exact:true});
  const show=locator=>locator.waitFor({state:"visible",timeout});
  const absent=locator=>locator.waitFor({state:"hidden",timeout});
  async function api(url,body){
    const r=await page.evaluate(async({url,body})=>{const r=await fetch(url,body===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});return {status:r.status,data:await r.json()};},{url,body});
    assert.ok(r.status>=200&&r.status<300,`Synthetic fixture API failed: ${url.split("?")[0]} ${r.status}`);return r.data;
  }
  async function addStore(id){
    await show(add);
    const selectable=await add.locator("option").evaluateAll((options,id)=>options.some(o=>o.value===id),id);
    if(selectable)await add.selectOption(id);
  }
  async function catalogByKeyboard(){
    await page.keyboard.press("Control+k");const commands=page.getByLabel("Search commands");await show(commands);
    // Re-opening the palette resets its prior query in an effect. Wait for
    // that observable reset rather than racing the previous input value.
    await page.waitForFunction(()=>document.querySelector('[aria-label="Search commands"]')?.value==="",undefined,{timeout});
    await commands.fill("Catalog");const option=page.getByRole("dialog",{name:"Command palette"}).getByRole("button",{name:"Catalog",exact:true});
    await show(option.and(page.locator('[data-index="0"]')));assert.equal(await commands.inputValue(),"Catalog");
    await commands.press("Enter");await page.waitForFunction(()=>location.hash==="#catalog",undefined,{timeout});
    await show(scope);await show(results);
  }
  async function count(n){
    await show(results.getByRole("status").filter({hasText:n===0?"No matching captured metadata":new RegExp(`^${n} matching records`)}));
  }
  async function objectQuery(n){
    await inventory.selectOption("objects");await search.fill("app.orders");await exact.check();await count(n);
  }
  async function verifyExplorer(detail,ownField,foreignField){
    await show(receipt.filter({hasText:detail.captureManifest.fingerprint.sha256.slice(0,12)}));
    await show(page.getByRole("heading",{name:"orders",exact:true}));
    assert.equal(await version.inputValue(),detail.scan.id);
    await page.waitForFunction(()=>document.activeElement?.tagName==="H2"&&document.activeElement.textContent==="orders",undefined,{timeout});
    await show(page.locator("main").getByText(ownField,{exact:true}));
    assert.equal(await page.locator("main").getByText(foreignField,{exact:true}).count(),0);
    const info=receipt.locator("summary").filter({hasText:"Exact scope, checksum & evidence limits"});await info.click();
    for(const id of [detail.captureManifest.scope.storeId,detail.scan.id,detail.version.id])await show(receipt.getByText(id,{exact:true}));
    assert.equal(new URL(page.url()).hash,"#explorer");
  }
  async function startHeldRead(scanId){
    // Simulate an actual successful same-origin GET delayed after completion,
    // whose transport cannot honor the caller's AbortSignal. Only the chosen
    // fixture scan can be held; no production timing hooks or fake records.
    await page.evaluate(id=>{
      if(!window.__catalogFixtureOriginalFetch){
        const original=window.fetch;window.__catalogFixtureOriginalFetch=original;
        window.fetch=async function(input,init){
          const pending=window.__catalogFixtureHold;
          const url=new URL(typeof input==="string"?input:input instanceof Request?input.url:input.href,location.href);
          if(pending&&!pending.started&&url.origin===location.origin&&url.pathname===pending.path){
            pending.started=true;
            const response=await original.call(this,input,{...init,signal:undefined});
            const body=await response.arrayBuffer();
            return new Promise(resolve=>{pending.release=()=>{resolve(new Response(body,{status:response.status,headers:response.headers}));queueMicrotask(()=>{pending.delivered=true;});};});
          }
          return original.call(this,input,init);
        };
      }
      window.__catalogFixtureHold={path:"/api/v1/scans/"+id,started:false,release:null,delivered:false};
    },scanId);
  }
  async function held(){await page.waitForFunction(()=>typeof window.__catalogFixtureHold?.release==="function",undefined,{timeout});}
  async function release(){await page.evaluate(()=>window.__catalogFixtureHold.release());await page.waitForFunction(()=>window.__catalogFixtureHold.delivered,undefined,{timeout});await page.waitForTimeout(150);}
  const ddl=(field,type)=>`CREATE SCHEMA app;\nCREATE TABLE app.aaa_decoy(id integer PRIMARY KEY);\nCREATE TABLE app.orders(id integer PRIMARY KEY, ${field} ${type});\nCOMMENT ON TABLE app.orders IS '${hidden}';`;
  try{
    await page.goto(base+"/app#explorer");await page.getByRole("button",{name:"Explore the demo workspace"}).click({timeout});
    // This context reuses the disposable demo account, not the preceding
    // scenario's current capture. Its newest project may now contain an
    // unattached Transform design with no ready receipt. Pin the original
    // demo project and backed capture instead of assuming implicit ordering.
    await show(project);
    const demoProjects=(await api("/api/v1/projects")).projects.filter(p=>p.name==="Commerce platform");
    assert.equal(demoProjects.length,1);
    const demoId=demoProjects[0].id;
    const demoDashboard=await api("/api/v1/dashboard?projectId="+demoId);
    const demoCapture=demoDashboard.recentScans.find(s=>s.id===demoDashboard.latestScanId&&s.dataStoreId);
    assert.ok(demoCapture);
    const demoDetail=await api("/api/v1/scans/"+demoCapture.id);
    assert.equal(demoDetail.captureManifest?.status,"ready");
    await project.selectOption(demoId);await show(version);await version.selectOption(demoCapture.id);
    await show(receipt.filter({hasText:demoDetail.captureManifest.fingerprint.sha256.slice(0,12)}));
    const p=(await api("/api/v1/projects",{name:"Catalog synthetic cross-store",engine:"postgres"})).project;
    const q=(await api("/api/v1/projects",{name:"Catalog synthetic isolated",engine:"postgres"})).project;
    const capture=(name,database,content,projectId=p.id)=>api("/api/v1/import",{projectId,filename:`${database}.sql`,engine:"postgres",database,storeName:name,storeRole:"service",label:name,content});
    const a=await capture("Catalog initial alpha","alpha_db",ddl("alpha_only","text"));
    const b=await capture("Catalog initial beta","beta_db",ddl("beta_only","bigint"));
    const c=await capture("Catalog isolated store","isolated_db","CREATE SCHEMA isolated;\nCREATE TABLE isolated.only_here(id integer PRIMARY KEY);",q.id);
    assert.notEqual(a.dataStoreId,b.dataStoreId);assert.notEqual(a.scanId,b.scanId);
    // Existing metadata-only rename API permits same display names. The catalog
    // must show and activate the exact distinct store identity, not name aliases.
    for(const s of [a,b])await api("/api/v1/architecture",{projectId:p.id,action:"update_store",storeId:s.dataStoreId,name:shared,role:"service"});
    const da=await api(`/api/v1/scans/${a.scanId}`),db=await api(`/api/v1/scans/${b.scanId}`),dc=await api(`/api/v1/scans/${c.scanId}`);
    for(const [detail,field] of [[da,"alpha_only"],[db,"beta_only"]]){
      assert.equal(detail.captureManifest?.status,"ready");
      assert.deepEqual(detail.version.model.entities.map(e=>e.name).sort(),["app.aaa_decoy","app.orders"]);
      const entity=detail.version.model.entities.find(e=>e.name==="app.orders");
      assert.ok(entity.fields.some(f=>f.name===field));assert.ok(JSON.stringify(entity).includes(hidden));
    }
    assert.equal(da.version.model.entities.find(e=>e.name==="app.orders").id,db.version.model.entities.find(e=>e.name==="app.orders").id);
    assert.notEqual(da.captureManifest.sha256,db.captureManifest.sha256);
    assert.equal(dc.version.model.entities[0].name,"isolated.only_here");
    setup=false;
    await page.reload();await show(project);await project.selectOption(p.id);await show(version);await version.selectOption(b.scanId);
    await show(receipt.filter({hasText:db.captureManifest.fingerprint.sha256.slice(0,12)}));
    await catalogByKeyboard();await addStore(a.dataStoreId);await addStore(b.dataStoreId);await objectQuery(2);
    for(const id of [a.dataStoreId,b.dataStoreId]){await show(open(id));await show(remove(id));await show(scope.getByText(label(id),{exact:true}));}
    assert.doesNotMatch(await results.innerText(),new RegExp(hidden));
    await search.fill("app.ORDERS");await count(0);await objectQuery(2);
    await results.getByLabel("Captured engine").selectOption("postgres");await results.getByLabel("Store role").selectOption("service");await results.getByLabel("Object kind").selectOption("table");await count(2);
    await inventory.selectOption("fields");await search.fill("app.orders.alpha_only");await count(1);await show(open(a.dataStoreId));await absent(open(b.dataStoreId));
    await search.fill("text");await count(1);await show(open(a.dataStoreId));assert.doesNotMatch(await results.innerText(),new RegExp(hidden));
    await objectQuery(2);
    console.log("PASS catalog actual same-name stores and repeated entity IDs are distinguishable; exact search, type and metadata filters, no private comments");
    for(const width of [390,320]){await page.setViewportSize({width,height:900});await page.waitForTimeout(250);await show(open(a.dataStoreId));assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),`Catalog overflow at ${width}`);}
    await open(a.dataStoreId).focus();await page.keyboard.press("Enter");await verifyExplorer(da,"alpha_only","beta_only");
    console.log("PASS first exact cross-store keyboard open, focused entity and receipt after 390/320 fit");
    await page.setViewportSize({width:1440,height:980});await catalogByKeyboard();await addStore(b.dataStoreId);await objectQuery(2);await open(b.dataStoreId).click();await verifyExplorer(db,"beta_only","alpha_only");
    console.log("PASS 390/320 catalog containment, keyboard cross-store exact Explorer selection/focus and receipt scope; same entity ID lands on correct capture");
    await catalogByKeyboard();await objectQuery(1);await show(open(b.dataStoreId));
    await startHeldRead(a.scanId);await addStore(a.dataStoreId);await held();await remove(a.dataStoreId).click();await objectQuery(1);await show(open(b.dataStoreId));await release();await absent(open(a.dataStoreId));await count(1);
    await startHeldRead(a.scanId);await addStore(a.dataStoreId);await held();await project.selectOption(q.id);
    await show(scope.getByText("Catalog isolated store",{exact:true}));await show(results.getByRole("button",{name:"Open isolated.only_here in Explorer for Catalog isolated store"}));
    await release();await absent(open(a.dataStoreId));await absent(open(b.dataStoreId));await count(1);assert.doesNotMatch(await scope.innerText(),new RegExp(shared));
    console.log("PASS catalog stale successful replies cannot populate removed datastore or a different project");
    assert.deepEqual(unexpected,[],"Catalog read-only interaction may use only existing authorized metadata GETs");assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
    console.log("PASS catalog disposable production browser; no source DB/provider calls, external traffic or catalog writes during interaction");
  } finally {await context.close();}
}
