/**
 * A USER SIGNED IN THROUGH THE OAUTH DOOR REACHES ONLY THEIR OWN WORKSPACE, AS
 * THEMSELVES (maintainer decision 2026-11-08).
 *
 * Until this change every tool refused an OAuth principal with
 * `founder_session_not_routed`: the door held their Supabase session per grant,
 * and the client never sent it. Now, on the Supabase plane:
 *
 *   1. the bearer is THEIR Supabase access token, from THEIR grant — never the
 *      operator's CLI token, never another grant's — renewed from their grant's
 *      refresh token when it has expired, once per grant at a time;
 *   2. a call naming a workspace other than their token's claim is refused here,
 *      before their token leaves the process, and the plane's own 403 for a
 *      workspace their membership does not resolve to is said in their words;
 *   3. machine-only and owner-only actions are refused here, by name;
 *   4. tools/list names exactly the nine tools the user can call.
 *
 * The plane is a fake in this process: `fetch` is routed so that the project
 * host's /auth/v1/* reaches the fake GoTrue on 127.0.0.1 (test/fake-supabase-auth.js)
 * and /functions/v1/* reaches a fake edge function that resolves the bearer
 * the way `_shared/auth.ts` resolveAuth does — `getUser(jwt)`, then the
 * first workspace the email is a member of — and refuses a body workspace_id
 * that is not that one, as `workspace/index.ts` does. Nothing leaves 127.0.0.1.
 */
import { describe, it, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { createSessionTwinMcpServer } from "../src/server.js";
import { runWithAuth } from "../src/auth-context.js";
import { SessionTwinClient } from "../src/client.js";
import { loadConfig } from "../src/config.js";
import { resolveBearer } from "../src/oauth/middleware.js";
import { signAccessToken } from "../src/oauth/crypto.js";
import { oauthStore } from "../src/oauth/store.js";
import { startFakeSupabase, FAKE_ANON } from "./fake-supabase-auth.js";

const PROJECT_HOST = "exampleprojectref000.supabase.co";
const SECRET = "signed-in-routing-test-secret";
const OPERATOR_CLI = "stwin_operator_never_sent_0123456789abcdef";
const MEMBER = "member@example.com";
const OTHER = "other@example.com";
/** The plane's membership: the first id is the one `resolveAuth` lands on. */
const MEMBERSHIPS = { [MEMBER]: ["ws_member"], [OTHER]: ["ws_other"] };

const NINE = [
  "sessiontwin_link_status", "sessiontwin_list_workspaces", "sessiontwin_list_missions",
  "sessiontwin_get_mission", "sessiontwin_get_brief", "sessiontwin_get_os_snapshot",
  "sessiontwin_founder_query", "sessiontwin_gmail_status", "sessiontwin_list_repos",
];
const ARGS = {
  sessiontwin_get_mission: { mission_id: "m-1" },
  sessiontwin_founder_query: { query: "what failed overnight?" },
};

const ENV_KEYS = [
  "HOME", "MORNING_HOME", "MORNING_CREDENTIAL_STORE", "STWIN_TOKEN", "STWIN_WORKSPACE_ID", "STWIN_API_BASE",
  "STWIN_ACCESS_TOKEN", "OAUTH_JWT_SECRET", "MCP_SUPABASE_URL", "MCP_SUPABASE_ANON_KEY", "MCP_SUPABASE_PROVIDER",
];

let fake;
let realFetch;
let saved;
let home;
/** Every request the fake plane received: { fn, bearer, apikey, body }. */
let planeCalls;

async function fakePlane(fn, init) {
  const headers = init?.headers || {};
  const bearer = String(headers.Authorization || headers.authorization || "").replace(/^Bearer\s+/i, "");
  const body = JSON.parse(String(init?.body || "{}"));
  planeCalls.push({ fn, bearer, apikey: headers.apikey ?? null, body });
  const reply = (status, obj) => new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });
  if (bearer.startsWith("stwin_")) return reply(200, { ok: true, acted_as: "operator" });
  const who = await realFetch(`${fake.url}/auth/v1/user`, { headers: { Authorization: `Bearer ${bearer}`, apikey: FAKE_ANON } });
  if (!who.ok) return reply(401, { error: "Unauthorized — unsupported bearer" });
  const email = (await who.json()).email;
  const resolved = (MEMBERSHIPS[email] || [])[0];
  if (!resolved) return reply(403, { error: "SessionTwin is invite-only right now.", reason: "invite_required" });
  if (body.workspace_id && String(body.workspace_id) !== resolved) {
    return reply(403, { error: "workspace_id does not match token" });
  }
  if (fn === "report" && ["start", "steps", "close"].includes(body.action)) {
    return reply(403, { error: "user JWT cannot run machine mutation", reason: "machine_only" });
  }
  if (fn === "workspace" && body.action === "list") {
    return reply(200, { ok: true, workspaces: (MEMBERSHIPS[email] || []).map((id) => ({ id })) });
  }
  if (fn === "workspace" && body.action === "os") {
    return reply(200, { ok: true, workspace_id: resolved, missions: [], window: { hours: 24 }, data_limits: {} });
  }
  return reply(200, { ok: true, workspace_id: resolved, action: body.action ?? null, email });
}

