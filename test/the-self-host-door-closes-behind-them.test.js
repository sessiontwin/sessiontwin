/**
 * THE SELF-HOST DOOR CLOSES BEHIND THEM — E1, E3, E4 and E6 of the Company OS
 * browser walk of 2026-10-29 (e2e/company-os, steps 2, 3, 33, 34, 38, 39).
 *
 * E1. The self-host office is vite DEV. Its `/__local_live` middleware read
 *     ~/.morning/sessiontwin-service.env and answered ANY request with a page
 *     that wrote that file's service bearer (`stsa_…`) into the browser's
 *     localStorage — no sign-in, no question. Measured before this fix, with a
 *     fake bearer in a throwaway HOME: `GET /__local_live` → 200 and the body
 *     carried the bearer, under the exact env `npm run selfhost` gives the
 *     office. And session.js sent every signed-out `/os` on localhost DEV to
 *     that page, so Sign out, an expired session or a plane that is down all
 *     ended on the dev-only page (503 when the file is absent; the operator's
 *     service credential when it is present) instead of `/login`.
 *     Decision: the self-host office never hands a service credential to a
 *     browser, and a signed-out `/os` lands on `/login` there exactly as in
 *     the hosted build. The injection is now an explicit opt-in for a plain
 *     `npm run dev` (SESSIONTWIN_LOCAL_LIVE=1), refused outright for the
 *     office `npm run selfhost` starts (SESSIONTWIN_SELFHOST_OFFICE=1).
 * E3. A hung plane (accepts, never answers) left `/os` on "Loading. Opening
 *     the company…" for the 60 s edge deadline per call — three calls deep.
 *     After OS_PLANE_PATIENCE_MS the office now says the plane is not
 *     answering, how long it waited, and offers Retry.
 * E4. "Continue with Google" was offered with no provider configured and led
 *     to GoTrue's raw JSON 400. It is now offered only when the plane's own
 *     Auth settings (`/auth/v1/settings` → external.google) say it is on.
 * E6. `/os` had no Sign out door; it lived only in Settings → Profile.
 * E7. (stranger walk, 2026-10-29) the self-host /login offered a stranger
 *     "Dev: paste access token": the door was gated on localhost alone, and
 *     the self-host office is vite DEV on localhost. It is now a developer's
 *     dev server's door only (scripts/dev-plane.mjs devTokenDoor).
 *
 * DISTINGUISHING OBSERVABLES (rule 4):
 *   · the body of GET /__local_live contains FAKE_BEARER, or it does not —
 *     and a POSITIVE CONTROL proves the same probe does see it when the
 *     injection is opted into, so "absent" cannot mean "the probe is blind";
 *   · the pathname a signed-out browser ends on after /os, and whether
 *     `stwin_supabase_bearer` is in its localStorage;
 *   · the number of "Continue with Google" buttons once the plane's settings
 *     answer has arrived (the test waits for that response, so a door that
 *     never asked fails as a harness failure, not a pass);
 *   · whether "not answering" and a Retry button are on /os within the
 *     patience bound while every plane call hangs;
 *   · the number of "Sign out" controls in the office header, and where a
 *     click on one lands.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startVite, launchBrowser, DESKTOP, freePort } from "./browser-harness.js";
import { officeEnv } from "../scripts/selfhost/lib.mjs";
import { OS_PLANE_PATIENCE_MS } from "../src/lib/plane-patience.js";

const FAKE_BEARER = "stsa_DOOR_TEST_FAKE_NOT_A_SECRET_0001";
const NO_PLANE = { VITE_SUPABASE_URL: "", VITE_SUPABASE_ANON_KEY: "", VITE_SUPABASE_FUNCTIONS_URL: "", SESSIONTWIN_DEV_PLANE_URL: "" };

/** A throwaway HOME holding a service-bearer file shaped like the operator's. */
function fakeHome() {
  const home = mkdtempSync(join(tmpdir(), "door-home-"));
  mkdirSync(join(home, ".morning"));
  writeFileSync(
    join(home, ".morning", "sessiontwin-service.env"),
    `SESSIONTWIN_SERVICE_TOKEN=${FAKE_BEARER}\nSESSIONTWIN_WORKSPACE_ID=00000000-0000-0000-0000-000000000001\n`,
  );
  return home;
}

