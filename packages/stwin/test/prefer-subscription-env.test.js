import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  preferClaudeSubscriptionEnv,
  restoreStrippedApiEnv,
  isClaudeCliParticipant,
  classifyAnthropicBaseUrl,
  ANTHROPIC_API_ENV_KEYS,
  CLAUDE_SUBSCRIPTION_ENV_KEYS,
  ANTHROPIC_BASE_URL_ENV_KEY,
} from "../src/prefer-subscription-env.js";

// 2026-11-13, legal audit L-17: the default was inverted. These tests used to
// pin "strips the API key by default" — that was the defect. An explicitly
// provided API key is now kept; the strip happens only on the operator's
// STWIN_PREFER_SUBSCRIPTION=1.
describe("preferClaudeSubscriptionEnv", () => {
  test("by default an explicitly provided API key is KEPT (the API key wins)", () => {
    const { env, stripped, preferredSubscription } = preferClaudeSubscriptionEnv({
      ANTHROPIC_API_KEY: "sk-ant-test", ANTHROPIC_AUTH_TOKEN: "tok", CLAUDE_API_KEY: "x",
    });
    assert.deepEqual(stripped, []);
    assert.equal(preferredSubscription, false);
    assert.equal(env.ANTHROPIC_API_KEY, "sk-ant-test");
    assert.equal(env.ANTHROPIC_AUTH_TOKEN, "tok");
    assert.equal(env.CLAUDE_API_KEY, "x");
  });

  test("STWIN_PREFER_SUBSCRIPTION=1 strips Anthropic API keys so the operator's own subscription is used", () => {
    const { env, stripped, preferredSubscription } = preferClaudeSubscriptionEnv({
      STWIN_PREFER_SUBSCRIPTION: "1",
      PATH: "/usr/bin",
      ANTHROPIC_API_KEY: "sk-ant-test",
      ANTHROPIC_AUTH_TOKEN: "tok",
      CLAUDE_API_KEY: "x",
      HOME: "/tmp",
    });
    assert.deepEqual(stripped.sort(), [...ANTHROPIC_API_ENV_KEYS].sort());
    assert.equal(preferredSubscription, true);
    assert.equal(env.ANTHROPIC_API_KEY, undefined);
    assert.equal(env.ANTHROPIC_AUTH_TOKEN, undefined);
    assert.equal(env.CLAUDE_API_KEY, undefined);
    assert.equal(env.PATH, "/usr/bin");
    assert.equal(env.HOME, "/tmp");
  });

  test("STWIN_ALLOW_ANTHROPIC_API_KEY=1 (the old opt-out) still keeps keys — it is now the default", () => {
    const { env, stripped, preferredSubscription } = preferClaudeSubscriptionEnv({
      ANTHROPIC_API_KEY: "sk-ant-test",
      STWIN_ALLOW_ANTHROPIC_API_KEY: "1",
    });
    assert.deepEqual(stripped, []);
    assert.equal(preferredSubscription, false);
    assert.equal(env.ANTHROPIC_API_KEY, "sk-ant-test");
  });

  test("restore puts back only keys we stripped, from the pre-strip env", () => {
    const original = { ANTHROPIC_API_KEY: "sk-ant-test", PATH: "/usr/bin", STWIN_PREFER_SUBSCRIPTION: "1" };
    const stripped = preferClaudeSubscriptionEnv(original);
    assert.equal(stripped.env.ANTHROPIC_API_KEY, undefined);
    const back = restoreStrippedApiEnv(stripped.env, original, stripped.stripped);
    assert.equal(back.env.ANTHROPIC_API_KEY, "sk-ant-test");
    assert.deepEqual(back.restored, ["ANTHROPIC_API_KEY"]);
    const empty = restoreStrippedApiEnv({ PATH: "/usr/bin" }, {}, ["ANTHROPIC_API_KEY"]);
    assert.deepEqual(empty.restored, []);
    assert.equal(empty.env.ANTHROPIC_API_KEY, undefined);
  });

  test("ignores empty key values", () => {
    const { stripped, preferredSubscription } = preferClaudeSubscriptionEnv({
      ANTHROPIC_API_KEY: "",
      STWIN_PREFER_SUBSCRIPTION: "1",
    });
    assert.deepEqual(stripped, []);
    assert.equal(preferredSubscription, false);
  });
});

