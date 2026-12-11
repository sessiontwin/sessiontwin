/**
 * SIGN-IN SENT A SIGNED-IN FOUNDER TO ANOTHER SITE, WITH NO CLICK.
 *
 * `safeNext` in web/safe-url.js (re-exported by src/lib/safe-url.js, and the one
 * `goAfterAuth` hands to `founderAuthNext`) checked the RAW string for a leading
 * `//`, then resolved it and compared origins. The origin check is sound — it
 * runs on the parsed URL, which really is same-origin — but dot-segment removal
 * can leave a pathname that STARTS with `//`:
 *
 *     new URL("/.//evil.com", "https://sessiontwin.ai/login").pathname
 *       === "//evil.com"
 *
 * and `window.location.assign("//evil.com")` is scheme-relative: it lands on
 * https://evil.com/. Login's mount effect calls `goAfterAuth(next)` for a
 * founder who is already signed in, so `/login?next=/.//evil.com` on the genuine
 * domain was a one-link phishing hand-off.
 *
 * public/sw.js `sameOriginPath` and the site gate's `safeNext` both re-check
 * the RESOLVED path for a leading `//`, and both say this file applies the same
 * rule. It did not. The existing founderAuthNext tests drive the
 * base44/shared/safe-next.js copy, so nothing exercised the one the SPA ships.
 *
 * These drive the shipped copy, and the real `goAfterAuth`, against a stubbed
 * `window.location` — the observable is what the browser is told to open.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";

const ORIGIN = "https://sessiontwin.ai";

let assigned = null;
function stubBrowser() {
  globalThis.location = new URL(`${ORIGIN}/login`);
  globalThis.window = {
    location: { href: `${ORIGIN}/login`, origin: ORIGIN, assign: (u) => { assigned = u; } },
  };
  globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
}

/* Each passes the raw-string pre-checks (starts with `/` or is same-origin
 * absolute, no leading `//`, no `..`) and resolves to the pathname `//evil.com`. */
const OFF_SITE = [
  "/.//evil.com",
  "/%2e//evil.com",
  "/./\\evil.com",
  "/.//evil.com/login?x=1",
  `${ORIGIN}//evil.com`,
];

describe("a sign-in next may not leave sessiontwin.ai", () => {
  it("safeNext (web/safe-url.js) never returns a scheme-relative path", async () => {
    stubBrowser();
    const { safeNext } = await import("../web/safe-url.js");
    for (const next of OFF_SITE) {
      const out = safeNext(next, "/os");
      assert.equal(
        new URL(out, `${ORIGIN}/login`).origin,
        ORIGIN,
        `${JSON.stringify(next)} -> ${JSON.stringify(out)}`,
      );
      assert.equal(out, "/os", `${JSON.stringify(next)} did not fall back`);
    }
  });

  it("goAfterAuth never sends the browser off the site", async () => {
    stubBrowser();
    const { goAfterAuth } = await import("../src/lib/session.js");
    for (const next of OFF_SITE) {
      assigned = null;
      goAfterAuth(next);
      assert.ok(assigned != null, `${JSON.stringify(next)}: goAfterAuth did not navigate`);
      const landed = new URL(assigned, `${ORIGIN}/login`);
      assert.equal(
        landed.origin,
        ORIGIN,
        `sign-in sent the browser to ${landed.href} (assign got ${JSON.stringify(assigned)})`,
      );
    }
  });

  // Rule 11 in the other direction: a guard that refuses every destination is
  // not a fixed guard. A real deep link still survives sign-in intact.
  it("still carries a legitimate deep link through", async () => {
    stubBrowser();
    const { safeNext } = await import("../web/safe-url.js");
    const { goAfterAuth } = await import("../src/lib/session.js");
    assert.equal(safeNext("/os?view=needs-you#top"), "/os?view=needs-you#top");
    assert.equal(safeNext(`${ORIGIN}/os?view=needs-you`), "/os?view=needs-you");
    goAfterAuth("/os?view=needs-you");
    assert.equal(assigned, "/os?view=needs-you");
  });
});

/*
 * QA-36: mutation survivors in web/safe-url.js. Before these, the only line of
 * safeNext whose deletion turned anything red was the resolved-path `//` check.
 * Each case names the input and the one return value that differs between the
 * healthy function ("/os", the fallback) and the mutant that deleted the guard.
 */
describe("safeNext (web/safe-url.js) refuses what it says it refuses", () => {
  const cases = [
    // [input, why — the guard line that alone refuses it]
    ["https://evil.com/x", "cross-origin absolute URL (origin check); mutant returns /x"],
    ["//sessiontwin.ai/x", "raw protocol-relative (never allowed, even to our own host)"],
    ["/os/../admin", "raw .. before resolution normalises it away; mutant returns /admin"],
    ["/x?a=.\t.", "tab-split dots: only the post-resolution .. check sees them"],
    ["http://[", "unparseable: the catch is fail-closed; mutant returns the raw string"],
    ["", "empty: mutant resolves it to the current page (/login)"],
  ];
  for (const [raw, why] of cases) {
    it(`${JSON.stringify(raw)} falls back — ${why}`, async () => {
      stubBrowser();
      const { safeNext } = await import("../web/safe-url.js");
      assert.equal(safeNext(raw, "/os"), "/os");
    });
  }

  it("caps length and strips the legacy .html and /index forms", async () => {
    stubBrowser();
    const { safeNext } = await import("../web/safe-url.js");
    assert.equal(safeNext(`/os?q=${"a".repeat(2000)}`).length, 500);
    assert.equal(safeNext("/os.html?view=x"), "/os?view=x");
    assert.equal(safeNext("/index"), "/");
  });
});
