/**
 * SEC-26 REMAINDER (security audit 2026-11-13). Two things the site door
 * (functions/_middleware.js) did not do:
 *
 *   1. A SHORT SALT WAS USED AS IF IT WERE A KEY. SITE_GATE_SALT="x" passed the
 *      "no salt, no door" check and keyed the cookie HMAC with one byte, which
 *      anyone holding the password and one cookie searches offline. Under 16
 *      bytes it is now treated as unset: production answers 503, nothing is
 *      issued, nothing is accepted.
 *
 *   2. EVERY WRONG GUESS WAITED THE SAME 400ms. A wrong attempt now carries a
 *      signed counter cookie (st_gate_try, HMAC over count, time and
 *      CF-Connecting-IP); the next wrong attempt that presents it waits twice
 *      as long, up to a cap. A forged, foreign-address or expired counter reads
 *      as zero. This is NOT a per-IP limit — a client that drops the cookie
 *      pays the base delay every time; the Cloudflare rate-limit rule on POST
 *      /__gate is still required (stated in the middleware).
 *
 * The distinguishing observables: the HTTP status for a short salt (503 vs
 * 200/303), and the elapsed time of a second wrong attempt that presents the
 * counter (>= 800ms vs ~400ms).
 */
import { test } from "node:test";
import assert from "node:assert/strict";

const door = () => import("../functions/_middleware.js");
const SECRET = "probe-not-the-real-one";
const GOOD_SALT = "test-salt-not-a-secret"; // 22 bytes

async function call({ path = "/os", method = "GET", cookie = "", form, env, ip = "203.0.113.7", origin = "https://sessiontwin.ai" } = {}) {
  const { onRequest } = await door();
  const headers = { "cf-connecting-ip": ip };
  if (cookie) headers.cookie = cookie;
  let body;
  if (form) {
    headers["content-type"] = "application/x-www-form-urlencoded";
    body = new URLSearchParams(form).toString();
  }
  return onRequest({
    request: new Request(`${origin}${path}`, { method, headers, body }),
    env,
    next: async () => new Response("the office", { status: 200, headers: { "content-type": "text/html" } }),
  });
}

const attemptCookieOf = (res) => {
  const m = /(?:^|, )(st_gate_try=[^;]+)/.exec(res.headers.get("set-cookie") || "");
  return m ? m[1] : "";
};

test("a salt shorter than 16 bytes closes the production door, exactly like no salt", async () => {
  const { gateToken, usableSalt, SITE_GATE_SALT_MIN_BYTES } = await door();
  for (const salt of ["x", "prod", "deploy-2026-11", "123456789012345", "  short-salt   "]) {
    const env = { SITE_GATE_PASSWORD: SECRET, SITE_GATE_SALT: salt };
    const page = await call({ env });
    assert.equal(page.status, 503, `salt ${JSON.stringify(salt)}: the door opened its password page on a short salt`);
    assert.match(await page.text(), /SITE_GATE_SALT is not set, or is shorter than 16 bytes/);
    // A cookie keyed by the short salt is not accepted ...
    const keyed = await call({ env, cookie: `st_site_ok=${await gateToken(SECRET, salt.trim())}` });
    assert.notEqual(await keyed.text(), "the office", `salt ${JSON.stringify(salt)}: a short-salt cookie opened the door`);
    // ... and the right password mints nothing.
    const post = await call({ env, path: "/__gate", method: "POST", form: { password: SECRET, next: "/os" } });
    assert.equal(post.status, 503);
    assert.equal(post.headers.get("set-cookie"), null);
  }
  assert.equal(SITE_GATE_SALT_MIN_BYTES, 16);
  for (const salt of ["x", "prod", "123456789012345", "  short-salt   "]) assert.equal(usableSalt(salt), "");
  // Bytes, not characters: six three-byte characters are 18 bytes, though only 6 characters.
  assert.equal(usableSalt("秘密秘密秘密"), "秘密秘密秘密");
  // The boundary: exactly 16 bytes is a salt, and the door works with it.
  const sixteen = "0123456789abcdef";
  assert.equal(usableSalt(sixteen), sixteen);
  const env = { SITE_GATE_PASSWORD: SECRET, SITE_GATE_SALT: sixteen };
  assert.equal((await call({ env })).status, 200);
  assert.equal(await (await call({ env, cookie: `st_site_ok=${await gateToken(SECRET, sixteen)}` })).text(), "the office");
});

test("on a local runner a short salt falls back to the legacy recipe, never to a one-byte key", async () => {
  const { gateToken } = await door();
  const env = { SITE_GATE_PASSWORD: SECRET, SITE_GATE_SALT: "x" };
  const legacy = await gateToken(SECRET);
  const res = await call({ env, origin: "http://localhost:8788", cookie: `st_site_ok=${legacy}` });
  assert.equal(await res.text(), "the office");
  const oneByte = await call({ env, origin: "http://localhost:8788", cookie: `st_site_ok=${await gateToken(SECRET, "x")}` });
  assert.notEqual(await oneByte.text(), "the office");
});