describe("isClaudeCliParticipant", () => {
  test("matches claude-code adapter and claude binary", () => {
    assert.equal(isClaudeCliParticipant({ id: "claude-code", command: "claude" }), true);
    assert.equal(isClaudeCliParticipant({ id: "script", command: "node" }), false);
    assert.equal(isClaudeCliParticipant({ id: "wrap", command: "/opt/bin/claude" }), true);
  });
});

// G1 — classifyAnthropicBaseUrl tells apart the two things a substring match
// cannot: text that CONTAINS the official host, and text that ENDS WITH it.
// A suffix test (`host.endsWith("anthropic.com")`) passes every one of the
// "must be foreign" cases below except the unparseable one, which is exactly
// why exact hostname equality is the thing under test, not string containment.
describe("classifyAnthropicBaseUrl", () => {
  test("the official host, and only the official host, is official", () => {
    const r = classifyAnthropicBaseUrl("https://api.anthropic.com");
    assert.equal(r.status, "official");
    assert.equal(r.host, "api.anthropic.com");
  });

  test("the official host as USERINFO, not as hostname, is foreign", () => {
    // "https://api.anthropic.com@gateway.example/" contains "api.anthropic.com"
    // as literal text. Its real hostname — the thing credentials actually go
    // to — is "gateway.example". A substring/contains test would say official;
    // exact hostname equality must say foreign.
    const r = classifyAnthropicBaseUrl("https://api.anthropic.com@gateway.example/");
    assert.equal(r.status, "foreign");
    assert.equal(r.host, "gateway.example");
  });

  test("a suffix match would accept notanthropic.com; exact match must refuse it", () => {
    // "notanthropic.com".endsWith("anthropic.com") is true. Exact equality
    // against OFFICIAL_ANTHROPIC_API_HOSTS is the only thing that tells these
    // apart, so this is the case a suffix-test regression would flip silently.
    const r = classifyAnthropicBaseUrl("https://notanthropic.com");
    assert.equal(r.status, "foreign");
  });

  test("a value that does not parse as a URL is unparseable, never official", () => {
    const r = classifyAnthropicBaseUrl("not a url at all :: garbage");
    assert.equal(r.status, "unparseable");
    assert.notEqual(r.status, "official");
    assert.equal(r.host, null);
  });

  test("http, not https, to the official host is foreign", () => {
    const r = classifyAnthropicBaseUrl("http://api.anthropic.com");
    assert.equal(r.status, "foreign");
  });

  test("a non-443 port on the official host is foreign", () => {
    const r = classifyAnthropicBaseUrl("https://api.anthropic.com:8443");
    assert.equal(r.status, "foreign");
  });

  test("an explicit default port (443) on the official host is still official", () => {
    // The disqualifying condition is a NON-default port, not the mere presence
    // of a port in the string — this pins the other side of that branch.
    const r = classifyAnthropicBaseUrl("https://api.anthropic.com:443");
    assert.equal(r.status, "official");
  });

  test("embedded credentials (user:pass@) on the official host are foreign", () => {
    const r = classifyAnthropicBaseUrl("https://user:pass@api.anthropic.com");
    assert.equal(r.status, "foreign");
  });

  test("unset is its own status, distinct from both official and foreign", () => {
    assert.equal(classifyAnthropicBaseUrl(undefined).status, "unset");
    assert.equal(classifyAnthropicBaseUrl("").status, "unset");
  });
});

