/**
 * A PUSH PAYLOAD CHOSE WHICH PAGE THE FOUNDER'S SIGNED-IN TAB WENT TO.
 *
 * `public/sw.js`'s `notificationclick` read `notification.data.url` out of the
 * push payload and handed it straight to `client.navigate()` and
 * `clients.openWindow()`. So anything able to send this subscription a push —
 * a compromised VAPID key, a bug on the sending side, a stolen endpoint —
 * could move an already-open, already-authenticated Company OS tab wherever it
 * liked.
 *
 * A service worker is the one place where "it needs the server compromised
 * first" is not the end of the argument, because the tab it redirects is the
 * one the founder is logged into. The same rule the rest of this product
 * already applies to every attacker-reachable destination — `web/safe-url.js`,
 * the site gate's `safeNext` — now applies here.
 *
 * HOW THIS IS GRADED. `sw.js` runs in a ServiceWorkerGlobalScope that node does
 * not have, and the file registers listeners at import time, so it cannot
 * simply be imported. The one pure decision — which URL is allowed — is lifted
 * out of the shipped file and evaluated with a stub `self`. That is the real
 * shipped text, not a copy of it: if the function is renamed or deleted, the
 * extraction fails and the first case says so rather than passing quietly.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SW = readFileSync(join(ROOT, "public", "sw.js"), "utf8");
const ORIGIN = "https://sessiontwin.ai";

/** The shipped decision, lifted out of the shipped file. */
function loadSameOriginPath() {
  const block = SW.match(/const SAFE_FALLBACK[\s\S]*?\nfunction sameOriginPath\([\s\S]*?\n}\n/);
  assert.ok(block, "sameOriginPath was not found in public/sw.js — this guard would be measuring nothing");
  // eslint-disable-next-line no-new-func
  return new Function("self", `${block[0]}; return sameOriginPath;`)({ location: { origin: ORIGIN } });
}

describe("a push may say which page, not which site", () => {
  it("the decision is extractable from the shipped worker at all", () => {
    assert.ok(typeof loadSameOriginPath() === "function");
  });

  it("THE DEFECT — an off-origin payload cannot move the tab", () => {
    const safe = loadSameOriginPath();
    for (const hostile of [
      "https://evil.com/x",
      "http://evil.com",
      "//evil.com",
      "/\\evil.com",
      "javascript:alert(1)",
      "data:text/html,<h1>x",
      `${ORIGIN}.evil.com/os`,
      /* Dot segments. Each of these IS same-origin when parsed, so the origin
       * check passes — and each collapses to the pathname "//evil.com", which
       * navigate()/openWindow() read as scheme-relative: https://evil.com/. */
      "/.//evil.com",
      "/%2e//evil.com",
      "/a/..//evil.com",
      `${ORIGIN}/.//evil.com`,
    ]) {
      const got = safe(hostile);
      assert.ok(got.startsWith("/"), `${hostile} produced a non-path destination: ${got}`);
      const resolved = new URL(got, ORIGIN);
      assert.equal(
        resolved.origin,
        ORIGIN,
        `a push payload sent the founder's signed-in tab to ${resolved.origin}`,
      );
    }
  });

  it("an absent or empty payload lands on the queue, not on the site root", () => {
    /* `new URL("", origin)` resolves to "/", which would silently send a
     * "you have a decision" tap to the landing page instead of the queue the
     * notification names. */
    const safe = loadSameOriginPath();
    for (const empty of [null, undefined, "", "   "]) {
      assert.match(safe(empty), /^\/os\?view=needs-you$/, `empty payload landed on ${safe(empty)}`);
    }
  });

  it("and a legitimate deep link still arrives whole — path, query and fragment", () => {
    /* The control. Without it, `return SAFE_FALLBACK` unconditionally would
     * pass every row above, and every notification would stop being a link. */
    const safe = loadSameOriginPath();
    assert.equal(safe("/os/mission/m_123?step=2#evidence"), "/os/mission/m_123?step=2#evidence");
    assert.equal(safe("/os?view=needs-you"), "/os?view=needs-you");
    assert.equal(safe(`${ORIGIN}/os?a=1`), "/os?a=1", "our own absolute URL is ours");
  });

  it("the handler uses it — a correct function nothing calls is not a fix", () => {
    /* The wiring half. This repository's most-repeated defect is a guard that
     * exists and is not called, so the call site is asserted as well as the
     * decision. */
    const handler = SW.match(/addEventListener\("notificationclick"[\s\S]*?\n}\);/);
    assert.ok(handler, "the notificationclick handler was not found");
    assert.match(
      handler[0],
      /sameOriginPath\(/,
      "notificationclick does not route its URL through sameOriginPath",
    );
  });
});
