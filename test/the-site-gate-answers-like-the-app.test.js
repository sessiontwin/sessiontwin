/**
 * THE DOOR ANSWERS WITH THE APP'S HEADERS, REFUSES WITH A 401, AND ITS COOKIE
 * CAN BE ROTATED WITHOUT CHANGING THE PASSWORD. Audit 2026-09-28.
 *
 *   1. Cloudflare applies `public/_headers` to static assets only. Every answer
 *      functions/_middleware.js writes itself — the password page, the wrong-
 *      password page, the gated-asset 404, the no-password 503 — carried only
 *      cache-control: no CSP, no frame-ancestors, no X-Frame-Options, so the
 *      one page on the site that takes a password could be framed anywhere.
 *   2. A wrong password answered 200, indistinguishable from a page view, and
 *      at once.
 *   3. With SITE_GATE_SALT set the cookie was SHA-256 over `salt:password` and
 *      there was no way to rotate it but a new salt. It is now an HMAC keyed by
 *      the salt, over a versioned material, so SITE_GATE_VERSION rotates it.
 *
 * Every subject is computed inside it() — never in a describe() body, where a
 * throw on Node 22 counts as zero failures.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash, createHmac } from "node:crypto";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SECRET = "probe-not-the-real-one";

const door = () => import("../functions/_middleware.js");

async function call({ path = "/os", method = "GET", cookie, form, env = { SITE_GATE_PASSWORD: SECRET, SITE_GATE_SALT: "test-salt-not-a-secret" } } = {}) {
  const { onRequest } = await door();
  const headers = {};
  if (cookie) headers.cookie = `st_site_ok=${cookie}`;
  let body;
  if (form) {
    headers["content-type"] = "application/x-www-form-urlencoded";
    body = new URLSearchParams(form).toString();
  }
  return onRequest({
    request: new Request(`https://sessiontwin.ai${path}`, { method, headers, body }),
    env,
    next: async () => new Response("the office", { status: 200, headers: { "content-type": "text/html" } }),
  });
}

/** The `/*` block of public/_headers, as a header → value map. */
function appHeaders() {
  const text = readFileSync(join(ROOT, "public/_headers"), "utf8");
  const blocks = text.split(/\n(?=\S)/);
  const star = blocks.find((b) => b.startsWith("/*\n"));
  assert.ok(star, "public/_headers has no /* block — this test is grading nothing");
  const out = {};
  for (const line of star.split("\n").slice(1)) {
    const m = /^\s+([A-Za-z-]+):\s*(.+)$/.exec(line);
    if (m) out[m[1]] = m[2].trim();
  }
  assert.ok(Object.keys(out).length >= 5, `only ${Object.keys(out).length} headers parsed from the /* block`);
  return out;
}

const REQUIRED = ["Content-Security-Policy", "X-Frame-Options", "X-Content-Type-Options", "Referrer-Policy"];

describe("every answer the door writes itself carries the app's security headers", () => {
  const cases = {
    "the password page": () => call(),
    "the wrong-password page": () => call({ path: "/__gate", method: "POST", form: { password: "not-it", next: "/os" } }),
    "the gated-asset 404": () => call({ path: "/brand/hero.mp4" }),
    "the no-password 503": () => call({ env: {} }),
    "the redirect after the right password": () =>
      call({ path: "/__gate", method: "POST", form: { password: SECRET, next: "/os" } }),
  };

  for (const [name, make] of Object.entries(cases)) {
    it(name, async () => {
      const res = await make();
      const want = appHeaders();
      for (const header of REQUIRED) {
        assert.ok(want[header], `public/_headers stopped sending ${header}`);
        assert.equal(res.headers.get(header), want[header], `${name} (${res.status}) sends ${header}: ${res.headers.get(header)}`);
      }
      assert.match(res.headers.get("Content-Security-Policy"), /frame-ancestors 'none'/);
      assert.equal(res.headers.get("X-Frame-Options"), "DENY");
      assert.equal(res.headers.get("X-Content-Type-Options"), "nosniff");
    });
  }

  it("the copy in the middleware is the /* block of public/_headers, header for header", async () => {
    const { SECURITY_HEADERS } = await door();
    assert.ok(SECURITY_HEADERS, "functions/_middleware.js exports no SECURITY_HEADERS");
    assert.deepEqual({ ...SECURITY_HEADERS }, appHeaders(),
      "the door and the app disagree about the security headers — change both, or neither");
  });

  it("an authorised request is still the app's response, not rewritten by the door", async () => {
    const { gateToken } = await door();
    const res = await call({ cookie: await gateToken(SECRET, "test-salt-not-a-secret") });
    assert.equal(res.status, 200);
    assert.equal(await res.text(), "the office");
  });
});