// G2 — restoreStrippedApiEnv is an allowlist, not a promise kept by whatever
// list the caller happens to hand it.
describe("restoreStrippedApiEnv is an allowlist, not a promise", () => {
  test("keys outside ANTHROPIC_API_ENV_KEYS come back refused, not in the env — the exact incident the allowlist exists for", () => {
    // Measured 2026-08-30: before the allowlist, this exact call restored BOTH
    // of these, putting back two secrets scrubParticipantEnv had just removed
    // one line earlier.
    const currentEnv = { PATH: "/usr/bin" };
    const originalEnv = {
      AWS_SECRET_ACCESS_KEY: "aws-secret-value",
      STWIN_LEDGER_HMAC_KEY: "hmac-secret-value",
      PATH: "/usr/bin",
    };
    const strippedKeys = ["AWS_SECRET_ACCESS_KEY", "STWIN_LEDGER_HMAC_KEY"];

    const { env, restored, refused } = restoreStrippedApiEnv(currentEnv, originalEnv, strippedKeys);

    assert.deepEqual(refused.sort(), [...strippedKeys].sort());
    assert.deepEqual(restored, []);
    // The two secrets must be ABSENT from the returned env, not merely undefined
    // by coincidence — an in-object `key: undefined` would still read as absent
    // to `assert.equal(env.key, undefined)`, so check key membership directly.
    assert.equal("AWS_SECRET_ACCESS_KEY" in env, false);
    assert.equal("STWIN_LEDGER_HMAC_KEY" in env, false);
  });

  test("an in-list key with a present original value comes back in restored, not refused", () => {
    const currentEnv = { PATH: "/usr/bin" };
    const originalEnv = { ANTHROPIC_API_KEY: "sk-ant-original", PATH: "/usr/bin" };

    const { env, restored, refused } = restoreStrippedApiEnv(currentEnv, originalEnv, ["ANTHROPIC_API_KEY"]);

    assert.deepEqual(restored, ["ANTHROPIC_API_KEY"]);
    assert.deepEqual(refused, []);
    assert.equal(env.ANTHROPIC_API_KEY, "sk-ant-original");
  });

  test("a mix of in-list and out-of-list keys is sorted correctly, key by key", () => {
    const currentEnv = {};
    const originalEnv = {
      ANTHROPIC_API_KEY: "sk-ant-original",
      AWS_SECRET_ACCESS_KEY: "aws-secret-value",
    };
    const { restored, refused } = restoreStrippedApiEnv(
      currentEnv,
      originalEnv,
      ["ANTHROPIC_API_KEY", "AWS_SECRET_ACCESS_KEY"],
    );
    assert.deepEqual(restored, ["ANTHROPIC_API_KEY"]);
    assert.deepEqual(refused, ["AWS_SECRET_ACCESS_KEY"]);
  });
});

// G3 — the subscription credential is never the casualty of the API-key
// strip, in any combination of opt-in and co-present credential, and once
// ANTHROPIC_BASE_URL has been stripped as foreign, it must never come back.
describe("CLAUDE_CODE_OAUTH_TOKEN is never the casualty", () => {
  test("survives when an API key is present and stripped (STWIN_PREFER_SUBSCRIPTION=1)", () => {
    const { env, stripped } = preferClaudeSubscriptionEnv({
      STWIN_PREFER_SUBSCRIPTION: "1",
      ANTHROPIC_API_KEY: "sk-ant-test",
      CLAUDE_CODE_OAUTH_TOKEN: "oauth-token-value",
    });
    assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, "oauth-token-value");
    assert.ok(stripped.includes("ANTHROPIC_API_KEY"));
    assert.ok(!stripped.includes("CLAUDE_CODE_OAUTH_TOKEN"));
  });

  test("survives when STWIN_ALLOW_ANTHROPIC_API_KEY=1 keeps the API key too", () => {
    const { env, stripped } = preferClaudeSubscriptionEnv({
      ANTHROPIC_API_KEY: "sk-ant-test",
      CLAUDE_CODE_OAUTH_TOKEN: "oauth-token-value",
      STWIN_ALLOW_ANTHROPIC_API_KEY: "1",
    });
    assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, "oauth-token-value");
    assert.equal(env.ANTHROPIC_API_KEY, "sk-ant-test");
    assert.deepEqual(stripped, []);
  });

  test("survives when all of ANTHROPIC_API_ENV_KEYS are present and all get stripped", () => {
    const { env, stripped } = preferClaudeSubscriptionEnv({
      STWIN_PREFER_SUBSCRIPTION: "1",
      ANTHROPIC_API_KEY: "a",
      ANTHROPIC_AUTH_TOKEN: "b",
      CLAUDE_API_KEY: "c",
      CLAUDE_CODE_OAUTH_TOKEN: "oauth-token-value",
    });
    assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, "oauth-token-value");
    assert.deepEqual(stripped.sort(), [...ANTHROPIC_API_ENV_KEYS].sort());
  });

  test("CLAUDE_SUBSCRIPTION_ENV_KEYS and ANTHROPIC_API_ENV_KEYS are disjoint, by construction", () => {
    for (const key of CLAUDE_SUBSCRIPTION_ENV_KEYS) {
      assert.equal(ANTHROPIC_API_ENV_KEYS.includes(key), false);
    }
  });
});

