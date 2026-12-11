/**
 * THE FOUNDER CAN SEE THEIR OWN EMPTY COMPANY.
 *
 * The 2026-09-17 audit §2.8: "the dev preview of /os never shows an empty
 * company, so the founder never sees their own empty states." `?demo=1` is
 * Northstar Labs with ten people, seven missions and three decisions — every
 * empty branch ("The floor is not staffed.", "No employees yet.", "Nothing
 * needs you.") was unreachable in the preview.
 *
 * `?demo=empty` (src/lib/dev-bypass.js `devFixtureMode`) is one company
 * called "Your company" with nobody hired, nothing queued, no Mac linked,
 * no repo, no mail. Two things must hold:
 *
 *   · In node: createDevClient({ empty: true }) serves that company and
 *     createDevClient() still serves the sample — the mode cannot leak
 *     either way.
 *   · In a browser: /os?demo=empty&shadow=1 renders the empty states, the
 *     disclosure banner says it is the empty fixture, and the bounce that
 *     /os makes for an unlinked company (to /onboarding/setup) keeps the
 *     mode — measured before: that bounce dropped the query and landed on
 *     "Northstar Labs".
 *
 * THE FOUNDER'S OWN MAC MAY NOT LEAK INTO THE FIXTURE. Measured 2026-09-29 on
 * their linked Mac: the bounce test rendered "This Mac is online. Watching
 * sessiontwin/sessiontwin-demo" — their real company, read from the live
 * plane through the dev proxy in vite.config.js — and on 2026-09-30
 * in a copy whose proxy points nowhere: "Your company could not be read just
 * now — Supabase workspace failed (502)". Neither is the companion alone. With
 * VITE_SUPABASE_URL set in .env.local, devBypassEnabled() answers false on the
 * bare /onboarding/setup the bounce lands on, requireAuth() goes live, and the
 * dev server's /__local_live injects the service bearer from
 * ~/.morning/sessiontwin-service.env — so the "empty company" was whatever them
 * machine was linked to. On a clean checkout (CI) none of that exists, which is
 * why the test was green there. The browser here is therefore sealed, test-side
 * only, with no change to the app:
 *   · vite is started with the VITE_SUPABASE_* keys empty (process env beats
 *     .env.local), so this preview is the no-plane preview a clean checkout gets;
 *   · every loopback origin that is not this vite — the helper companion on
 *     127.0.0.1:19234 above all — is refused, and the refusal is counted, so a
 *     helper running on this Mac cannot answer for the fixture;
 *   · /__local_live is answered by the test, never by the dev server, so them
 *     service bearer cannot reach this browser even if the gate above fails —
 *     and the page then says so instead of reading a real company.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { createDevClient, DEV_WS_ID } from "../src/lib/dev-client.js";
import { startVite, launchBrowser, DESKTOP } from "./browser-harness.js";

describe("the empty fixture, in node", () => {
  it("serves a company with nobody, nothing, and no Mac", async () => {
    const client = createDevClient({ empty: true });
    const list = await client.functions.invoke("workspace", { action: "list" });
    assert.equal(list.workspaces.length, 1);
    assert.equal(list.workspaces[0].name, "Your company");
    assert.equal(list.workspaces[0].id, DEV_WS_ID, "same id as the sample so every per-workspace map resolves");
    const snap = await client.functions.invoke("workspace", { action: "os", workspace_id: DEV_WS_ID });
    assert.ok(snap.ok, JSON.stringify(snap).slice(0, 200));
    assert.deepEqual(snap.team || [], [], "someone is hired in the empty company");
    assert.deepEqual(snap.judgment?.items || [], [], "something needs them in the empty company");
    assert.equal((snap.mission_cards || snap.brief?.mission_cards || []).length, 0, "a mission is queued in the empty company");
    const health = await client.functions.invoke("workspace", { action: "connection_health", workspace_id: DEV_WS_ID });
    assert.equal(health.workspace?.cli_linked, false, "a Mac is linked in the empty company");
    assert.equal(health.workspace?.github_connected || false, false);
  });

  it("does not leak into the sample fixture, and the sample does not leak into it", async () => {
    const empty = createDevClient({ empty: true });
    const sample = createDevClient({ empty: false });
    const s = await sample.functions.invoke("workspace", { action: "os", workspace_id: DEV_WS_ID });
    assert.ok((s.team || []).length >= 5, "the sample cast is gone — the empty mode emptied it");
    const e = await empty.functions.invoke("workspace", { action: "os", workspace_id: DEV_WS_ID });
    assert.deepEqual(e.team || [], []);
    const eList = await empty.functions.invoke("workspace", { action: "list" });
    const sList = await sample.functions.invoke("workspace", { action: "list" });
    assert.equal(eList.workspaces[0].name, "Your company");
    assert.equal(sList.workspaces[0].name, "Northstar Labs");
  });
});

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
const LIVE_INJECT_REFUSED = "TEST REFUSED /__local_live: the empty fixture fell through to the founder's live bearer";

/** A browser context that only this test's vite can answer on loopback. */
async function sealedContext(browser, vite) {
  const ctx = await browser.newContext(DESKTOP);
  const refused = [];
  await ctx.route(
    (url) => LOOPBACK.has(url.hostname) && url.port !== String(vite.port),
    (route) => { refused.push(route.request().url()); return route.abort("connectionrefused"); },
  );
  await ctx.route(
    (url) => url.port === String(vite.port) && url.pathname === "/__local_live",
    (route) => route.fulfill({ status: 503, contentType: "text/plain", body: LIVE_INJECT_REFUSED }),
  );
  return { ctx, refused };
}

