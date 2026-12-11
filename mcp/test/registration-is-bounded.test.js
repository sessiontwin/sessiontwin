/**
 * DYNAMIC CLIENT REGISTRATION IS BOUNDED — audit F104.
 *
 * `POST /oauth/register` is open (RFC 7591) and unauthenticated, and until this
 * file every registration was written into `oauthStore.clients` with no cap, no
 * expiry, and whatever `client_name` and `redirect_uris` the body carried
 * (express.json admits 100 kb). `grants` and `pendingAuth` were bounded
 * "because the machine has 256MB"; `clients` was the one map a stranger could
 * grow. Measured by the audit: 1500 anonymous registrations retained 139 MB.
 * When the process OOMs every in-memory grant goes with it.
 *
 * Held here:
 *   1. the client map is bounded (`CLIENT_MAX`), the oldest is evicted, and the
 *      newest registration still resolves;
 *   2. one registration cannot carry an unbounded body: an oversized
 *      `client_name`, too many `redirect_uris`, an oversized redirect URI, or an
 *      auth method this server does not advertise is refused by name
 *      (`invalid_client_metadata`, `invalid_redirect_uri`) and stores nothing.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/app.js";
import * as store from "../src/oauth/store.js";
import { resolveClient } from "../src/oauth/handlers.js";

const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";

async function withServer(fn) {
  const prev = { url: process.env.MCP_PUBLIC_URL, secret: process.env.OAUTH_JWT_SECRET };
  process.env.MCP_PUBLIC_URL = "http://127.0.0.1:8787";
  process.env.OAUTH_JWT_SECRET = "registration-is-bounded-secret";
  const listener = await new Promise((r) => { const l = createApp({ oauth: true }).listen(0, () => r(l)); });
  try {
    await fn(`http://127.0.0.1:${listener.address().port}`);
  } finally {
    await new Promise((r) => listener.close(() => r()));
    if (prev.url === undefined) delete process.env.MCP_PUBLIC_URL; else process.env.MCP_PUBLIC_URL = prev.url;
    if (prev.secret === undefined) delete process.env.OAUTH_JWT_SECRET; else process.env.OAUTH_JWT_SECRET = prev.secret;
  }
}

function register(base, body) {
  return fetch(`${base}/oauth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_name: "bounded", redirect_uris: [CLAUDE_CALLBACK], token_endpoint_auth_method: "none", ...body }),
  });
}

test("an anonymous registration flood stores nothing and evicts no one", async () => {
  /* 2026-11-08: DCR client ids are signed and stateless (`signClientId`), so
   * registration writes nothing to the store. The cap below still bounds the
   * store's own map; the flood can no longer reach it. The measured attack —
   * CLIENT_MAX registrations evicting every honest client — is gone: the FIRST
   * client still resolves after the flood. */
  const cap = store.CLIENT_MAX;
  assert.equal(typeof cap, "number", "store.js exports no CLIENT_MAX — the client registry has no cap");
  await withServer(async (base) => {
    const before = store.oauthStore.clients.size;
    const first = await (await register(base, { client_name: "honest" })).json();
    let last = null;
    for (let i = 0; i < cap + 10; i += 1) {
      const res = await register(base, { client_name: `flood-${i}` });
      assert.equal(res.status, 201, "an honest registration must not be refused by the bound");
      last = await res.json();
    }
    assert.equal(store.oauthStore.clients.size, before, "registration wrote to the client map");
    assert.ok(resolveClient(last.client_id), "the newest registration does not resolve");
    assert.ok(resolveClient(first.client_id), "the flood evicted the first, honest client");
  });
});

test("the OAuthStore evicts the oldest client at CLIENT_MAX", () => {
  const cap = store.CLIENT_MAX;
  assert.equal(typeof cap, "number", "store.js exports no CLIENT_MAX — the client registry has no cap");
  const s = new store.OAuthStore();
  for (let i = 0; i < cap + 5; i += 1) {
    s.saveClient({ client_id: `c-${i}`, redirect_uris: [CLAUDE_CALLBACK], created_at: i });
  }
  assert.equal(s.clients.size, cap);
  assert.equal(s.getClient("c-0"), null, "the oldest client was not evicted");
  assert.ok(s.getClient(`c-${cap + 4}`), "the newest client was not held");
});

test("one registration cannot carry an unbounded body", async () => {
  await withServer(async (base) => {
    const before = store.oauthStore.clients.size;
    const cases = [
      ["a 90 KB client_name", { client_name: "x".repeat(90_000) }, "invalid_client_metadata"],
      ["a hundred redirect_uris", { redirect_uris: Array.from({ length: 100 }, () => CLAUDE_CALLBACK) }, "invalid_client_metadata"],
      ["a loopback redirect carrying a 90 KB query", { redirect_uris: [`http://localhost:1/callback?${"x".repeat(90_000)}`] }, "invalid_redirect_uri"],
      ["an auth method this server does not advertise", { token_endpoint_auth_method: "y".repeat(90_000) }, "invalid_client_metadata"],
    ];
    for (const [name, body, error] of cases) {
      const res = await register(base, body);
      assert.equal(res.status, 400, `${name} was accepted (${res.status})`);
      const json = await res.json();
      assert.equal(json.error, error, `${name} was refused as ${json.error}`);
    }
    assert.equal(store.oauthStore.clients.size, before, "a refused registration was stored anyway");

    // The honest shapes still register.
    assert.equal((await register(base, {})).status, 201);
    assert.equal((await register(base, { redirect_uris: ["http://localhost:53682/callback"] })).status, 201);
    assert.equal((await register(base, { token_endpoint_auth_method: "client_secret_post" })).status, 201);
  });
});
