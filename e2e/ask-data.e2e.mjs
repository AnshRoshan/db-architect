// Run against an isolated synthetic DB Architect instance only.
// ASK_DATA_APP=http://127.0.0.1:3200 CHROMIUM_EXECUTABLE=/path/to/chrome node e2e/ask-data.e2e.mjs
import { chromium } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";

const base = new URL(process.env.ASK_DATA_APP ?? "http://127.0.0.1:3200");
assert.ok(["127.0.0.1","localhost","[::1]"].includes(base.hostname) && base.protocol === "http:", "Use a loopback synthetic test instance only");
const browser = await chromium.launch({ ...(process.env.CHROMIUM_EXECUTABLE ? {executablePath:process.env.CHROMIUM_EXECUTABLE} : {}) });
const context = await browser.newContext({viewport:{width:1440,height:980},reducedMotion:"reduce",colorScheme:"dark"});
const external=[], errors=[], calls=[];
await context.route("**/*",route=>{
  const url=new URL(route.request().url());
  if(url.origin!==base.origin){external.push(url.origin);return route.abort();}
  return route.continue();
});
const page=await context.newPage();
page.on("pageerror",e=>errors.push(e.message));
page.on("request",r=>{const url=new URL(r.url());if(url.pathname.startsWith("/api/"))calls.push(`${r.method()} ${url.pathname}`);});
const timeout=30000;
async function shown(locator){await locator.waitFor({state:"visible",timeout});}
async function withText(locator,text){await shown(locator.filter({hasText:text}));}
const scope=page.getByLabel("Ask Data scope");
const answer=page.getByLabel("Ask Data answer");
const screenDir=process.env.ASK_DATA_SCREEN_DIR;
async function capture(name){
  if(!screenDir)return;
  await fs.mkdir(screenDir,{recursive:true});
  await page.evaluate(()=>window.scrollTo(0,0));
  await page.screenshot({path:path.join(screenDir,name+".png"),animations:"disabled"});
}
try {
  await page.goto(new URL("/app#ask-data",base).href);
  await page.getByRole("button",{name:"Explore the demo workspace"}).click({timeout});
  await withText(scope,"commerce-core");
  await shown(page.getByRole("heading",{name:"Ask Data",exact:true}));
  await capture("ask-data-initial");
  const before=calls.length;
  await page.getByLabel("Data question").fill("Count rows in sales.orders");
  await page.getByRole("button",{name:"Ask",exact:true}).click();
  await withText(answer,"SQL proposed · not executed");
  assert.match(await page.getByLabel("SQL proposal").innerText(), /FROM "sales"\."orders";/);
  assert.equal(await page.getByRole("button",{name:"Run sample",exact:true}).count(),0);
  await capture("ask-data-count");
  await page.getByRole("button",{name:/Group by a field/}).click();
  await page.getByLabel("Captured entity").selectOption({label:"sales.orders · table"});
  await page.getByLabel("Group by").selectOption("status");
  await page.getByRole("button",{name:"Prepare answer"}).click();
  await withText(answer,"Count rows by status");
  assert.match(await page.getByLabel("SQL proposal").innerText(),/GROUP BY "status"[\s\S]*LIMIT 25/);
  await capture("ask-data-grouped");
  await page.getByLabel("Data question").fill("Run SELECT * FROM sales.orders");
  await page.getByRole("button",{name:"Ask",exact:true}).click();
  await withText(answer,"Execution is not available");
  assert.equal(await page.getByLabel("SQL proposal").count(),0);

  // Explicit sample execution is purely client-side, over fixed fictional rows.
  await page.getByRole("button",{name:"Synthetic practice",exact:true}).click();
  await shown(page.getByText("No result yet.",{exact:false}));
  assert.equal(await page.getByLabel("Synthetic result").count(),0);
  assert.doesNotMatch(await scope.innerText(),/commerce-core/);
  await page.getByRole("button",{name:"Run sample",exact:true}).click();
  await withText(page.getByLabel("Synthetic result"),"5");
  await page.getByRole("button",{name:/How many units by category/}).click();
  assert.equal(await page.getByLabel("Synthetic result").count(),0);
  await page.getByRole("button",{name:"Run sample",exact:true}).click();
  await withText(page.getByLabel("Synthetic result"),"Pen");
  assert.match(await page.getByLabel("Synthetic result").innerText(),/Pen\s+7/);
  await capture("ask-data-practice");
  assert.equal(calls.length,before,"Questions and practice must not make API calls");

  // Switching captured source resets results instead of re-using previous facts.
  await page.getByRole("button",{name:"Captured schema",exact:true}).click();
  await page.getByLabel("Data question").fill("Describe sales.orders");
  await page.getByRole("button",{name:"Ask",exact:true}).click();
  await withText(answer,"Columns in sales.orders");
  const mongo = await page.getByLabel("Select schema version").locator("optgroup[label='commerce-content'] option").first().getAttribute("value");
  assert.ok(mongo);
  await page.getByLabel("Select schema version").selectOption(mongo);
  await withText(scope,"commerce-content");
  assert.equal(await answer.count(),0,"Changing source must discard previous answer");
  await page.getByLabel("Data question").fill("Summarize this schema");
  await page.getByRole("button",{name:"Ask",exact:true}).click();
  await withText(answer,"Captured data inventory");
  assert.doesNotMatch(await answer.innerText(),/sales\.orders/);
  await capture("ask-data-mongo");

  // Restore relational fixture and check both theme/viewport combinations.
  const sql = await page.getByLabel("Select schema version").locator("optgroup[label='commerce-core'] option").first().getAttribute("value");
  assert.ok(sql);
  await page.getByLabel("Select schema version").selectOption(sql);
  await withText(scope,"commerce-core");
  await page.getByLabel("Data question").fill("Count rows by status in sales.orders");
  await page.getByRole("button",{name:"Ask",exact:true}).click();
  await withText(answer,"Count rows by status");
  await page.evaluate(()=>localStorage.setItem("theme","light"));
  await page.reload();
  await withText(scope,"commerce-core");
  await page.getByLabel("Data question").fill("Count rows by status in sales.orders");
  await page.getByRole("button",{name:"Ask",exact:true}).click();
  await withText(answer,"Count rows by status");
  assert.equal(await page.evaluate(()=>document.documentElement.classList.contains("light")),true);
  await capture("ask-data-light");
  for(const width of [390,320]){
    await page.setViewportSize({width,height:844});
    await page.waitForTimeout(400);
    await shown(answer);await capture(`ask-data-${width}`);
    const overflow=await page.evaluate(()=>({
      viewport:innerWidth,scroll:document.documentElement.scrollWidth,
      elements:[...document.querySelectorAll("body *")].map(el=>({el,rect:el.getBoundingClientRect()})).filter(x=>x.rect.right>innerWidth+2&&x.rect.width>0).slice(0,15).map(x=>({tag:x.el.tagName,class:String(x.el.className).slice(0,100),right:Math.round(x.rect.right),width:Math.round(x.rect.width)}))
    }));
    assert.ok(overflow.scroll<=width,`Unexpected horizontal overflow at ${width}: ${JSON.stringify(overflow)}`);
  }
  assert.ok(!calls.some(c=>/\/api\/v1\/(ai|transform|connections)(\/|$)/.test(c)), "No provider, preview or connection endpoint should be called");
  assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  console.log("PASS real demo browser: metadata answers, quoted plans, refusals, explicit synthetic totals, no question/practice API calls, source switch resets, dark/light 1440/390/320.");
} finally {await browser.close();}
