/**
 * A key the detector knows is a key the masker masks (debt S3).
 *
 * Two secret vocabularies lived side by side. `session-learnings.js`'s
 * `KNOWN_KEY_PREFIX_RE` refused prose carrying a Stripe key (`sk_live_`,
 * `sk_test_`), a Supabase key (`sb_secret_`, `sb_publishable_`) or a Google
 * key (`AIza…`) — and `ledger.js`'s `redactSecrets`, the masker every step
 * title and every Needs You question passes through before it leaves the
 * Mac, masked none of the three. A detector that knows a shape and a masker
 * that does not is two answers to one question.
 *
 * Now there is one table, `SECRET_PREFIXES` in `ledger.js`, and the detector
 * is derived from it. This file pins the property in both directions:
 *   · every entry of the table is detected AND masked;
 *   · every prefix the detector has ever known (the list below is the
 *     2026-09-29 detector, spelled out, so deleting a table row goes red
 *     here instead of quietly narrowing both) is detected AND masked.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import * as ledger from "../lib/ledger.js";

const { redactSecrets } = ledger;
const SECRET_PREFIXES = ledger.SECRET_PREFIXES;
import { containsPastedContent } from "../lib/session-learnings.js";

const BODY = "AbCdEf0123456789GhIjKlMnOpQr";

/** Every prefix `KNOWN_KEY_PREFIX_RE` detected before the tables were merged. */
const DETECTED_BEFORE = [
  ["an Anthropic key", `sk-ant-api03-${BODY}`],
  ["an sk-live- key", `sk-live-${BODY}`],
  ["a Stripe live secret key", `sk_live_${BODY}`],
  ["an sk-test- key", `sk-test-${BODY}`],
  ["a Stripe test secret key", `sk_test_${BODY}`],
  ["an OpenAI project key", `sk-proj-${BODY}`],
  ["a GitHub classic token", `ghp_${BODY}`],
  ["a GitHub OAuth token", `gho_${BODY}`],
  ["a GitHub user-to-server token", `ghu_${BODY}`],
  ["a GitHub server-to-server token", `ghs_${BODY}`],
  ["a GitHub refresh token", `ghr_${BODY}`],
  ["a GitHub fine-grained token", `github_pat_11ABCDEFG0_${BODY}`],
  ["a Supabase secret key", `sb_secret_${BODY}`],
  ["a Supabase publishable key", `sb_publishable_${BODY}`],
  ["an AWS access key id", "AK" + "IAABCDEFGHIJKLMNOP"],
  ["a 12-character AWS key id tail the detector accepts", "AKIAABCDEFGHIJKL"],
  ["a Slack bot token", "xoxb-123456789012-abcdefghijkl"],
  ["a Slack app token", "xoxa-123456789012-abcdefghijkl"],
  ["a Slack user token", "xoxp-123456789012-abcdefghijkl"],
  ["a Slack refresh token", "xoxr-123456789012-abcdefghijkl"],
  ["a Slack legacy token", "xoxs-123456789012-abcdefghijkl"],
  ["a Google API key", `AIzaSyA${BODY}`],
];

/** What is left of a key after masking: none of its body may survive. */
function assertMasked(text, key) {
  const out = redactSecrets(text);
  const tail = key.slice(-12);
  assert.ok(!out.includes(tail), `key body survived the masker: ${out}`);
  assert.match(out, /redacted/, `masking is not deleting — the founder still sees that a key was there: ${out}`);
}

describe("every prefix the detector knows, the masker masks", () => {
  for (const [name, key] of DETECTED_BEFORE) {
    it(name, () => {
      const line = `curl -H 'x-api-key: ${key}' https://api.example.com`;
      assert.ok(containsPastedContent(`It ran with ${key} in the environment.`), "the detector still knows it");
      assertMasked(line, key);
    });
  }
});

describe("SECRET_PREFIXES is the one table both read", () => {
  it("is non-empty and every row carries a sample", () => {
    assert.ok(Array.isArray(SECRET_PREFIXES) && SECRET_PREFIXES.length >= 8, "the table exists");
    for (const row of SECRET_PREFIXES) {
      assert.equal(typeof row.name, "string");
      assert.ok(Array.isArray(row.samples) && row.samples.length > 0, `${row.name} has a sample`);
    }
  });

  it("every row's samples are detected by the transcript detector and masked by the step masker", () => {
    for (const row of SECRET_PREFIXES) {
      for (const sample of row.samples) {
        assert.ok(containsPastedContent(`plain prose then ${sample} and more prose`), `${row.name}: detector misses ${sample}`);
        assertMasked(`echo ${sample}`, sample);
      }
    }
  });

  it("a command with no key in it is untouched", () => {
    assert.equal(redactSecrets("npm run build -- --mode=production"), "npm run build -- --mode=production");
    assert.equal(redactSecrets("git checkout sk_feature_branch"), "git checkout sk_feature_branch");
  });
});
