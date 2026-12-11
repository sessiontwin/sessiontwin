/**
 * Connecting a repo has to actually connect it.
 *
 * The finding: there was no call to `POST /repos/{repo}/hooks` anywhere in the
 * backend. Installing the webhook was a manual instruction living inside a
 * docstring, so a founder who connected a repo got a product that looked
 * connected and received nothing — and no surface could tell them, because
 * nothing distinguished "configured" from "working".
 *
 * The second finding: the webhook secret was one global value. That makes a
 * per-workspace hook impossible, and means one tenant's leaked secret forges
 * another tenant's events.
 *
 * These tests are the trap, not the feature. A hook the product *thinks* it
 * installed is worse than no hook, so every assertion below is about the
 * distance between an attempt and an outcome:
 *
 *   - a connection without the scope cannot install, and says why
 *   - GitHub's refusal is recorded as a refusal, never as an install
 *   - one workspace's secret cannot verify another workspace's event
 *   - health says UNKNOWN before it has checked, not "fine"
 *
 * The transport is fake throughout. That is stated plainly rather than papered
 * over: nothing here proves a hook was installed against real GitHub, which
 * needs the founder's re-consent in a browser and `admin:repo_hook` added to
 * the OAuth app.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  ensureRepoWebhook,
  ensureWorkspaceWebhookSecret,
  loadWorkspaceWebhookSecret,
  checkRepoWebhook,
  resolveWebhookSecretCandidates,
  verifyGitHubWebhookDelivery,
  recordWebhookDelivery,
  applyGitHubEvent,
  githubWebhookDeliveryUrl,
  newWebhookSecret,
  WEBHOOK_INSTALL_STATE,
} from "../base44/shared/github-webhook.js";
import {
  hookCapabilityOf,
  hookCapabilityReason,
  parseGitHubGrantedScopes,
  GITHUB_HOOK_SCOPE,
  GITHUB_SCOPES,
  HOOK_CAPABILITY,
} from "../base44/shared/github-oauth.js";
import { encryptGitToken, webhookSecretContext } from "../base44/shared/git-token.js";
import {
  repoWebhookHealth,
  webhookSummary,
  buildConnectionHealth,
} from "../base44/shared/connection-health.js";

const DELIVERY_URL = "https://app.example.com/api/functions/github-webhook";

/** A fixed encryption key for the duration of one test body. */
async function withSecret(body) {
  const prevGit = process.env.GIT_TOKEN_ENCRYPTION_SECRET;
  const prevUrl = process.env.GITHUB_WEBHOOK_URL;
  process.env.GIT_TOKEN_ENCRYPTION_SECRET = "test-webhook-lane-key";
  try {
    return await body();
  } finally {
    if (prevGit === undefined) delete process.env.GIT_TOKEN_ENCRYPTION_SECRET;
    else process.env.GIT_TOKEN_ENCRYPTION_SECRET = prevGit;
    if (prevUrl === undefined) delete process.env.GITHUB_WEBHOOK_URL;
    else process.env.GITHUB_WEBHOOK_URL = prevUrl;
  }
}

/* ── a fake GitHub, and a fake store ──────────────────────────────────────── */

/**
 * A transport that answers like GitHub and RECORDS what was asked of it.
 * The recording is the point: "did we call the hooks endpoint at all" is the
 * difference between refusing to install and quietly installing.
 */
