// A HOSTED WORKER DOES NOT RUN ON A CONSUMER SUBSCRIPTION BY DEFAULT.
//
// Legal audit 2026-11-13, L-17. `executorCredentialName` accepted
// CLAUDE_CODE_OAUTH_TOKEN exactly like ANTHROPIC_API_KEY, so an always-on hosted
// worker ran on a consumer Pro/Max token whose plan limits "assume ordinary,
// individual usage" (Anthropic, Claude Code legal page). Now: API key or a cloud
// provider by default; the subscription token only behind
// MORNING_HOSTED_ALLOW_SUBSCRIPTION_TOKEN=1, with a printed notice.
//
// Distinguishing observable: executorCredentialName({CLAUDE_CODE_OAUTH_TOKEN})
// — "CLAUDE_CODE_OAUTH_TOKEN" before the fix, null after.
import { test } from "node:test";
import assert from "node:assert/strict";
import { executorCredentialName, hostedExecutorRefusal } from "../lib/hosted.js";

// Spelled here, not imported: the operator types this name, so the test pins
// the name the user types — and an import would make the pre-fix run fail on a
// missing export instead of on the behaviour.
const HOSTED_ALLOW_SUBSCRIPTION_ENV = "MORNING_HOSTED_ALLOW_SUBSCRIPTION_TOKEN";

const sink = () => { const out = []; return { out, write: (t) => out.push(t) }; };

test("ANTHROPIC_API_KEY is accepted, and wins over a subscription token", () => {
  const s = sink();
  assert.equal(executorCredentialName({ ANTHROPIC_API_KEY: "k", CLAUDE_CODE_OAUTH_TOKEN: "t" }, s), "ANTHROPIC_API_KEY");
  assert.deepEqual(s.out, []);
});

test("a cloud provider switch is accepted; one set to 0 is not", () => {
  assert.equal(executorCredentialName({ CLAUDE_CODE_USE_BEDROCK: "1" }, sink()), "CLAUDE_CODE_USE_BEDROCK");
  assert.equal(executorCredentialName({ CLAUDE_CODE_USE_VERTEX: "true" }, sink()), "CLAUDE_CODE_USE_VERTEX");
  assert.equal(executorCredentialName({ CLAUDE_CODE_USE_BEDROCK: "0" }, sink()), null);
});

test("CLAUDE_CODE_OAUTH_TOKEN alone is NOT a hosted executor credential, and the reason is printed", () => {
  const s = sink();
  assert.equal(executorCredentialName({ CLAUDE_CODE_OAUTH_TOKEN: "t" }, s), null);
  assert.match(s.out.join(""), new RegExp(`${HOSTED_ALLOW_SUBSCRIPTION_ENV}=1`));
});

test("with the explicit opt-in it is accepted, and the plan-limits notice is printed", () => {
  const s = sink();
  assert.equal(executorCredentialName({ CLAUDE_CODE_OAUTH_TOKEN: "t", [HOSTED_ALLOW_SUBSCRIPTION_ENV]: "1" }, s), "CLAUDE_CODE_OAUTH_TOKEN");
  assert.match(s.out.join(""), /consumer plan limits assume ordinary, individual usage/);
  // an opt-in spelled any other way is not an opt-in
  assert.equal(executorCredentialName({ CLAUDE_CODE_OAUTH_TOKEN: "t", [HOSTED_ALLOW_SUBSCRIPTION_ENV]: "yes" }, sink()), null);
});

test("hostedExecutorRefusal refuses a cli://claude-code mission on a subscription token without the opt-in", () => {
  const r = hostedExecutorRefusal({ executor: "cli://claude-code" }, { MORNING_HOSTED: "1", CLAUDE_CODE_OAUTH_TOKEN: "t" });
  assert.ok(r, "a hosted worker would claim a mission on a consumer subscription token with no opt-in");
  assert.equal(r.phase, "executor");
  assert.match(r.error, /ANTHROPIC_API_KEY/);
  assert.match(r.error, new RegExp(HOSTED_ALLOW_SUBSCRIPTION_ENV));
  assert.equal(hostedExecutorRefusal({ executor: "cli://claude-code" }, { MORNING_HOSTED: "1", ANTHROPIC_API_KEY: "k" }), null);
});
