import { test } from "node:test";
import assert from "node:assert/strict";
import {
  verifyGitHubWebhookSignature,
  applyGitHubEvent,
} from "../base44/shared/github-webhook.js";

async function signGitHub(body, secret) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  const hex = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `sha256=${hex}`;
}

test("verifyGitHubWebhookSignature accepts valid HMAC", async () => {
  const secret = "gh_wh_secret";
  const body = '{"zen":"Design for failure."}';
  const header = await signGitHub(body, secret);
  assert.equal(await verifyGitHubWebhookSignature(body, header, secret), true);
  assert.equal(await verifyGitHubWebhookSignature(body + " ", header, secret), false);
});

test("applyGitHubEvent wakes advance on check_run.completed", async () => {
  process.env.ALLOW_ANY_GITHUB_REPO = "1";
  const invoked = [];
  const sr = {
    entities: {
      Mission: {
        async filter(q) {
          if (q.status === "verifying") {
            return [{
              id: "mission-ci",
              repo: "acme/demo",
              head_sha: "sha123",
              status: "verifying",
              source: "cloud",
            }];
          }
          return [];
        },
        async update() {
          return {};
        },
      },
    },
    functions: {
      invoke(name, args) {
        invoked.push({ name, args });
        return { data: { ok: true, advanced: [{ mission: "mission-ci", waiting: "ci" }] } };
      },
    },
  };

  const event = {
    repository: { full_name: "acme/demo" },
    action: "completed",
    check_run: { head_sha: "sha123", status: "completed", conclusion: "success" },
  };
  const res = await applyGitHubEvent("check_run", event, sr);
  assert.equal(res.ok, true);
  assert.equal(res.missions, 1);
  assert.equal(invoked.length, 1);
  assert.equal(invoked[0].name, "advance");
  assert.equal(invoked[0].args.mission_id, "mission-ci");
  delete process.env.ALLOW_ANY_GITHUB_REPO;
});

test("applyGitHubEvent syncs head_sha on pull_request.synchronize", async () => {
  process.env.ALLOW_ANY_GITHUB_REPO = "1";
  const updates = [];
  const sr = {
    entities: {
      Mission: {
        async filter(q) {
          if (q.status === "verifying") {
            return [{
              id: "m-pr",
              repo: "acme/demo",
              head_sha: "oldsha",
              pr_number: 42,
              status: "verifying",
              source: "cloud",
            }];
          }
          if (q.status === "running") return [];
          return [];
        },
        async update(id, patch) {
          updates.push({ id, patch });
          return { id, ...patch };
        },
      },
    },
    functions: {
      invoke() {
        return { data: { ok: true } };
      },
    },
  };

  const res = await applyGitHubEvent("pull_request", {
    repository: { full_name: "Acme/Demo" },
    action: "synchronize",
    pull_request: { number: 42, head: { sha: "newsha" } },
  }, sr);

  assert.equal(res.ok, true);
  assert.equal(res.event, "pull_request");
  assert.ok(updates.some((u) => u.patch.head_sha === "newsha"));
  delete process.env.ALLOW_ANY_GITHUB_REPO;
});

test("applyGitHubEvent ignores disallowed repos", async () => {
  delete process.env.ALLOW_ANY_GITHUB_REPO;
  delete process.env.GITHUB_ALLOWED_REPOS;
  const res = await applyGitHubEvent("check_run", {
    repository: { full_name: "evil/other" },
    action: "completed",
    check_run: { head_sha: "x" },
  }, { entities: { Mission: { filter: async () => [] } }, functions: { invoke: () => {} } });
  assert.equal(res.ignored, true);
  assert.equal(res.reason, "repo_not_allowed");
});

async function ensureSigningKeyForEnqueue() {
  // Real appendStep path needs a valid ECDSA P-256 JWK.
  const { privateKey } = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  process.env.STWIN_SIGNING_JWK = JSON.stringify(
    await crypto.subtle.exportKey("jwk", privateKey),
  );
}

