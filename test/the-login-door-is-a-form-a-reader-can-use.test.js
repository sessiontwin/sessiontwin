/**
 * THE LOGIN DOOR IS A FORM A KEYBOARD AND A SCREEN READER CAN USE (QA-30).
 *
 * Measured by the 2026-11-13 QA audit on /login:
 *   · Enter in the email field sent nothing — there was no <form>, and the
 *     magic-link button was type="button". Only Tab + Enter on the button did.
 *   · No level-1 heading and no `main` landmark.
 *   · The unreachable state read "…did not answer — Failed to fetch Whether
 *     sign-up is open…": a raw browser string run into the next sentence.
 *   · A build with no Supabase project rendered connect()'s REFUSAL — a repo
 *     path, docs/open/landing-still-loads-the-abandoned-sdk.md — twice.
 *
 * And, from the verification of the first fix: what the door says about a
 * failure must follow WHAT HAPPENED, not the words of a message —
 *   (a) an HTTP 504 whose body says "timed out" was answered: not "did not answer"
 *   (b) a server saying "SMTP not configured" is not a build with no project
 *   (c) a client that could not be built did not wait for any answer
 *   (d) a URL in a message is shown whole
 *
 * Every case runs the real door in a real browser against a real Vite and a
 * fake Supabase project in this process. Distinguishing observables:
 *   · Enter: the requests the fake project received after Enter in a field —
 *     POST /auth/v1/otp from the email field, POST /auth/v1/token and no otp
 *     from the password field, the pasted bearer in localStorage from the
 *     dev-token field.
 *   · Landmarks: level-1 headings and `main` in Chromium's accessibility tree.
 *   · Copy: the page's visible text.
 *
 * Each case first proves the door booted (a data-signup state rendered), so
 * a Vite that never served the page is a HARNESS FAILURE, not a pass.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { startVite, launchBrowser, DESKTOP, freePort } from "./browser-harness.js";

/* Readiness, not a fixed budget: the first page of a cold Vite under load can
 * take most of a minute to compile; after that the state follows quickly. */
const BOOT_MS = 90_000;

/* A fake Supabase project (Auth + edge). It records every request; `otp`
 * picks how Auth answers a magic-link request. */
function fakeProject() {
  const seen = [];
  const state = { otp: [200, {}] };
  const srv = createServer((req, res) => {
    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": req.headers["access-control-request-headers"] || "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Expose-Headers": "x-supabase-api-version",
    };
    if (req.method === "OPTIONS") { res.writeHead(204, cors); res.end(); return; }
    const path = req.url.split("?")[0];
    seen.push(`${req.method} ${path}`);
    let [status, body] = [200, { invite_only: true }];
    if (path === "/auth/v1/settings") body = { external: { google: false } };
    else if (path === "/auth/v1/otp") [status, body] = state.otp;
    else if (path === "/auth/v1/token") [status, body] = [400, { code: "invalid_credentials", msg: "Invalid login credentials" }];
    res.writeHead(status, { ...cors, "content-type": "application/json", "x-supabase-api-version": "2024-01-01" });
    res.end(JSON.stringify(body));
  });
  return { srv, seen, state };
}

async function bootedTo(page, state) {
  try {
    await page.locator("[data-signup]").first().waitFor({ timeout: BOOT_MS });
    await page.locator(`[data-signup="${state}"]`).waitFor({ timeout: 20_000 });
  } catch {
    const body = await page.locator("body").innerText().catch(() => "(no body)");
    throw new Error(`HARNESS FAILURE — the door never reached data-signup="${state}"; nothing was measured.\n${body.slice(0, 600)}`);
  }
  return page.locator(`[data-signup="${state}"]`);
}

const visibleText = (page) => page.locator("body").innerText();