/** An unsigned JWT-shaped string: auth-js only reads `exp`/`sub` client-side. */
function fakeJwt(claims) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${b64({ alg: "HS256", typ: "JWT" })}.${b64(claims)}.c2ln`;
}

describe("the self-host door", () => {
  let home;
  let plane;
  let planeUrl;
  let office; // the env `npm run selfhost` gives the office, plus an operator shell that opted in (both spellings)
  let plain; // a plain `npm run dev`, no plane, no opt-in
  let optedIn; // POSITIVE CONTROL: a plain `npm run dev` that opted in
  let devPlane; // POSITIVE CONTROL (E7): a developer's `npm run dev` pointed at a plane, not the self-host office
  let browser;
  const state = { settings: "google-off", hang: false, seen: [] };

  before(async () => {
    home = fakeHome();
    const port = await freePort();
    plane = createServer((req, res) => {
      const cors = {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info, x-supabase-api-version",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      };
      if (req.method === "OPTIONS") { res.writeHead(204, cors); res.end(); return; }
      const path = new URL(req.url, "http://plane").pathname;
      state.seen.push(`${req.method} ${path}`);
      const json = (body, status = 200) => {
        res.writeHead(status, { ...cors, "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (path === "/auth/v1/settings") {
        if (state.settings === "hang") return; // never answers
        return json({ external: { email: true, google: state.settings === "google-on" }, disable_signup: false });
      }
      if (state.hang) return; // E3: the gateway accepts and never answers
      if (path === "/functions/v1/workspace") return json({ invite_only: true });
      return json({ error: "not in this fake plane" }, 404);
    });
    await new Promise((r) => plane.listen(port, "127.0.0.1", r));
    planeUrl = `http://127.0.0.1:${port}`;
    const selfhost = officeEnv({ apiUrl: planeUrl, functionsUrl: `${planeUrl}/functions/v1`, anonKey: "anon-door-test" });
    [office, plain, optedIn, devPlane] = await Promise.all([
      startVite({ env: { ...selfhost, HOME: home, SESSIONTWIN_LOCAL_LIVE: "1", VITE_STWIN_LOCAL_LIVE: "1" } }),
      startVite({ env: { ...NO_PLANE, HOME: home, SESSIONTWIN_LOCAL_LIVE: "", SESSIONTWIN_SELFHOST_OFFICE: "" } }),
      startVite({ env: { ...NO_PLANE, HOME: home, SESSIONTWIN_LOCAL_LIVE: "1", SESSIONTWIN_SELFHOST_OFFICE: "" } }),
      startVite({ env: { ...selfhost, HOME: home, SESSIONTWIN_LOCAL_LIVE: "", SESSIONTWIN_SELFHOST_OFFICE: "" } }),
    ]);
    browser = await launchBrowser();
  }, { timeout: 180_000 });

  after(async () => {
    await browser?.close().catch(() => {});
    office?.close();
    plain?.close();
    optedIn?.close();
    devPlane?.close();
    plane?.closeAllConnections?.();
    plane?.close();
    if (home) rmSync(home, { recursive: true, force: true });
  });

  /** GET a dev-server path; refuses to judge a server that is not this app. */
  async function get(vite, path) {
    const login = await fetch(`${vite.base}/login`);
    const shell = await login.text();
    assert.ok(login.status === 200 && /id="root"/.test(shell),
      `HARNESS FAILURE — ${vite.base}/login is not this app's shell (status ${login.status}), so nothing below was measured`);
    const res = await fetch(`${vite.base}${path}`, { redirect: "manual" });
    return { status: res.status, body: await res.text() };
  }

  describe("E1 — the dev server hands a service bearer to no browser that was not told to want one", () => {
    it("the self-host office does not serve it, even when the operator's shell has SESSIONTWIN_LOCAL_LIVE=1", async () => {
      const r = await get(office, "/__local_live");
      assert.ok(!r.body.includes(FAKE_BEARER),
        `the self-host office answered /__local_live ${r.status} with the service bearer from ~/.morning/sessiontwin-service.env in the page`);
    });

    it("a plain `npm run dev` does not serve it either — the injection is opt-in", async () => {
      const r = await get(plain, "/__local_live");
      assert.ok(!r.body.includes(FAKE_BEARER), `a dev server nobody opted in answered /__local_live ${r.status} with the service bearer`);
    });

    it("POSITIVE CONTROL: opted in, outside self-host, the same probe DOES see the bearer (so 'absent' above is not a blind probe)", async () => {
      const r = await get(optedIn, "/__local_live");
      assert.equal(r.status, 200);
      assert.ok(r.body.includes(FAKE_BEARER), `opt-in did not inject: ${r.status} ${r.body.slice(0, 200)}`);
    });
  });

  describe("E1 — a signed-out /os in the self-host office lands on /login", () => {
    async function landing(storage) {
      const ctx = await browser.newContext({ ...DESKTOP, ...(storage ? { storageState: storage } : {}) });
      const page = await ctx.newPage();
      try {
        await page.goto(`${office.base}/os?view=brief`, { waitUntil: "domcontentloaded", timeout: 45_000 });
        // 60 s, not less: the first browser to reach a cold dev server pays its
        // dependency optimisation (measured: 20 s was not enough under the full
        // suite, 2 s warm). A broken door never reaches /login at all.
        await page.waitForURL((u) => u.pathname.startsWith("/login"), { timeout: 60_000 }).catch(() => {});
        await page.waitForTimeout(500);
        const where = new URL(page.url()).pathname;
        const bearer = await page.evaluate(() => localStorage.getItem("stwin_supabase_bearer")).catch(() => "(unreadable)");
        const said = (await page.locator("body").innerText().catch(() => "")).replace(/\s+/g, " ").slice(0, 160);
        return { where: where.startsWith("/login") ? where : `${where} (page: "${said}")`, bearer };
      } finally {
        await ctx.close();
      }
    }

    it("no session at all (signed out, or never signed in): /os → /login, and no bearer was written into the browser", async () => {
      const { where, bearer } = await landing(null);
      assert.ok(where.startsWith("/login"), `a signed-out /os ended on ${where}, not /login`);
      assert.equal(bearer, null, "a service bearer was written into a signed-out browser");
    });

    it("a service bearer an earlier office left in this browser is not used: /os → /login", async () => {
      const storage = {
        cookies: [],
        origins: [{
          origin: office.base,
          localStorage: [
            { name: "stwin_supabase_bearer", value: FAKE_BEARER },
            { name: "stwin_supabase_api_base", value: "/functions/v1" },
          ],
        }],
      };
      const { where } = await landing(storage);
      assert.ok(where.startsWith("/login"), `a browser holding a stale service bearer ended on ${where}, not /login`);
    });
  });

  describe("E4 — 'Continue with Google' is offered only when the plane says Google is enabled", () => {
    async function googleButtons(settings, { waitForSettings = true } = {}) {
      state.settings = settings;
      state.hang = false;
      const ctx = await browser.newContext(DESKTOP);
      const page = await ctx.newPage();
      let settingsAsked = 0;
      page.on("request", (r) => { if (new URL(r.url()).pathname === "/auth/v1/settings") settingsAsked++; });
      try {
        await page.goto(`${office.base}/login`, { waitUntil: "domcontentloaded", timeout: 45_000 });
        /* The door asks about Google only once the user acts (legal/cookies.html:
         * one question, signup_status, before the user does anything). So: the
         * door has answered, nothing was touched, and the settings were not
         * asked — then the user focuses the email field. */
        await page.locator('[data-signup="closed"]').waitFor({ timeout: 15_000 });
        await page.waitForTimeout(800);
        assert.equal(settingsAsked, 0, "the door asked the plane's /auth/v1/settings before the user did anything");
        const asked = waitForSettings
          ? page.waitForResponse((r) => new URL(r.url()).pathname === "/auth/v1/settings", { timeout: 20_000 })
          : null;
        await page.locator("#email").focus();
        if (asked) {
          const r = await asked.catch(() => null);
          assert.ok(r, "HARNESS/WIRING FAILURE — the door never asked the plane's /auth/v1/settings whether Google is enabled");
        } else {
          await page.waitForTimeout(6_000);
        }
        await page.locator('[data-signup="closed"]').waitFor({ timeout: 15_000 });
        await page.waitForTimeout(800);
        return await page.locator("button:has-text('Continue with Google')").count();
      } finally {
        await ctx.close();
      }
    }

    it("the plane says google: false → no Google button", async () => {
      assert.equal(await googleButtons("google-off"), 0, "'Continue with Google' is offered by a plane whose Auth says Google is not enabled");
    });

    it("the plane's settings never answer → no Google button (unknown is not enabled)", async () => {
      assert.equal(await googleButtons("hang", { waitForSettings: false }), 0);
    });

    it("POSITIVE CONTROL: the plane says google: true → the button is offered", async () => {
      assert.equal(await googleButtons("google-on"), 1, "the door hid Google from a plane that has it enabled");
    });
  });

  describe("E7 — 'Dev: paste access token' is a door of a developer's dev server, never of the self-host office", () => {
    /* Stranger walk 2026-10-29: the self-host login page offered a stranger
     * "Dev: paste access token". The office `npm run selfhost` starts is vite
     * DEV on localhost, and the door was gated on the hostname alone.
     * Observable: the number of that door's summaries on /login once the
     * password form is in the DOM (so 0 cannot mean "not rendered yet"), with
     * a POSITIVE CONTROL on a plain `npm run dev`, which must still show it. */
    async function devTokenDoors(vite) {
      state.settings = "google-off";
      state.hang = false;
      const ctx = await browser.newContext(DESKTOP);
      const page = await ctx.newPage();
      try {
        await page.goto(`${vite.base}/login`, { waitUntil: "domcontentloaded", timeout: 45_000 });
        const drawn = await page.locator("#password").waitFor({ state: "attached", timeout: 60_000 }).then(() => true).catch(() => false);
        assert.ok(drawn, `HARNESS FAILURE — ${vite.base}/login never drew its password form, so the door count below would measure nothing`);
        return await page.locator("summary", { hasText: "Dev: paste access token" }).count();
      } finally {
        await ctx.close();
      }
    }

    it("the self-host office's /login offers no 'Dev: paste access token'", async () => {
      assert.equal(await devTokenDoors(office), 0, "the self-host office offers a stranger the developer's paste-a-token door");
    });

    it("POSITIVE CONTROL: a developer's `npm run dev` on localhost, same plane, not self-host, still offers it (so 0 above is not a blind probe)", async () => {
      assert.equal(await devTokenDoors(devPlane), 1, "the door is gone from the developer's own dev server too");
    });
  });

  describe("E3 — a plane that never answers is named on /os, with the wait and a Retry", () => {
    it(`within OS_PLANE_PATIENCE_MS (${OS_PLANE_PATIENCE_MS} ms) + 8 s, /os says the plane is not answering and offers Retry`, async () => {
      assert.ok(Number.isFinite(OS_PLANE_PATIENCE_MS) && OS_PLANE_PATIENCE_MS > 0 && OS_PLANE_PATIENCE_MS <= 20_000,
        `OS_PLANE_PATIENCE_MS is ${OS_PLANE_PATIENCE_MS} — it must be a number, and short of the e2e's 30 s`);
      state.hang = true;
      state.seen.length = 0;
      const now = Math.floor(Date.now() / 1000);
      const user = { id: "00000000-0000-0000-0000-0000000000d0", email: "door@example.test", aud: "authenticated", role: "authenticated" };
      const access = fakeJwt({ sub: user.id, email: user.email, exp: now + 3600, aud: "authenticated", role: "authenticated" });
      const session = { access_token: access, refresh_token: "door-refresh", token_type: "bearer", expires_in: 3600, expires_at: now + 3600, user };
      const ctx = await browser.newContext({
        ...DESKTOP,
        storageState: { cookies: [], origins: [{ origin: office.base, localStorage: [{ name: "sb-127-auth-token", value: JSON.stringify(session) }] }] },
      });
      const page = await ctx.newPage();
      try {
        await page.goto(`${office.base}/os?view=brief`, { waitUntil: "domcontentloaded", timeout: 45_000 });
        const said = await page.getByText(/not answering/i).first()
          .waitFor({ timeout: OS_PLANE_PATIENCE_MS + 8_000 }).then(() => true).catch(() => false);
        const text = await page.locator("body").innerText();
        assert.ok(state.seen.some((s) => s.startsWith("GET /auth/v1/user") || s.includes("/functions/v1/")),
          `HARNESS FAILURE — the office never reached the hung plane (seen: ${state.seen.join(", ") || "nothing"}), so this did not measure a hang`);
        assert.ok(said, `after ${OS_PLANE_PATIENCE_MS + 8_000} ms of a hung plane /os still says: "${text.replace(/\s+/g, " ").slice(0, 200)}"`);
        assert.match(text, new RegExp(`${Math.round(OS_PLANE_PATIENCE_MS / 1000)} s`), "the sentence does not say how long the office waited");
        assert.equal(await page.locator("button:has-text('Retry')").count() > 0, true, "no Retry on the not-answering screen");
      } finally {
        await ctx.close();
        state.hang = false;
      }
    });
  });

  describe("E6 — the office itself has a Sign out door", () => {
    it("/os (the empty company fixture, no plane) shows Sign out in its header, and pressing it leaves the office", async () => {
      const ctx = await browser.newContext(DESKTOP);
      const page = await ctx.newPage();
      try {
        await page.goto(`${plain.base}/os?demo=empty&shadow=1`, { waitUntil: "domcontentloaded", timeout: 45_000 });
        // `.doors button.on` is also in the loading skeleton; `.actions` is only
        // in the drawn office, so the count below is not a race with the render.
        await page.waitForSelector("header.bar .actions", { timeout: 30_000 });
        const door = page.locator("header.bar button:has-text('Sign out')");
        assert.equal(await door.count(), 1, "no Sign out control in the office header");
        await door.click();
        await page.waitForURL((u) => !u.pathname.startsWith("/os"), { timeout: 10_000 }).catch(() => {});
        const where = new URL(page.url()).pathname;
        assert.ok(!where.startsWith("/os"), `pressing Sign out left them on ${where}`);
      } finally {
        await ctx.close();
      }
    });
  });
});
