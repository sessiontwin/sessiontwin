/**
 * THE /legal EXEMPTION ADMITS NO EMPTY SEGMENT (security audit 2026-11-13,
 * SEC-26 / team note W3).
 *
 * `LEGAL_PATH` was `^\/legal(\/[A-Za-z0-9_.-]*)*$` — `*` allows an empty
 * segment. `/legal//..//os` contains `..`, but the URL parser resolves that
 * `..` against the EMPTY segment, so the door saw `/legal//os`, which matched
 * and was handed to `context.next()` with no cookie. What Cloudflare serves
 * for `/legal//os` is NOT_MEASURED; the door must not depend on it.
 *
 * Distinguishing observable: whether `next()` (the static asset / SPA) runs
 * for a visitor with no cookie. Base: it runs for `/legal//..//os`. Fixed: the
 * password page answers. `/legal` and `/legal/` stay public.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { onRequest, publicLegalPath } from "../functions/_middleware.js";

async function visit(path) {
  let served = false;
  const res = await onRequest({
    request: new Request(`https://sessiontwin.ai${path}`),
    env: { SITE_GATE_PASSWORD: "probe-not-the-real-one", SITE_GATE_SALT: "test-salt-not-a-secret" },
    next: async () => { served = true; return new Response("app bytes", { status: 200 }); },
  });
  return { served, status: res.status, body: await res.text() };
}

describe("an empty segment under /legal is not a legal page", () => {
  it("the audit's path, and its restatements, meet the door", async () => {
    for (const path of ["/legal//..//os", "/legal//os", "/legal///os", "/legal/x//os", "/legal//", "/legal//./os"]) {
      const a = await visit(path);
      assert.equal(a.served, false, `${path} (seen as ${new URL(path, "https://x").pathname}) was served without the password`);
      assert.match(a.body, /<form/i, `${path}: no password page — the door did not answer`);
    }
  });

  it("the pages that are public stay public", async () => {
    for (const path of ["/legal", "/legal/", "/legal/terms.html", "/legal/privacy-policy"]) {
      assert.equal((await visit(path)).served, true, `${path} met the door`);
    }
  });

  it("the predicate itself refuses every empty segment", () => {
    for (const p of ["/legal//os", "/legal//", "/legal/a//b", "//legal/x"]) assert.equal(publicLegalPath(p), false, p);
    for (const p of ["/legal", "/legal/", "/legal/a.html", "/legal/a/b.css"]) assert.equal(publicLegalPath(p), true, p);
  });
});