function fakeGitHub({ hooks = [], createStatus = 201, listStatus = 200, getStatus = 200 } = {}) {
  const calls = [];
  let nextId = 900;
  const impl = async (url, init = {}) => {
    const u = String(url);
    const method = (init.method || "GET").toUpperCase();
    calls.push({ url: u, method, body: init.body ? JSON.parse(init.body) : null });

    const res = (status, body) => ({
      ok: status >= 200 && status < 300,
      status,
      headers: { get: () => null },
      async json() { return body; },
      async text() { return JSON.stringify(body); },
    });

    if (/\/hooks\?/.test(u) && method === "GET") {
      if (listStatus !== 200) return res(listStatus, { message: "nope" });
      return res(200, hooks);
    }
    if (/\/hooks$/.test(u) && method === "POST") {
      if (createStatus !== 201) return res(createStatus, { message: "Not Found" });
      const row = {
        id: nextId++,
        active: true,
        events: init.body ? JSON.parse(init.body).events : [],
        config: { url: JSON.parse(init.body).config.url, secret: "********" },
      };
      hooks.push(row);
      return res(201, row);
    }
    if (/\/hooks\/\d+$/.test(u) && method === "PATCH") {
      const id = Number(u.split("/").pop());
      const row = hooks.find((h) => h.id === id);
      if (!row) return res(404, { message: "Not Found" });
      const patch = JSON.parse(init.body);
      row.events = patch.events;
      row.config = { url: patch.config.url, secret: "********" };
      return res(200, row);
    }
    if (/\/hooks\/\d+$/.test(u) && method === "GET") {
      if (getStatus !== 200) return res(getStatus, { message: "Not Found" });
      const id = Number(u.split("/").pop());
      const row = hooks.find((h) => h.id === id);
      return row ? res(200, row) : res(404, { message: "Not Found" });
    }
    return res(404, { message: "unexpected call" });
  };
  return { impl, calls, hooks };
}

/** Minimal service-role client over in-memory rows. */
function fakeStore({ workspaces = [], repositories = [] } = {}) {
  const wsRows = workspaces.map((w) => ({ ...w }));
  const repoRows = repositories.map((r) => ({ ...r }));
  const match = (row, q) => Object.entries(q).every(([k, v]) => String(row[k]) === String(v));
  return {
    wsRows,
    repoRows,
    entities: {
      Workspace: {
        async get(id) {
          const row = wsRows.find((w) => w.id === id);
          if (!row) throw new Error("not found");
          return row;
        },
        async update(id, patch) {
          const row = wsRows.find((w) => w.id === id);
          Object.assign(row, patch);
          return row;
        },
      },
      Repository: {
        async filter(q) { return repoRows.filter((r) => match(r, q)); },
        async get(id) { return repoRows.find((r) => r.id === id) || null; },
        async update(id, patch) {
          const row = repoRows.find((r) => r.id === id);
          if (!row) throw new Error("not found");
          Object.assign(row, patch);
          return row;
        },
      },
    },
  };
}

const grantedConn = { id: "c1", workspace_id: "ws-a", granted_scopes: [...GITHUB_SCOPES] };
const legacyConn = { id: "c0", workspace_id: "ws-a" }; // no granted_scopes at all

/* ── the scope, and what absence of it means ─────────────────────────────── */

describe("a connection may install a hook only if it was granted the scope", () => {
  it("parses what GitHub granted, comma- or space-separated", () => {
    assert.deepEqual(parseGitHubGrantedScopes("repo,read:user"), ["repo", "read:user"]);
    assert.deepEqual(parseGitHubGrantedScopes("repo, read:user"), ["repo", "read:user"]);
    assert.deepEqual(parseGitHubGrantedScopes(["repo"]), ["repo"]);
    assert.deepEqual(parseGitHubGrantedScopes(null), []);
  });

  it("FAIL CLOSED: every shape of 'we do not know' is reconsent_required", () => {
    // The whole point. These rows have no `granted_scopes`, because they were
    // consented before the hook scope was ever requested. The other default
    // would have handed all of them a new power on deploy day.
    for (const conn of [{}, { granted_scopes: undefined }, { granted_scopes: [] },
      { granted_scopes: "" }, { granted_scopes: ["read:user", "repo"] }, null]) {
      assert.equal(hookCapabilityOf(conn), HOOK_CAPABILITY.RECONSENT_REQUIRED,
        `expected reconsent for ${JSON.stringify(conn)}`);
      assert.match(String(hookCapabilityReason(conn)), /reconnect github/i);
    }
  });

  it("grants only on the recorded scope, and the reason is then null", () => {
    const conn = { granted_scopes: ["read:user", "repo", GITHUB_HOOK_SCOPE] };
    assert.equal(hookCapabilityOf(conn), HOOK_CAPABILITY.GRANTED);
    assert.equal(hookCapabilityReason(conn), null);
  });

  it("the requested scope list actually asks for the hook scope", () => {
    // Otherwise the consent screen never offers it and every connection is
    // permanently reconsent_required — a fail-closed that fails forever.
    assert.ok(GITHUB_SCOPES.includes(GITHUB_HOOK_SCOPE));
  });
});