test("the delay schedule doubles and is capped, and junk counts are zero", async () => {
  const { attemptDelayMs, WRONG_PASSWORD_DELAY_MS, MAX_ATTEMPT_DELAY_MS } = await door();
  assert.equal(attemptDelayMs(0), WRONG_PASSWORD_DELAY_MS);
  assert.equal(attemptDelayMs(1), WRONG_PASSWORD_DELAY_MS * 2);
  assert.equal(attemptDelayMs(3), WRONG_PASSWORD_DELAY_MS * 8);
  assert.equal(attemptDelayMs(999), MAX_ATTEMPT_DELAY_MS);
  // Rule 11: an input that is not a count must not stop being a check by going to NaN or 0ms.
  for (const junk of [NaN, -1, 1.5, undefined, "3", Infinity]) {
    assert.equal(attemptDelayMs(junk), WRONG_PASSWORD_DELAY_MS, `${String(junk)} did not read as zero`);
  }
});

test("a second wrong guess that presents the counter waits twice as long", async () => {
  const { WRONG_PASSWORD_DELAY_MS, attemptsSoFar } = await door();
  const env = { SITE_GATE_PASSWORD: SECRET, SITE_GATE_SALT: GOOD_SALT };
  const first = await call({ env, path: "/__gate", method: "POST", form: { password: "nope", next: "/os" } });
  assert.equal(first.status, 401);
  const counter = attemptCookieOf(first);
  assert.match(counter, /^st_gate_try=1\.\d+\.[0-9a-f]{64}$/, `no signed counter on a wrong attempt: ${first.headers.get("set-cookie")}`);
  assert.equal(await attemptsSoFar(counter, "203.0.113.7", SECRET, GOOD_SALT), 1);

  const t0 = performance.now();
  const second = await call({ env, path: "/__gate", method: "POST", form: { password: "nope2" }, cookie: counter });
  const took = performance.now() - t0;
  assert.equal(second.status, 401);
  assert.ok(took >= WRONG_PASSWORD_DELAY_MS * 2 - 5, `the second wrong attempt waited only ${took.toFixed(0)}ms`);
  assert.match(attemptCookieOf(second), /^st_gate_try=2\./, "the counter did not advance");
});

test("a forged, foreign-address or expired counter reads as zero, never as less waiting", async () => {
  const { attemptsSoFar, ATTEMPT_WINDOW_S } = await door();
  const env = { SITE_GATE_PASSWORD: SECRET, SITE_GATE_SALT: GOOD_SALT };
  const first = await call({ env, path: "/__gate", method: "POST", form: { password: "nope" } });
  const counter = attemptCookieOf(first);
  assert.equal(await attemptsSoFar(counter, "203.0.113.7", SECRET, GOOD_SALT), 1, "harness: the genuine counter does not verify");
  const [, n, issued, mac] = /^st_gate_try=(\d+)\.(\d+)\.([0-9a-f]{64})$/.exec(counter);
  assert.equal(await attemptsSoFar(counter, "198.51.100.9", SECRET, GOOD_SALT), 0, "a counter from another address was honoured");
  assert.equal(await attemptsSoFar(`st_gate_try=9.${issued}.${mac}`, "203.0.113.7", SECRET, GOOD_SALT), 0, "a raised count was honoured");
  assert.equal(await attemptsSoFar(counter, "203.0.113.7", SECRET, "another-salt-of-16+bytes"), 0, "a counter under another key was honoured");
  const old = Number(issued) - ATTEMPT_WINDOW_S - 5;
  assert.equal(await attemptsSoFar(`st_gate_try=${n}.${old}.${mac}`, "203.0.113.7", SECRET, GOOD_SALT), 0);
  assert.equal(await attemptsSoFar("st_gate_try=garbage", "203.0.113.7", SECRET, GOOD_SALT), 0);
});

test("the right password is not delayed by a counter, and clears it", async () => {
  const { WRONG_PASSWORD_DELAY_MS } = await door();
  const env = { SITE_GATE_PASSWORD: SECRET, SITE_GATE_SALT: GOOD_SALT };
  const wrong = await call({ env, path: "/__gate", method: "POST", form: { password: "nope" } });
  const counter = attemptCookieOf(wrong);
  assert.ok(counter, "harness: no counter to present");
  const t0 = performance.now();
  const right = await call({ env, path: "/__gate", method: "POST", form: { password: SECRET, next: "/os" }, cookie: counter });
  const took = performance.now() - t0;
  assert.equal(right.status, 303);
  assert.ok(took < WRONG_PASSWORD_DELAY_MS, `the right password waited ${took.toFixed(0)}ms`);
  const set = right.headers.get("set-cookie") || "";
  assert.match(set, /^st_site_ok=[0-9a-f]{64};/);
  assert.match(set, /st_gate_try=; Path=\/__gate;[^,]*Max-Age=0/, `the counter was not cleared: ${set}`);
});