function refreshCalls() {
  return fake.calls.filter((c) => c.path === "/auth/v1/token" && c.query.grant_type === "refresh_token").length;
}

before(async () => {
  fake = await startFakeSupabase({ email: MEMBER });
  realFetch = globalThis.fetch;
});

after(async () => {
  await fake.close();
});

beforeEach(() => {
  saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  home = realpathSync(mkdtempSync(join(tmpdir(), "mcp-signed-in-")));
  process.env.HOME = home;
  process.env.MORNING_CREDENTIAL_STORE = "file";
  delete process.env.MORNING_HOME;
  delete process.env.STWIN_API_BASE;
  /* The operator's own credentials are set, so a fall-through to them would
   * be seen on the wire. */
  process.env.STWIN_TOKEN = OPERATOR_CLI;
  process.env.STWIN_WORKSPACE_ID = "ws_operator";
  process.env.STWIN_ACCESS_TOKEN = "operator-session-token";
  process.env.OAUTH_JWT_SECRET = SECRET;
  process.env.MCP_SUPABASE_URL = `https://${PROJECT_HOST}`;
  process.env.MCP_SUPABASE_ANON_KEY = FAKE_ANON;
  process.env.MCP_SUPABASE_PROVIDER = "google";
  planeCalls = [];
  globalThis.fetch = async (input, init) => {
    const u = new URL(String(input));
    if (u.host !== PROJECT_HOST) throw new Error(`no network in this file: ${u}`);
    if (u.pathname.startsWith("/auth/v1/")) return realFetch(`${fake.url}${u.pathname}${u.search}`, init);
    const m = u.pathname.match(/^\/functions\/v1\/([a-z_-]+)$/);
    if (m) return fakePlane(m[1], init);
    throw new Error(`no such path on the fake project: ${u.pathname}`);
  };
});

afterEach(() => {
  globalThis.fetch = realFetch;
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  rmSync(home, { recursive: true, force: true });
});

/** A completed sign-in: a grant held by the door, and the MCP token naming it. */
async function signIn(email, grantId, over = {}) {
  const s = fake.issueSession(email);
  const workspace_id = MEMBERSHIPS[email][0];
  const grant = {
    grant_id: grantId,
    email,
    workspace_id,
    upstream_access_token: s.access_token,
    upstream_refresh_token: s.refresh_token,
    upstream_expires_at: Date.now() + 3600_000,
    expires_at: Date.now() + 86_400_000,
    ...over,
  };
  oauthStore.saveGrant(grant);
  const token = await signAccessToken({ sub: email, workspace_id, gid: grantId, scope: "mcp" }, SECRET, 3600);
  return { grant, token, session: s };
}

const reqWith = (token) => ({ headers: { authorization: `Bearer ${token}` } });

/** Run `fn(client)` as the holder of `token`, through the real middleware resolution and a real McpServer. */
async function asUser(token, fn) {
  const auth = await resolveBearer(reqWith(token));
  assert.equal(auth.ok, true, `the door refused the token: ${JSON.stringify(auth)}`);
  return runWithAuth(auth.ctx, async () => {
    const server = createSessionTwinMcpServer();
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "signed-in-test", version: "0.0.0" });
    await Promise.all([server.connect(st), client.connect(ct)]);
    try {
      return await fn(client);
    } finally {
      await client.close();
      await server.close();
    }
  });
}

const bodyOf = (r) => JSON.parse(r.content[0].text);

