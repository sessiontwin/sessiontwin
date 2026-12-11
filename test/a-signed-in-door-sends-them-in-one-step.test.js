/**
 * A SIGNED-IN DOOR SENDS THEIR WHERE THE USER LANDS IN ONE STEP — NOT VIA A PAGE
 * THAT SENDS THEM ON AGAIN.
 *
 * Measured 2026-11-16 against the QA audit's open item ("style-oracle goldens
 * … blocked by a /login redirect race (/onboarding vs /onboarding/setup)"):
 * a signed-in /login (here: the local preview, where every browser is signed
 * in) hard-navigated to its default `next`, `/onboarding`. /onboarding is not
 * where the user lands — its boot effect asks the plane for their company and its
 * connection health, and only THEN navigates again, to `/onboarding/setup`
 * (or /os). In between it renders its busy shell into #root, at a URL that is
 * about to change.
 *
 * So two code paths each navigated after sign-in — Login's `goAfterAuth(next)`
 * and Onboarding's `navigate(resolveFounderHome(…))` — and anything that reads
 * "the page /login took me to" at the moment the page has rendered read
 * whichever of them had run. The style oracle's own capture rule (DOM loaded,
 * #root has a child, +250 ms) read `/onboarding` 11 times and
 * `/onboarding/setup` once in 12 fresh visits on the same tree.
 *
 * Distinguishing observable: the main frame's sequence of distinct pathnames
 * from /login until the URL stops changing.
 *   racy:  /login → /onboarding → /onboarding/setup
 *   fixed: /login → /onboarding/setup
 * It does not depend on timing — the intermediate hop happens on every visit
 * of the racy code, however fast the machine is.
 *
 * A visit that never reached the setup page's own title is a HARNESS FAILURE,
 * not a pass: a door that never booted would also "not visit /onboarding".
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { startVite, launchBrowser, DESKTOP } from "./browser-harness.js";

const BOOT_MS = 90_000;
const SETUP_TITLE = "Set up company — sessiontwin";
/* The URL has stopped changing when it has not changed for this long AND the
 * page it rests on has said, by its own title, which page it is. */
const QUIET_MS = 2_500;

/* The local preview: no project configured, so devBypassEnabled() is true on
 * localhost and the seeded demo company (not linked to a Mac) is theirs. */
const PREVIEW_ENV = { VITE_SUPABASE_URL: "", VITE_SUPABASE_ANON_KEY: "", VITE_SUPABASE_FUNCTIONS_URL: "" };

async function journeyFrom(browser, url) {
  const ctx = await browser.newContext(DESKTOP);
  const page = await ctx.newPage();
  const seen = [];
  let lastChange = Date.now();
  page.on("framenavigated", (frame) => {
    if (frame !== page.mainFrame()) return;
    const p = new URL(frame.url()).pathname;
    if (seen[seen.length - 1] !== p) { seen.push(p); lastChange = Date.now(); }
  });
  try {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: BOOT_MS });
    const t0 = Date.now();
    let title = "";
    while (Date.now() - t0 < BOOT_MS) {
      title = await page.title().catch(() => "");
      if (title === SETUP_TITLE && Date.now() - lastChange >= QUIET_MS) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    if (title !== SETUP_TITLE) {
      const body = await page.locator("body").innerText().catch(() => "(no body)");
      throw new Error(
        `HARNESS FAILURE — the visit never came to rest on the setup page (title ${JSON.stringify(title)}, `
        + `path ${seen.join(" → ")}); nothing was measured.\n${body.slice(0, 400)}`,
      );
    }
    return seen;
  } finally {
    await ctx.close();
  }
}

describe("a signed-in /login goes to where the user lands in one step", () => {
  let vite;
  let browser;

  before(async () => {
    browser = await launchBrowser();
    vite = await startVite({ env: PREVIEW_ENV });
    /* Warm the compile once so no visit below is a cold Vite. */
    await journeyFrom(browser, `${vite.base}/login`);
  }, { timeout: 240_000 });

  after(async () => {
    await browser?.close().catch(() => {});
    vite?.close();
  });

  it("/login → /onboarding/setup, never through /onboarding (three fresh browsers)", { timeout: 300_000 }, async () => {
    for (let visit = 1; visit <= 3; visit++) {
      const path = await journeyFrom(browser, `${vite.base}/login`);
      assert.deepEqual(
        path,
        ["/login", "/onboarding/setup"],
        `visit ${visit}: a signed-in /login went ${path.join(" → ")} — it landed on a page that sent them on again, `
        + "so what /login 'took their to' depends on when you look",
      );
    }
  });
});
