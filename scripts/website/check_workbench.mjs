/** Local browser proof for the public static site; no real DB, provider or external requests. */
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
  ".webp": "image/webp",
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

const titles = {
  capture: "Capture the shape, not the rows.",
  model: "Connect the shape of the whole system.",
  review: "Produce evidence worth reviewing.",
};
async function shot(page, name, locator) {
  if (!output) return;
  const path = join(output, name + ".png");
  await page.evaluate(() => document.fonts.ready);
  if (locator) await page.locator(locator).screenshot({ path, animations: "disabled" });
  else await page.screenshot({ path, animations: "disabled" });
}
async function assertFit(page, width) {
  const dimensions = await page.evaluate(() => ({
    width: document.documentElement.scrollWidth, client: document.documentElement.clientWidth,
    figureWidth: document.querySelector(".architecture-figure")?.getBoundingClientRect().width,
    clipped: [...document.querySelectorAll(".architecture-figure button, .model-render, .stage-detail")]
      .filter(node => {
        const rect = node.getBoundingClientRect();
        return rect.width && rect.height && (rect.left < -1 || rect.right > document.documentElement.clientWidth + 1 || node.scrollWidth > node.clientWidth + 2);
      }).map(node => node.textContent.trim()),
  }));
  assert.equal(dimensions.client, width);
  assert.equal(dimensions.width, width, "page overflow");
  if (dimensions.figureWidth !== undefined) assert.ok(dimensions.figureWidth <= 570, "oversized artwork");
  assert.deepEqual(dimensions.clipped, [], "clipped art or controls");
}
async function open(width, options = {}) {
  const context = await browser.newContext({
    viewport: { width, height: width > 900 ? 900 : 844 },
    ...options,
  });
  const page = await context.newPage();
  const errors = [], remote = [], failed = [], requests = [];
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
  await page.locator(".model-render").evaluate(image => image.decode());
  return {
    page, context, requests,
    verify: () => {
      assert.deepEqual(remote, [], "external requests");
      assert.deepEqual(failed, [], "failed resources");
      assert.deepEqual(errors, [], "browser errors");
    },
  };
}
async function art(page) {
  assert.deepEqual(await page.locator(".model-render").evaluate(image => [image.naturalWidth, image.naturalHeight]), [900, 531]);
  assert.match(await page.locator(".model-render").getAttribute("alt"), /Blender 3D.*no live data or execution/);
  assert.match(await page.locator(".model-render").evaluate(image => image.currentSrc), /\/db-architect\/assets\/architecture-hero\.webp$/);
}
async function stage(page, name) {
  assert.equal(await page.locator(".architecture-figure").getAttribute("data-stage"), name);
  assert.equal(await page.locator(".model-controls [aria-pressed=true]").count(), 1);
  assert.equal(await page.locator('[aria-pressed=true][data-stage-choice]').getAttribute("data-stage-choice"), name);
  assert.equal(await page.locator("#stage-title").textContent(), titles[name]);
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
    await art(page);
    await assertFit(page, width);
    await stage(page, "capture");
    await shot(page, `hero-${width}-top`);
    await shot(page, `artwork-${width}`, ".architecture-figure");
    for (const name of Object.keys(titles)) {
      await page.locator(`[data-stage-choice="${name}"]`).click();
      await stage(page, name);
      await assertFit(page, width);
    }
    await shot(page, `review-${width}`, ".architecture-figure");
    await page.locator("[data-stage-choice=capture]").focus();
    await page.keyboard.press("ArrowLeft");
    await stage(page, "review");
    assert.equal(await page.locator("[data-stage-choice]:focus").getAttribute("data-stage-choice"), "review");
    await page.keyboard.press("Home");
    await stage(page, "capture");
    await page.keyboard.press("ArrowRight");
    await stage(page, "model");
    await page.keyboard.press("End");
    await stage(page, "review");
    await page.keyboard.press("ArrowRight");
    await stage(page, "capture");
    await page.locator("[data-stage-choice=review]").focus();
    await page.keyboard.press("Enter");
    await stage(page, "review");
    assert.equal(requests.length, count, "stage interactions made a resource request");

    // Existing pages, menu and copy retain their behavior.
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
    console.log(`Chromium ${width}px: compact real render, all captions, keyboard, local navigation, clipboard, no external requests PASS`);
  }
  const reduced = await open(390, { reducedMotion: "reduce" });
  await reduced.page.locator("[data-stage-choice=review]").click();
  await stage(reduced.page, "review");
  assert.ok(parseFloat(await reduced.page.locator(".scene-glow-review").evaluate(node => getComputedStyle(node).transitionDuration)) <= .000001);
  assert.ok(parseFloat(await reduced.page.locator(".architecture-figure").evaluate(node => getComputedStyle(node).animationDuration)) <= .000001);
  reduced.verify();
  await reduced.context.close();
  const nojs = await open(320, { javaScriptEnabled: false });
  await art(nojs.page);
  assert.ok(await nojs.page.locator(".model-render").isVisible());
  assert.ok(!(await nojs.page.locator(".model-controls").isVisible()));
  assert.ok(await nojs.page.locator(".no-script").isVisible());
  await assertFit(nojs.page, 320);
  await shot(nojs.page, "nojs-320", ".architecture-figure");
  nojs.verify();
  await nojs.context.close();
  console.log("Reduced motion and readable no-JavaScript Blender illustration PASS");
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
