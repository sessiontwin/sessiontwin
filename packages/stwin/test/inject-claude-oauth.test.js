// resolveClaudeChildAuth — which of the three permitted ways a Claude child
// authenticates, and the refusal when there is none. Rewritten 2026-11-13
// (legal audit L-01): the previous tests in this file pinned the keychain
// reader itself (`security` → access + refresh token injected), which was the
// defect. The end-to-end guard through launch() is
// test/attack/a-claude-login-is-never-lifted-from-the-keychain.test.js.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { homedir } from "node:os";
import { scratch } from "./helpers/scratch.js";
import {
  resolveClaudeChildAuth,
  claudeAuthRefusalText,
  FORBIDDEN_CHILD_AUTH_ENVS,
} from "../src/inject-claude-oauth.js";
import * as mod from "../src/inject-claude-oauth.js";

// A non-temp HOME, so the login probe is consulted. Never created or read.
const HOME = homedir();
const yes = () => true;
const no = () => false;

describe("resolveClaudeChildAuth", () => {
  it("API key first, and it is kept", () => {
    const r = resolveClaudeChildAuth({ HOME, ANTHROPIC_API_KEY: "k", CLAUDE_CODE_OAUTH_TOKEN: "t" }, { probe: () => { throw new Error("probe must not run"); } });
    assert.equal(r.source, "api_key");
    assert.equal(r.env.ANTHROPIC_API_KEY, "k");
    assert.equal(r.refusal, null);
  });

  it("a cloud provider switch counts; a switch set to 0 does not", () => {
    assert.equal(resolveClaudeChildAuth({ HOME, CLAUDE_CODE_USE_BEDROCK: "1" }, { probe: no }).source, "cloud_provider");
    assert.equal(resolveClaudeChildAuth({ HOME, CLAUDE_CODE_USE_VERTEX: "true" }, { probe: no }).source, "cloud_provider");
    assert.equal(resolveClaudeChildAuth({ HOME, CLAUDE_CODE_USE_BEDROCK: "0" }, { probe: no }).source, null);
  });

  it("an operator-exported CLAUDE_CODE_OAUTH_TOKEN is passed through unchanged", () => {
    const r = resolveClaudeChildAuth({ HOME, CLAUDE_CODE_OAUTH_TOKEN: "given" }, { probe: no });
    assert.equal(r.source, "operator_oauth_token");
    assert.equal(r.env.CLAUDE_CODE_OAUTH_TOKEN, "given");
  });

  it("otherwise the agent user's own login, decided by the probe alone", () => {
    assert.equal(resolveClaudeChildAuth({ HOME }, { probe: yes }).source, "agent_user_login");
    const r = resolveClaudeChildAuth({ HOME }, { probe: no });
    assert.equal(r.source, null);
    assert.match(r.refusal, /did not report a login/);
  });

  it("rule 11: a missing probe, a throwing probe, or a truthy non-true answer is NOT a login", () => {
    assert.equal(resolveClaudeChildAuth({ HOME }).source, null);
    assert.match(resolveClaudeChildAuth({ HOME }).refusal, /could not be asked/);
    assert.equal(resolveClaudeChildAuth({ HOME }, { probe: () => { throw new Error("x"); } }).source, null);
    assert.equal(resolveClaudeChildAuth({ HOME }, { probe: () => 1 }).source, null);
    assert.equal(resolveClaudeChildAuth({ HOME, ANTHROPIC_API_KEY: "  " }, { probe: no }).source, null,
      "a whitespace API key is not a credential");
  });

  it("a refresh token is removed in every outcome, and reported", () => {
    for (const extra of [{ ANTHROPIC_API_KEY: "k" }, { CLAUDE_CODE_OAUTH_TOKEN: "t" }, {}]) {
      const r = resolveClaudeChildAuth({ HOME, CLAUDE_CODE_OAUTH_REFRESH_TOKEN: "r", ...extra }, { probe: yes });
      assert.equal("CLAUDE_CODE_OAUTH_REFRESH_TOKEN" in r.env, false);
      assert.deepEqual(r.removed, ["CLAUDE_CODE_OAUTH_REFRESH_TOKEN"]);
    }
    assert.ok(FORBIDDEN_CHILD_AUTH_ENVS.includes("CLAUDE_CODE_OAUTH_REFRESH_TOKEN"));
  });

  it("a temp-HOME launch is not probed, and says so rather than claiming a login", () => {
    let asked = 0;
    const r = resolveClaudeChildAuth({ HOME: join(scratch("auth-home-"), "never-created") }, { probe: () => { asked++; return true; } });
    assert.equal(asked, 0);
    assert.equal(r.source, "unprobed_temp_home");
    assert.notEqual(r.source, "agent_user_login");
  });

  it("the refusal names all three ways out", () => {
    const t = claudeAuthRefusalText("x");
    assert.match(t, /ANTHROPIC_API_KEY/);
    assert.match(t, /claude setup-token[\s\S]*CLAUDE_CODE_OAUTH_TOKEN/);
    assert.match(t, /sudo -u <agent-user> claude auth login/);
  });

  it("the module exports no keychain reader or refresher any more", () => {
    for (const name of ["readClaudeOauthFromKeychain", "refreshClaudeOauthViaCli", "injectClaudeOauthFromKeychain", "CLAUDE_CODE_CREDENTIALS_LABEL"]) {
      assert.equal(name in mod, false, `${name} is exported again`);
    }
  });
});
