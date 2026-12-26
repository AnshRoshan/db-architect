// Actual production browser against disposable loopback application metadata only.
// MIGRATION_IMPACT_APP=http://127.0.0.1:3200 CHROMIUM_EXECUTABLE=/path/to/chrome node e2e/migration-impact.e2e.mjs
import { chromium } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
const base=new URL(process.env.MIGRATION_IMPACT_APP??"http://127.0.0.1:3200");
assert.ok(["127.0.0.1","localhost","[::1]"].includes(base.hostname)&&base.protocol==="http:","Use only a loopback synthetic test instance");
const browser=await chromium.launch(process.env.CHROMIUM_EXECUTABLE?{executablePath:process.env.CHROMIUM_EXECUTABLE}:{});
const context=await browser.newContext({viewport:{width:1440,height:980},reducedMotion:"reduce",colorScheme:"dark"});
const external=[],errors=[],calls=[];
await context.route("**/*",route=>{const url=new URL(route.request().url());if(url.origin!==base.origin){external.push(url.origin);return route.abort();}return route.continue();});
const page=await context.newPage();
page.on("pageerror",e=>errors.push(e.message));
page.on("request",r=>{const u=new URL(r.url());if(u.pathname.startsWith("/api/"))calls.push(`${r.method()} ${u.pathname}`);});
const timeout=30000,review=page.getByLabel("Migration change impact review"),unavailable=page.getByLabel("Migration impact review unavailable");
const sourceSelect=page.getByLabel("Source",{exact:true}),targetSelect=page.getByLabel("Target",{exact:true});
async function shown(l){await l.waitFor({state:"visible",timeout});}
async function withText(l,text){await shown(l.filter({hasText:text}));}
const shotDir=process.env.MIGRATION_IMPACT_SCREEN_DIR;
async function shot(name){
  if(!shotDir)return;
  await fs.mkdir(shotDir,{recursive:true});
  await page.evaluate(()=>window.scrollTo(0,0));
  await page.screenshot({path:path.join(shotDir,name+".png"),animations:"disabled",fullPage:true});
}
const beforeSQL=`CREATE TABLE auth.users(id integer PRIMARY KEY, status text);
CREATE TABLE sales.orders(id integer PRIMARY KEY, user_id integer REFERENCES auth.users(id));
CREATE TABLE sales.items(id integer PRIMARY KEY, order_id integer REFERENCES sales.orders(id));
CREATE TABLE catalog.products(id integer PRIMARY KEY);`;
const afterSQL=`CREATE TABLE auth.users(id integer PRIMARY KEY, status varchar(20));
CREATE TABLE sales.orders(id integer PRIMARY KEY, user_id integer REFERENCES auth.users(id));
CREATE TABLE sales.items(id integer PRIMARY KEY, order_id integer);
CREATE TABLE catalog.products(id integer PRIMARY KEY, note text);`;
async function compare(){
  const response=page.waitForResponse(r=>new URL(r.url()).pathname==="/api/v1/diffs"&&r.request().method()==="POST");
  await page.getByRole("button",{name:"Compare",exact:true}).click();
  const result=await response;assert.equal(result.status(),200);
  return await result.json();
}
async function pickPair(source,target){
  await sourceSelect.selectOption(source);await targetSelect.selectOption(target);
  // Verify the user-visible actual selection before dispatching Compare.
  await page.waitForFunction(({source,target})=>document.querySelector('select[aria-label="Source"]')?.value===source&&document.querySelector('select[aria-label="Target"]')?.value===target,{source,target},{timeout});
}
function bounded(promise,label){
  let timer;
  return Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error(label)),timeout);})]).finally(()=>clearTimeout(timer));
}
async function checkImpact(){
  await withText(review,"Before · source");await withText(review,"After · target");
  await withText(review,"Fixture before");await withText(review,"Fixture after");
  await review.getByRole("button",{name:"Review impact for auth.users"}).click();
  await withText(review.getByLabel("before direct dependents"),"sales.orders");
  await withText(review.getByLabel("before direct dependents"),"user_id");
  await withText(review.getByLabel("before indirect paths"),"sales.items");
  await withText(review.getByLabel("after direct dependents"),"sales.orders");
  assert.equal(await review.getByLabel("after indirect paths").count(),0);
  await withText(review,"not affected rows");
}
try{
  await page.goto(new URL("/app#diff-migrate",base).href);
  await page.getByRole("button",{name:"Explore the demo workspace"}).click({timeout});
  await shown(sourceSelect);
  // Fixture setup uses only existing app endpoints and synthetic metadata DDL
  // imports (never source database execution or a live connection).
  const ids=await page.evaluate(async({beforeSQL,afterSQL})=>{
    async function post(url,body){const r=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});if(!r.ok)throw new Error("Synthetic fixture setup failed: "+r.status);return r.json();}
    const project=(await post("/api/v1/projects",{name:"Migration impact synthetic fixture",engine:"postgres"})).project.id;
    const a=await post("/api/v1/import",{projectId:project,filename:"impact_v1.sql",label:"Fixture before",storeName:"Impact fixture store",engine:"postgres",content:beforeSQL});
    const b=await post("/api/v1/import",{projectId:project,filename:"impact_v2.sql",label:"Fixture after",dataStoreId:a.dataStoreId,engine:"postgres",content:afterSQL});
    const c=await post("/api/v1/import",{projectId:project,filename:"other.sql",label:"Other capture",storeName:"Other fixture store",engine:"postgres",content:afterSQL});
    return {project,source:a.scanId,target:b.scanId,other:c.scanId,store:a.dataStoreId,targetStore:b.dataStoreId,otherStore:c.dataStoreId};
  },{beforeSQL,afterSQL});
  assert.ok(ids.project&&ids.source&&ids.target&&ids.other);
  assert.equal(ids.store,ids.targetStore);assert.notEqual(ids.store,ids.otherStore);
  await page.reload();
  await page.getByLabel("Select project").selectOption(ids.project);
  await shown(sourceSelect);
  await pickPair(ids.source,ids.target);
  const before=calls.length;
  const result=await compare();
  assert.equal(result.source.id,ids.source);assert.equal(result.target.id,ids.target);assert.equal(result.impactReview.status,"ready");
  await checkImpact();
  assert.equal(result.impactReview.scope.storeId,ids.store);assert.equal(result.impactReview.scope.source.scanId,ids.source);assert.equal(result.impactReview.scope.target.scanId,ids.target);
  assert.deepEqual(calls.slice(before),["POST /api/v1/diffs"],"Compare plus impact selection must be one existing request");
  await shot("migration-impact-dark");
  // Invalid cross-store comparison retains ordinary diff but refuses impact.
  await targetSelect.selectOption(ids.other);assert.equal(await review.count(),0);
  const cross=await compare();assert.ok(cross.diff);assert.equal(cross.impactReview.reason,"different_store");
  await withText(unavailable,"same attached datastore");
  // A delayed Compare response must not attach results to a changed selector.
  let release,heldResolve,finishedResolve;
  const held=new Promise(r=>heldResolve=r),gate=new Promise(r=>release=r),finished=new Promise(r=>finishedResolve=r);
  const pattern="**/api/v1/diffs";
  await page.route(pattern,async route=>{
    assert.equal(new URL(route.request().url()).origin,base.origin);
    const response=await route.fetch();
    heldResolve();await gate;
    await route.fulfill({response});finishedResolve();
  });
  await targetSelect.selectOption(ids.target);
  await page.getByRole("button",{name:"Compare",exact:true}).click();
  try{
    await bounded(held,"Delayed Compare fixture was not reached");await targetSelect.selectOption(ids.other);
    assert.equal(await review.count(),0);
  }finally{release();}
  await bounded(finished,"Delayed Compare fixture did not finish");await page.unroute(pattern);await page.waitForTimeout(300);
  assert.equal(await review.count(),0,"Delayed comparison cannot show previous target");
  assert.equal(await unavailable.count(),0,"Delayed response cannot attach an unavailable result either");
  await targetSelect.selectOption(ids.target);
  await compare();await checkImpact();
  // Generate is the existing review-only proposal workflow, not the impact
  // action. It creates only a synthetic metadata artifact; no DDL is executed.
  const generateResponse=page.waitForResponse(r=>new URL(r.url()).pathname==="/api/v1/migrations"&&r.request().method()==="POST");
  await page.getByRole("button",{name:"Generate",exact:true}).click();
  const generated=await generateResponse;assert.equal(generated.status(),201);
  await shown(page.getByText("UP migration",{exact:true}));
  assert.equal(await review.count(),0);assert.equal(await unavailable.count(),0);
  await compare();await checkImpact();
  const mobileCalls=calls.length;
  for(const width of [390,320]){
    await page.setViewportSize({width,height:844});await page.waitForTimeout(350);
    await shown(review);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`Impact overflow ${width} dark`);
    if(width===390)await shot("migration-impact-mobile-dark");
  }
  assert.equal(calls.length,mobileCalls);
  await page.setViewportSize({width:1440,height:980});
  await page.evaluate(()=>localStorage.setItem("theme","light"));await page.reload();
  await page.getByLabel("Select project").selectOption(ids.project);await shown(sourceSelect);
  await pickPair(ids.source,ids.target);
  assert.equal(await review.count(),0,"Reload does not restore impact");
  assert.equal(await page.evaluate(()=>document.documentElement.classList.contains("light")),true);
  await compare();await checkImpact();await shot("migration-impact-light");
  for(const width of [390,320]){
    await page.setViewportSize({width,height:844});await page.waitForTimeout(350);
    await shown(review);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`Impact overflow ${width} light`);
    if(width===390)await shot("migration-impact-mobile-light");
  }
  assert.ok(!calls.some(c=>/\/api\/v1\/(ai|transform|connections|ask-data|scans)$/.test(c)));
  assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  console.log("PASS real migration impact browser: same-store captured before/after direct and indirect evidence, one existing Compare request, cross-store and stale response refusal, review-only generation independent, reload reset, dark/light desktop/mobile, no source/provider/external calls.");
}catch(error){if(shotDir)await shot("migration-impact-failure");throw error;}finally{await browser.close();}