describe("ANTHROPIC_BASE_URL, once stripped as foreign, is never restored", () => {
  test("restoreStrippedApiEnv refuses it even if a caller hands it the stripped list plus the base url", () => {
    const baseEnv = {
      [ANTHROPIC_BASE_URL_ENV_KEY]: "https://gateway.example/",
      ANTHROPIC_API_KEY: "sk-ant-test",
      STWIN_PREFER_SUBSCRIPTION: "1",
    };
    const pref = preferClaudeSubscriptionEnv(baseEnv);
    assert.equal(pref.strippedBaseUrl, true);
    assert.equal(pref.env[ANTHROPIC_BASE_URL_ENV_KEY], undefined);

    // A caller that (wrongly) folds the base-url key into the "keys stripped
    // this launch" list must still get it back refused, not restored — because
    // ANTHROPIC_BASE_URL_ENV_KEY is not, and must never be, in ANTHROPIC_API_ENV_KEYS.
    const restored = restoreStrippedApiEnv(
      pref.env,
      baseEnv,
      [...pref.stripped, ANTHROPIC_BASE_URL_ENV_KEY],
    );
    assert.ok(restored.refused.includes(ANTHROPIC_BASE_URL_ENV_KEY));
    assert.ok(!restored.restored.includes(ANTHROPIC_BASE_URL_ENV_KEY));
    assert.equal(restored.env[ANTHROPIC_BASE_URL_ENV_KEY], undefined);
  });
});

// Supplementary: operatorEnv is where the opt-ins are read from, never the
// merged spawn env — the split that stops a participant's own adapter.env
// from switching off the guard that strips its own credential.
describe("the opt-ins are read from operatorEnv, not from baseEnv", () => {
  test("an opt-in present only in baseEnv (as if pushed by adapter.env) does not strip the operator's key", () => {
    // Measured 2026-08-30: `participants.json` env merges over process.env before
    // this function ever sees it, so a participant-controlled entry could set
    // STWIN_ALLOW_ANTHROPIC_API_KEY in the merged spawn env. If that counted as
    // the opt-in, the guard would switch itself off at the request of the very
    // process it exists to guard.
    // Since 2026-11-13 the opt-in is STWIN_PREFER_SUBSCRIPTION, and the attack
    // is the participant switching the operator's own API key OFF.
    const baseEnv = {
      ANTHROPIC_API_KEY: "sk-ant-test",
      STWIN_PREFER_SUBSCRIPTION: "1",
    };
    const operatorEnv = {};
    const { env, stripped, preferredSubscription } = preferClaudeSubscriptionEnv(baseEnv, { operatorEnv });
    assert.equal(env.ANTHROPIC_API_KEY, "sk-ant-test");
    assert.deepEqual(stripped, []);
    assert.equal(preferredSubscription, false);
  });

  test("an opt-in the operator actually set is honored even when baseEnv has no such key", () => {
    const baseEnv = { ANTHROPIC_API_KEY: "sk-ant-test" };
    const operatorEnv = { STWIN_PREFER_SUBSCRIPTION: "1" };
    const { env, stripped } = preferClaudeSubscriptionEnv(baseEnv, { operatorEnv });
    assert.equal(env.ANTHROPIC_API_KEY, undefined);
    assert.deepEqual(stripped, ["ANTHROPIC_API_KEY"]);
  });
});
