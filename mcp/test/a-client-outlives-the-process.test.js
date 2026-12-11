/**
 * A DCR CLIENT OUTLIVES THE PROCESS THAT REGISTERED IT.
 *
 * Connector check 2026-11-08: "after a restart, the pre-restart client_id gets
 * 400 at authorize" (STORE_SCOPE "process"), and Claude caches its client_id.
 * The client_id is now the registration, signed with OAUTH_JWT_SECRET: a
 * restart or a second machine with the same secret resolves it; a different
 * secret, a tampered id, or an access token passed as an id does not.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/app.js";
import { oauthStore } from "../src/oauth/store.js";
import { resolveClient } from "../src/oauth/handlers.js";
import { signAccessToken } from "../src/oauth/crypto.js";

const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";

async function withServer(fn, secret = "client-outlives-secret") {
  const keys = ["MCP_PUBLIC_URL", "OAUTH_JWT_SECRET", "MCP_SUPABASE_ANON_KEY", "MCP_SUPABASE_PROVIDER"];
  const prev = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  process.env.MCP_PUBLIC_URL = "http://127.0.0.1:8787";
  process.env.OAUTH_JWT_SECRET = secret;
  // Unconfigured Supabase: an authorize that passes the client check answers 503, not 400.
  delete process.env.MCP_SUPABASE_ANON_KEY;
  delete process.env.MCP_SUPABASE_PROVIDER;
  const listener = await new Promise((r) => { const l = createApp({ oauth: true }).listen(0, () => r(l)); });
  try {
    await fn(`http://127.0.0.1:${listener.address().port}`);
  } finally {
    await new Promise((r) => listener.close(() => r()));
    for (const k of keys) if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k];
  }
}

async function register(base, method = "none") {
  const res = await fetch(`${base}/oauth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_name: "cached", redirect_uris: [CLAUDE_CALLBACK], token_endpoint_auth_method: method }),
  });
  assert.equal(res.status, 201);
  return res.json();
}

async function authorizeStatus(base, clientId) {
  const url = `${base}/oauth/authorize?client_id=${encodeURIComponent(clientId)}`
    + `&redirect_uri=${encodeURIComponent(CLAUDE_CALLBACK)}&code_challenge=abc&code_challenge_method=S256`;
  return (await fetch(url, { redirect: "manual" })).status;
}

test("a client registered before a restart is still known after it", async () => {
  let client;
  await withServer(async (base) => { client = await register(base); });
  // The restart: every in-memory map is empty.
  oauthStore.clients.clear();
  await withServer(async (base) => {
    assert.equal(await authorizeStatus(base, client.client_id), 503,
      "the pre-restart client_id was refused at authorize (400 = unknown client)");
  });
});

test("a client_secret_post client keeps its secret across a restart, and is still checked", async () => {
  let client;
  await withServer(async (base) => { client = await register(base, "client_secret_post"); });
  oauthStore.clients.clear();
  await withServer(async () => {
    const resolved = resolveClient(client.client_id);
    assert.ok(resolved, "the client was lost");
    assert.equal(resolved.client_secret, client.client_secret);
    assert.notEqual(resolved.client_secret, "", "an empty derived secret would authenticate nothing");
  });
});

test("an id this secret did not sign is not a client", async () => {
  let client;
  await withServer(async (base) => { client = await register(base); });
  await withServer(async (base) => {
    assert.equal(await authorizeStatus(base, client.client_id), 400, "another secret's client was accepted");
  }, "a-different-secret");
  await withServer(async (base) => {
    const [prefix, body, mac] = client.client_id.split(".");
    const meta = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    meta.r = ["https://evil.example/cb"];
    const forged = `${prefix}.${Buffer.from(JSON.stringify(meta)).toString("base64url")}.${mac}`;
    assert.equal(resolveClient(forged), null, "a tampered client_id resolved");
    assert.equal(resolveClient(`${client.client_id}x`), null);
    const jwt = await signAccessToken({ sub: "x" }, "client-outlives-secret", 60);
    assert.equal(resolveClient(jwt), null, "an access token passed as a client_id");
  });
});