describe("a wrong password is refused with a 401, and not at once", () => {
  it("answers 401 with the gate page and its error line", async () => {
    const res = await call({ path: "/__gate", method: "POST", form: { password: "not-it", next: "/os" } });
    assert.equal(res.status, 401);
    const html = await res.text();
    assert.match(html, /That password does not open this door/);
    /* SEC-26 remainder: a wrong password now carries exactly one cookie — the
     * signed attempt counter (st_gate_try), scoped to /__gate — and never the
     * door's own cookie. This line used to assert no Set-Cookie at all. */
    const set = res.headers.get("set-cookie") || "";
    assert.doesNotMatch(set, /st_site_ok/, "a wrong password was handed the door's cookie");
    assert.match(set, /^st_gate_try=\d+\.\d+\.[0-9a-f]{64}; Path=\/__gate; HttpOnly; SameSite=Strict; Max-Age=\d+; Secure$/,
      `a wrong password set something other than the attempt counter: ${set}`);
  });

  it("an empty password is refused the same way", async () => {
    const res = await call({ path: "/__gate", method: "POST", form: { password: "", next: "/os" } });
    assert.equal(res.status, 401);
  });

  it("waits a fixed delay before answering a wrong password", async () => {
    const { WRONG_PASSWORD_DELAY_MS } = await door();
    assert.equal(typeof WRONG_PASSWORD_DELAY_MS, "number", "no WRONG_PASSWORD_DELAY_MS exported");
    assert.ok(WRONG_PASSWORD_DELAY_MS >= 250, `a ${WRONG_PASSWORD_DELAY_MS}ms delay is not a speed bump`);
    const t0 = performance.now();
    await call({ path: "/__gate", method: "POST", form: { password: "not-it" } });
    const took = performance.now() - t0;
    assert.ok(took >= WRONG_PASSWORD_DELAY_MS - 5, `a wrong password was answered in ${took.toFixed(0)}ms`);
  });

  it("the right password is not delayed, and is still a 303", async () => {
    const { WRONG_PASSWORD_DELAY_MS } = await door();
    const t0 = performance.now();
    const res = await call({ path: "/__gate", method: "POST", form: { password: SECRET, next: "/os" } });
    const took = performance.now() - t0;
    assert.equal(res.status, 303);
    assert.ok(took < WRONG_PASSWORD_DELAY_MS, `the right password waited ${took.toFixed(0)}ms`);
  });

  it("a plain visit to the gate page is still a 200 — only a failed attempt is a 401", async () => {
    const res = await call();
    assert.equal(res.status, 200);
  });
});

describe("with a salt, the cookie is a keyed MAC with a rotation version", () => {
  const SALT = "deploy-2026-09-28";

  it("the salted token is HMAC-SHA256 keyed by the salt over the versioned material", async () => {
    const { gateToken } = await door();
    const expected = createHmac("sha256", SALT).update(`sessiontwin.site-gate.v3:1:${SECRET}`).digest("hex");
    assert.equal(await gateToken(SECRET, SALT), expected);
    assert.equal(await gateToken(SECRET, SALT, "1"), expected, "an unset version is version 1");
    // Not the plain hash the salt used to be concatenated into.
    const oldShape = createHash("sha256").update(`sessiontwin.site-gate.v2:${SALT}:${SECRET}`).digest("hex");
    assert.notEqual(await gateToken(SECRET, SALT), oldShape);
  });

  it("bumping SITE_GATE_VERSION refuses every earlier cookie and opens for the new one", async () => {
    const { gateToken } = await door();
    const v1 = { SITE_GATE_PASSWORD: SECRET, SITE_GATE_SALT: SALT };
    const v2 = { ...v1, SITE_GATE_VERSION: "2" };
    const before = await gateToken(SECRET, SALT);
    const after = await gateToken(SECRET, SALT, "2");
    assert.notEqual(before, after);
    assert.equal(await (await call({ cookie: before, env: v1 })).text(), "the office");
    assert.notEqual(await (await call({ cookie: before, env: v2 })).text(), "the office", "a pre-rotation cookie still opens the door");
    assert.equal(await (await call({ cookie: after, env: v2 })).text(), "the office");
  });

  it("the password form sets the versioned cookie, HttpOnly, Secure, SameSite=Lax", async () => {
    const { gateToken } = await door();
    const env = { SITE_GATE_PASSWORD: SECRET, SITE_GATE_SALT: SALT, SITE_GATE_VERSION: "7" };
    const res = await call({ path: "/__gate", method: "POST", form: { password: SECRET, next: "/os" }, env });
    assert.equal(res.status, 303);
    const cookie = res.headers.get("set-cookie");
    assert.match(cookie, new RegExp(`^st_site_ok=${await gateToken(SECRET, SALT, "7")};`));
    assert.match(cookie, /; HttpOnly/);
    assert.match(cookie, /; Secure/);
    assert.match(cookie, /; SameSite=Lax/);
    assert.match(cookie, /; Path=\//);
  });

  it("without a salt the version changes nothing — the legacy cookie is left exactly as it was", async () => {
    const { gateToken } = await door();
    const legacy = createHash("sha256").update(`sessiontwin.site-gate.v1:${SECRET}`).digest("hex");
    assert.equal(await gateToken(SECRET, "", "9"), legacy);
  });
});
