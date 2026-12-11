/**
 * THE DOOR SENT VISITORS TO ANOTHER SITE, AFTER THEY TYPED THE RIGHT PASSWORD.
 *
 * `safeNext` in functions/_middleware.js inspected the candidate as a STRING:
 *
 *     if (!s.startsWith("/") || s.startsWith("//") || s.includes("..")) return "/";
 *
 * `/\evil.com` passes all three — it starts with `/`, not with `//`, and holds
 * no `..` — and went straight into the 303 `Location` after a genuine password
 * entry. Browsers normalise `\` to `/` for special schemes, so:
 *
 *     new URL("/\\evil.com", "https://sessiontwin.ai/__gate").href
 *       === "https://evil.com/"            (verified, node 22)
 *
 * The visitor sees sessiontwin.ai, types the site password, and lands on the
 * attacker's page — the most credible phishing hand-off there is, because the
 * redirect is genuinely ours.
 *
 * A prefix is not an origin. The fix resolves the candidate and compares the
 * resolved ORIGIN, which is what web/safe-url.js in this same repository has
 * always done for the app's own `next` — one spelling, not a third.
 *
 * These drive the real `onRequest`, because the defect lives in what the door
 * PUTS IN A HEADER, not in a string helper the tests can reach directly.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";

import { onRequest } from "../functions/_middleware.js";

const SECRET = "probe-not-the-real-one";
const ORIGIN = "https://sessiontwin.ai";

/** POST the gate form with the right password and a candidate `next`. */
async function enterPassword(next) {
  const body = new URLSearchParams({ password: SECRET, next });
  const res = await onRequest({
    request: new Request(`${ORIGIN}/__gate`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    }),
    env: { SITE_GATE_PASSWORD: SECRET, SITE_GATE_SALT: "test-salt-not-a-secret" },
    next: async () => new Response("never reached", { status: 200 }),
  });
  return res;
}

/** POST with the WRONG password — `next` is echoed into the form's action. */
async function wrongPassword(next) {
  const body = new URLSearchParams({ password: "not-it", next });
  const res = await onRequest({
    request: new Request(`${ORIGIN}/__gate`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    }),
    env: { SITE_GATE_PASSWORD: SECRET, SITE_GATE_SALT: "test-salt-not-a-secret" },
    next: async () => new Response("never reached", { status: 200 }),
  });
  return { status: res.status, html: await res.text() };
}

/* Each of these resolves to ANOTHER ORIGIN, or is a traversal the door has
 * always refused. `/\evil.com` is the one the audit measured. */
const OFF_ORIGIN = [
  "/\\evil.com",
  "/\\/evil.com",
  "\\\\evil.com",
  "///evil.com",
  "/..%2f",
  "/\t\\evil.com",
  "/\n\\evil.com",
  "/\\evil.com\n",
  "https://evil.com",
  "//evil.com",
];

/* These stay on our origin once the URL parser has had them — `/\tevil.com` is
 * the path `/evil.com` here, not another site — but the RAW string carries
 * characters that must never reach a header. This branch first let them arrive
 * normalised; main (43f003a, test/site-gate.test.js) independently put an
 * alphabet in front of the resolver that refuses them outright, and the merge
 * keeps both rules. So they fall back to `/`, which is the stricter of the two
 * answers: never a control character, never another origin, and never a path
 * the visitor did not type. */
const MANGLED = ["/\tevil.com", "/o\ts", "/os\t?x=1"];

const ALL = [...OFF_ORIGIN, ...MANGLED];

