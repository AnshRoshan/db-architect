/** Local browser proof for the static project site (no app, source DB, or external requests). */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { dirname, join, resolve, sep, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../website");
const prefix = "/db-architect/";
const mime = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".ttf": "font/ttf",
};
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, "http://127.0.0.1");
    assert.ok(url.pathname.startsWith(prefix));
    const path = resolve(root, decodeURIComponent(url.pathname.slice(prefix.length)) || "index.html");
    assert.ok(path.startsWith(root + sep));
    const info = await stat(path);
    assert.ok(info.isFile());
    response.writeHead(200, { "Content-Type": mime[extname(path)] || "application/octet-stream" });
    createReadStream(path).pipe(response);
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}${prefix}`;
const output = process.env.WORKBENCH_SCREENSHOTS;
if (output) await mkdir(output, { recursive: true });
let browser;

const expected = {
  "sales.orders": { counts: [1, 1, 1], incoming: ["sales.order_items→sales.orders"], outgoing: ["sales.orders→auth.users"] },
  "auth.users": { counts: [2, 0, 0], incoming: ["sales.orders→auth.users", "sales.order_items→sales.orders→auth.users"], outgoing: [] },
  "catalog.products": { counts: [1, 0, 1], incoming: ["sales.order_items→catalog.products"], outgoing: [] },
  "sales.order_items": { counts: [0, 3, 0], incoming: [], outgoing: ["sales.order_items→catalog.products", "sales.order_items→sales.orders", "sales.order_items→sales.orders→auth.users"] },
};
const normalize = text => text.replace(/\s+/g, "");
async function shot(page, name, locator) {
  if (!output) return;
  const path = join(output, name + ".png");
  await page.evaluate(() => document.fonts.ready);
  if (locator) await page.locator(locator).screenshot({ path, animations: "disabled" });
  else await page.screenshot({ path, animations: "disabled" });
}
async function assertFit(page, width) {
  const dimensions = await page.evaluate(() => ({
    width: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
    clipped: [...document.querySelectorAll(".product-workbench button:not([disabled]), .wb-node, .wb-mobile-picker select, .wb-path-row, .wb-inspector, .wb-review-summary")]
      .filter(node => {
        const rect = node.getBoundingClientRect();
        return rect.width && rect.height && (rect.left < -1 || rect.right > document.documentElement.clientWidth + 1 || node.scrollWidth > node.clientWidth + 2);
      }).map(node => node.textContent.trim()),
  }));
  assert.equal(dimensions.client, width);
  assert.equal(dimensions.width, width, "page overflow");
  assert.deepEqual(dimensions.clipped, [], "clipped workbench content");
}
async function open(width, options = {}) {
  const context = await browser.newContext({
    viewport: { width, height: width > 900 ? 900 : 844 },
    ...options,
  });
  const page = await context.newPage();
  const errors = [], remote = [], failed = [], requests = [];
  // Explicitly block everything except the test server; this is not a real database.
  await context.route("**/*", route => {
    const address = route.request().url();
    if (!address.startsWith(base)) {
      remote.push(address);
      return route.abort();
    }
    requests.push(address);
    return route.continue();
  });
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  page.on("response", response => { if (response.status() >= 400) failed.push(response.url()); });
  await page.goto(base, { waitUntil: "networkidle" });
  await page.evaluate(() => document.fonts.ready);
  return {
    page, context, requests,
    verify: () => {
      assert.deepEqual(remote, [], "external requests");
      assert.deepEqual(failed, [], "failed resources");
      assert.deepEqual(errors, [], "browser errors");
    },
  };
}
async function stage(page, name) {
  await page.locator(`#wb-tab-${name}`).click();
  assert.equal(await page.locator(".product-workbench").getAttribute("data-stage"), name);
  assert.equal(await page.locator(".wb-tabs [aria-selected=true]").count(), 1);
  assert.equal(await page.locator(".wb-panel:visible").getAttribute("id"), "wb-panel-" + name);
}
async function selection(page, name, width) {
  await stage(page, "schema");
  if (width <= 640) await page.locator("#wb-entity-select").selectOption(name);
  else await page.locator(`.wb-sidebar [data-wb-select="${name}"]`).click();
  assert.equal(await page.locator("#wb-selected-name").textContent(), name);
  assert.equal(await page.locator("#wb-entity-select").inputValue(), name);
  assert.deepEqual(await page.locator('[data-wb-select][aria-pressed=true]').evaluateAll(nodes => nodes.map(node => node.dataset.wbSelect)), [name, name]);
  await assertFit(page, width);
}
async function impact(page, name, width) {
  const fixture = expected[name];
  await stage(page, "impact");
  assert.equal(await page.locator("#wb-impact-name").textContent(), name);
  for (const [i, direction] of ["incoming", "outgoing"].entries()) {
    await page.locator(`[data-wb-direction="${direction}"]`).click();
    assert.equal(await page.locator("#wb-" + direction).textContent(), fixture.counts[i] + " reached");
    const paths = (await page.locator(".wb-path-chain").allTextContents()).map(normalize).sort();
    assert.deepEqual(paths, [...fixture[direction]].sort());
    assert.equal(await page.locator(".wb-path-empty").count(), paths.length ? 0 : 1);
    assert.equal(await page.locator(".wb-path-row").count(), fixture.counts[i]);
    if (name === "auth.users" && direction === "incoming") {
      assert.equal(await page.locator(".wb-path-row[data-kind=transitive]").count(), 1);
    }
    await assertFit(page, width);
  }
  const info = await page.locator("#wb-impact-inferred").textContent();
  assert.ok(info.includes(fixture.counts[2] ? "not traversed" : "No inferred mapping"));
  await page.locator('[data-wb-direction="incoming"]').click();
}
async function review(page, name, width) {
  await stage(page, "review");
  assert.equal(await page.locator("#wb-review-name").textContent(), name + ".id");
  for (const [i, kind] of ["incoming", "outgoing", "inferred"].entries()) {
    assert.equal(await page.locator("#wb-review-" + kind).textContent(), String(expected[name].counts[i]));
  }
  assert.match(await page.locator("#wb-panel-review").textContent(), /No migration generated or executed here/);
  await assertFit(page, width);
}

