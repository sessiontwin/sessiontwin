/**
 * THE SERVER ANSWERED 403 TO EVERY REQUEST THAT CARRIED ITS OWN PUBLIC NAME.
 *
 * `createApp()` called `createMcpExpressApp()` with no options. In
 * @modelcontextprotocol/sdk 1.30.0 that defaults `host` to '127.0.0.1' and
 * therefore installs `localhostHostValidation()` —
 * `node_modules/@modelcontextprotocol/sdk/dist/esm/server/express.js:26-47` —
 * which admits exactly three Host hostnames: `localhost`, `127.0.0.1`, `[::1]`.
 *
 * Fly forwards the client's `Host: mcp.sessiontwin.ai`, so EVERY route — /mcp,
 * /oauth/token, /.well-known/*, and /health — answered
 *   403 {"jsonrpc":"2.0","error":{"code":-32000,"message":"Invalid Host: ..."}}
 * and the `[[http_service.checks]]` GET /health in mcp/fly.toml could never go
 * healthy. The whole deployment was unreachable while the code was correct.
 *
 * Every test in mcp/test/oauth.test.js talks to 127.0.0.1, which is one of the
 * three names the broken default admits — so the entire suite was green against
 * a server that refused its only real address. That is why this file sets the
 * Host header explicitly.
 *
 * undici (global `fetch`) silently drops a user-set Host header, so a fetch-based
 * test here asserts nothing at all. These use `node:http`, which sends what it
 * is given.
 *
 * The allow-list is still a check: an unknown host is still refused (last case),
 * because the SDK's DNS-rebinding protection is what we are keeping, not removing.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

import { createApp } from "../src/app.js";
import { allowedMcpHosts } from "../src/config.js";

const PUBLIC_URL = "https://mcp.sessiontwin.ai";

let server;
let port;
let savedPublicUrl;
let savedAllowedHosts;

/** GET a path with an explicit Host header — `node:http`, never fetch. */
function getWithHost(path, host) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, path, method: "GET", headers: { Host: host } },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (body += c));
        res.on("end", () => resolve({ status: res.statusCode, body }));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

before(async () => {
  savedPublicUrl = process.env.MCP_PUBLIC_URL;
  savedAllowedHosts = process.env.MCP_ALLOWED_HOSTS;
  process.env.MCP_PUBLIC_URL = PUBLIC_URL;
  process.env.MCP_ALLOWED_HOSTS = "mcp-staging.sessiontwin.ai";
  process.env.OAUTH_JWT_SECRET = "test-secret";

  const app = createApp({ oauth: true });
  await new Promise((resolve) => {
    server = app.listen(0, resolve);
  });
  port = server.address().port;
});

after(() => {
  server?.close();
  if (savedPublicUrl === undefined) delete process.env.MCP_PUBLIC_URL;
  else process.env.MCP_PUBLIC_URL = savedPublicUrl;
  if (savedAllowedHosts === undefined) delete process.env.MCP_ALLOWED_HOSTS;
  else process.env.MCP_ALLOWED_HOSTS = savedAllowedHosts;
});

describe("the public hostname reaches the server", () => {
  // The distinguishing observable: 200 with {"ok":true} from the health route,
  // versus 403 with "Invalid Host" — which is what Fly's health check received.
  it("answers /health for Host: mcp.sessiontwin.ai", async () => {
    const res = await getWithHost("/health", "mcp.sessiontwin.ai");
    assert.equal(res.status, 200, `Fly's health check gets: ${res.body}`);
    assert.equal(JSON.parse(res.body).ok, true);
  });

  // Fly's own *.fly.dev name is how the app is reached before the custom domain
  // is attached, and how `fly deploy` smoke-checks it.
  it("answers /health for Host: sessiontwin-mcp.fly.dev", async () => {
    const res = await getWithHost("/health", "sessiontwin-mcp.fly.dev");
    assert.equal(res.status, 200, res.body);
  });

  // The Host header MAY carry a port. The SDK compares
  // `new URL('http://' + hostHeader).hostname`, so the port is stripped before
  // the comparison — an allow-list entry carrying one would never match.
  it("answers when the Host header carries a port", async () => {
    const res = await getWithHost("/health", "mcp.sessiontwin.ai:443");
    assert.equal(res.status, 200, res.body);
  });

  it("still answers localhost and 127.0.0.1 — the operator's own run", async () => {
    for (const host of ["localhost:8787", "127.0.0.1"]) {
      const res = await getWithHost("/health", host);
      assert.equal(res.status, 200, `${host}: ${res.body}`);
    }
  });

  it("carries MCP_ALLOWED_HOSTS additions", async () => {
    const res = await getWithHost("/health", "mcp-staging.sessiontwin.ai");
    assert.equal(res.status, 200, res.body);
  });

  // Rule 11: what input makes this stop being a check? An allow-list that
  // admits everything. DNS rebinding protection is kept, not traded away.
  it("still refuses a Host nobody allowed", async () => {
    const res = await getWithHost("/health", "attacker.example");
    assert.equal(res.status, 403, res.body);
    assert.match(res.body, /Invalid Host/);
  });

  it("resolves hostnames only — never a scheme, never a port", () => {
    const hosts = allowedMcpHosts();
    assert.ok(hosts.includes("mcp.sessiontwin.ai"), hosts.join(","));
    assert.ok(hosts.includes("sessiontwin-mcp.fly.dev"), hosts.join(","));
    for (const h of hosts) {
      assert.doesNotMatch(h, /:\/\/|^[^[]*:\d+$/, `${h} would never match a Host hostname`);
    }
  });
});