/* ── installing, and refusing to ─────────────────────────────────────────── */

describe("register_repo installs the hook, or says exactly why it did not", () => {
  it("a connection without the scope cannot install a hook and says why", async () => {
    await withSecret(async () => {
      const gh = fakeGitHub();
      const sr = fakeStore({
        workspaces: [{ id: "ws-a" }],
        repositories: [{ id: "r1", workspace_id: "ws-a", full_name: "acme/alpha", status: "active" }],
      });
      const res = await ensureRepoWebhook(sr, {
        workspace: sr.wsRows[0],
        connection: legacyConn,
        token: "ghp_x",
        repository: sr.repoRows[0],
        deliveryUrl: DELIVERY_URL,
        fetchImpl: gh.impl,
      });

      assert.equal(res.state, WEBHOOK_INSTALL_STATE.RECONSENT_REQUIRED);
      assert.equal(res.installed, false);
      assert.equal(res.hook_id, null);
      assert.match(res.reason, /reconnect github/i);
      assert.match(res.reason, /no events/i);

      // Not merely "refused" — never even reached for. A permission we do not
      // hold must not become a request GitHub gets to answer.
      assert.equal(gh.calls.length, 0);

      const row = sr.repoRows[0];
      assert.equal(row.webhook_install_state, "reconsent_required");
      assert.equal(row.webhook_hook_id, null);
      assert.equal(row.webhook_present_on_github, null);
      // An attempt was recorded; an install was not. They are different fields
      // for exactly this reason.
      assert.ok(row.webhook_install_attempted_at);
      assert.equal(row.webhook_installed_at, null);
      // And the workspace was never given a secret it has no hook to sign.
      assert.equal(sr.wsRows[0].webhook_secret_ciphertext, undefined);
    });
  });

  it("installs against the transport and records the id GitHub returned", async () => {
    await withSecret(async () => {
      const gh = fakeGitHub();
      const sr = fakeStore({
        workspaces: [{ id: "ws-a" }],
        repositories: [{ id: "r1", workspace_id: "ws-a", full_name: "acme/alpha", status: "active" }],
      });
      const res = await ensureRepoWebhook(sr, {
        workspace: sr.wsRows[0],
        connection: grantedConn,
        token: "ghp_x",
        repository: sr.repoRows[0],
        deliveryUrl: DELIVERY_URL,
        fetchImpl: gh.impl,
      });

      assert.equal(res.state, WEBHOOK_INSTALL_STATE.INSTALLED);
      assert.equal(res.installed, true);
      assert.ok(res.hook_id);
      assert.deepEqual(res.events, ["check_run", "pull_request"]);

      const post = gh.calls.find((c) => c.method === "POST");
      assert.ok(post, "the hooks endpoint was actually called");
      assert.equal(post.body.config.url, DELIVERY_URL);
      assert.equal(post.body.config.content_type, "json");
      // The secret on the wire is the workspace's, not an env global.
      const stored = await loadWorkspaceWebhookSecret(sr.wsRows[0]);
      assert.equal(post.body.config.secret, stored);
      assert.equal(stored.length, 64);

      const row = sr.repoRows[0];
      assert.equal(row.webhook_install_state, "installed");
      assert.equal(row.webhook_hook_id, res.hook_id);
      // Presence is claimed only WITH the moment it was measured.
      assert.equal(row.webhook_present_on_github, "yes");
      assert.ok(row.webhook_checked_at);
      assert.equal(row.webhook_check_source, "install");
    });
  });

  it("GitHub's refusal is recorded as a refusal, never as an install", async () => {
    await withSecret(async () => {
      // 404 on the hooks endpoint of a repo we can read is GitHub's way of
      // saying "not yours to administer".
      const gh = fakeGitHub({ createStatus: 404 });
      const sr = fakeStore({
        workspaces: [{ id: "ws-a" }],
        repositories: [{ id: "r1", workspace_id: "ws-a", full_name: "acme/alpha", status: "active" }],
      });
      const res = await ensureRepoWebhook(sr, {
        workspace: sr.wsRows[0],
        connection: grantedConn,
        token: "ghp_x",
        repository: sr.repoRows[0],
        deliveryUrl: DELIVERY_URL,
        fetchImpl: gh.impl,
      });

      assert.equal(res.state, WEBHOOK_INSTALL_STATE.FAILED);
      assert.equal(res.installed, false);
      assert.equal(res.hook_id, null);
      assert.equal(res.status, 404);
      assert.match(res.reason, /admin/i);

      const row = sr.repoRows[0];
      assert.equal(row.webhook_install_state, "failed");
      assert.equal(row.webhook_hook_id, null);
      // Crucially: a failed install leaves NO presence claim behind.
      assert.equal(row.webhook_present_on_github, null);
      assert.equal(row.webhook_checked_at, null);
      assert.equal(repoWebhookHealth(row).hook_present_on_github, "unknown");
    });
  });

  it("no delivery address means nothing is attempted, and it says so", async () => {
    await withSecret(async () => {
      const gh = fakeGitHub();
      const sr = fakeStore({
        workspaces: [{ id: "ws-a" }],
        repositories: [{ id: "r1", workspace_id: "ws-a", full_name: "acme/alpha", status: "active" }],
      });
      assert.equal(githubWebhookDeliveryUrl(), null, "no URL is configured in test");

      const res = await ensureRepoWebhook(sr, {
        workspace: sr.wsRows[0],
        connection: grantedConn,
        token: "ghp_x",
        repository: sr.repoRows[0],
        fetchImpl: gh.impl,
      });
      assert.equal(res.state, WEBHOOK_INSTALL_STATE.NOT_CONFIGURED);
      assert.equal(res.installed, false);
      assert.match(res.reason, /GITHUB_WEBHOOK_URL/);
      assert.equal(gh.calls.length, 0);
      assert.equal(sr.repoRows[0].webhook_install_state, "not_configured");
    });
  });

  it("re-registering re-points the existing hook instead of stacking duplicates", async () => {
    await withSecret(async () => {
      const gh = fakeGitHub();
      const sr = fakeStore({
        workspaces: [{ id: "ws-a" }],
        repositories: [{ id: "r1", workspace_id: "ws-a", full_name: "acme/alpha", status: "active" }],
      });
      const opts = {
        workspace: sr.wsRows[0],
        connection: grantedConn,
        token: "ghp_x",
        repository: sr.repoRows[0],
        deliveryUrl: DELIVERY_URL,
        fetchImpl: gh.impl,
      };
      const first = await ensureRepoWebhook(sr, opts);
      const second = await ensureRepoWebhook(sr, { ...opts, repository: sr.repoRows[0] });

      assert.equal(first.state, "installed");
      assert.equal(second.state, "installed");
      assert.equal(second.reused, true);
      assert.equal(second.hook_id, first.hook_id);
      assert.equal(gh.hooks.length, 1, "one hook on the repo, not two");
      assert.equal(gh.calls.filter((c) => c.method === "POST").length, 1);
    });
  });
});

