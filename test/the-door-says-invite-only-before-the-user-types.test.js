/**
 * THE DOOR SAYS INVITE-ONLY BEFORE THE USER TYPES.
 *
 * The 2026-09-17 audit §2.1: the landing invites, the door refuses — "Public
 * signup is closed" arrived only AFTER the user had typed an email and pressed
 * Create account. The `inviteOnly` flag existed but rendered a two-word
 * "Invite-only." only once `signupStatus` had answered, and until then the
 * form was empty of any word. §2.8: when the backend was unreachable the
 * door showed nothing for 14 s.
 *
 * Now (Login.jsx `signup` state):
 *   checking     "Checking whether sign-up is open…"   — from first paint
 *   closed       the invite-only sentence               — the moment it answers
 *   open         nothing extra
 *   unreachable  "The sign-in backend did not answer"   — within 5 s of load,
 *                because signupStatus now runs on SIGNUP_STATUS_TIMEOUT_MS
 *                (3 s) through fetchJsonWithTimeout, not the 60 s edge default
 *   unknown      an answer that did not say
 *
 * Measured end to end: a real Vite pointed (VITE_SUPABASE_URL /
 * VITE_SUPABASE_FUNCTIONS_URL) at a fake edge in this process whose
 * behaviour the test switches between cases — answers closed, answers open,
 * answers slowly, never answers. `devBypassEnabled()` is false when the
 * project env is set, so this is the production door's code path.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { startVite, launchBrowser, DESKTOP, freePort, ROOT } from "./browser-harness.js";

const client = readFileSync(join(ROOT, "src/lib/supabase-os-client.js"), "utf8");
const login = readFileSync(join(ROOT, "src/pages/Login.jsx"), "utf8");

describe("the timeout is the short one, and it is the shared helper", () => {
  it("signupStatus runs on SIGNUP_STATUS_TIMEOUT_MS ≤ 4000 through fetchJsonWithTimeout", () => {
    const m = /export const SIGNUP_STATUS_TIMEOUT_MS = ([\d_]+);/.exec(client);
    assert.ok(m, "SIGNUP_STATUS_TIMEOUT_MS is not exported");
    assert.ok(Number(m[1].replace(/_/g, "")) <= 4000, `SIGNUP_STATUS_TIMEOUT_MS is ${m[1]} — the door must speak within 5 s`);
    const start = client.indexOf("async signupStatus(");
    assert.ok(start > 0, "signupStatus is gone");
    const fn = client.slice(start, client.indexOf("functions: {", start));
    assert.match(fn, /timeoutMs = SIGNUP_STATUS_TIMEOUT_MS/);
    assert.match(fn, /fetchJsonWithTimeout\(/);
    assert.match(fn, /\{ label: "signup_status", timeoutMs \}/, "the timeout is not handed to the helper — the call still waits the 60 s edge default");
  });
  it("the door renders every state of the question, not only the closed one", () => {
    for (const state of ["checking", "closed", "unreachable", "unknown"]) {
      assert.match(login, new RegExp(`data-signup="${state}"`), `Login.jsx renders no ${state} state`);
    }
    assert.match(login, /Checking whether sign-up is open…/);
  });
});

describe("in a browser, against a fake edge", () => {
  let vite;
  let browser;
  let edge;
  let mode = "closed";

  before(async () => {
    const port = await freePort();
    edge = createServer((req, res) => {
      const cors = {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
        "Access-Control-Allow-Methods": "POST, OPTIONS",
      };
      if (req.method === "OPTIONS") { res.writeHead(204, cors); res.end(); return; }
      const answer = (body, delay = 0) => setTimeout(() => {
        res.writeHead(200, { ...cors, "content-type": "application/json" });
        res.end(JSON.stringify(body));
      }, delay);
      if (mode === "closed") answer({ invite_only: true });
      else if (mode === "open") answer({ invite_only: false });
      else if (mode === "slow-closed") answer({ invite_only: true }, 1500);
      else if (mode === "hang") { /* never answers; the door's own timeout must speak */ }
      else if (mode === "shrug") answer({});
    });
    await new Promise((r) => edge.listen(port, "127.0.0.1", r));
    const base = `http://127.0.0.1:${port}`;
    vite = await startVite({
      env: {
        VITE_SUPABASE_URL: base,
        VITE_SUPABASE_ANON_KEY: "anon-test-key",
        VITE_SUPABASE_FUNCTIONS_URL: `${base}/functions/v1`,
      },
    });
    browser = await launchBrowser();
  }, { timeout: 120_000 });

  after(async () => {
    await browser?.close().catch(() => {});
    vite?.close();
    edge?.close();
  });

  async function door() {
    const ctx = await browser.newContext(DESKTOP);
    const page = await ctx.newPage();
    const t0 = Date.now();
    await page.goto(`${vite.base}/login`, { waitUntil: "domcontentloaded", timeout: 45_000 });
    return { page, ctx, t0 };
  }

  it("says invite-only before the user types, the moment the backend says closed", async () => {
    mode = "closed";
    const { page, ctx } = await door();
    try {
      const notice = page.locator('[data-signup="closed"]');
      await notice.waitFor({ timeout: 10_000 });
      assert.match(await notice.innerText(), /Invite-only\. Ask an owner to invite your email/);
      assert.equal(await page.locator("#email").inputValue(), "", "the user has typed nothing — the notice must not depend on an email");
      // The button sits in a closed <details>; read what it says, not what shows.
      assert.match(await page.locator("button", { hasText: /Create account/ }).textContent(), /invite/i);
    } finally {
      await ctx.close();
    }
  });

  it("says it is checking while the backend is slow — never an empty form", async () => {
    mode = "slow-closed";
    const { page, ctx } = await door();
    try {
      const first = page.locator("[data-signup]");
      await first.first().waitFor({ timeout: 10_000 });
      assert.equal(await first.first().getAttribute("data-signup"), "checking");
      assert.match(await first.first().innerText(), /Checking whether sign-up is open…/);
      await page.locator('[data-signup="closed"]').waitFor({ timeout: 10_000 });
    } finally {
      await ctx.close();
    }
  });

  it("says open means open: no invite notice when the backend says so", async () => {
    mode = "open";
    const { page, ctx } = await door();
    try {
      await page.waitForFunction(() => !document.querySelector('[data-signup="checking"]'), null, { timeout: 10_000 });
      assert.equal(await page.locator('[data-signup="closed"]').count(), 0);
      assert.equal(await page.locator('[data-signup="unreachable"]').count(), 0);
      const create = await page.locator("button", { hasText: /Create account/ }).textContent();
      assert.match(create, /Create account/);
      assert.doesNotMatch(create, /invite/i);
    } finally {
      await ctx.close();
    }
  });

  it("says the backend did not answer within 5 s of load when it hangs", async () => {
    mode = "hang";
    const { page, ctx, t0 } = await door();
    try {
      const alert = page.locator('[data-signup="unreachable"]');
      await alert.waitFor({ timeout: 8_000 });
      const elapsed = Date.now() - t0;
      assert.ok(elapsed <= 5_000, `the door took ${elapsed}ms to say the backend did not answer`);
      const text = await alert.innerText();
      assert.match(text, /did not answer/);
      assert.match(text, /not known/, "an unanswered question is Unknown, not open and not closed");
      assert.equal(await page.locator('[data-signup="closed"]').count(), 0);
    } finally {
      await ctx.close();
    }
  });

  it("an answer that does not say is Unknown, not open", async () => {
    mode = "shrug";
    const { page, ctx } = await door();
    try {
      const p = page.locator('[data-signup="unknown"]');
      await p.waitFor({ timeout: 10_000 });
      assert.match(await p.innerText(), /Could not tell whether sign-up is open/);
    } finally {
      await ctx.close();
    }
  });
});
