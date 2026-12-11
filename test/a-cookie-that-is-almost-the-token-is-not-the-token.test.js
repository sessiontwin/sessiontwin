/**
 * The site gate admits a browser whose `st_site_ok` cookie equals the gate
 * token. "Equals" is `safeEqual` in functions/_middleware.js — a constant-time
 * compare whose FIRST line refuses strings of different length, and whose loop
 * walks every character.
 *
 * QA-06 (audit 2026-11-13, evidence/t2 middleware-06, middleware-08): both of
 * those were deletable with every gate test green. Without the length check the
 * loop runs over the COOKIE's length, so a one-character cookie that matches
 * the token's first character is admitted — 1 guess in 16 opens the office.
 * Without the last loop iteration, a cookie wrong only in its final character
 * is admitted.
 *
 * This file drives the real `onRequest` (no source-text reading), the same way
 * test/a-door-that-answers-a-video-with-a-password-page.test.js does.
 *
 * The distinguishing observable: whether the door called `next()` — the
 * office's response, counted by the stub — or answered with its own gate page.
 * The full token is asserted ADMITTED first, so a door that admits nobody (or a
 * harness that never reached the door) cannot pass these as "refused".
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { onRequest, gateToken } from "../functions/_middleware.js";

const SECRET = "probe-not-a-password";
const OFFICE = "the office (admitted)";

async function knock(cookie, env, host) {
  let reachedTheOffice = 0;
  const res = await onRequest({
    request: new Request(`https://${host}/os`, { headers: { cookie: `st_site_ok=${cookie}` } }),
    env,
    next: async () => {
      reachedTheOffice += 1;
      return new Response(OFFICE, { status: 200 });
    },
  });
  const body = await res.text();
  return { admitted: reachedTheOffice > 0 && body === OFFICE, reachedTheOffice, status: res.status, body };
}

/* SEC-26 (security audit 2026-11-13): an unsalted door, or a salt under
 * SITE_GATE_SALT_MIN_BYTES, answers 503 on every host but a local runner. So
 * the unsalted recipe is knocked on as `wrangler pages dev` would be
 * (localhost), and the salted one uses a salt long enough to count, on a
 * production-shaped host. */
const ENVS = [
  ["unsalted (v1 token)", { SITE_GATE_PASSWORD: SECRET }, "localhost"],
  ["salted (v3 HMAC token)", { SITE_GATE_PASSWORD: SECRET, SITE_GATE_SALT: "probe-salt-of-sixteen-plus-bytes", SITE_GATE_VERSION: "7" }, "example.test"],
];

for (const [label, env, host] of ENVS) {
  describe(`site gate cookie compare — ${label}`, () => {
    const token = () => gateToken(SECRET, env.SITE_GATE_SALT || "", env.SITE_GATE_VERSION || "");

    it("control: the exact token IS admitted (otherwise every refusal below means nothing)", async () => {
      const r = await knock(await token(), env, host);
      assert.equal(r.reachedTheOffice, 1, `harness failure: the full token never reached next() (status ${r.status})`);
      assert.equal(r.admitted, true);
    });

    it("a cookie that is the token's first character is NOT admitted", async () => {
      const tok = await token();
      const r = await knock(tok[0], env, host);
      assert.equal(r.admitted, false, `a 1-character prefix "${tok[0]}" of the gate token opened the door`);
      assert.equal(r.reachedTheOffice, 0);
      assert.match(r.body, /This office is closed to the street/, "the refused visitor gets the gate page");
    });

    it("no one-character cookie (0-9a-f) is admitted", async () => {
      const opened = [];
      for (const c of "0123456789abcdef") if ((await knock(c, env, host)).admitted) opened.push(c);
      assert.deepEqual(opened, [], `one-character cookies admitted: ${opened.join(",")}`);
    });

    it("a cookie that is the token's first 8 characters is NOT admitted", async () => {
      const tok = await token();
      const r = await knock(tok.slice(0, 8), env, host);
      assert.equal(r.admitted, false, "an 8-character prefix of the gate token opened the door");
      assert.match(r.body, /This office is closed to the street/);
    });

    it("a cookie that differs from the token only in its LAST character is NOT admitted", async () => {
      const tok = await token();
      const wrongLast = tok.slice(0, -1) + (tok.at(-1) === "0" ? "1" : "0");
      assert.equal(wrongLast.length, tok.length);
      const r = await knock(wrongLast, env, host);
      assert.equal(r.admitted, false, "a cookie wrong only in its final character opened the door");
      assert.match(r.body, /This office is closed to the street/);
    });
  });
}
