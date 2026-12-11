/**
 * Q5 — ConnectionsView honesty.
 *
 * GitHub/Gmail on the deferral / not_configured path never render Connected
 * and never call OAuth. Execution Worker uses OS vocabulary (token linked /
 * Operational / Degraded / Paused) — a dead watch is not generic Connected.
 *
 * Mutation: invent Connected for GitHub/Gmail while deferred, drop
 * This Mac copy, or label a dead watch Connected → this file goes red.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { connectionsOauthToolRows } from "../base44/shared/github-connector-status.js";
import { executionWorkerStatus } from "../src/lib/company-mac-state.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const VIEW = join(root, "src/components/os/views/ConnectionsView.jsx");

function codeOnly(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ""))
    .replace(/^[ \t]*\/\/.*$/gm, "");
}

function loadHonesty() {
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

const src = readFileSync(VIEW, "utf8");
const code = codeOnly(src);
const honesty = loadHonesty();

describe("ConnectionsView does not invent Connected for GitHub/Gmail", () => {
  it("deferral / not_configured path is Not on tip yet — never Connected, never OAuth", () => {
    assert.equal(honesty.oauthToolsDeferred({ deferred: true }), true);
    assert.equal(honesty.oauthToolsDeferred({ platform: "supabase" }, "supabase"), true);
    assert.equal(honesty.oauthToolsDeferred({ workspace: { platform: "supabase" } }), true);

    for (const health of [
      { deferred: true },
      { platform: "supabase", workspace: { github_connected: true, gmail_connected: true } },
    ]) {
      const { github, gmail } = honesty.connectionsGithubGmail(health, health.platform);
      assert.equal(github.connected, false, "deferred GitHub must not be Connected");
      assert.equal(gmail.connected, false, "deferred Gmail must not be Connected");
      assert.equal(github.label, "Not on tip yet");
      assert.equal(gmail.label, "Not on tip yet");
      assert.equal(github.key, "not_configured");
      assert.equal(gmail.key, "not_configured");
      assert.equal(github.action, null);
      assert.equal(gmail.action, null);
      assert.notEqual(github.label, "Connected");
      assert.notEqual(gmail.label, "Connected");
      assert.equal(honesty.toolRowConnected(github), false);
      assert.equal(honesty.toolRowConnected(gmail), false);
    }
  });

  it("not_configured from connectionsOauthToolRows never becomes Connected on the view", () => {
    const { github, gmail } = honesty.connectionsGithubGmail({
      workspace: { github_connected: false, gmail_connected: false },
      operator: { github_oauth: false, google_oauth: false },
    });
    assert.equal(github.label, "NOT CONFIGURED");
    assert.equal(gmail.label, "NOT CONFIGURED");
    assert.equal(github.connected, false);
    assert.equal(gmail.connected, false);
    assert.equal(github.key, "not_configured");
    assert.equal(gmail.key, "not_configured");
    assert.equal(honesty.toolRowConnected(github), false);
    assert.equal(honesty.toolRowConnected(gmail), false);
    assert.equal(honesty.toolRowConnected({ connected: true, label: "NOT CONFIGURED" }), false);
    assert.equal(honesty.toolRowConnected({ connected: true, label: "Not on tip yet" }), false);
    assert.equal(honesty.toolRowConnected({ connected: true, label: "Connected" }), true);
  });

  it("source keeps the deferral/not_configured honesty gate and does not call OAuth", () => {
    assert.match(src, /Not on tip yet/);
    assert.match(src, /not_configured/);
    assert.match(src, /connectionsOauthToolRows/);
    assert.match(src, /toolRowConnected/);
    assert.match(src, /oauthToolsDeferred/);
    const tip = src.slice(src.indexOf("const TIP_GITHUB"), src.indexOf("export function oauthToolsDeferred"));
    assert.match(tip, /connected: false/);
    assert.doesNotMatch(tip, /["']Connected["']/);
    assert.match(code, /onAction: \(!supabaseTip && githubStatus\.action\) \? onConnectGitHub : null/);
    assert.match(code, /onAction: \(!supabaseTip && gmailStatus\.action\) \? onConnectGmail : null/);
    assert.doesNotMatch(code, /github-oauth|gmail-oauth|\/login\/oauth/);
    assert.doesNotMatch(code, /fetch\([^)]*oauth/i);
  });
});

describe("ConnectionsView This Mac uses company Mac language", () => {
  it("Operational / Degraded / Paused — never Connected for a dead watch", () => {
    const online = executionWorkerStatus({
      worker_online: true,
      cli_linked: true,
      claude_code_connected: true,
      repos_registered: 1,
      watched_repos: ["acme/app"],
      work_claimable: true,
    });
    assert.equal(online.statusLabel, "Operational");
    assert.notEqual(online.statusLabel, "Connected");
    assert.equal(online.connected, true);

    const stale = executionWorkerStatus({
      cli_linked: true,
      worker_online: false,
      worker_stale: true,
    });
    assert.equal(stale.statusLabel, "Degraded");
    assert.equal(stale.connected, false);
    assert.notEqual(stale.statusLabel, "Connected");
    assert.notEqual(stale.statusLabel, "Linked");

    const deadWatch = executionWorkerStatus({
      cli_linked: true,
      worker_online: false,
      worker_stale: false,
    });
    assert.equal(deadWatch.statusLabel, "Paused");
    assert.equal(deadWatch.connected, false);
    assert.notEqual(deadWatch.statusLabel, "Connected");
    assert.notEqual(deadWatch.statusLabel, "Linked");

    const unlinked = executionWorkerStatus({ cli_linked: false });
    assert.equal(unlinked.statusLabel, "Not connected");
    assert.equal(unlinked.connected, false);
    assert.notEqual(unlinked.statusLabel, "Connected");

      /* RESTATED, NOT WEAKENED. The fixture used to say `status: "stale"` — a
       * field NO producer sends: `public.environments` has no status column and
       * neither select asks for one, so this fixture was the only place that
       * value ever existed, and the assertion passed against a shape production
       * never produces. `last_seen_at` is what is really sent, and the one
       * derivation (`environmentPresence`) reads it: 6 minutes is between
       * ENV_ONLINE_MS (2 min) and ENV_STALE_MS (15 min), which is stale. The
       * old stamp, 2026-08-13, is eleven days gone — offline, not stale.
       * See test/connections-does-not-call-an-online-mac-offline.test.js. */
    const envStale = executionWorkerStatus(
      { cli_linked: true },
      { last_seen_at: new Date(Date.now() - 6 * 60_000).toISOString() },
    );
    assert.equal(envStale.statusLabel, "Degraded");
    assert.equal(envStale.connected, false);
  });

  it("source puts This Mac first-class and keeps classic Terminal as hatch", () => {
    assert.match(src, /Connect this machine/);
    assert.match(src, /This machine/);
    assert.match(src, /morning watch/);
    assert.match(src, /launchd/i);
    assert.match(src, /executionWorkerStatus/);
    assert.match(src, /companyMacState/);
    assert.doesNotMatch(code, /workerOnline\s*\?\s*"Connected\."/);
    const workerIdx = src.indexOf('section-title">This machine');
    const toolsIdx = src.indexOf('section-title">Tools');
    assert.ok(workerIdx > -1 && toolsIdx > workerIdx, "This machine must render before Tools");
  });
});