describe("the empty fixture, in a browser", () => {
  let vite;
  let browser;
  before(async () => {
    // The no-plane preview a clean checkout gets, whatever .env.local says.
    vite = await startVite({
      env: { VITE_SUPABASE_URL: "", VITE_SUPABASE_ANON_KEY: "", VITE_SUPABASE_FUNCTIONS_URL: "" },
    });
    browser = await launchBrowser();
  }, { timeout: 90_000 });
  after(async () => {
    await browser?.close().catch(() => {});
    vite?.close();
  });

  it("/os?demo=empty&shadow=1 shows the founder's own empty states, and says which fixture it is", async () => {
    const { ctx } = await sealedContext(browser, vite);
    const page = await ctx.newPage();
    try {
      await page.goto(`${vite.base}/os?demo=empty&shadow=1`, { waitUntil: "networkidle", timeout: 45_000 });
      await page.waitForSelector(".doors button.on", { timeout: 30_000 });
      const banner = await page.locator("[data-fixture-disclosure]").innerText();
      assert.match(banner, /SIMULATED/);
      assert.match(banner, /empty company fixture/);
      assert.equal(await page.locator("[data-fixture-disclosure]").getAttribute("data-fixture-mode"), "empty");
      const brief = await page.locator("main.main").innerText();
      assert.match(brief, /The floor is not staffed\./);
      assert.doesNotMatch(brief, /Northstar|Sarah|Blake/, "the sample cast leaked into the empty company");
      await page.locator(".doors button", { hasText: /^People/ }).first().click();
      await page.waitForTimeout(500);
      const people = await page.locator("main.main").innerText();
      assert.match(people, /No employees yet\./);
      await page.locator(".doors button", { hasText: /^Needs You/ }).first().click();
      await page.waitForTimeout(500);
      assert.match(await page.locator("main.main").innerText(), /Nothing needs you\./);
    } finally {
      await ctx.close();
    }
  });

  it("the setup bounce for an unlinked company keeps the empty mode", async () => {
    const { ctx, refused } = await sealedContext(browser, vite);
    const page = await ctx.newPage();
    try {
      await page.goto(`${vite.base}/os?demo=empty`, { waitUntil: "networkidle", timeout: 45_000 });
      await page.waitForURL(/\/onboarding\/setup/, { timeout: 30_000 });
      await page.waitForTimeout(800);
      const text = await page.locator("body").innerText();
      assert.doesNotMatch(text, /TEST REFUSED \/__local_live/, "the bounce left the fixture and asked for the founder's live bearer");
      assert.doesNotMatch(text, /could not be read just now/, "the bounce left the fixture and read a plane");
      assert.doesNotMatch(text, /Northstar Labs/, "the bounce landed on the sample company");
      // The empty company's Mac is not linked — that is why /os bounced here.
      assert.match(text, /This machine is not connected yet/);
      // The setup door did probe for a helper on this Mac, and only the seal answered it.
      assert.ok(
        refused.some((u) => u.startsWith("http://127.0.0.1:19234/")),
        `the companion probe never reached the seal, so this test did not measure a sealed browser: ${JSON.stringify(refused)}`,
      );
      assert.match(text, /Not detected on this machine yet/, "a helper on this machine answered for the empty company");
    } finally {
      await ctx.close();
    }
  });

  it("?demo=1 is still the sample company", async () => {
    const { ctx } = await sealedContext(browser, vite);
    const page = await ctx.newPage();
    try {
      await page.goto(`${vite.base}/os?demo=1`, { waitUntil: "networkidle", timeout: 45_000 });
      await page.waitForSelector(".doors button.on", { timeout: 30_000 });
      assert.equal(await page.locator("[data-fixture-disclosure]").getAttribute("data-fixture-mode"), "sample");
      assert.match(await page.locator("body").innerText(), /Northstar Labs/);
    } finally {
      await ctx.close();
    }
  });
});