/*
 * QA-36 mutation survivors (SEC-26). Each of these guard lines could be
 * deleted with the suite green. Observables are named per test.
 */

/** Mint a genuine counter with the clock moved by `shiftMs`, then restore the clock. */
async function counterMintedAt(shiftMs, env, origin) {
  const realNow = Date.now;
  const t = realNow() + shiftMs;
  Date.now = () => t;
  try {
    const res = await call({ env, origin, path: "/__gate", method: "POST", form: { password: "nope" } });
    assert.equal(res.status, 401, "harness: the wrong attempt was not answered 401");
    const counter = attemptCookieOf(res);
    assert.ok(counter, "harness: no counter was minted");
    // Harness: under the clock it was minted with, the counter is genuine (MAC verifies).
    const { attemptsSoFar } = await door();
    assert.equal(await attemptsSoFar(counter, "203.0.113.7", SECRET, env.SITE_GATE_SALT || ""), 1, "harness: counter did not verify at mint time");
    return counter;
  } finally {
    Date.now = realNow;
  }
}

test("a GENUINELY signed counter older than the window, or issued in the future, reads as zero", async () => {
  // The existing expiry case rewrote `issued` under the old MAC, so the MAC
  // refused it and the window check was never what decided. These carry a
  // valid MAC; only the age check can refuse them. Healthy: 0. Mutant: 1.
  const { attemptsSoFar, ATTEMPT_WINDOW_S } = await door();
  const env = { SITE_GATE_PASSWORD: SECRET, SITE_GATE_SALT: GOOD_SALT };
  const old = await counterMintedAt(-(ATTEMPT_WINDOW_S + 60) * 1000, env);
  assert.equal(await attemptsSoFar(old, "203.0.113.7", SECRET, GOOD_SALT), 0, "an expired, correctly signed counter was honoured");
  const future = await counterMintedAt(10 * 60 * 1000, env);
  assert.equal(await attemptsSoFar(future, "203.0.113.7", SECRET, GOOD_SALT), 0, "a counter issued in the future was honoured");
});

test("the counter is the WHOLE cookie value: a genuine counter behind a prefix reads as zero", async () => {
  // Healthy: the anchored pattern refuses `x<genuine>`. Unanchored: it finds the genuine tail, 1.
  const { attemptsSoFar } = await door();
  const env = { SITE_GATE_PASSWORD: SECRET, SITE_GATE_SALT: GOOD_SALT };
  const counter = await counterMintedAt(0, env);
  const value = counter.slice("st_gate_try=".length);
  assert.equal(await attemptsSoFar(`st_gate_try=x${value}`, "203.0.113.7", SECRET, GOOD_SALT), 0);
  assert.equal(await attemptsSoFar(`st_gate_try=${value}x`, "203.0.113.7", SECRET, GOOD_SALT), 0);
});

test("unsalted (local runner), the counter is still keyed by the password", async () => {
  // Healthy: a counter minted under one password is 0 under another. Mutant
  // (key material without the secret): every local door shares one key, 1.
  const { attemptsSoFar } = await door();
  const env = { SITE_GATE_PASSWORD: SECRET };
  const counter = await counterMintedAt(0, env, "http://localhost:8788");
  assert.equal(await attemptsSoFar(counter, "203.0.113.7", "another-password", ""), 0);
});

test("whitespace padding cannot make a short salt long enough", async () => {
  // 14 real bytes padded to 20. Healthy: usableSalt trims first, so "" and a 503.
  const { usableSalt } = await door();
  const padded = `   ${"k".repeat(14)}   `;
  assert.equal(usableSalt(padded), "");
  const page = await call({ env: { SITE_GATE_PASSWORD: SECRET, SITE_GATE_SALT: padded } });
  assert.equal(page.status, 503, "a whitespace-padded 14-byte salt opened the production door");
});

test("only an exact local hostname is excused from the salt — not one that merely contains it", async () => {
  // Healthy: saltRequired is true for each. A prefix/suffix match would excuse them.
  const { saltRequired } = await door();
  for (const h of ["localhost.evil.com", "evil-localhost", "notlocalhost", "127.0.0.1.nip.io", "sessiontwin.ai", ""]) {
    assert.equal(saltRequired(h), true, `${JSON.stringify(h)} was excused from the salt`);
  }
  for (const h of ["localhost", "127.0.0.1", "[::1]"]) assert.equal(saltRequired(h), false, `harness: ${h} should be local`);
  // And through the door: no salt on such a host is the closed 503, not the legacy recipe.
  const res = await call({ env: { SITE_GATE_PASSWORD: SECRET }, origin: "https://localhost.evil.com" });
  assert.equal(res.status, 503);
});