async function until(fn, ms = 20_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

/* Since L-03 (legal audit 2026-11-13) the magic-link button is disabled until
 * the Terms box is ticked, so a ready form is one with the box ticked. The
 * unticked case is its own test below. */
async function formReady(page, { tick = true } = {}) {
  if (tick) {
    const box = page.locator("#agree-terms");
    await box.waitFor({ timeout: 20_000 });
    if (!(await box.isChecked())) await box.check();
  }
  if (!tick) return;
  await page.waitForFunction(() => {
    const b = [...document.querySelectorAll("button")].find((x) => /magic link/.test(x.textContent));
    return b && !b.disabled;
  }, null, { timeout: 20_000 });
}

/** A Vite pointed at `base`, warmed once so every case starts from a compiled page. */
async function viteAt(env, browser) {
  const vite = await startVite({ env });
  const ctx = await browser.newContext(DESKTOP);
  try {
    const page = await ctx.newPage();
    await page.goto(`${vite.base}/login`, { waitUntil: "domcontentloaded", timeout: BOOT_MS });
    await page.locator("[data-signup]").first().waitFor({ timeout: BOOT_MS });
  } finally {
    await ctx.close();
  }
  return vite;
}

describe("the door, against a plane that answers", () => {
  let vite;
  let browser;
  let project;

  before(async () => {
    const port = await freePort();
    project = fakeProject();
    await new Promise((r) => project.srv.listen(port, "127.0.0.1", r));
    const base = `http://127.0.0.1:${port}`;
    browser = await launchBrowser();
    vite = await viteAt({
      VITE_SUPABASE_URL: base,
      VITE_SUPABASE_ANON_KEY: "anon-test-key",
      VITE_SUPABASE_FUNCTIONS_URL: `${base}/functions/v1`,
    }, browser);
  }, { timeout: 240_000 });

  after(async () => {
    await browser?.close().catch(() => {});
    vite?.close();
    project?.srv.close();
  });

  async function door(opts) {
    const ctx = await browser.newContext(DESKTOP);
    const page = await ctx.newPage();
    await page.goto(`${vite.base}/login`, { waitUntil: "domcontentloaded", timeout: BOOT_MS });
    await bootedTo(page, "closed");
    await formReady(page, opts);
    return { ctx, page };
  }
  const count = (what) => project.seen.filter((r) => r === what).length;

  it("Enter in the email field asks for the magic link", async () => {
    project.state.otp = [200, {}];
    const { ctx, page } = await door();
    try {
      const before = count("POST /auth/v1/otp");
      await page.locator("#email").fill("someone@example.com");
      await page.locator("#email").press("Enter");
      await until(() => count("POST /auth/v1/otp") > before);
      assert.equal(count("POST /auth/v1/otp") - before, 1,
        "Enter in the email field sent no magic-link request — the door is not a form a keyboard can submit");
      await page.getByText("Check your inbox.").waitFor({ timeout: 20_000 });
    } finally {
      await ctx.close();
    }
  });

  it("Enter in the email field with the Terms box unticked asks for nothing (L-03 with QA-30)", async () => {
    project.state.otp = [200, {}];
    const { ctx, page } = await door({ tick: false });
    try {
      const before = count("POST /auth/v1/otp");
      assert.equal(await page.locator("#agree-terms").isChecked(), false, "HARNESS: the Terms box started ticked");
      await page.locator("#email").fill("someone@example.com");
      await page.locator("#email").press("Enter");
      await new Promise((r) => setTimeout(r, 1500));
      assert.equal(count("POST /auth/v1/otp") - before, 0,
        "Enter with the Terms box unticked sent a magic-link request — the form went around the agreement");
    } finally {
      await ctx.close();
    }
  });

  it("Enter in the password field signs in with the password, and asks for no magic link", async () => {
    const { ctx, page } = await door();
    try {
      const otp = count("POST /auth/v1/otp");
      const token = count("POST /auth/v1/token");
      await page.locator("#email").fill("someone@example.com");
      await page.getByText("Use password instead").click();
      await page.locator("#password").fill("correct horse battery");
      await page.locator("#password").press("Enter");
      await until(() => count("POST /auth/v1/token") > token);
      assert.equal(count("POST /auth/v1/token") - token, 1, "Enter in the password field did not sign in with the password");
      await page.getByText("Invalid login credentials").waitFor({ timeout: 20_000 });
      assert.equal(count("POST /auth/v1/otp") - otp, 0, "Enter in the password field asked for a magic link");
    } finally {
      await ctx.close();
    }
  });

  it("Enter in the dev-token field uses the token, and asks for no magic link", async () => {
    const { ctx, page } = await door();
    try {
      const otp = count("POST /auth/v1/otp");
      const summary = page.getByText("Dev: paste access token");
      assert.equal(await summary.count(), 1, "HARNESS: the dev-token door is not offered on this dev server");
      await page.locator("#email").fill("someone@example.com");
      await summary.click();
      await page.locator("#dev-token").fill("dev-token-under-test");
      await page.locator("#dev-token").press("Enter");
      const used = await until(() => page.evaluate(() => localStorage.getItem("stwin_supabase_bearer") === "dev-token-under-test"));
      assert.ok(used, "Enter in the dev-token field did not run the token handler (no bearer was stored)");
      await page.waitForFunction(() => document.querySelector("p.err"), null, { timeout: 20_000 });
      assert.equal(count("POST /auth/v1/otp") - otp, 0, "Enter in the dev-token field asked for a magic link");
    } finally {
      await ctx.close();
    }
  });

  it("has exactly one level-1 heading and one main landmark, and the heading keeps the door's look", async () => {
    const { ctx, page } = await door();
    try {
      /* What a screen reader is given: Chromium's own accessibility tree, not
       * Playwright's role engine (which ranks a native <h2>'s level above an
       * explicit aria-level, contrary to HTML-AAM and to what Chromium
       * exposes). The heading is an <h2> element carrying role="heading"
       * aria-level="1" — see Login.jsx for why. */
      const cdp = await ctx.newCDPSession(page);
      const { nodes } = await cdp.send("Accessibility.getFullAXTree");
      const live = nodes.filter((n) => !n.ignored);
      const level = (n) => n.properties?.find((p) => p.name === "level")?.value?.value;
      const h1s = live.filter((n) => n.role?.value === "heading" && level(n) === 1);
      assert.equal(h1s.length, 1, `the door has ${h1s.length} level-1 headings in the accessibility tree, not 1`);
      assert.equal(String(h1s[0].name?.value).trim(), "Come in.");
      const mains = live.filter((n) => n.role?.value === "main");
      assert.equal(mains.length, 1, `the door has ${mains.length} main landmarks, not 1`);
      assert.equal(await page.locator("main #email").count(), 1, "the sign-in form is not inside main");
      // The selector axe's page-has-heading-one accepts.
      const h1 = page.locator('h1:not([role]), [role="heading"][aria-level="1"]');
      assert.equal(await h1.count(), 1);
      // The founder-locked look: login-door.css sets the hero heading to
      // clamp(72px, 9vw, 128px), weight 400, margin 0 — at 1280px, 115.2px.
      const look = await h1.evaluate((el) => {
        const s = getComputedStyle(el);
        return { size: s.fontSize, weight: s.fontWeight, margin: s.marginTop + " " + s.marginBottom };
      });
      assert.deepEqual(look, { size: "115.2px", weight: "400", margin: "0px 0px" },
        "the heading lost the door's locked look");
    } finally {
      await ctx.close();
    }
  });

  /* What the door says when Auth ANSWERED a magic-link request with a refusal. */
  async function refusal(status, msg) {
    project.state.otp = [status, { msg }];
    const { ctx, page } = await door();
    try {
      await page.locator("#email").fill("someone@example.com");
      await page.locator("#email").press("Enter");
      await page.waitForFunction(() => document.querySelector("p.err"), null, { timeout: 20_000 });
      return await page.locator("p.err").innerText();
    } finally {
      await ctx.close();
      project.state.otp = [200, {}];
    }
  }

  it("(a) an HTTP 504 that says 'timed out' was an answer: the door does not say the backend did not answer", async () => {
    const said = await refusal(504, "Processing this request timed out, please retry after a moment");
    assert.doesNotMatch(said, /did not answer/, `an HTTP answer was told as no answer: ${said}`);
    assert.match(said, /Processing this request timed out/);
  });

  it("(b) a server saying 'not configured' is not a build with no project", async () => {
    const said = await refusal(400, "SMTP not configured for this project");
    assert.doesNotMatch(said, /not connected to its sign-in backend/, `a server message was told as a missing build config: ${said}`);
    assert.match(said, /SMTP not configured for this project/);
  });

  it("(d) a URL in a message is shown whole", async () => {
    const url = "https://supabase.com/docs/guides/auth/auth-smtp";
    const said = await refusal(400, `see ${url} for setup`);
    assert.ok(said.includes(url), `the URL was cut: ${said}`);
  });
});

describe("the door, against a plane that never answers", () => {
  let vite;
  let browser;

  before(async () => {
    const dead = await freePort(); // nothing listens: the browser says "Failed to fetch"
    const base = `http://127.0.0.1:${dead}`;
    browser = await launchBrowser();
    vite = await viteAt({
      VITE_SUPABASE_URL: base,
      VITE_SUPABASE_ANON_KEY: "anon-test-key",
      VITE_SUPABASE_FUNCTIONS_URL: `${base}/functions/v1`,
    }, browser);
  }, { timeout: 240_000 });

  after(async () => {
    await browser?.close().catch(() => {});
    vite?.close();
  });

  it("says, in sentences, that the backend did not answer, and shows no raw browser error", async () => {
    const ctx = await browser.newContext(DESKTOP);
    const page = await ctx.newPage();
    try {
      await page.goto(`${vite.base}/login`, { waitUntil: "domcontentloaded", timeout: BOOT_MS });
      const alert = await bootedTo(page, "unreachable");
      const said = await alert.innerText();
      assert.match(said, /did not answer/);
      assert.match(said, /not known/, "an unanswered question is Unknown, not open and not closed");
      assert.match(said, /try again in a moment/);
      const text = await visibleText(page);
      assert.doesNotMatch(text, /Failed to fetch/i, "a raw browser error reached the visitor");
    } finally {
      await ctx.close();
    }
  });
});

describe("(c) the door, on a build whose sign-in client cannot be built", () => {
  let vite;
  let browser;

  before(async () => {
    browser = await launchBrowser();
    // supabase-js refuses a non-HTTP project URL when the client is created.
    vite = await viteAt({
      VITE_SUPABASE_URL: "ftp://nope.invalid",
      VITE_SUPABASE_ANON_KEY: "anon-test-key",
      VITE_SUPABASE_FUNCTIONS_URL: "",
    }, browser);
  }, { timeout: 240_000 });

  after(async () => {
    await browser?.close().catch(() => {});
    vite?.close();
  });

  it("names why the client did not start, and does not say the backend did not answer", async () => {
    const ctx = await browser.newContext(DESKTOP);
    const page = await ctx.newPage();
    try {
      await page.goto(`${vite.base}/login`, { waitUntil: "domcontentloaded", timeout: BOOT_MS });
      const alert = await bootedTo(page, "unreachable");
      const said = await alert.innerText();
      assert.match(said, /Invalid supabaseUrl/, `the reason is not named: ${said}`);
      const text = await visibleText(page);
      assert.doesNotMatch(text, /did not answer/, "nothing was asked, so nothing failed to answer");
      assert.doesNotMatch(text, /try again/i, "a retry cannot fix a client that cannot be built");
      assert.equal(await page.getByRole("button", { name: /try again/i }).count(), 0);
    } finally {
      await ctx.close();
    }
  });
});

describe("the door, on a build with no Supabase project", () => {
  let vite;
  let browser;

  before(async () => {
    browser = await launchBrowser();
    vite = await startVite({
      env: { VITE_SUPABASE_URL: "", VITE_SUPABASE_ANON_KEY: "", VITE_SUPABASE_FUNCTIONS_URL: "" },
    });
  }, { timeout: 240_000 });

  after(async () => {
    await browser?.close().catch(() => {});
    vite?.close();
  });

  it("renders no repo path and says why once", async () => {
    const ctx = await browser.newContext(DESKTOP);
    // On localhost an unconfigured dev server opens the local demo instead
    // (devBypassEnabled). A visitor's host is not localhost: serve the same
    // Vite under a public-looking name so the door takes the production path.
    const HOST = "http://door.example.test";
    await ctx.route(`${HOST}/**`, async (route) => {
      try {
        const res = await route.fetch({ url: route.request().url().replace(HOST, vite.base) });
        await route.fulfill({ response: res });
      } catch {
        // The context closed while this request was in flight; nothing to answer.
      }
    });
    const page = await ctx.newPage();
    try {
      await page.goto(`${HOST}/login`, { waitUntil: "domcontentloaded", timeout: BOOT_MS });
      await bootedTo(page, "unreachable");
      const text = await visibleText(page);
      assert.doesNotMatch(text, /docs\//, "a repo path reached the visitor");
      assert.doesNotMatch(text, /\.md\b/, "a repo file name reached the visitor");
      assert.doesNotMatch(text, /refused:/, "the engineer's refusal reached the visitor verbatim");
      const sentence = "This site is not connected to its sign-in backend";
      assert.equal(text.split(sentence).length - 1, 1, `the reason is not said exactly once:\n${text}`);
    } finally {
      await ctx.unrouteAll({ behavior: "ignoreErrors" }).catch(() => {});
      await ctx.close();
    }
  });
});
