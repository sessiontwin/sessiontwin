/**
 * SECONDARY TEXT IS READABLE ON THE PAPER.
 *
 * Measured in Chromium 2026-09-17, before:
 *   /settings  .pane-sub          rgb(138,129,116) on #f3eee3   3.32:1
 *   /settings  .settings-row p    rgb(138,129,116) on #ffffff   3.84:1
 *   /formation .kicker, label     rgb(243,238,227) on #f3eee3   1.00:1  (cream on cream)
 *   /os        .doors button      rgb(122,115,106) on the pill  ~4.0:1
 *   /formation input:focus-visible  outline none
 *   /os, /settings                 no [aria-current="page"] anywhere
 *
 * After: `--mute` (and `--faint`, and the /os `--mute`) are #6b645c, one
 * warm grey darker; `.formation` gets the tokens `.onboard` already had so
 * its labels stop reading the shell's `--muted` SURFACE as a text colour;
 * formation controls draw a brass ring on :focus-visible; the active door
 * carries aria-current="page".
 *
 * Each pair is read from the rendered page (colour composited over what is
 * actually behind it), never from the stylesheet. WCAG AA for body text is
 * 4.5:1; that is the bar here.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { startVite, launchBrowser, DESKTOP, COLOUR_PROBE, contrastRatio } from "./browser-harness.js";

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

async function open(path) {
  const ctx = await browser.newContext(DESKTOP);
  const page = await ctx.newPage();
  await page.goto(`${vite.base}${path}`, { waitUntil: "networkidle", timeout: 45_000 });
  await page.waitForTimeout(600);
  return { page, ctx };
}

const SURFACES = [
  { path: "/settings?demo=1", wait: ".settings-pane", sel: ".pane-sub, .settings-row p, .side-item" },
  { path: "/formation?demo=1", wait: ".formation-view", sel: ".formation-view .kicker, .onboard-form label, .lead" },
  { path: "/os?demo=1", wait: ".doors button.on", sel: ".page-sub, .st, .note, .what, .brief-label, .doors button, .health" },
  { path: "/onboarding/setup?demo=1", wait: ".f4", sel: ".step-body, .sub, .f4-quiet, label" },
];

describe("every secondary text pair on the founder's screens clears WCAG AA (4.5:1)", () => {
  for (const s of SURFACES) {
    it(s.path, async () => {
      const { page, ctx } = await open(s.path);
      try {
        await page.waitForSelector(s.wait, { timeout: 20_000 });
        const pairs = await page.evaluate(COLOUR_PROBE, s.sel);
        assert.ok(pairs.length >= 2, `${s.path}: the probe saw ${pairs.length} elements for ${s.sel} — it is not measuring anything`);
        const failing = pairs
          .map((p) => ({ ...p, ratio: contrastRatio(p.color, p.bg) }))
          .filter((p) => p.ratio < 4.5);
        assert.deepEqual(
          failing.map((p) => `${JSON.stringify(p.text)} ${p.color} on ${p.bg} = ${p.ratio.toFixed(2)}`),
          [],
          `${s.path}: text below 4.5:1`,
        );
      } finally {
        await ctx.close();
      }
    });
  }
});

describe("a keyboard can see where it is", () => {
  it("formation inputs draw a visible ring on :focus-visible", async () => {
    const { page, ctx } = await open("/formation?demo=1");
    try {
      await page.waitForSelector(".formation-view input", { timeout: 20_000 });
      // Keyboard focus, not a click: only :focus-visible must light up.
      await page.locator(".formation-view input").first().focus();
      await page.keyboard.press("Tab");
      await page.keyboard.press("Shift+Tab");
      const ring = await page.evaluate(() => {
        const e = document.activeElement;
        const c = getComputedStyle(e);
        return { tag: e.tagName, visible: e.matches(":focus-visible"), style: c.outlineStyle, width: parseFloat(c.outlineWidth), color: c.outlineColor };
      });
      assert.equal(ring.tag, "INPUT");
      assert.ok(ring.visible, "the input is not :focus-visible after keyboard focus");
      assert.notEqual(ring.style, "none", "no outline on a keyboard-focused formation input");
      assert.ok(ring.width >= 2, `outline is ${ring.width}px`);
      assert.equal(ring.color, "rgb(196, 164, 106)", "the ring is the brass token");
    } finally {
      await ctx.close();
    }
  });

  it("the active door carries aria-current=\"page\" on /os and on /settings", async () => {
    for (const [path, wait] of [["/os?demo=1", ".doors button.on"], ["/settings?demo=1", ".side-item.active"]]) {
      const { page, ctx } = await open(path);
      try {
        await page.waitForSelector(wait, { timeout: 20_000 });
        const current = await page.evaluate(() => [...document.querySelectorAll('[aria-current="page"]')].map((e) => e.textContent.trim()));
        assert.ok(current.length >= 1, `${path}: nothing carries aria-current="page"`);
        const shown = await page.locator(wait).first().innerText();
        assert.ok(current.some((t) => shown.startsWith(t) || t.startsWith(shown.split("\n")[0])), `${path}: aria-current is on ${JSON.stringify(current)}, the visible active door is ${JSON.stringify(shown)}`);
        const notCurrent = await page.evaluate((w) => [...document.querySelectorAll(w.replace(/\.(on|active)$/, ""))].filter((e) => !e.matches(w) && e.getAttribute("aria-current")).length, wait);
        assert.equal(notCurrent, 0, `${path}: an inactive door claims aria-current`);
      } finally {
        await ctx.close();
      }
    }
  });
});