function makeEnqueueSr({ draftRepo = "acme/app", alreadyOpen = [] } = {}) {
  const missions = [...alreadyOpen];
  const contracts = [];
  const steps = [];
  const workspace = {
    id: "ws-gh",
    owner_email: "owner@acme.test",
    member_emails: ["owner@acme.test"],
    plan: "pro",
    acl_epoch: 1,
  };
  return {
    workspace,
    missions,
    steps,
    entities: {
      Repository: {
        async filter(q) {
          if (q.full_name === draftRepo && q.status === "active") {
            return [{
              id: "repo1",
              workspace_id: workspace.id,
              full_name: draftRepo,
              status: "active",
              owner_email: workspace.owner_email,
            }];
          }
          return [];
        },
      },
      Workspace: {
        async get(id) {
          return id === workspace.id ? workspace : null;
        },
        async update(id, patch) {
          if (id === workspace.id) Object.assign(workspace, patch);
          return workspace;
        },
      },
      Mission: {
        async filter(q) {
          return missions.filter((m) => {
            if (q.status && m.status !== q.status) return false;
            return true;
          });
        },
        async create(row) {
          const m = { id: `m-${missions.length + 1}`, ...row };
          missions.push(m);
          return m;
        },
        async update(id, patch) {
          const m = missions.find((x) => x.id === id);
          if (m) Object.assign(m, patch);
          return m;
        },
        async get(id) {
          return missions.find((x) => x.id === id) || null;
        },
      },
      Contract: {
        async create(row) {
          const c = { id: `c-${contracts.length + 1}`, ...row };
          contracts.push(c);
          return c;
        },
      },
      Step: {
        async filter() {
          return [];
        },
        async create(row) {
          const s = { id: `s-${steps.length + 1}`, ...row };
          steps.push(s);
          return s;
        },
      },
    },
    functions: { invoke: async () => ({ data: { ok: true } }) },
  };
}

test("applyGitHubEvent enqueues machine_queue on non-draft PR opened", async () => {
  await ensureSigningKeyForEnqueue();
  delete process.env.ALLOW_ANY_GITHUB_REPO;
  delete process.env.GITHUB_ALLOWED_REPOS;
  const sr = makeEnqueueSr({ draftRepo: "acme/app" });
  const res = await applyGitHubEvent("pull_request", {
    repository: { full_name: "acme/app" },
    action: "opened",
    pull_request: {
      number: 7,
      title: "Fix billing race",
      draft: false,
      head: { sha: "abc" },
    },
  }, sr);
  assert.equal(res.ok, true);
  assert.equal(res.ignored, undefined);
  assert.equal(res.enqueued, 1);
  assert.equal(sr.missions[0].kind, "machine_queue");
  assert.equal(sr.missions[0].pr_number, 7);
  assert.equal(sr.missions[0].head_sha, "abc");
  assert.match(sr.missions[0].goal, /PR #7/);
  assert.ok(sr.steps.length >= 1);
});

test("applyGitHubEvent ignores draft PR opened", async () => {
  const sr = makeEnqueueSr();
  const res = await applyGitHubEvent("pull_request", {
    repository: { full_name: "acme/app" },
    action: "opened",
    pull_request: { number: 8, title: "wip", draft: true, head: { sha: "d" } },
  }, sr);
  assert.equal(res.ignored, true);
  assert.equal(res.reason, "draft_pr");
  assert.equal(sr.missions.length, 0);
});

test("applyGitHubEvent dedupes when open mission already exists for PR", async () => {
  await ensureSigningKeyForEnqueue();
  const sr = makeEnqueueSr({
    alreadyOpen: [{
      id: "existing",
      status: "running",
      repo: "acme/app",
      pr_number: 9,
      kind: "machine_queue",
      source: "cli",
    }],
  });
  const res = await applyGitHubEvent("pull_request", {
    repository: { full_name: "acme/app" },
    action: "opened",
    pull_request: { number: 9, title: "again", draft: false, head: { sha: "e" } },
  }, sr);
  assert.equal(res.ignored, true);
  assert.equal(res.reason, "already_open");
  assert.equal(sr.missions.length, 1);
});

test("applyGitHubEvent enqueues on ready_for_review", async () => {
  await ensureSigningKeyForEnqueue();
  const sr = makeEnqueueSr();
  const res = await applyGitHubEvent("pull_request", {
    repository: { full_name: "acme/app" },
    action: "ready_for_review",
    pull_request: { number: 10, title: "ready", draft: false, head: { sha: "f" } },
  }, sr);
  assert.equal(res.ok, true);
  assert.equal(res.enqueued, 1);
});
