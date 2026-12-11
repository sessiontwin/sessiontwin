/**
 * AN UNKNOWN ROUTE IS A ROOM THAT SAYS SO.
 *
 * Before: `<Route path="*" element={<HardNav to="/" />} />` (App.jsx). A
 * founder who mistyped `/os/brief` or followed a stale link was bounced to
 * the marketing landing with no word — measured 2026-09-17: /does-not-exist
 * ended at `/` showing "THE OFFICE / The company. Not the model." The same
 * bounce swallowed `/pricing`, whose only meaning is the landing's `#bill`
 * anchor.
 *
 * After: the address stays, the page says "This room does not exist." in
 * the office's own paper look, and the one door offered is /os.
 * `/pricing` goes to `/#bill`, the fragment intact.
 *
 * The rendering is measured in Chromium against a real Vite; the routing
 * table is pinned in source so that a refactor that quietly restores the
 * bounce is named.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { startVite, launchBrowser, DESKTOP, PHONE, ROOT } from "./browser-harness.js";

const app = readFileSync(join(ROOT, "src/App.jsx"), "utf8");

describe("the routing table", () => {
  it("no longer bounces every unknown path to the landing", () => {
    assert.doesNotMatch(app, /path="\*" element=\{<HardNav to="\/" \/>\}/, "the silent bounce is back");
    assert.match(app, /path="\*" element=\{<NotFound \/>\}/);
  });
  it("/pricing means the landing's #bill anchor", () => {
    assert.match(app, /path="\/pricing" element=\{<HardNav to="\/#bill" \/>\}/);
    const landing = readFileSync(join(ROOT, "public/clearline-landing-v4.html"), "utf8");
    assert.match(landing, /id="bill"/, "the anchor /pricing points at must exist on the live landing");
  });
});

describe("in a browser", () => {
  let vite;
  let browser;
  before(async () => {
    vite = await startVite();
    browser = await launchBrowser();
  }, { timeout: 90_000 });
  after(async () => {
    await browser?.close().catch(() => {});
    vite?.close();
  });

  for (const [name, device] of [["desktop", DESKTOP], ["phone", PHONE]]) {
    it(`an unknown path renders the 404 room, keeps the address, and opens on /os (${name})`, async () => {
      const ctx = await browser.newContext(device);
      const page = await ctx.newPage();
      try {
        await page.goto(`${vite.base}/this-room-is-not-here`, { waitUntil: "networkidle", timeout: 45_000 });
        await page.waitForSelector('[data-status="404"]', { timeout: 20_000 });
        assert.equal(new URL(page.url()).pathname, "/this-room-is-not-here", "the address must stay — a bounce is not a 404");
        const text = await page.locator('[data-status="404"]').innerText();
        assert.match(text, /This room does not exist\./);
        assert.match(text, /\/this-room-is-not-here/, "the page names the address the user typed");
        const door = page.locator('[data-status="404"] a', { hasText: /Go to the office/ });
        assert.equal(await door.count(), 1);
        assert.equal(await door.getAttribute("href"), "/os");
        // The office's look, not a browser default: the paper, the display face.
        const look = await page.evaluate(() => ({
          bg: getComputedStyle(document.querySelector(".lost-room")).backgroundColor,
          font: getComputedStyle(document.querySelector(".lost-room h1")).fontFamily,
          title: document.title,
        }));
        assert.equal(look.bg, "rgb(243, 238, 227)", "the 404 room is on the paper");
        assert.match(look.font, /Bangers/, "the headline wears the display face");
        assert.match(look.title, /Not found/);
        const box = await door.boundingBox();
        assert.ok(box && box.width > 0 && box.y + box.height <= device.viewport.height, "the door is on screen without scrolling");
      } finally {
        await ctx.close();
      }
    });
  }

  it("/pricing lands on the landing's #bill", async () => {
    const ctx = await browser.newContext(DESKTOP);
    const page = await ctx.newPage();
    try {
      await page.goto(`${vite.base}/pricing`, { waitUntil: "domcontentloaded", timeout: 45_000 });
      await page.waitForFunction(() => location.hash === "#bill", null, { timeout: 20_000 });
      const u = new URL(page.url());
      assert.equal(u.pathname, "/");
      assert.equal(u.hash, "#bill");
    } finally {
      await ctx.close();
    }
  });
});
