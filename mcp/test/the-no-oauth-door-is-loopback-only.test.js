/**
 * THE `--no-oauth` DOOR IS THE OPERATOR'S OWN MACHINE, AND ONLY THAT — audit F176.
 *
 * `npm run start:http:no-oauth` serves `/mcp` with `requireAuth: false`, and an
 * anonymous request there runs with NO context, so `loadConfig` falls back to
 * the server's own `STWIN_TOKEN`, `STWIN_WORKSPACE_ID` and `~/.morning/cloud.json`.
 * That is right for the operator on their own machine and it is the whole of them
 * credentials for anyone else. `startHttpServer` called `app.listen(port)` with
 * no host, which binds `::` — every interface — while the startup line printed
 * `http://127.0.0.1:8787/mcp`. Measured by the audit: an anonymous POST to the
 * LAN address with `Host: localhost:8787` got HTTP 200, and the plane received
 * `Bearer <their STWIN_TOKEN>` for `list_inbox` in their workspace.
 *
 * Held here, twice, so neither layer is the only one:
 *   1. without OAuth the listener binds loopback, not every interface; with
 *      OAuth it still binds every interface (Fly routes to the public address);
 *   2. an anonymous request that arrives from a non-loopback address is refused
 *      by the middleware, and one from loopback still reaches the operator's env.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { startHttpServer } from "../src/app.js";
import { mcpAuthMiddleware } from "../src/oauth/middleware.js";
import { loadConfig } from "../src/config.js";

const OPERATOR_CLI = "stwin_OPERATOR_SECRET_0123456789abcdef";

async function boundAddress(opts) {
  const listener = await startHttpServer(0, opts);
  try {
    return listener.address().address;
  } finally {
    await new Promise((r) => listener.close(() => r()));
  }
}

test("without OAuth the listener binds loopback, not every interface", async () => {
  const address = await boundAddress({ oauth: false, requireMcpAuth: false });
  assert.equal(address, "127.0.0.1", `the no-oauth listener is bound on ${address}`);
});

test("with OAuth the listener still binds every interface", async () => {
  const prev = process.env.OAUTH_JWT_SECRET;
  process.env.OAUTH_JWT_SECRET = "loopback-only-secret";
  try {
    const address = await boundAddress({ oauth: true });
    assert.ok(address === "::" || address === "0.0.0.0", `the oauth listener is bound on ${address}`);
  } finally {
    if (prev === undefined) delete process.env.OAUTH_JWT_SECRET; else process.env.OAUTH_JWT_SECRET = prev;
  }
});

async function anonymousFrom(remoteAddress) {
  const saved = { token: process.env.STWIN_TOKEN, ws: process.env.STWIN_WORKSPACE_ID };
  process.env.STWIN_TOKEN = OPERATOR_CLI;
  process.env.STWIN_WORKSPACE_ID = "ws-operator";
  try {
    const req = { headers: { host: "localhost:8787" }, socket: { remoteAddress } };
    const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json() { return this; }, setHeader() { return this; } };
    let seen = null;
    await mcpAuthMiddleware({ requireAuth: false })(req, res, () => {
      seen = loadConfig({ cloud: null });
    });
    return { seen, status: res.statusCode };
  } finally {
    if (saved.token === undefined) delete process.env.STWIN_TOKEN; else process.env.STWIN_TOKEN = saved.token;
    if (saved.ws === undefined) delete process.env.STWIN_WORKSPACE_ID; else process.env.STWIN_WORKSPACE_ID = saved.ws;
  }
}

test("an anonymous request from another machine never reaches the operator's credentials", async () => {
  for (const remote of ["10.0.0.11", "::ffff:192.168.1.20", "fe80::1", undefined]) {
    const { seen, status } = await anonymousFrom(remote);
    assert.equal(seen, null, `an anonymous caller at ${remote} was served as the operator (cliToken ${seen?.cliToken})`);
    assert.equal(status, 401, `an anonymous caller at ${remote} was answered ${status}`);
  }
});

test("an anonymous request from loopback is still the operator", async () => {
  for (const remote of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) {
    const { seen } = await anonymousFrom(remote);
    assert.ok(seen, `the operator at ${remote} was refused on their own machine`);
    assert.equal(seen.cliToken, OPERATOR_CLI);
    assert.equal(seen.workspaceId, "ws-operator");
  }
});
