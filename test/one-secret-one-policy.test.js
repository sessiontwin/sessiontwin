// One secret, one policy about what to do when it is missing.
//
// `git-token.js` and `gmail-oauth.js` both resolve
// `GIT_TOKEN_ENCRYPTION_SECRET || OAUTH_JWT_SECRET`. They used to disagree about
// the failure case, and the disagreement was the bug:
//
//   git-token.js   throws unless NODE_ENV is test/development or
//                  ALLOW_DEV_GIT_TOKEN_KEY=1                       (fail closed)
//   gmail-oauth.js return … || "dev-only-git-token-key"            (unconditional)
//
// The weaker one signed the Gmail OAuth **state** JWT. State is what ties a Google
// callback back to the workspace that started it, so with a publicly known signing
// key an attacker mints their own state and a callback can be pointed at a workspace
// that never asked for it — account-linking forgery, arriving from a *default value*
// on any production deploy that simply forgot to set the env var.
//
// Base44's Deno runtime frequently omits `NODE_ENV=production`, which is why the
// shared resolver keys off an explicit dev **opt-in** rather than the absence of a
// production marker. "We are probably in production" is not something this codebase
// gets to infer.
//
// Found while closing G-10 (AEAD binding), by an agent noticing the two modules
// reached for the same secret and answered differently. Fixed by delegation —
// `gmail-oauth.js` calls `git-token.js`'s resolver — so there is exactly one policy
// to reason about. These tests pin the behaviour, and the last one pins the
// delegation, because a copy-paste "fix" that duplicated the guard would satisfy the
// behaviour tests today and drift again next time one side changes.

import { test, beforeEach, afterEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { signGmailOAuthState } from "../base44/shared/gmail-oauth.js";
import { encryptGitToken, gitConnectionTokenContext } from "../base44/shared/git-token.js";

const KEYS = [
  "GIT_TOKEN_ENCRYPTION_SECRET",
  "OAUTH_JWT_SECRET",
  "ALLOW_DEV_GIT_TOKEN_KEY",
  "NODE_ENV",
];
let saved;

beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  for (const k of KEYS) delete process.env[k];
});

afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

const ctx = () => gitConnectionTokenContext({ workspace_id: "ws1" });

describe("a missing secret fails closed on both sides", () => {
  test("Gmail OAuth state will not be signed with a known dev key", async () => {
    // No secret, no dev opt-in: signing must refuse rather than produce a token
    // anyone on earth could have produced.
    await assert.rejects(
      () => signGmailOAuthState({ workspace_id: "ws1", email: "a@b.co" }),
      "state was signed with no configured secret — the dev key is back",
    );
  });

  test("git token encryption refuses in the same situation", async () => {
    await assert.rejects(() => encryptGitToken("ghp_secret", ctx()));
  });

  test("absence of NODE_ENV=production is NOT treated as dev", async () => {
    // The Base44 Deno runtime often omits NODE_ENV entirely. Inferring "dev" from
    // that is how the fallback would reach production.
    delete process.env.NODE_ENV;
    await assert.rejects(() => signGmailOAuthState({ workspace_id: "ws1", email: "a@b.co" }));
  });
});

describe("an explicit dev opt-in still works, on both sides", () => {
  for (const [k, v] of [["NODE_ENV", "test"], ["NODE_ENV", "development"], ["ALLOW_DEV_GIT_TOKEN_KEY", "1"]]) {
    test(`${k}=${v} permits the dev fallback for OAuth state`, async () => {
      process.env[k] = v;
      const s = await signGmailOAuthState({ workspace_id: "ws1", email: "a@b.co" });
      assert.ok(typeof s === "string" && s.length > 0);
    });
  }

  test("a configured secret works with no dev opt-in at all", async () => {
    process.env.GIT_TOKEN_ENCRYPTION_SECRET = "a-real-production-secret-value";
    const s = await signGmailOAuthState({ workspace_id: "ws1", email: "a@b.co" });
    assert.ok(typeof s === "string" && s.length > 0);
    const blob = await encryptGitToken("ghp_secret", ctx());
    assert.ok(blob.token_ciphertext);
  });

  test("OAUTH_JWT_SECRET is honoured as the documented alternative", async () => {
    process.env.OAUTH_JWT_SECRET = "the-other-documented-name";
    assert.ok(await signGmailOAuthState({ workspace_id: "ws1", email: "a@b.co" }));
  });
});

describe("there is one policy, not two that happen to agree", () => {
  const src = readFileSync(
    fileURLToPath(new URL("../base44/shared/gmail-oauth.js", import.meta.url)),
    "utf8",
  ).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

  test("gmail-oauth does not carry its own copy of the dev key", () => {
    assert.doesNotMatch(src, /dev-only-git-token-key/,
      "the literal dev key is back in gmail-oauth — that is the exact bug");
  });

  test("gmail-oauth delegates to the shared resolver", () => {
    assert.match(src, /import\s*\{[^}]*encryptionSecret[^}]*\}\s*from\s*["']\.\/git-token\.js["']/,
      "gmail-oauth must share git-token's resolver, not re-implement the policy");
    assert.doesNotMatch(src, /GIT_TOKEN_ENCRYPTION_SECRET/,
      "gmail-oauth is resolving the secret itself again — one policy, one place");
  });
});