/* ── the secret is per workspace, and bound to it ─────────────────────────── */

describe("a workspace's webhook secret is its own", () => {
  it("mints once and never rotates on re-use", async () => {
    await withSecret(async () => {
      const sr = fakeStore({ workspaces: [{ id: "ws-a" }] });
      const first = await ensureWorkspaceWebhookSecret(sr, sr.wsRows[0]);
      const second = await ensureWorkspaceWebhookSecret(sr, sr.wsRows[0]);
      assert.equal(first.minted, true);
      assert.equal(second.minted, false);
      assert.equal(first.secret, second.secret);
      // Rotating here would leave every hook already on GitHub signing with a
      // secret this deployment no longer holds — and a rejected delivery looks
      // exactly like an absent one.
    });
  });

  it("two workspaces get different secrets, and neither can open the other's", async () => {
    await withSecret(async () => {
      const sr = fakeStore({ workspaces: [{ id: "ws-a" }, { id: "ws-b" }] });
      const a = await ensureWorkspaceWebhookSecret(sr, sr.wsRows[0]);
      const b = await ensureWorkspaceWebhookSecret(sr, sr.wsRows[1]);
      assert.notEqual(a.secret, b.secret);

      // The AAD is what makes it per-tenant rather than merely stored per-tenant.
      const relocated = {
        id: "ws-b",
        webhook_secret_ciphertext: sr.wsRows[0].webhook_secret_ciphertext,
        webhook_secret_iv: sr.wsRows[0].webhook_secret_iv,
      };
      await assert.rejects(() => loadWorkspaceWebhookSecret(relocated));
    });
  });

  it("a blob that will not decrypt is an error, not a reason to mint a new one", async () => {
    await withSecret(async () => {
      const sr = fakeStore({ workspaces: [{ id: "ws-a" }] });
      const foreign = await encryptGitToken("someone-elses", webhookSecretContext({ id: "ws-zzz" }));
      sr.wsRows[0].webhook_secret_ciphertext = foreign.token_ciphertext;
      sr.wsRows[0].webhook_secret_iv = foreign.token_iv;
      await assert.rejects(() => ensureWorkspaceWebhookSecret(sr, sr.wsRows[0]));
    });
  });
});

