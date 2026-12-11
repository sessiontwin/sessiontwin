// The deployment decides whether it is "dev". The caller never does.
//
// Both `auth-link` and `gmail-oauth` had the same shape:
//
//     const raw = String(body?.origin || "").trim();
//     if (raw && isLocalDevOrigin(raw)) return raw;      // <-- body is attacker data
//
// `body.origin` is a plain JSON field on a PUBLIC function (config.jsonc "visibility":
// "public"; the login page calls auth-link before any session exists). Nothing binds it
// to the requester's real origin — `window.location.origin` is a convention of the
// honest client, not a constraint on a hostile one.
//
// On auth-link that made production echo `dev_link` — containing the RAW magic-link
// token — back in the 200 response to anyone who sent `{"origin":"http://localhost"}`.
// That is unauthenticated account takeover of any known address: request a link for
// victim@company.com, read the token out of your own response, POST it to `consume`,
// receive the victim's session. The mailbox, the only thing a magic link proves control
// of, is never involved. On gmail-oauth the same field steered the OAuth redirect URI.
//
// The fix makes SITE_URL — server configuration, unreachable from a request — the sole
// authority, via `isLocalDevDeployment()`. Localhost dev sets SITE_URL=http://localhost:…
// and keeps working; production sets an https origin and can never take either branch.
//
// Found by adversarial audit 2026-08-09.

import { test, beforeEach, afterEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolveSiteOrigin } from "../base44/shared/gmail-oauth.js";

const PROD = "https://sessiontwin.ai";
const ATTACKER_BODY = { origin: "http://localhost" };

describe("resolveSiteOrigin ignores caller-supplied origin in production", () => {
  let saved;
  beforeEach(() => { saved = process.env.SITE_URL; });
  afterEach(() => {
    if (saved === undefined) delete process.env.SITE_URL;
    else process.env.SITE_URL = saved;
  });

  test("production deployment refuses a localhost origin from the request body", () => {
    process.env.SITE_URL = PROD;
    assert.equal(resolveSiteOrigin(ATTACKER_BODY), PROD,
      "a caller-supplied localhost origin steered a production deployment");
  });

  test("production refuses every attacker-shaped origin, not just localhost", () => {
    process.env.SITE_URL = PROD;
    for (const origin of [
      "http://127.0.0.1",
      "http://localhost:1337",
      "https://evil.example",
      "http://localhost.evil.example",
      "http://evil.example#localhost",
    ]) {
      assert.equal(resolveSiteOrigin({ origin }), PROD, `origin ${origin} was honoured`);
    }
  });

  test("default deployment (no SITE_URL set) is production, not dev", () => {
    delete process.env.SITE_URL;
    assert.equal(resolveSiteOrigin(ATTACKER_BODY), PROD,
      "an unconfigured deployment must fail closed to the production origin");
  });

  test("a real localhost dev deployment still honours a localhost origin", () => {
    process.env.SITE_URL = "http://localhost:5173";
    assert.equal(resolveSiteOrigin({ origin: "http://localhost:4173" }), "http://localhost:4173",
      "the dev workflow must keep working — the fix is about who decides, not about banning dev");
  });

  test("even a dev deployment refuses a non-local origin", () => {
    process.env.SITE_URL = "http://localhost:5173";
    assert.equal(resolveSiteOrigin({ origin: "https://evil.example" }), "http://localhost:5173");
  });

  test("a trailing slash does not smuggle a different origin", () => {
    process.env.SITE_URL = "http://localhost:5173";
    assert.equal(resolveSiteOrigin({ origin: "http://localhost:4173/" }), "http://localhost:4173");
  });
});

// auth-link/entry.js calls Deno.serve at module scope, so it cannot be imported under
// node to be exercised directly. Pin the property structurally instead: the dev-echo
// decision must not read the request body. This is a weaker proof than the behavioural
// tests above and is labelled as such — it catches a regression of the exact bug, not
// every possible variant of it.
describe("auth-link never derives the dev-echo decision from request data", () => {
  const raw = readFileSync(
    fileURLToPath(new URL("../base44/functions/auth-link/entry.js", import.meta.url)),
    "utf8",
  );
  // Strip comments first. The security note above the fix necessarily *describes* the
  // old buggy expression, and a structural test that reads prose would flag the
  // explanation as the defect. Examine code only.
  const src = raw
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");

  test("dev_link is gated on the deployment, not on body.origin", () => {
    assert.match(src, /const localDev = isLocalDevDeployment\(\);/,
      "the dev_link gate must be isLocalDevDeployment()");
    assert.doesNotMatch(src, /isLocalDevOrigin\(\s*body\??\.?\??origin/,
      "the dev-echo decision reads body.origin again — this is the account-takeover bug");
  });

  test("isLocalDevDeployment is derived from siteOrigin()", () => {
    assert.match(src, /function isLocalDevDeployment\(\)\s*\{\s*return isLocalDevOrigin\(siteOrigin\(\)\);/,
      "the deployment check must read SITE_URL via siteOrigin(), which a request cannot set");
  });

  test("dev_link is still the only place the raw token could leak to a response", () => {
    // If a second echo site ever appears, this test should be extended rather than deleted.
    const echoes = [...src.matchAll(/dev_link/g)].length;
    assert.equal(echoes, 1, `expected exactly one dev_link echo site, found ${echoes}`);
  });
});
