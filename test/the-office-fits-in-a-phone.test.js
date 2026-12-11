/**
 * THE OFFICE FITS IN A PHONE.
 *
 * Measured 2026-09-17 at 390×844 on /os?demo=1, before this file existed:
 *
 *   .rail        position: fixed, y 478 → 832, height 354 — 42% of the viewport
 *   scrollHeight 844 = innerHeight — the page did not scroll
 *   main.main    height 333, scrollHeight 3814 — a box scrolling inside itself
 *   Approve      boundingBox top 1162 — under Elena's face, off the screen
 *
 * A founder holding a phone could not reach a decision. Every number above
 * was read from the browser, not from the stylesheet, and this file reads
 * them the same way: a real Chromium at a real phone viewport against a real
 * Vite. The source-parsing phone tests beside it
 * (phone-wedge-brief-and-needs-you, every-sidebar-door-opens-on-a-phone)
 * prove rules EXIST; this one proves what they RENDER.
 *
 * What must hold, and the number that differs between the broken and the
 * fixed layout (rule 4 — name the value):
 *   · collapsed rail ≤ 96px            (was 354)
 *   · scrollHeight > innerHeight       (was 844 = 844)
 *   · every Approve inside the viewport and above the rail after scrolling
 *                                      (was y 1162 in an 844 viewport)
 *   · the avatar toggle expands the conversation and Escape collapses it
 *   · desktop is untouched: at 1280×900 the rail is still the full column
 *     and the toggle does not render.
 *
 * A browser that cannot be found is a HARNESS FAILURE thrown by the harness,
 * never a silent pass.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { startVite, launchBrowser, PHONE, DESKTOP } from "./browser-harness.js";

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

async function openPhone(path = "/os?demo=1") {
  const ctx = await browser.newContext(PHONE);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e?.message || e)));
  await page.goto(`${vite.base}${path}`, { waitUntil: "networkidle", timeout: 45_000 });
  await page.waitForSelector(".rail", { timeout: 30_000 });
  await page.waitForTimeout(400);
  return { page, ctx, errors };
}

describe("on a phone, the office is a page that scrolls under a docked Elena", () => {
  it("the rail is a composer strip, not a 42% sheet, and the page scrolls", async () => {
    const { page, ctx, errors } = await openPhone();
    try {
      const m = await page.evaluate(() => {
        const rail = document.querySelector(".rail").getBoundingClientRect();
        return {
          railHeight: rail.height,
          railBottom: rail.bottom,
          scrollHeight: document.scrollingElement.scrollHeight,
          innerHeight: window.innerHeight,
          mainOverflow: getComputedStyle(document.querySelector("main.main")).overflowY,
        };
      });
      assert.ok(m.railHeight <= 96, `collapsed rail is ${m.railHeight}px tall; the audit measured 354 and the bar is 96`);
      assert.ok(m.railBottom <= m.innerHeight, `rail bottom ${m.railBottom} is below the ${m.innerHeight} viewport`);
      assert.ok(
        m.scrollHeight > m.innerHeight,
        `document.scrollingElement.scrollHeight ${m.scrollHeight} must exceed the ${m.innerHeight} viewport — the page must scroll, not a box inside it`,
      );
      assert.notEqual(m.mainOverflow, "auto", "main.main still scrolls inside itself instead of the page");
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });

  it("every Needs You Approve button can be scrolled into the viewport, above the rail", async () => {
    const { page, ctx } = await openPhone();
    try {
      await page.locator(".doors-m button", { hasText: /Needs You/ }).first().click();
      await page.waitForSelector(".needs-you-page", { timeout: 15_000 });
      const approve = page.locator(".needs-you-page .decision-actions .btn", { hasText: /^Approve/ });
      const n = await approve.count();
      assert.ok(n >= 1, "the SIMULATED fixture must carry at least one decision, or this test measures nothing");
      for (let i = 0; i < n; i++) {
        await approve.nth(i).scrollIntoViewIfNeeded();
        await page.waitForTimeout(150);
        const box = await approve.nth(i).boundingBox();
        const rail = await page.locator(".rail").boundingBox();
        const vh = await page.evaluate(() => window.innerHeight);
        assert.ok(box, `Approve #${i} has no box`);
        assert.ok(box.y >= 0 && box.y + box.height <= vh, `Approve #${i} at y ${box.y}–${box.y + box.height} is outside the ${vh} viewport`);
        assert.ok(box.y + box.height <= rail.y, `Approve #${i} (bottom ${box.y + box.height}) sits under the rail (top ${rail.y})`);
        assert.ok(box.height >= 44, `Approve #${i} is ${box.height}px tall — not a phone tap target`);
      }
    } finally {
      await ctx.close();
    }
  });

  it("Elena's avatar expands the conversation; a second tap or Escape collapses it", async () => {
    const { page, ctx } = await openPhone();
    try {
      const toggle = page.locator(".rail .rail-toggle");
      assert.equal(await toggle.count(), 1, "the strip carries Elena's avatar as the toggle");
      assert.equal(await toggle.getAttribute("aria-expanded"), "false");
      const collapsed = await page.locator(".rail").boundingBox();

      await toggle.click();
      await page.waitForTimeout(300);
      assert.equal(await toggle.getAttribute("aria-expanded"), "true");
      const open = await page.locator(".rail").boundingBox();
      assert.ok(open.height > 300, `expanded rail is only ${open.height}px — the conversation did not open`);
      assert.ok(await page.locator(".rail .msgs").isVisible(), "the conversation is visible when expanded");

      await page.keyboard.press("Escape");
      await page.waitForTimeout(300);
      assert.equal(await toggle.getAttribute("aria-expanded"), "false", "Escape did not collapse the rail");
      const closed = await page.locator(".rail").boundingBox();
      assert.ok(closed.height <= 96, `after Escape the rail is ${closed.height}px`);
      assert.ok(Math.abs(closed.height - collapsed.height) < 2);

      await toggle.click();
      await page.waitForTimeout(300);
      assert.equal(await toggle.getAttribute("aria-expanded"), "true");
      await toggle.click();
      await page.waitForTimeout(300);
      assert.equal(await toggle.getAttribute("aria-expanded"), "false", "a second tap did not collapse the rail");
    } finally {
      await ctx.close();
    }
  });

  it("the desktop rail is untouched: full column, no toggle", async () => {
    const ctx = await browser.newContext(DESKTOP);
    const page = await ctx.newPage();
    try {
      await page.goto(`${vite.base}/os?demo=1`, { waitUntil: "networkidle", timeout: 45_000 });
      await page.waitForSelector(".rail", { timeout: 30_000 });
      const m = await page.evaluate(() => ({
        rail: document.querySelector(".rail").getBoundingClientRect().height,
        toggle: getComputedStyle(document.querySelector(".rail .rail-toggle")).display,
        face: getComputedStyle(document.querySelector(".rail .face")).display,
        scrollHeight: document.scrollingElement.scrollHeight,
        innerHeight: window.innerHeight,
      }));
      assert.ok(m.rail > 600, `desktop rail collapsed to ${m.rail}px`);
      assert.equal(m.toggle, "none", "the phone toggle leaked onto the desktop rail");
      assert.notEqual(m.face, "none", "Elena's face is the top of the desktop rail");
      assert.equal(m.scrollHeight, m.innerHeight, "the desktop shell is a fixed room; it does not page-scroll");
    } finally {
      await ctx.close();
    }
  });
});