describe("the gate's next may not leave sessiontwin.ai", () => {
  // The distinguishing observable: the Location the browser is handed. Under the
  // defect it was `/\evil.com`, which resolves to https://evil.com/.
  it("never hands out a Location that resolves off-origin", async () => {
    for (const next of ALL) {
      const res = await enterPassword(next);
      assert.equal(res.status, 303, `${JSON.stringify(next)} did not reach the redirect`);
      const location = res.headers.get("location");
      assert.ok(location, `${JSON.stringify(next)}: no Location at all`);
      const resolved = new URL(location, `${ORIGIN}/__gate`);
      assert.equal(
        resolved.origin,
        ORIGIN,
        `${JSON.stringify(next)} sent the visitor to ${resolved.href}`,
      );
    }
  });

  it("puts no control character into the Location header", async () => {
    for (const next of ALL) {
      const res = await enterPassword(next);
      assert.doesNotMatch(
        res.headers.get("location") || "",
        /[\r\n\t]/,
        `${JSON.stringify(next)} carried a control character into a header`,
      );
    }
  });

  it("falls back to / for each one, rather than to a cleaned-up attacker path", async () => {
    for (const next of OFF_ORIGIN) {
      const res = await enterPassword(next);
      assert.equal(res.headers.get("location"), "/", JSON.stringify(next));
    }
  });

  // The same value is echoed into the retry form's action when the password is
  // wrong, so it is a second door onto the same header.
  it("never echoes an off-origin next into the retry form", async () => {
    for (const next of OFF_ORIGIN) {
      const { status, html } = await wrongPassword(next);
      // 401 since 2026-09-28: a wrong password is a refusal, not a page view
      // (test/the-site-gate-answers-like-the-app.test.js). Still the gate page.
      assert.equal(status, 401);
      assert.match(html, /This office is closed to the street/);
      assert.doesNotMatch(html, /evil\.com/, `${JSON.stringify(next)} survived into the gate page`);
    }
  });

  // `/\tevil.com` is not an escape — it is the path `/evil.com` on our own site —
  // but it is not what a link the product writes looks like either. Neither the
  // raw string nor a cleaned-up guess at it reaches the header: the door answers
  // `/`, so what the door promises the visitor and what the browser does are
  // the same thing.
  it("never hands the browser the raw string, nor a cleaned-up guess at it", async () => {
    for (const next of MANGLED) {
      assert.equal((await enterPassword(next)).headers.get("location"), "/", JSON.stringify(next));
    }
  });

  // Rule 11 in the other direction: a door that refuses every destination is not
  // a fixed door. A real bookmark must still survive the password page intact.
  it("still carries a legitimate deep link through, query and fragment included", async () => {
    const res = await enterPassword("/os?x=1#y");
    assert.equal(res.status, 303);
    assert.equal(res.headers.get("location"), "/os?x=1#y");
  });

  it("still carries the paths the product actually links to", async () => {
    for (const next of ["/", "/login", "/os", "/legal/privacy-policy.html", "/onboarding/setup?step=2"]) {
      const res = await enterPassword(next);
      assert.equal(res.headers.get("location"), next, next);
    }
  });

  // The self-redirect guard is kept. It compared the WHOLE string, so
  // `/__gate?next=/os` walked around it; it is the resolved pathname now, which
  // is the same guard over the value the browser would actually use.
  it("still refuses to redirect back to /__gate", async () => {
    for (const next of ["/__gate", "/__gate?next=/os"]) {
      const res = await enterPassword(next);
      assert.equal(res.headers.get("location"), "/", next);
    }
  });
});

/*
 * QA-36 mutation survivor: deleting safeNext's post-resolution check
 * (`!path.startsWith("/") || path.startsWith("//") || path.includes("..")`)
 * left this whole suite green. These pass the raw checks (single leading
 * slash, no "..") and the path alphabet, then dot-segment removal leaves the
 * PATHNAME `//evil.com`, which a browser reads as scheme-relative. Only the
 * post-resolution check refuses them. Observable: the Location header.
 * Healthy: "/". Mutant: "//evil.com", which resolves to https://evil.com/.
 */
describe("the gate re-checks the RESOLVED path, not only the raw string", () => {
  for (const next of ["/.//evil.com", "/%2e//evil.com", "/.//evil.com/os?x=1"]) {
    it(`${JSON.stringify(next)} is refused after dot-segment removal`, async () => {
      const res = await enterPassword(next);
      assert.equal(res.status, 303, "harness: the right password did not reach the redirect");
      const location = res.headers.get("location");
      assert.equal(location, "/", `Location was ${JSON.stringify(location)}`);
      assert.equal(new URL(location, `${ORIGIN}/__gate`).origin, ORIGIN);
    });
  }

  it("a long next is capped at 4096 characters, not passed through whole", async () => {
    const res = await enterPassword(`/os#${"a".repeat(6000)}`);
    assert.equal(res.status, 303);
    assert.equal(res.headers.get("location").length, 4096);
  });
});
