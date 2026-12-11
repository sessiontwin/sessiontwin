/**
 * Wave 3 — Connections tell the truth about expiry and reconnect.
 * Missing secrets / expired / read-only-for-send never render Connected.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  githubConnectorStatus,
  gmailConnectorStatus,
  oauthCredentialExpired,
  connectorStatusPill,
  connectionsOauthToolRows,
} from "../base44/shared/github-connector-status.js";
import { buildConnectionHealth } from "../base44/shared/connection-health.js";
import { HOOK_CAPABILITY } from "../base44/shared/github-oauth.js";
import { SEND_CAPABILITY } from "../base44/shared/gmail-oauth.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

describe("missing OAuth secrets never say Connected", () => {
  it("GitHub missing GITHUB_CLIENT_* → NOT CONFIGURED", () => {
    const s = githubConnectorStatus({
      github_connected: false,
      operator: { github_oauth: false },
    });
    assert.equal(s.key, "not_configured");
    assert.equal(s.label, "NOT CONFIGURED");
    assert.equal(s.connected, false);
    assert.notEqual(s.label, "Connected");
    assert.equal(s.action, null);
  });

  it("Gmail missing GOOGLE_CLIENT_* → NOT CONFIGURED", () => {
    const s = gmailConnectorStatus({
      gmail_connected: false,
      operator: { google_oauth: false },
    });
    assert.equal(s.label, "NOT CONFIGURED");
    assert.equal(s.connected, false);
    assert.notEqual(s.label, "Connected");
  });

  it("stored GitHub token without OAuth secrets is BROKEN, not Connected", () => {
    const s = githubConnectorStatus({
      github_connected: true,
      github_login: "acme",
      operator: { github_oauth: false },
    });
    assert.equal(s.label, "BROKEN");
    assert.equal(s.connected, false);
  });
});

describe("expired / insufficient scope → RECONNECT, never Connected", () => {
  it("expired GitHub token is EXPIRED with Reconnect CTA", () => {
    const s = githubConnectorStatus({
      github_connected: true,
      github_login: "acme",
      operator: { github_oauth: true },
      expired: true,
    });
    assert.equal(s.key, "expired");
    assert.equal(s.label, "EXPIRED");
    assert.equal(s.connected, false);
    assert.equal(s.action, "Reconnect");
    assert.equal(s.reconnect, true);
    assert.notEqual(s.label, "Connected");
  });

  it("token_expires_at in the past is expired", () => {
    assert.equal(oauthCredentialExpired({ token_expires_at: "2020-01-01T00:00:00Z" }), true);
    assert.equal(oauthCredentialExpired({ token_expires_at: "2099-01-01T00:00:00Z" }), false);
    assert.equal(oauthCredentialExpired({ last_auth_error: "invalid_grant" }), true);
    assert.equal(oauthCredentialExpired(null), false);
  });

  it("GitHub missing webhook scope is RECONNECT, not Connected", () => {
    const s = githubConnectorStatus({
      github_connected: true,
      github_login: "acme",
      repos_registered: 2,
      operator: { github_oauth: true },
      hook_capability: HOOK_CAPABILITY.RECONSENT_REQUIRED,
    });
    assert.equal(s.key, "reconnect");
    assert.equal(s.label, "RECONNECT");
    assert.equal(s.connected, false);
    assert.equal(s.action, "Reconnect");
  });

  it("Gmail read-only-for-send is RECONNECT, not Connected", () => {
    const s = gmailConnectorStatus({
      gmail_connected: true,
      gmail_address: "founder@co.com",
      operator: { google_oauth: true },
      send_capability: SEND_CAPABILITY.RECONSENT_REQUIRED,
    });
    assert.equal(s.key, "reconnect");
    assert.equal(s.label, "RECONNECT");
    assert.equal(s.connected, false);
    assert.equal(s.action, "Reconnect");
    assert.match(s.detail, /send/i);
  });

  it("Gmail expired is EXPIRED with Reconnect CTA", () => {
    const s = gmailConnectorStatus({
      gmail_connected: true,
      gmail_address: "founder@co.com",
      operator: { google_oauth: true },
      expired: true,
    });
    assert.equal(s.label, "EXPIRED");
    assert.equal(s.connected, false);
    assert.equal(s.action, "Reconnect");
  });

  it("healthy GitHub+Gmail still say Connected", () => {
    const gh = githubConnectorStatus({
      github_connected: true,
      github_login: "acme",
      repos_registered: 1,
      operator: { github_oauth: true },
      hook_capability: HOOK_CAPABILITY.GRANTED,
    });
    const gm = gmailConnectorStatus({
      gmail_connected: true,
      gmail_address: "founder@co.com",
      operator: { google_oauth: true },
      send_capability: SEND_CAPABILITY.GRANTED,
    });
    assert.equal(gh.label, "Connected");
    assert.equal(gh.connected, true);
    assert.equal(gh.action, null);
    assert.equal(gm.label, "Connected");
    assert.equal(gm.connected, true);
  });
});

describe("mutation: Connected while expired → red", () => {
  it("githubConnectorStatus refuses Connected when expired", () => {
    const s = githubConnectorStatus({
      github_connected: true,
      operator: { github_oauth: true },
      expired: true,
      hook_capability: HOOK_CAPABILITY.GRANTED,
    });
    assert.notEqual(s.label, "Connected");
    assert.equal(s.connected, false);
    const pill = connectorStatusPill({ ...s, connected: true });
    assert.equal(pill.className, "pill danger");
    assert.equal(pill.label, "EXPIRED");
  });

  it("connectorStatusPill never paints EXPIRED/RECONNECT as ok", () => {
    for (const label of ["EXPIRED", "RECONNECT", "NOT CONFIGURED", "BROKEN"]) {
      const pill = connectorStatusPill({ connected: true, label });
      assert.equal(pill.className, "pill danger", label);
    }
  });

  it("expired branch precedes Connected in githubConnectorStatus source", () => {
    const src = readFileSync(join(root, "base44/shared/github-connector-status.js"), "utf8");
    const ghFn = stripComments(src).split("export function githubConnectorStatus")[1].split("export function")[0];
    const expiredIdx = ghFn.indexOf('key: "expired"');
    const connectedIdx = ghFn.indexOf('key: "connected"');
    assert.ok(expiredIdx >= 0 && expiredIdx < connectedIdx, "expired must win over Connected");
  });

  it("connectorStatusPill applies danger before ok", () => {
    const src = readFileSync(join(root, "base44/shared/github-connector-status.js"), "utf8");
    const pillFn = stripComments(src).split("export function connectorStatusPill")[1].split("export function")[0];
    assert.ok(pillFn.indexOf("pill danger") < pillFn.indexOf("pill ok"));
  });
});

describe("Connections surface: reconnect CTA, never Connected when broken", () => {
  it("connectionsOauthToolRows: expired GitHub is Reconnect, not Connected", () => {
    const { github, gmail } = connectionsOauthToolRows({
      workspace: {
        github_connected: true,
        github_login: "acme",
        github_expired: true,
        gmail_connected: false,
      },
      operator: { github_oauth: true, google_oauth: true },
    });
    assert.notEqual(github.label, "Connected");
    assert.equal(github.connected, false);
    assert.equal(github.action, "Reconnect");
    assert.equal(gmail.action, "Connect");
  });

  it("connectionsOauthToolRows: missing secrets never Connected", () => {
    const { github, gmail } = connectionsOauthToolRows({
      workspace: { github_connected: false, gmail_connected: true, gmail_address: "a@b.com" },
      operator: { github_oauth: false, google_oauth: false },
    });
    assert.equal(github.label, "NOT CONFIGURED");
    assert.equal(gmail.label, "BROKEN");
    assert.equal(github.connected, false);
    assert.equal(gmail.connected, false);
  });

  it("ConnectionsView uses connectionsOauthToolRows and Reconnect CTA", () => {
    const src = readFileSync(join(root, "src/components/os/views/ConnectionsView.jsx"), "utf8");
    assert.match(src, /connectionsOauthToolRows/);
    assert.match(src, /connectorStatusPill/);
    assert.match(src, /githubStatus\.action/);
    assert.match(src, /gmailStatus\.action/);
    assert.doesNotMatch(src, /connected:\s*Boolean\(w\.gmail_connected\)/);
    assert.doesNotMatch(src, /githubStatus\.key === "not_connected" \? "Connect"/);
  });

  it("ConnectionsView reconnect goes to OAuth settings, not PAT paste", () => {
    const view = readFileSync(join(root, "src/components/os/views/ConnectionsView.jsx"), "utf8");
    const os = readFileSync(join(root, "src/pages/OS.runtime.jsx"), "utf8");
    assert.doesNotMatch(view, /PAT|ghp_/);
    assert.match(os, /onConnectGitHub=\{\(\) => navigate\("\/settings#git"\)\}/);
    assert.match(os, /onConnectGmail=\{\(\) => navigate\("\/settings#mail"\)\}/);
    const settings = readFileSync(join(root, "src/pages/Settings.jsx"), "utf8");
    assert.match(settings, /Reconnect with GitHub/);
    assert.match(settings, /github-oauth/);
    assert.match(settings, /Reconnect with Google/);
    assert.match(settings, /gmail-oauth/);
    assert.match(settings, /devBypassEnabled\(\)/);
  });
});

describe("buildConnectionHealth stamps expiry and capability honestly", () => {
  function withEnv(vars, fn) {
    const prev = {};
    for (const [k, v] of Object.entries(vars)) {
      prev[k] = process.env[k];
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    return Promise.resolve()
      .then(fn)
      .finally(() => {
        for (const [k, v] of Object.entries(prev)) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
      });
  }

  it("expired GitHub row → github_status EXPIRED, never Connected", () => withEnv({
    GITHUB_CLIENT_ID: "Iv1.test",
    GITHUB_CLIENT_SECRET: "test-secret",
    GOOGLE_CLIENT_ID: "g-test",
    GOOGLE_CLIENT_SECRET: "g-secret",
    STWIN_SIGNING_JWK: '{"kty":"EC"}',
  }, async () => {
    const sr = {
      entities: {
        GitConnection: {
          async filter() {
            return [{
              github_login: "alice",
              token_expires_at: "2020-01-01T00:00:00Z",
              granted_scopes: ["read:user", "repo", "admin:repo_hook"],
            }];
          },
        },
        MailConnection: { async filter() { return []; } },
        Repository: { async filter() { return [{ id: "r1" }]; } },
        Mission: { async filter() { return []; } },
      },
    };
    const h = await buildConnectionHealth(sr, { id: "ws1", cli_token_hash: "abc" });
    assert.equal(h.workspace.github_expired, true);
    assert.equal(h.github_status.label, "EXPIRED");
    assert.equal(h.github_status.connected, false);
    assert.equal(h.github_status.action, "Reconnect");
    assert.equal(h.workspace.ready_for_git_routing, false);
    assert.ok(h.checks.some((c) => c.id === "github_expired"));
  }));

  it("missing GITHUB_CLIENT_* → NOT CONFIGURED even with a stored token", () => withEnv({
    GITHUB_CLIENT_ID: undefined,
    GITHUB_CLIENT_SECRET: undefined,
    STWIN_SIGNING_JWK: '{"kty":"EC"}',
  }, async () => {
    const sr = {
      entities: {
        GitConnection: { async filter() { return [{ github_login: "alice" }]; } },
        MailConnection: { async filter() { return []; } },
        Repository: { async filter() { return []; } },
        Mission: { async filter() { return []; } },
      },
    };
    const h = await buildConnectionHealth(sr, { id: "ws1" });
    assert.equal(h.operator.github_oauth, false);
    assert.equal(h.github_status.label, "BROKEN");
    assert.equal(h.github_status.connected, false);
    const missing = githubConnectorStatus({
      github_connected: false,
      operator: h.operator,
    });
    assert.equal(missing.label, "NOT CONFIGURED");
  }));

  it("Gmail readonly scopes → RECONNECT, not Connected", () => withEnv({
    GOOGLE_CLIENT_ID: "g-test",
    GOOGLE_CLIENT_SECRET: "g-secret",
    GITHUB_CLIENT_ID: "Iv1.test",
    GITHUB_CLIENT_SECRET: "test-secret",
    STWIN_SIGNING_JWK: '{"kty":"EC"}',
  }, async () => {
    const sr = {
      entities: {
        GitConnection: { async filter() { return []; } },
        MailConnection: {
          async filter() {
            return [{
              gmail_address: "founder@co.com",
              granted_scopes: ["https://www.googleapis.com/auth/gmail.readonly"],
            }];
          },
        },
        Repository: { async filter() { return []; } },
        Mission: { async filter() { return []; } },
      },
    };
    const h = await buildConnectionHealth(sr, { id: "ws1" });
    assert.equal(h.workspace.gmail_send_capability, SEND_CAPABILITY.RECONSENT_REQUIRED);
    assert.equal(h.gmail_status.label, "RECONNECT");
    assert.equal(h.gmail_status.connected, false);
    assert.equal(h.gmail_status.action, "Reconnect");
    assert.ok(h.checks.some((c) => c.id === "gmail_send"));
  }));
});
