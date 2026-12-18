// THE INSTALL LINKS POINT AT THE SERVER.
//
// mcp/bin/install-links.mjs prints the one-click install links for Cursor and
// VS Code (GitHub Copilot). Each link carries the server config encoded: base64
// JSON for Cursor's deeplink, URI-encoded JSON for VS Code's. A link that
// decodes to another URL installs a different server, so each one is decoded
// here and its url compared with the input. The links are never opened.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "install-links.mjs");
const { installLinks } = await import(SCRIPT);

const URL_ = "https://mcp.sessiontwin.ai/mcp";

test("the Cursor deeplink decodes to the server url", () => {
  const { cursor } = installLinks(URL_);
  const u = new URL(cursor);
  assert.equal(u.protocol, "cursor:");
  assert.equal(u.host, "anysphere.cursor-deeplink");
  assert.equal(u.pathname, "/mcp/install");
  assert.equal(u.searchParams.get("name"), "sessiontwin");
  assert.deepEqual(JSON.parse(Buffer.from(u.searchParams.get("config"), "base64").toString("utf8")), { url: URL_ });
});

test("the VS Code link decodes to the server url", () => {
  const { vscode } = installLinks(URL_);
  assert.ok(vscode.startsWith("vscode:mcp/install?"), vscode);
  const cfg = JSON.parse(decodeURIComponent(vscode.slice("vscode:mcp/install?".length)));
  assert.deepEqual(cfg, { name: "sessiontwin", type: "http", url: URL_ });
});

test("a loopback http url is allowed, for local testing", () => {
  const { vscode } = installLinks("http://127.0.0.1:8787/mcp");
  assert.match(decodeURIComponent(vscode), /"url":"http:\/\/127\.0\.0\.1:8787\/mcp"/);
});

test("a plain http url elsewhere is refused", () => {
  assert.throws(() => installLinks("http://mcp.sessiontwin.ai/mcp"), /https/);
});

test("a url that is not a url is refused", () => {
  assert.throws(() => installLinks("not a url"));
  assert.throws(() => installLinks(""));
});

test("the script prints both links for MCP_PUBLIC_URL", () => {
  const r = spawnSync(process.execPath, [SCRIPT], { encoding: "utf8", env: { PATH: process.env.PATH, MCP_PUBLIC_URL: "https://example.test" } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^Cursor: cursor:\/\/anysphere\.cursor-deeplink\/mcp\/install\?/m);
  assert.match(r.stdout, /^VS Code: vscode:mcp\/install\?/m);
  assert.match(decodeURIComponent(r.stdout), /"url":"https:\/\/example\.test\/mcp"/);
});
