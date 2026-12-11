/**
 * EVERY OAuth TENANT ACTED WITH THE OPERATOR'S OWN CLI CREDENTIAL.
 *
 * `loadConfig` resolved each credential with a chain of `||`:
 *
 *     const cliToken = ctx?.cliToken || process.env.STWIN_TOKEN || cloud?.token || null;
 *
 * An OAuth request context ALWAYS carries `cliToken: null` — see
 * `resolveBearer` in src/oauth/middleware.js, which can only fill it from a
 * matched `STWIN_TOKEN`, never from a JWT. So for every OAuth caller the first
 * term was falsy and the chain fell through to the SERVER's environment, or to
 * the operator's own ~/.morning/cloud.json.
 *
 * The result is a confused deputy: a JWT issued to victim@example.com hit the
 * upstream carrying the OPERATOR's bearer on the four CLI tools —
 * sessiontwin_link_status, sessiontwin_start_cli_mission, sessiontwin_append_steps
 * and sessiontwin_close_mission — writing mission evidence into, and reading
 * plan and usage out of, an account that was never the caller's.
 * `workspaceId` and `accessToken` had the same shape, so a JWT minted without a
 * workspace_id or b44 claim reached the operator's workspace and session too.
 *
 * The fix is not "fill in a better default". It is that an authenticated
 * request may use ONLY what its own context carries. The env and cloud.json
 * fallbacks are for the operator running this with no auth context at all —
 * stdio, or `--http --no-oauth` on their own machine — and the last two tests
 * here are what stop the fix from taking that away from them.
 */
import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

import { loadConfig } from "../src/config.js";
import { runWithAuth } from "../src/auth-context.js";
import { SessionTwinClient } from "../src/client.js";
import { mcpAuthMiddleware } from "../src/oauth/middleware.js";
import { signAccessToken } from "../src/oauth/crypto.js";
import { oauthStore } from "../src/oauth/store.js";

const OPERATOR_CLI = "stwin_live_0123456789abcdef0123456789abcdef";
const saved = {};

/** What middleware.js builds for a verified OAuth JWT. */
function oauthCtx(over = {}) {
  return {
    accessToken: "victim-b44-token",
    workspaceId: "ws_victim",
    cliToken: null,
    sub: "victim@example.com",
    ...over,
  };
}