try {
  browser = await chromium.launch({
    ...(process.env.CHROMIUM_EXECUTABLE ? { executablePath: process.env.CHROMIUM_EXECUTABLE } : {}),
    headless: true,
    args: ["--disable-dev-shm-usage"],
  });
  for (const width of [1440, 1024, 390, 320]) {
    const { page, context, verify, requests } = await open(width);
    const count = requests.length;
    await assertFit(page, width);
    assert.equal(await page.locator("#wb-selected-name").textContent(), "sales.orders");
    assert.ok((await page.locator(".wb-graph").getAttribute("aria-describedby"))?.length);
    await shot(page, `hero-${width}-top`);
    await shot(page, `schema-${width}`, ".product-workbench");

    // Keyboard tabs wrap in either direction; Home/End follow the WAI-ARIA pattern.
    await page.locator("#wb-tab-schema").focus();
    await page.keyboard.press("ArrowLeft");
    assert.equal(await page.locator("[role=tab]:focus").getAttribute("id"), "wb-tab-review");
    await page.keyboard.press("Home");
    assert.equal(await page.locator("[role=tab]:focus").getAttribute("id"), "wb-tab-schema");
    await page.keyboard.press("ArrowRight");
    assert.equal(await page.locator("[role=tab]:focus").getAttribute("id"), "wb-tab-impact");
    await page.keyboard.press("End");
    assert.equal(await page.locator("[role=tab]:focus").getAttribute("id"), "wb-tab-review");
    await page.keyboard.press("ArrowRight");
    assert.equal(await page.locator("[role=tab]:focus").getAttribute("id"), "wb-tab-schema");

    // Every actual sample entity is exercised against independent path/count expectations.
    for (const name of Object.keys(expected)) {
      await selection(page, name, width);
      await impact(page, name, width);
      await review(page, name, width);
    }
    await stage(page, "schema");
    await page.locator('[data-wb-node="auth.users"]').click();
    assert.equal(await page.locator("#wb-selected-name").textContent(), "auth.users");
    assert.match(await page.locator("#wb-selection-status").textContent(), /Selected auth.users/);
    await page.locator('[data-wb-node="sales.orders"]').click();
    await page.locator("#wb-panel-schema [data-wb-go=impact]").click();
    assert.equal(await page.locator("#wb-tab-impact").getAttribute("aria-selected"), "true");
    await shot(page, `impact-${width}`, ".product-workbench");
    await page.locator("#wb-panel-impact [data-wb-go=review]").click();
    await shot(page, `review-${width}`, ".product-workbench");
    await page.locator("#wb-panel-review [data-wb-go=impact]").click();
    assert.equal(await page.locator("#wb-tab-impact").getAttribute("aria-selected"), "true");
    assert.equal(requests.length, count, "workbench interactions made a resource request");

    // Existing website routes, mobile menu and local setup copy retain their behavior.
    if (width <= 640) {
      await page.locator(".mobile-nav summary").click();
      assert.ok(await page.locator(".mobile-nav").evaluate(node => node.open));
      await page.keyboard.press("Escape");
      assert.ok(!(await page.locator(".mobile-nav").evaluate(node => node.open)));
      await page.locator(".mobile-nav summary").click();
      await page.locator(".mobile-nav a[href='architecture.html']").click();
    } else {
      await page.locator(".main-nav a[href='architecture.html']").click();
    }
    await page.waitForURL(base + "architecture.html");
    await assertFit(page, width);
    await page.goto(base + "start.html");
    await assertFit(page, width);
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const button = page.locator("[data-copy]").first();
    const id = await button.getAttribute("data-copy");
    await button.click();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), (await page.locator("#" + id).textContent()).trim());
    verify();
    await context.close();
    console.log(`Chromium ${width}px: layout, every declared/reverse path, separate inferred evidence, keyboard, navigation, clipboard, zero external requests PASS`);
  }
  const reduced = await open(390, { reducedMotion: "reduce" });
  await stage(reduced.page, "impact");
  assert.match(await reduced.page.locator(".wb-path-row").first().evaluate(node => getComputedStyle(node).animationDuration), /^(?:0s|1e-06s|0\.000001s)$/);
  reduced.verify();
  await reduced.context.close();
  const nojs = await open(320, { javaScriptEnabled: false });
  assert.ok(await nojs.page.locator(".wb-graph").isVisible());
  assert.ok(!(await nojs.page.locator(".wb-tabs").isVisible()));
  assert.ok(await nojs.page.locator(".wb-noscript").isVisible());
  assert.equal(await nojs.page.locator(".wb-node:disabled").count(), 4);
  await assertFit(nojs.page, 320);
  await shot(nojs.page, "nojs-320", ".product-workbench");
  nojs.verify();
  await nojs.context.close();
  console.log("Reduced motion and no-JavaScript local schema fallback PASS");
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