describe("1. their own token, from their own grant", () => {
  it("a read reaches the plane with their Supabase access token, never the operator's CLI token", async () => {
    const { token, grant } = await signIn(MEMBER, "g-member-1");
    const r = await asUser(token, (c) => c.callTool({ name: "sessiontwin_get_brief", arguments: {} }));
    assert.equal(r.isError, undefined, `refused: ${r.content?.[0]?.text}`);
    assert.equal(planeCalls.length, 1);
    assert.equal(planeCalls[0].bearer, grant.upstream_access_token);
    assert.notEqual(planeCalls[0].bearer, OPERATOR_CLI);
    assert.equal(planeCalls[0].apikey, FAKE_ANON);
    assert.equal(planeCalls[0].body.workspace_id, "ws_member");
    assert.equal(bodyOf(r).workspace_id, "ws_member");
  });

  it("two signed-in users at once: each call carries its own grant's token and reaches its own workspace", async () => {
    const a = await signIn(MEMBER, "g-member-2");
    const b = await signIn(OTHER, "g-other-2");
    const [ra, rb] = await Promise.all([
      asUser(a.token, (c) => c.callTool({ name: "sessiontwin_get_os_snapshot", arguments: {} })),
      asUser(b.token, (c) => c.callTool({ name: "sessiontwin_get_os_snapshot", arguments: {} })),
    ]);
    assert.equal(bodyOf(ra).workspace_id, "ws_member");
    assert.equal(bodyOf(rb).workspace_id, "ws_other");
    const bearers = planeCalls.map((p) => p.bearer).sort();
    assert.deepEqual(bearers, [a.grant.upstream_access_token, b.grant.upstream_access_token].sort());
  });

  it("an expired upstream token is renewed from their grant before the call, and the plane accepts the new one", async () => {
    const { token, grant, session } = await signIn(MEMBER, "g-member-3", { upstream_expires_at: Date.now() - 1000 });
    fake.expireAccess(session.access_token);
    const before = refreshCalls();
    const r = await asUser(token, (c) => c.callTool({ name: "sessiontwin_link_status", arguments: {} }));
    assert.equal(r.isError, undefined, `refused: ${r.content?.[0]?.text}`);
    assert.equal(refreshCalls() - before, 1);
    assert.notEqual(planeCalls[0].bearer, session.access_token, "the expired token was sent");
    assert.equal(planeCalls[0].bearer, grant.upstream_access_token);
    assert.ok(grant.upstream_expires_at > Date.now());
  });

  it("concurrent requests on one expired grant renew it once (a second use of a rotated refresh token is refused)", async () => {
    const { token, session } = await signIn(MEMBER, "g-member-4", { upstream_expires_at: Date.now() - 1000 });
    fake.expireAccess(session.access_token);
    const before = refreshCalls();
    const results = await Promise.all([1, 2, 3].map(() => resolveBearer(reqWith(token))));
    for (const r of results) assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(refreshCalls() - before, 1);
    assert.equal(new Set(results.map((r) => r.ctx.accessToken)).size, 1);
  });

  it("Supabase refusing the renewal ends the sign-in: 401 upstream_refresh_failed, and the grant is dropped", async () => {
    const { token, grant } = await signIn(MEMBER, "g-member-5", { upstream_expires_at: Date.now() - 1000 });
    grant.upstream_refresh_token = "sb-refresh-that-was-never-issued";
    const r = await resolveBearer(reqWith(token));
    assert.equal(r.ok, false);
    assert.equal(r.status, 401);
    assert.equal(r.reason, "upstream_refresh_failed");
    assert.equal(oauthStore.getGrant("g-member-5"), null);
  });

  it("a token whose claims do not match the grant it names is refused, so no request carries another grant's session", async () => {
    await signIn(MEMBER, "g-member-6");
    const forged = await signAccessToken({ sub: OTHER, workspace_id: "ws_other", gid: "g-member-6", scope: "mcp" }, SECRET, 3600);
    const r = await resolveBearer(reqWith(forged));
    assert.equal(r.ok, false);
    assert.equal(r.reason, "grant_mismatch");
  });

  // Each half of the check on its own: a token that names their grant but
  // another subject, and one that names their grant and subject but another
  // workspace. Either half disabled must turn one of these red.
  it("a token naming their grant with another subject is refused (grant_mismatch)", async () => {
    await signIn(MEMBER, "g-member-6a");
    const forged = await signAccessToken({ sub: OTHER, workspace_id: "ws_member", gid: "g-member-6a", scope: "mcp" }, SECRET, 3600);
    const r = await resolveBearer(reqWith(forged));
    assert.equal(r.ok, false);
    assert.equal(r.reason, "grant_mismatch");
  });

  it("a token naming their grant and subject with another workspace is refused (grant_mismatch)", async () => {
    await signIn(MEMBER, "g-member-6b");
    const forged = await signAccessToken({ sub: MEMBER, workspace_id: "ws_other", gid: "g-member-6b", scope: "mcp" }, SECRET, 3600);
    const r = await resolveBearer(reqWith(forged));
    assert.equal(r.ok, false);
    assert.equal(r.reason, "grant_mismatch");
  });

  it("their token is not sent to a project other than the one that signed them in", async () => {
    const { token } = await signIn(MEMBER, "g-member-7");
    process.env.STWIN_API_BASE = "https://anotherprojectref00.supabase.co/functions/v1";
    const r = await asUser(token, (c) => c.callTool({ name: "sessiontwin_get_brief", arguments: {} }));
    assert.equal(r.isError, true);
    assert.equal(bodyOf(r).reason, "signed_in_plane_mismatch");
    assert.equal(planeCalls.length, 0);
  });
});