beforeEach(() => {
  for (const k of ["STWIN_TOKEN", "STWIN_ACCESS_TOKEN", "STWIN_WORKSPACE_ID", "OAUTH_JWT_SECRET"]) {
    saved[k] = process.env[k];
  }
  process.env.STWIN_TOKEN = OPERATOR_CLI;
  process.env.STWIN_ACCESS_TOKEN = "operator-session-token";
  process.env.STWIN_WORKSPACE_ID = "ws-operator";
  process.env.OAUTH_JWT_SECRET = "test-secret";
});

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe("an OAuth context never inherits server-held credentials", () => {
  // The distinguishing observable: cfg.cliToken is null for the tenant, where it
  // used to be the operator's own `stwin_live_…` bearer.
  it("resolves no CLI token for an OAuth caller, with STWIN_TOKEN set", () => {
    const cfg = runWithAuth(oauthCtx(), () => loadConfig({ cloud: null }));
    assert.equal(cfg.cliToken, null);
    assert.equal(cfg.hasCli, false);
    assert.notEqual(cfg.cliToken, OPERATOR_CLI);
  });

  // What the audit measured was an OUTBOUND request carrying the operator's
  // bearer, so that is what this asserts on: fetch is replaced, and the CLI tool
  // must refuse before it is ever reached. Unfixed, the upstream sees
  // `Authorization: Bearer stwin_live_…` — the operator's own credential.
  it("refuses the CLI tools rather than borrowing them", async () => {
    const realFetch = globalThis.fetch;
    const sent = [];
    globalThis.fetch = async (url, init) => {
      sent.push(init?.headers?.Authorization || "");
      throw new Error("the test's fetch — no request may leave here");
    };
    try {
      const cfg = runWithAuth(oauthCtx(), () => loadConfig({ cloud: null }));
      // accessToken is dropped only so the constructor does not build the
      // Base44 session client, which reaches the network the moment it is
      // constructed. The CLI lane — the one that carried the operator's bearer
      // — is what is under test here, and it reads cfg.cliToken alone.
      const api = new SessionTwinClient({ ...cfg, accessToken: null });
      await assert.rejects(() => api.report("status"), /CLI token required/);
      assert.deepEqual(sent, [], `a request left carrying: ${sent.join(", ")}`);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  // ~/.morning/cloud.json is the other server-held credential the chain reached.
  it("ignores the operator's cloud.json for an OAuth caller", () => {
    const cloud = { token: "stwin_from_cloud_json", workspace_id: "ws-from-cloud-json" };
    const cfg = runWithAuth(oauthCtx(), () => loadConfig({ cloud }));
    assert.equal(cfg.cliToken, null);
    assert.equal(cfg.workspaceId, "ws_victim");
  });

  // A signed JWT with no workspace_id/b44 claim yields ctx fields of "" — the
  // same falsy hole, one step further along. It must not reach the operator's
  // workspace or session either.
  it("resolves no workspace and no session from an empty-claim context", () => {
    const cfg = runWithAuth(oauthCtx({ accessToken: "", workspaceId: "" }), () =>
      loadConfig({ cloud: null }),
    );
    assert.equal(cfg.workspaceId, null);
    assert.equal(cfg.accessToken, null);
    assert.equal(cfg.hasSession, false);
  });

  // Layer two: the same claim through the real middleware, not a hand-built ctx.
  //
  // REWRITTEN FOR THE SUPABASE DOOR (merge of 2026-09-24's door with this
  // row). The JWT here used to carry the tenant's upstream session as the claim
  // `b44`, and the last assertion read it back. The door no longer mints that
  // claim and `resolveBearer` refuses a token carrying it by name
  // (`base44_token_retired`), so a b44 JWT never reaches next() at all. The same
  // guarantee in the current shape: the JWT names a grant (`gid`), the grant
  // holds the TENANT's own upstream session, and the context the middleware
  // publishes carries that session — the tenant's, never the operator's
  // STWIN_ACCESS_TOKEN — and no CLI token.
  it("holds for a real Bearer JWT travelling through mcpAuthMiddleware", async () => {
    const gid = `grant-victim-${Math.random()}`;
    oauthStore.saveGrant({
      grant_id: gid,
      email: "victim@example.com",
      workspace_id: "ws_victim",
      upstream_access_token: "victim-sb-access-token",
      upstream_refresh_token: "victim-sb-refresh-token",
      upstream_expires_at: Date.now() + 3600_000,
      expires_at: Date.now() + 600_000,
    });
    const jwt = await signAccessToken(
      { sub: "victim@example.com", workspace_id: "ws_victim", gid, scope: "sessiontwin.read" },
      "test-secret",
      3600,
    );
    const req = { headers: { authorization: `Bearer ${jwt}` } };
    const res = { status: () => res, json: () => res, setHeader: () => res };

    let seen = null;
    try {
      await mcpAuthMiddleware({ requireAuth: true })(req, res, () => {
        seen = loadConfig({ cloud: null });
      });
    } finally {
      oauthStore.dropGrant(gid);
    }
    assert.ok(seen, "middleware never called next() — the test measured nothing");
    assert.equal(seen.cliToken, null);
    assert.equal(seen.oauthSub, "victim@example.com");
    assert.equal(seen.accessToken, "victim-sb-access-token");
  });
});

describe("the operator's own run is unchanged", () => {
  // THIS is the assertion that stops the fix from being a regression: with no
  // auth context — stdio, or the local --no-oauth HTTP run — the env and
  // cloud.json fallbacks are still how the operator is authenticated.
  it("still resolves STWIN_TOKEN when there is no auth context", () => {
    const cfg = loadConfig({ cloud: null });
    assert.equal(cfg.cliToken, OPERATOR_CLI);
    assert.equal(cfg.hasCli, true);
    assert.equal(cfg.workspaceId, "ws-operator");
    assert.equal(cfg.accessToken, "operator-session-token");
  });

  it("still falls back to ~/.morning/cloud.json when the env is empty", () => {
    delete process.env.STWIN_TOKEN;
    delete process.env.STWIN_WORKSPACE_ID;
    const cfg = loadConfig({ cloud: { token: "stwin_from_cloud_json", workspace_id: "ws-from-cloud-json" } });
    assert.equal(cfg.cliToken, "stwin_from_cloud_json");
    assert.equal(cfg.workspaceId, "ws-from-cloud-json");
  });

  // The unauthenticated HTTP path must stay indistinguishable from stdio: it is
  // the operator's own machine, and `requireAuth: false` is how the user runs it.
  it("still resolves the operator's env on the anonymous --no-oauth path", async () => {
    // From loopback: an anonymous caller from any other address is refused
    // (audit F176, the-no-oauth-door-is-loopback-only.test.js).
    const req = { headers: {}, socket: { remoteAddress: "127.0.0.1" } };
    const res = { status: () => res, json: () => res, setHeader: () => res };

    let seen = null;
    await mcpAuthMiddleware({ requireAuth: false })(req, res, () => {
      seen = loadConfig({ cloud: null });
    });
    assert.ok(seen, "middleware never called next() — the test measured nothing");
    assert.equal(seen.cliToken, OPERATOR_CLI);
    assert.equal(seen.workspaceId, "ws-operator");
  });

  // An operator bearer that MATCHED STWIN_TOKEN is a context too, and it carries
  // its own credentials — so the guard must not refuse them.
  it("still serves the matched operator CLI bearer", async () => {
    const req = { headers: { authorization: `Bearer ${OPERATOR_CLI}` } };
    const res = { status: () => res, json: () => res, setHeader: () => res };

    let seen = null;
    await mcpAuthMiddleware({ requireAuth: true })(req, res, () => {
      seen = loadConfig({ cloud: null });
    });
    assert.ok(seen, "middleware never called next() — the test measured nothing");
    assert.equal(seen.cliToken, OPERATOR_CLI);
    assert.equal(seen.workspaceId, "ws-operator");
    assert.equal(seen.oauthSub, "operator:cli");
  });
});

/**
 * THE FIX'S OWN COST TO THE OPERATOR, found by review 2026-09-18.
 *
 * `loadConfig` stopped falling back to server-held credentials whenever a
 * context exists — that is the confused-deputy fix above and it must stay. But
 * the CLI-token branch of `resolveBearer` builds a context too, and it attached
 * only `process.env`. So the operator's own `--http` run lost the workspace id
 * that the documented local setup keeps in `~/.morning/cloud.json`: them
 * requests resolved `workspaceId: null` unless the user also exported
 * STWIN_WORKSPACE_ID. Nothing in the suite noticed, because every other
 * operator row sets that variable.
 *
 * The fallback now travels WITH their context, read in the one place that knows
 * the user is the operator — proved by a constant-time match against the server's
 * own STWIN_TOKEN — so an OAuth caller two branches down still gets nothing.
 */
describe("the operator's own fallbacks survive the confused-deputy fix", () => {
  it("a CLI bearer with no STWIN_WORKSPACE_ID still resolves the workspace from cloud.json", async (t) => {
    const { join } = await import("node:path");
    const { homedir, tmpdir } = await import("node:os");
    const { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } = await import("node:fs");
    const { morningCloudFile } = await import("../src/config.js");

    /* Always measured, never in the operator's home. HOME points at a fresh
     * temp directory for the length of this row, so the real
     * ~/.morning/cloud.json is neither read nor written, and the row cannot
     * SKIP on the one machine — theirs — where it matters most. */
    const realHome = homedir();
    const fakeHome = realpathSync(mkdtempSync(join(tmpdir(), "mcp-operator-home-")));
    const priorHome = process.env.HOME;
    const priorWs = process.env.STWIN_WORKSPACE_ID;
    process.env.HOME = fakeHome;
    delete process.env.STWIN_WORKSPACE_ID;
    t.after(() => {
      if (priorHome === undefined) delete process.env.HOME;
      else process.env.HOME = priorHome;
      if (priorWs !== undefined) process.env.STWIN_WORKSPACE_ID = priorWs;
      rmSync(fakeHome, { recursive: true, force: true });
    });

    const file = morningCloudFile();
    assert.equal(
      file,
      join(fakeHome, ".morning", "cloud.json"),
      "cloud.json did not follow HOME — the row would read the operator's real file",
    );
    assert.notEqual(file, join(realHome, ".morning", "cloud.json"), "the row is about to touch the real home");
    mkdirSync(join(fakeHome, ".morning"), { recursive: true });
    writeFileSync(file, JSON.stringify({ workspace_id: "ws-from-cloud-json", token: "stwin_from_cloud" }));

    const req = { headers: { authorization: `Bearer ${OPERATOR_CLI}` } };
    const res = { status: () => res, json: () => res, setHeader: () => res };
    let seen = null;
    await mcpAuthMiddleware({ requireAuth: true })(req, res, () => {
      seen = loadConfig();
    });

    assert.ok(seen, "middleware never called next() — the test measured nothing");
    assert.equal(seen.cliToken, OPERATOR_CLI, "their own bearer is still theirs");
    assert.equal(
      seen.workspaceId,
      "ws-from-cloud-json",
      "the operator lost the workspace id their documented setup keeps in cloud.json",
    );
  });
});