describe("one workspace's secret cannot verify another's event", () => {
  /** HMAC a body the way GitHub does. */
  async function sign(body, secret) {
    const key = await crypto.subtle.importKey(
      "raw", new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
    );
    const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
    return `sha256=${[...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
  }

  it("candidates are only the workspaces that registered the repo", async () => {
    await withSecret(async () => {
      const prevEnv = process.env.GITHUB_WEBHOOK_SECRET;
      delete process.env.GITHUB_WEBHOOK_SECRET;
      try {
      const sr = fakeStore({
        workspaces: [{ id: "ws-a" }, { id: "ws-b" }],
        repositories: [
          { id: "r1", workspace_id: "ws-a", full_name: "acme/alpha", status: "active" },
          { id: "r2", workspace_id: "ws-b", full_name: "acme/beta", status: "active" },
        ],
      });
      const a = await ensureWorkspaceWebhookSecret(sr, sr.wsRows[0]);
      const b = await ensureWorkspaceWebhookSecret(sr, sr.wsRows[1]);

      const alpha = await resolveWebhookSecretCandidates(sr, "acme/alpha");
      assert.deepEqual(alpha.map((c) => c.workspace_id), ["ws-a"]);

      const body = JSON.stringify({ repository: { full_name: "acme/alpha" }, action: "opened" });

      const own = await verifyGitHubWebhookDelivery(sr, {
        rawBody: body, signatureHeader: await sign(body, a.secret), repoFullName: "acme/alpha",
      });
      assert.equal(own.ok, true);
      assert.equal(own.workspace_id, "ws-a");
      assert.equal(own.source, "workspace");

      // THE ATTACK: workspace B holds a perfectly good secret and signs a
      // perfectly well-formed event naming workspace A's repository. Under one
      // global secret this verified. It must not now.
      const forged = await verifyGitHubWebhookDelivery(sr, {
        rawBody: body, signatureHeader: await sign(body, b.secret), repoFullName: "acme/alpha",
      });
      assert.equal(forged.ok, false);
      assert.equal(forged.workspace_id, null);
      assert.equal(forged.candidates, 1);
      } finally {
        if (prevEnv !== undefined) process.env.GITHUB_WEBHOOK_SECRET = prevEnv;
      }
    });
  });

  it("the operator env secret stays as a last resort, and loses to the tenant's", async () => {
    await withSecret(async () => {
      const prev = process.env.GITHUB_WEBHOOK_SECRET;
      process.env.GITHUB_WEBHOOK_SECRET = "operator-fallback";
      try {
        const sr = fakeStore({
          workspaces: [{ id: "ws-a" }],
          repositories: [{ id: "r1", workspace_id: "ws-a", full_name: "acme/alpha", status: "active" }],
        });
        const a = await ensureWorkspaceWebhookSecret(sr, sr.wsRows[0]);
        const body = JSON.stringify({ repository: { full_name: "acme/alpha" } });

        const cands = await resolveWebhookSecretCandidates(sr, "acme/alpha");
        assert.deepEqual(cands.map((c) => c.source), ["workspace", "operator_env"]);

        const byWs = await verifyGitHubWebhookDelivery(sr, {
          rawBody: body, signatureHeader: await sign(body, a.secret), repoFullName: "acme/alpha",
        });
        assert.equal(byWs.source, "workspace");

        const byEnv = await verifyGitHubWebhookDelivery(sr, {
          rawBody: body, signatureHeader: await sign(body, "operator-fallback"), repoFullName: "acme/alpha",
        });
        assert.equal(byEnv.ok, true);
        assert.equal(byEnv.source, "operator_env");
        assert.equal(byEnv.workspace_id, null);
      } finally {
        if (prev === undefined) delete process.env.GITHUB_WEBHOOK_SECRET;
        else process.env.GITHUB_WEBHOOK_SECRET = prev;
      }
    });
  });

  it("no candidate at all is distinguishable from a mismatch", async () => {
    await withSecret(async () => {
      const prev = process.env.GITHUB_WEBHOOK_SECRET;
      delete process.env.GITHUB_WEBHOOK_SECRET;
      try {
        const sr = fakeStore({ workspaces: [], repositories: [] });
        const v = await verifyGitHubWebhookDelivery(sr, {
          rawBody: "{}", signatureHeader: "sha256=00", repoFullName: "acme/ghost",
        });
        assert.equal(v.ok, false);
        assert.equal(v.candidates, 0);
      } finally {
        if (prev !== undefined) process.env.GITHUB_WEBHOOK_SECRET = prev;
      }
    });
  });

  it("newWebhookSecret is 256 bits and does not repeat", () => {
    const seen = new Set();
    for (let i = 0; i < 50; i += 1) {
      const s = newWebhookSecret();
      assert.match(s, /^[0-9a-f]{64}$/);
      seen.add(s);
    }
    assert.equal(seen.size, 50);
  });
});

/* ── health that is measured, not assumed ────────────────────────────────── */

describe("health says UNKNOWN until something has actually been checked", () => {
  it("a repo registered before any of this existed is unknown on both questions", () => {
    const h = repoWebhookHealth({ full_name: "acme/alpha" });
    assert.equal(h.install_state, "unknown");
    assert.equal(h.hook_present_on_github, "unknown");
    assert.equal(h.event_ever_received, "unknown");
    assert.equal(h.checked_at, null);
    assert.equal(h.event_count, null, "never counted is null, not zero");
  });

  it("a presence claim without its timestamp is not a presence claim", () => {
    // Someone writes `webhook_present_on_github` and forgets `checked_at`.
    // Unstamped means unmeasured, and unmeasured reads as unknown.
    const h = repoWebhookHealth({ full_name: "a/b", webhook_present_on_github: "yes" });
    assert.equal(h.hook_present_on_github, "unknown");
    assert.equal(h.check_source, null);
  });

  it("after an install the presence is 'yes' AS OF a time, and silence is meaningful", async () => {
    await withSecret(async () => {
      const gh = fakeGitHub();
      const sr = fakeStore({
        workspaces: [{ id: "ws-a" }],
        repositories: [{ id: "r1", workspace_id: "ws-a", full_name: "acme/alpha", status: "active" }],
      });
      await ensureRepoWebhook(sr, {
        workspace: sr.wsRows[0],
        connection: grantedConn,
        token: "ghp_x",
        repository: sr.repoRows[0],
        deliveryUrl: DELIVERY_URL,
        fetchImpl: gh.impl,
      });

      const h = repoWebhookHealth(sr.repoRows[0]);
      assert.equal(h.install_state, "installed");
      assert.equal(h.hook_present_on_github, "yes");
      assert.ok(h.checked_at);
      // We opened the window ourselves, so silence inside it is real silence —
      // and still not the same word as "unknown".
      assert.equal(h.event_ever_received, "none_since_install");
      assert.equal(h.last_event_at, null);
    });
  });

  it("a verified delivery is the only thing that turns events to 'yes'", async () => {
    await withSecret(async () => {
      const sr = fakeStore({
        workspaces: [{ id: "ws-a" }],
        repositories: [{
          id: "r1", workspace_id: "ws-a", full_name: "acme/alpha", status: "active",
          webhook_install_state: "installed", webhook_installed_at: "2026-08-11T00:00:00.000Z",
        }],
      });
      assert.equal(repoWebhookHealth(sr.repoRows[0]).event_ever_received, "none_since_install");

      const stamped = await recordWebhookDelivery(sr, "acme/alpha", { eventType: "pull_request" });
      assert.equal(stamped, 1);

      const h = repoWebhookHealth(sr.repoRows[0]);
      assert.equal(h.event_ever_received, "yes");
      assert.ok(h.last_event_at);
      assert.equal(h.event_count, 1);
    });
  });

  it("applyGitHubEvent records the arrival even for an event it ignores", async () => {
    await withSecret(async () => {
      const sr = fakeStore({
        workspaces: [{ id: "ws-a" }],
        repositories: [{ id: "r1", workspace_id: "ws-a", full_name: "acme/alpha", status: "active" }],
      });
      const res = await applyGitHubEvent("pull_request", {
        repository: { full_name: "acme/alpha" },
        action: "labeled",
        pull_request: { number: 3 },
      }, sr);

      assert.equal(res.ignored, true);
      // Ignoring the event is a routing decision. The wire still worked, and
      // that is the fact a founder debugging silence needs.
      assert.ok(sr.repoRows[0].webhook_last_event_at);
      assert.equal(sr.repoRows[0].webhook_last_event_type, "pull_request");
    });
  });

  it("a probe that cannot reach GitHub leaves the last real measurement alone", async () => {
    await withSecret(async () => {
      const sr = fakeStore({
        workspaces: [{ id: "ws-a" }],
        repositories: [{
          id: "r1", workspace_id: "ws-a", full_name: "acme/alpha", status: "active",
          webhook_hook_id: "901", webhook_present_on_github: "yes",
          webhook_checked_at: "2026-08-01T00:00:00.000Z", webhook_check_source: "install",
        }],
      });
      // A rate limit is not a revocation.
      const boom = async () => { throw new Error("429 rate limited"); };
      const res = await checkRepoWebhook(sr, {
        connection: grantedConn, token: "ghp_x", repository: sr.repoRows[0], fetchImpl: boom,
      });
      assert.equal(res.checked, false);
      assert.equal(res.present, "unknown");
      assert.equal(sr.repoRows[0].webhook_checked_at, "2026-08-01T00:00:00.000Z");
    });
  });

  it("a probe that finds the hook gone says 'no', with a fresh timestamp", async () => {
    await withSecret(async () => {
      const gh = fakeGitHub({ getStatus: 404 });
      const sr = fakeStore({
        workspaces: [{ id: "ws-a" }],
        repositories: [{
          id: "r1", workspace_id: "ws-a", full_name: "acme/alpha", status: "active",
          webhook_hook_id: "901", webhook_install_state: "installed",
          webhook_present_on_github: "yes", webhook_checked_at: "2026-08-01T00:00:00.000Z",
        }],
      });
      const res = await checkRepoWebhook(sr, {
        connection: grantedConn, token: "ghp_x", repository: sr.repoRows[0], fetchImpl: gh.impl,
      });
      assert.equal(res.checked, true);
      assert.equal(res.present, "no");
      assert.equal(sr.repoRows[0].webhook_present_on_github, "no");
      assert.equal(sr.repoRows[0].webhook_check_source, "probe");
      // Someone deleted it by hand. "installed" is no longer true of the world.
      assert.equal(sr.repoRows[0].webhook_install_state, "unknown");
    });
  });

  it("a connection without the scope cannot even check, and that is unknown too", async () => {
    const sr = fakeStore({
      workspaces: [{ id: "ws-a" }],
      repositories: [{ id: "r1", workspace_id: "ws-a", full_name: "acme/alpha", webhook_hook_id: "901" }],
    });
    const res = await checkRepoWebhook(sr, {
      connection: legacyConn, token: "ghp_x", repository: sr.repoRows[0],
      fetchImpl: async () => { throw new Error("must not be called"); },
    });
    assert.equal(res.checked, false);
    assert.equal(res.present, "unknown");
    assert.match(res.reason, /reconnect github/i);
  });
});

describe("the workspace roll-up never rounds an unknown up to a yes", () => {
  it("counts each state separately instead of collapsing them", () => {
    const s = webhookSummary([
      { full_name: "a/1", webhook_install_state: "installed", webhook_installed_at: "t", webhook_present_on_github: "yes", webhook_checked_at: "t" },
      { full_name: "a/2", webhook_install_state: "reconsent_required" },
      { full_name: "a/3" },
      { full_name: "a/4", webhook_install_state: "failed" },
    ]);
    assert.equal(s.repos, 4);
    assert.equal(s.installed, 1);
    assert.equal(s.reconsent_required, 1);
    assert.equal(s.failed, 1);
    assert.equal(s.unknown, 1);
    assert.equal(s.verified_present, 1);
    assert.equal(s.never_checked, 3);
    assert.equal(s.receiving, 0, "nothing has ever arrived");
    assert.equal(s.silent_since_install, 1);
    assert.equal(s.delivery_unknown, 3);
  });

  it("buildConnectionHealth reports receiving only when something was received", async () => {
    const ws = { id: "ws-a", cli_token_hash: "abc" };
    const repos = [{ id: "r1", full_name: "acme/alpha", webhook_install_state: "installed", webhook_installed_at: "t" }];
    const sr = {
      entities: {
        GitConnection: { async filter() { return [{ github_login: "alice" }]; } },
        MailConnection: { async filter() { return []; } },
        Repository: { async filter() { return repos; } },
        Mission: { async filter() { return []; } },
        Environment: { async filter() { return []; } },
      },
    };

    const before = await buildConnectionHealth(sr, ws);
    assert.equal(before.workspace.receiving_github_events, false);
    assert.equal(before.webhooks[0].hook_present_on_github, "unknown");
    assert.ok(before.checks.some((c) => c.id === "webhook_delivery"));
    assert.ok(before.checks.some((c) => c.id === "webhook_unverified"));

    repos[0].webhook_last_event_at = "2026-08-11T09:00:00.000Z";
    const after = await buildConnectionHealth(sr, ws);
    assert.equal(after.workspace.receiving_github_events, true);
    assert.equal(after.webhook_summary.receiving, 1);
    assert.equal(after.checks.some((c) => c.id === "webhook_delivery"), false);
    // Still unknown whether the hook is there — a delivery proves the past, not
    // the present configuration. Two questions, two answers.
    assert.equal(after.webhooks[0].hook_present_on_github, "unknown");
  });
});
