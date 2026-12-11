/**
 * OpenAI app submission verifies the domain with a token served at
 * `/.well-known/openai-apps-challenge` (mcp-directories findings, ChatGPT row,
 * https://developers.openai.com/plugins/deploy/submission). The token is
 * configuration: OPENAI_APPS_CHALLENGE, text/plain; unset is 404.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/app.js";

async function get(env) {
  const prev = { url: process.env.MCP_PUBLIC_URL, tok: process.env.OPENAI_APPS_CHALLENGE };
  process.env.MCP_PUBLIC_URL = "http://127.0.0.1:8787";
  if (env === undefined) delete process.env.OPENAI_APPS_CHALLENGE; else process.env.OPENAI_APPS_CHALLENGE = env;
  const listener = await new Promise((r) => { const l = createApp({ oauth: true }).listen(0, () => r(l)); });
  try {
    const res = await fetch(`http://127.0.0.1:${listener.address().port}/.well-known/openai-apps-challenge`);
    return { status: res.status, type: res.headers.get("content-type"), body: await res.text() };
  } finally {
    await new Promise((r) => listener.close(() => r()));
    if (prev.url === undefined) delete process.env.MCP_PUBLIC_URL; else process.env.MCP_PUBLIC_URL = prev.url;
    if (prev.tok === undefined) delete process.env.OPENAI_APPS_CHALLENGE; else process.env.OPENAI_APPS_CHALLENGE = prev.tok;
  }
}

test("set: the token is served verbatim as text/plain", async () => {
  const r = await get("dev-challenge-token-123");
  assert.equal(r.status, 200);
  assert.match(r.type, /^text\/plain/);
  assert.equal(r.body, "dev-challenge-token-123");
});

test("unset or blank: 404, and no token", async () => {
  for (const v of [undefined, "  "]) {
    const r = await get(v);
    assert.equal(r.status, 404);
    assert.doesNotMatch(r.body, /dev-challenge/);
  }
});
