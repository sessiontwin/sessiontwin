/**
 * THE REDIRECT ALLOWLIST IS AN EXACT-URI LIST PLUS LOOPBACK.
 *
 * Findings 2026-11-08 (claude-connector-check judge blocker "Loopback redirect
 * ... not matched on any port"; mcp-directories: VS Code `/`, Gemini CLI
 * `/oauth/callback`, ChatGPT / Grok callbacks refused 400):
 *   - default exact list: https://claude.ai/api/mcp/auth_callback only;
 *   - MCP_REDIRECT_URIS adds exact https URIs (other platforms' callbacks are
 *     UNVERIFIED, so they are configuration, not defaults);
 *   - http loopback (127.0.0.1, localhost) on any port and any path;
 *   - at /oauth/authorize a loopback redirect may differ from the registered
 *     one in PORT only.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/app.js";
import { extraRedirectUris } from "../src/config.js";
import { oauthClientMetadataDocument } from "../src/oauth/metadata.js";

const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const CHATGPT = "https://chatgpt.com/connector_platform_oauth_redirect";

async function withServer(fn, env = {}) {
  const keys = ["MCP_PUBLIC_URL", "OAUTH_JWT_SECRET", "MCP_REDIRECT_URIS", "MCP_SUPABASE_ANON_KEY", "MCP_SUPABASE_PROVIDER"];
  const prev = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  process.env.MCP_PUBLIC_URL = "http://127.0.0.1:8787";
  process.env.OAUTH_JWT_SECRET = "redirect-test-secret";
  delete process.env.MCP_REDIRECT_URIS;
  Object.assign(process.env, env);
  const listener = await new Promise((r) => { const l = createApp({ oauth: true }).listen(0, () => r(l)); });
  try {
    await fn(`http://127.0.0.1:${listener.address().port}`);
  } finally {
    await new Promise((r) => listener.close(() => r()));
    for (const k of keys) if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k];
  }
}

const register = (base, uris) => fetch(`${base}/oauth/register`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ client_name: "t", redirect_uris: uris, token_endpoint_auth_method: "none" }),
});

/** 400 "Invalid client or redirect_uri" is the refusal; anything else got past the client check. */
async function authorizeRefused(base, clientId, redirectUri) {
  const url = `${base}/oauth/authorize?client_id=${encodeURIComponent(clientId)}`
    + `&redirect_uri=${encodeURIComponent(redirectUri)}&code_challenge=abc&code_challenge_method=S256`;
  const res = await fetch(url, { redirect: "manual" });
  const text = await res.text();
  return res.status === 400 && /Invalid client or redirect_uri/.test(text);
}

test("loopback on any port and ANY path registers (VS Code `/`, Gemini `/oauth/callback`)", async () => {
  await withServer(async (base) => {
    for (const uri of ["http://127.0.0.1:33418/", "http://localhost:7777/oauth/callback", "http://localhost/x/y?z=1"]) {
      assert.equal((await register(base, [uri])).status, 201, `${uri} was refused`);
    }
  });
});

test("an https callback outside the list is refused, and MCP_REDIRECT_URIS admits it exactly", async () => {
  await withServer(async (base) => {
    assert.equal((await register(base, [CHATGPT])).status, 400, "an UNVERIFIED platform callback is admitted by default");
  });
  await withServer(async (base) => {
    assert.equal((await register(base, [CHATGPT])).status, 201, "MCP_REDIRECT_URIS did not admit its exact URI");
    assert.equal((await register(base, [`${CHATGPT}x`])).status, 400, "MCP_REDIRECT_URIS matched a prefix");
    assert.equal((await register(base, [`${CHATGPT}/`])).status, 400, "MCP_REDIRECT_URIS matched a near miss");
    assert.equal((await register(base, ["http://example.com/cb"])).status, 400, "an http entry in MCP_REDIRECT_URIS was admitted");
  }, { MCP_REDIRECT_URIS: ` ${CHATGPT} , http://example.com/cb` });
});

test("MCP_REDIRECT_URIS keeps https entries only", () => {
  assert.deepEqual(
    extraRedirectUris({ MCP_REDIRECT_URIS: "https://a.example/cb, http://b.example/cb,,https://c.example/cb#f,notaurl" }),
    ["https://a.example/cb"],
  );
  assert.deepEqual(extraRedirectUris({}), []);
});

test("at authorize, a loopback redirect may differ from the registered one in port only", async () => {
  await withServer(async (base) => {
    const client = await (await register(base, ["http://localhost:1111/callback"])).json();
    assert.equal(await authorizeRefused(base, client.client_id, "http://localhost:53123/callback"), false,
      "a different port was refused (RFC 8252 §7.3)");
    assert.equal(await authorizeRefused(base, client.client_id, "http://localhost:53123/other"), true,
      "a different path was admitted");
    assert.equal(await authorizeRefused(base, client.client_id, "http://127.0.0.1:1111/callback"), true,
      "a different loopback host was admitted");
  });
});

test("the self-published client accepts a loopback redirect on any port (judge blocker: 53123 got 400)", async () => {
  await withServer(async (base) => {
    const id = oauthClientMetadataDocument().client_id;
    assert.equal(await authorizeRefused(base, id, "http://localhost:53123/callback"), false);
    assert.equal(await authorizeRefused(base, id, "http://localhost:53123/evil"), true);
  });
});
