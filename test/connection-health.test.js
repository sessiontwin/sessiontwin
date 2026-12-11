import { test } from "node:test";
import assert from "node:assert/strict";
import {
  operatorSecretsHealth,
  buildConnectionHealth,
  integrationBlockingFailures,
} from "../base44/shared/connection-health.js";

test("operatorSecretsHealth never returns secret values", () => {
  process.env.STWIN_SIGNING_JWK = '{"kty":"EC","crv":"P-256"}';
  process.env.GITHUB_TOKEN = "ghp_supersecret";
  const op = operatorSecretsHealth();
  assert.equal(op.stwin_signing_jwk, true);
  assert.equal(op.github_token, true);
  assert.equal(typeof op.github_oauth, "boolean");
  assert.equal(typeof op.google_oauth, "boolean");
  assert.equal(JSON.stringify(op).includes("ghp_supersecret"), false);
  delete process.env.STWIN_SIGNING_JWK;
  delete process.env.GITHUB_TOKEN;
});

test("buildConnectionHealth flags missing CLI and lists last mission", async () => {
  const ws = {
    id: "ws1",
    cli_token_hash: null,
    cli_token_prefix: null,
  };
  const sr = {
    entities: {
      GitConnection: { async filter() { return []; } },
      MailConnection: { async filter() { return []; } },
      Repository: { async filter() { return []; } },
      Mission: {
        async filter() {
          return [{
            id: "m1",
            status: "completed",
            source: "cli",
            goal: "fix bug",
            created_date: "2026-08-07T10:00:00Z",
          }];
        },
      },
    },
  };
  const h = await buildConnectionHealth(sr, ws);
  assert.equal(h.workspace.cli_linked, false);
  assert.equal(h.workspace.gmail_connected, false);
  assert.equal(h.last_mission.id, "m1");
  assert.ok(h.checks.some((c) => c.id === "cli"));
  assert.ok(h.checks.some((c) => c.id === "gmail"));
  assert.ok(h.blocking.some((b) => b.id === "cli_unlinked"));
  assert.ok(h.operator);
  assert.ok(Array.isArray(h.machine_tools));
  assert.equal(h.workspace.claude_code_connected, false);
});

test("buildConnectionHealth ready when CLI linked and integrations consistent", async () => {
  const ws = { id: "ws1", cli_token_hash: "abc", cli_token_prefix: "morn_abc…" };
  process.env.STWIN_SIGNING_JWK = '{"kty":"EC"}';
  process.env.GITHUB_TOKEN = "ghp_x";
  process.env.GITHUB_WEBHOOK_SECRET = "whsec";
  const sr = {
    entities: {
      GitConnection: { async filter() { return [{ github_login: "alice" }]; } },
      MailConnection: { async filter() { return [{ gmail_address: "founder@co.com" }]; } },
      Repository: { async filter() { return [{ id: "r1" }]; } },
      Mission: { async filter() { return [{ id: "m1", status: "running", source: "cli", goal: "x", created_date: "2026-08-07T10:00:00Z" }]; } },
      Environment: {
        async filter() {
          return [{
            id: "e1",
            label: "Mac",
            last_seen_at: new Date().toISOString(),
            tools: ["cli://claude-code"],
          }];
        },
      },
    },
  };
  const h = await buildConnectionHealth(sr, ws);
  assert.equal(h.workspace.ready_for_cli, true);
  assert.equal(h.workspace.ready_for_git_routing, true);
  assert.equal(h.workspace.ready_for_email_agent, true);
  assert.equal(h.workspace.claude_code_connected, true);
  assert.equal(h.workspace.any_machine_tool_connected, true);
  assert.ok(h.machine_tools.some((t) => t.id === "claude-code" && t.connected));

  assert.equal(h.workspace.gmail_address, "founder@co.com");
  assert.equal(h.workspace.worker_online, true);
  assert.equal(h.blocking.length, 0);
  delete process.env.STWIN_SIGNING_JWK;
  delete process.env.GITHUB_TOKEN;
  delete process.env.GITHUB_WEBHOOK_SECRET;
});

test("FAIL-LOUD: worker offline with machine_queue is blocking + error check", async () => {
  const ws = { id: "ws1", cli_token_hash: "abc" };
  process.env.STWIN_SIGNING_JWK = '{"kty":"EC"}';
  const sr = {
    entities: {
      GitConnection: { async filter() { return []; } },
      MailConnection: { async filter() { return []; } },
      Repository: { async filter() { return []; } },
      Mission: {
        async filter() {
          return [{
            id: "mq1",
            source: "cli",
            kind: "machine_queue",
            status: "running",
            lease_holder: null,
            goal: "waiting forever",
          }];
        },
      },
      Environment: { async filter() { return []; } },
    },
  };
  const h = await buildConnectionHealth(sr, ws);
  assert.equal(h.workspace.queue_waiting, 1);
  assert.ok(h.blocking.some((b) => b.id === "worker_offline_with_work"));
  assert.ok(h.checks.some((c) => c.id === "cli_watch" && c.level === "error"));
  assert.equal(h.ok, false);
  delete process.env.STWIN_SIGNING_JWK;
});

test("FAIL-LOUD: github without repos is blocking", () => {
  const b = integrationBlockingFailures({
    cli_linked: true,
    worker_online: true,
    github_connected: true,
    repos_registered: 0,
    operator: { stwin_signing_jwk: true, github_webhook_secret: true },
  });
  assert.ok(b.some((x) => x.id === "github_without_repos"));
});

test("FAIL-LOUD: github without webhook secret is blocking", () => {
  const b = integrationBlockingFailures({
    cli_linked: true,
    worker_online: true,
    github_connected: true,
    repos_registered: 1,
    operator: { stwin_signing_jwk: true, github_webhook_secret: false },
  });
  assert.ok(b.some((x) => x.id === "github_webhook_secret"));
});
