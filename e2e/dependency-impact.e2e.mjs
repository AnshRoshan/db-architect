// Actual production browser against a disposable loopback synthetic demo only.
// IMPACT_APP=http://127.0.0.1:3200 CHROMIUM_EXECUTABLE=/path/to/chrome node e2e/dependency-impact.e2e.mjs
import { chromium } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";

const base=new URL(process.env.IMPACT_APP??"http://127.0.0.1:3200");
assert.ok(["127.0.0.1","localhost","[::1]"].includes(base.hostname)&&base.protocol==="http:","Use only a loopback synthetic test instance");
const browser=await chromium.launch(process.env.CHROMIUM_EXECUTABLE?{executablePath:process.env.CHROMIUM_EXECUTABLE}:{});
const context=await browser.newContext({viewport:{width:1440,height:980},reducedMotion:"reduce",colorScheme:"dark"});
const external=[],errors=[],calls=[];
await context.route("**/*",route=>{const url=new URL(route.request().url());if(url.origin!==base.origin){external.push(url.origin);return route.abort();}return route.continue();});
const page=await context.newPage();
page.on("pageerror",e=>errors.push(e.message));
page.on("request",r=>{const u=new URL(r.url());if(u.pathname.startsWith("/api/"))calls.push(`${r.method()} ${u.pathname}`);});
const timeout=30000,impact=page.getByLabel("Dependency and change impact"),direct=page.getByLabel("Direct declared relationships"),selectedPath=page.getByLabel("Selected declared path");
const search=page.getByLabel("Search tables and fields…"),impactTab=page.getByRole("tab",{name:"Impact",exact:true});
async function shown(locator){await locator.waitFor({state:"visible",timeout});}
async function withText(locator,text){await shown(locator.filter({hasText:text}));}
async function entity(query,short){
  await search.fill(query);
  await page.getByRole("button",{name:new RegExp(`^${short}`)}).click({timeout});
  await shown(page.getByRole("heading",{name:short,exact:true}));
}
const screenDir=process.env.IMPACT_SCREEN_DIR;
async function capture(name,fullPage=false){
  if(!screenDir)return;
  await fs.mkdir(screenDir,{recursive:true});
  await page.evaluate(()=>window.scrollTo(0,0));
  await page.screenshot({path:path.join(screenDir,name+".png"),animations:"disabled",fullPage});
}
async function openUserImpact(){
  await entity("auth.users","users");
  await impactTab.click();
  await withText(impact,"commerce-core");
  await withText(impact,"auth.users");
}
try{
  await page.goto(new URL("/app#explorer",base).href);
  await page.getByRole("button",{name:"Explore the demo workspace"}).click({timeout});
  await shown(search);await entity("auth.users","users");
  const before=calls.length;
  await impactTab.click();
  await withText(impact,"Captured metadata only");await withText(impact,"commerce-core");
  await withText(direct,"sales.orders");
  await withText(direct,"user_id");
  await withText(impact.getByLabel("Detected declared cycles"),"auth.users");
  await withText(impact.getByLabel("Detected declared cycles"),"billing.subscriptions");
  await impact.getByRole("button",{name:"Inspect path to sales.order_items"}).click();
  await withText(selectedPath,"2 hops");
  await withText(selectedPath,"sales.orders");
  await withText(selectedPath,"sales.order_items");
  await withText(selectedPath,"One shortest declared path");
  await withText(impact,"not transitive column lineage");
  await capture("impact-dark",true);
  await page.setViewportSize({width:1280,height:900});await page.waitForTimeout(300);
  await shown(impact);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),"Unexpected desktop impact overflow at 1280");
  await page.setViewportSize({width:1440,height:980});
  await impact.getByRole("button",{name:/^References:/}).click();
  await withText(direct,"billing.subscriptions");
  await withText(direct,"primary_subscription_id");
  await withText(impact,"Only exact declared relationship entries");
  // Changing entities keeps the Impact lens, resets path selection.
  await entity("catalog.categories","categories");
  await withText(impact,"catalog.categories");
  await withText(impact.getByLabel("Detected declared cycles"),"Self-reference");
  await impact.getByRole("button",{name:/^References:/}).click();
  await withText(direct,"parent_id");
  await withText(direct,"Self-reference");
  assert.equal(await selectedPath.count(),0);
  assert.equal(calls.length,before,"Impact selection, paths and cycles must not make API calls");
  const versions=page.getByLabel("Select schema version");
  const mongo=await versions.locator("optgroup[label='commerce-content'] option").first().getAttribute("value");
  const pg=await versions.locator("optgroup[label='commerce-core'] option").first().getAttribute("value");
  assert.ok(mongo&&pg);
  await versions.selectOption(mongo);
  await shown(search);await entity("product_reviews","product_reviews");
  assert.equal(await impact.count(),0,"Previous capture impact must be cleared");
  await impactTab.click();await withText(impact,"commerce-content");
  const mongoCalls=calls.length;
  await withText(impact.getByLabel("Non-authoritative links"),"Inferred · sample");
  await withText(impact.getByLabel("Non-authoritative links"),"productId");
  await withText(impact,"No other captured entity reached");
  assert.doesNotMatch(await impact.innerText(),/auth\.users|catalog\.categories|Trail shoe|SKU-1000|Great grip|0f8fad5b/);
  await impact.getByRole("button",{name:/^References:/}).click();
  await withText(impact,"No other captured entity reached");
  assert.equal(calls.length,mongoCalls,"Inferred links and direction must not dispatch API calls");
  await versions.selectOption(pg);
  await shown(search);
  await openUserImpact();
  const afterScope=calls.length;
  for(const width of [390,320]){
    await page.setViewportSize({width,height:844});await page.waitForTimeout(400);
    await shown(impact);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`Unexpected horizontal overflow at ${width} dark`);
    if(width===390)await capture("impact-mobile-dark",true);
  }
  assert.equal(calls.length,afterScope);
  await page.setViewportSize({width:1440,height:980});
  await page.evaluate(()=>localStorage.setItem("theme","light"));
  await page.reload();await shown(search);
  assert.equal(await impact.count(),0,"Reload must not restore dependency path state");
  assert.equal(await page.evaluate(()=>document.documentElement.classList.contains("light")),true);
  await openUserImpact();
  await impact.getByRole("button",{name:"Inspect path to sales.order_items"}).click();
  await withText(selectedPath,"2 hops");
  await capture("impact-light",true);
  const lightCalls=calls.length;
  for(const width of [390,320]){
    await page.setViewportSize({width,height:844});await page.waitForTimeout(400);
    await shown(impact);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`Unexpected horizontal overflow at ${width} light`);
    if(width===390)await capture("impact-mobile-light",true);
  }
  assert.equal(calls.length,lightCalls);
  assert.ok(!calls.some(c=>/\/api\/v1\/(ai|transform|migrations|connections|ask-data)(\/|$)/.test(c)));
  assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  console.log("PASS real dependency impact browser: exact captured direction, direct and two-hop declared mappings, cycles/self-reference, inferred separated, source/reload reset, no sample-value echo or impact API/provider calls, dark/light 1440/390/320 and dark desktop 1280.");
}finally{await browser.close();}