describe("2. only their workspace", () => {
  it("a workspace_id that is not their token's is refused before any request, in plain words", async () => {
    const { token } = await signIn(MEMBER, "g-member-8");
    for (const name of ["sessiontwin_get_brief", "sessiontwin_link_status", "sessiontwin_list_repos"]) {
      const r = await asUser(token, (c) => c.callTool({ name, arguments: { workspace_id: "ws_other" } }));
      assert.equal(r.isError, true, name);
      const b = bodyOf(r);
      assert.equal(b.reason, "not_a_workspace_member", name);
      assert.match(b.error, /^Not a member of that workspace/);
      assert.doesNotMatch(b.error, /token|jwt|grant|bearer/i);
    }
    assert.equal(planeCalls.length, 0);
  });

  it("the plane's 403 for a workspace their membership does not resolve to is said as 'Not a member of that workspace.'", async () => {
    // A claim the plane no longer agrees with: the user was removed from ws_member's company.
    const { grant } = await signIn(OTHER, "g-other-9");
    const api = new SessionTwinClient({
      cliToken: null, accessToken: grant.upstream_access_token, workspaceId: "ws_member",
      apiBase: `https://${PROJECT_HOST}/functions/v1`, principal: "oauth",
    });
    await assert.rejects(() => api.workspace("brief", { workspace_id: "ws_member" }), (err) => {
      assert.equal(err.reason, "not_a_workspace_member");
      assert.equal(err.message, "Not a member of that workspace.");
      assert.equal(err.status, 403);
      return true;
    });
    assert.equal(planeCalls.length, 1, "the plane was asked and refused");
  });
});

describe("3. machine-only and owner-only actions stay refused", () => {
  it("report start / steps / close and owner-only workspace actions are refused before any request", async () => {
    const { grant } = await signIn(MEMBER, "g-member-10");
    const api = runWithAuth(
      { principal: "oauth", accessToken: grant.upstream_access_token, cliToken: null, workspaceId: "ws_member", sub: MEMBER },
      () => new SessionTwinClient(loadConfig({ cloud: null })),
    );
    for (const action of ["start", "steps", "close"]) {
      await assert.rejects(() => api.report(action, {}), (err) => err.reason === "machine_only_action", action);
    }
    for (const action of ["founder_instruct", "register_repo", "invite", "create_checkout", "rotate_cli_token"]) {
      await assert.rejects(() => api.workspace(action, {}), (err) => err.reason === "not_available_when_signed_in", action);
    }
    await assert.rejects(() => api.answer({ approval_id: "a", answer: "approve" }), (err) => err.reason === "cli_token_cannot_answer");
    assert.equal(planeCalls.length, 0);
  });
});

describe("4. tools/list names exactly what the user can call", () => {
  it("the nine member reads, and not start_cli_mission, append_steps or close_mission", async () => {
    const { token } = await signIn(MEMBER, "g-member-11");
    const names = await asUser(token, async (c) => (await c.listTools()).tools.map((t) => t.name));
    assert.deepEqual([...names].sort(), [...NINE].sort());
  });

  it("every listed tool succeeds for them against the plane", async () => {
    const { token, grant } = await signIn(MEMBER, "g-member-12");
    await asUser(token, async (c) => {
      for (const name of NINE) {
        const r = await c.callTool({ name, arguments: ARGS[name] || {} });
        assert.equal(r.isError, undefined, `${name}: ${r.content?.[0]?.text}`);
      }
    });
    assert.equal(planeCalls.length, NINE.length);
    for (const p of planeCalls) {
      assert.equal(p.bearer, grant.upstream_access_token);
      assert.equal(p.body.workspace_id, "ws_member");
    }
  });
});
