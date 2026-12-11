/**
 * GitHub connector honesty — THE-COMPANY.md §38.
 *
 * GitHub OAuth is not invented. Status is observed | inferred | unknown.
 * Never Connected from a missing payload or a boolean claim alone.
 * Never mint OAuth URLs.
 *
 * Mutation: github.connected === true without an observed OAuth token/install
 * (or whoami login), missing payload labelled Connected, or an authorize URL
 * minted here → this file goes red.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  githubConnectorStatus,
  githubOAuthObservation,
  connectionsOauthToolRows,
  GITHUB_STATUS_PROVENANCE,
} from "../base44/shared/github-connector-status.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const STATUS = join(root, "base44/shared/github-connector-status.js");
const VIEW = join(root, "src/components/os/views/ConnectionsView.jsx");

function neverConnected(s, why) {
  assert.equal(s.connected, false, why);
  assert.notEqual(s.label, "Connected", why);
  assert.notEqual(s.key, "connected", why);
}

function loadViewHonesty() {
  const src = readFileSync(VIEW, "utf8");
  const start = src.indexOf("const LAUNCHD_CMD");
  const end = src.indexOf("function statusPill");
  assert.ok(start >= 0 && end > start, "honesty helpers missing from ConnectionsView");
  const slice = src.slice(start, end).replace(/^export /gm, "");
  const fn = new Function(
    "connectionsOauthToolRows",
    `${slice}\nreturn { oauthToolsDeferred, connectionsGithubGmail, toolRowConnected };`,
  );
  return fn(connectionsOauthToolRows);
}

describe("missing payload is Unknown / Not on tip — never Connected", () => {
  it("empty / null / undefined input is unknown, not Connected", () => {
    for (const input of [undefined, null, {}, { workspace: {} }]) {
      const s = input && input.workspace
        ? connectionsOauthToolRows(input).github
        : githubConnectorStatus(input);
      neverConnected(s, `payload ${JSON.stringify(input)}`);
      assert.equal(s.provenance, GITHUB_STATUS_PROVENANCE.UNKNOWN);
      assert.match(s.label, /^(Unknown|Not on tip yet)$/);
      assert.equal(s.action, null);
    }
  });

  it("operator omitted is unknown, not NOT CONFIGURED invented as Connected", () => {
    const s = githubConnectorStatus({ github_connected: false });
    neverConnected(s, "no operator");
    assert.equal(s.key, "unknown");
    assert.equal(s.label, "Unknown");
  });
});

describe("github.connected is never true without an observed OAuth token/install", () => {
  const unobserved = [
    { github_connected: true },
    { github_connected: true, operator: { github_oauth: true } },
    { github_connected: true, repos_registered: 3, operator: { github_oauth: true } },
    { github_connected: true, hook_capability: "granted", operator: { github_oauth: true } },
    { github_connected: true, github_login: "", operator: { github_oauth: true } },
    { github_connected: true, token_prefix: "  ", operator: { github_oauth: true } },
    { github_connected: true, installation_id: null, operator: { github_oauth: true } },
  ];

  it("boolean github_connected without token/install/login never mints Connected", () => {
    for (const input of unobserved) {
      const s = githubConnectorStatus(input);
      neverConnected(s, JSON.stringify(input));
      assert.notEqual(s.provenance, GITHUB_STATUS_PROVENANCE.OBSERVED, JSON.stringify(input));
    }
  });

  it("connectionsOauthToolRows same hole — claimed connected, nothing observed", () => {
    const { github } = connectionsOauthToolRows({
      workspace: { github_connected: true, repos_registered: 2 },
      operator: { github_oauth: true },
    });
    neverConnected(github, "health boolean only");
    assert.equal(github.provenance, GITHUB_STATUS_PROVENANCE.INFERRED);
  });

  it("observation helper: boolean is inferred; token/install/login is observed", () => {
    assert.equal(githubOAuthObservation({ github_connected: true }).provenance, "inferred");
    assert.equal(githubOAuthObservation({}).provenance, "unknown");
    assert.equal(githubOAuthObservation(null).provenance, "unknown");
    assert.equal(githubOAuthObservation({ token_prefix: "gho_ab12" }).provenance, "observed");
    assert.equal(githubOAuthObservation({ has_token: true }).provenance, "observed");
    assert.equal(githubOAuthObservation({ installation_id: "123" }).provenance, "observed");
    assert.equal(githubOAuthObservation({ github_login: "acme" }).provenance, "observed");
    assert.equal(githubOAuthObservation({ granted_scopes: ["repo"] }).provenance, "observed");
  });

  it("Connected is legal only after an observed token, install, or whoami login", () => {
    const token = githubConnectorStatus({
      github_connected: true,
      token_prefix: "gho_ab12",
      operator: { github_oauth: true },
    });
    assert.equal(token.connected, true);
    assert.equal(token.label, "Connected");
    assert.equal(token.provenance, "observed");

    const install = githubConnectorStatus({
      github_connected: true,
      installation_id: "42",
      operator: { github_oauth: true },
    });
    assert.equal(install.connected, true);
    assert.equal(install.provenance, "observed");

    const whoami = githubConnectorStatus({
      github_connected: true,
      github_login: "acme",
      operator: { github_oauth: true },
    });
    assert.equal(whoami.connected, true);
    assert.equal(whoami.provenance, "observed");
  });

  it("Connected implies provenance observed; a boolean claim never qualifies", () => {
    const observed = githubConnectorStatus({
      github_connected: true,
      github_login: "acme",
      token_prefix: "gho_x",
      operator: { github_oauth: true },
    });
    assert.equal(observed.connected, true);
    assert.equal(observed.provenance, "observed");
    assert.equal(observed.label, "Connected");

    const claimed = githubConnectorStatus({
      github_connected: true,
      operator: { github_oauth: true },
    });
    assert.notEqual(claimed.connected, true);
    assert.notEqual(claimed.provenance, "observed");
    assert.notEqual(claimed.label, "Connected");
  });
});

describe("never mint OAuth URLs", () => {
  it("status helper source has no authorize URL or client_id", () => {
    const src = readFileSync(STATUS, "utf8");
    assert.doesNotMatch(src, /github\.com\/login\/oauth/);
    assert.doesNotMatch(src, /client_id=/);
    assert.doesNotMatch(src, /https:\/\/github\.com\/login/);
    assert.doesNotMatch(src, /oauth\/authorize/);
  });
});

describe("ConnectionsView supabase / deferred still does not mint Connected", () => {
  const honesty = loadViewHonesty();

  it("TIP_GITHUB / deferred / supabase stay Not on tip yet", () => {
    for (const health of [
      { deferred: true, workspace: { github_connected: true } },
      { platform: "supabase", workspace: { github_connected: true, gmail_connected: true } },
    ]) {
      const { github } = honesty.connectionsGithubGmail(health, health.platform);
      neverConnected(github, JSON.stringify(health));
      assert.equal(github.label, "Not on tip yet");
      assert.equal(github.action, null);
      assert.equal(honesty.toolRowConnected(github), false);
    }
  });

  it("source TIP_GITHUB is connected: false and never labels Connected", () => {
    const src = readFileSync(VIEW, "utf8");
    const tip = src.slice(src.indexOf("const TIP_GITHUB"), src.indexOf("export function oauthToolsDeferred"));
    assert.match(tip, /connected:\s*false/);
    assert.match(tip, /Not on tip yet/);
    assert.doesNotMatch(tip, /["']Connected["']/);
    assert.doesNotMatch(src, /github\.com\/login\/oauth/);
  });
});
