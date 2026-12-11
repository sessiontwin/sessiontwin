/**
 * A foreign Host gets no nonce (F79).
 *
 * DNS rebinding: evil.example is re-resolved to 127.0.0.1 and a page on it does
 * a same-origin GET to http://evil.example:<port>/health. A browser sends no
 * Origin on a same-origin GET, so the Origin check reads it as curl and hands
 * over the full snapshot — the pairing nonce, the absolute repo path (the macOS
 * account name) and the private repo identity. The Host header is the one thing
 * a rebound page cannot choose, so it is the boundary: only 127.0.0.1:<port>
 * and localhost:<port> are this companion.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import http from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freePort } from "./helpers/free-port.mjs";

process.env.HOME = mkdtempSync(join(tmpdir(), "f79-home-"));
process.env.MORNING_CREDENTIAL_STORE = "file";
const { startCompanionServer } = await import("../lib/companion.js");

function get(port, host) {
  return new Promise((resolve, reject) => {
    http.get({ host: "127.0.0.1", port, path: "/health", headers: { Host: host } }, (res) => {
      let b = "";
      res.on("data", (c) => { b += c; });
      res.on("end", () => resolve({ status: res.statusCode, body: b }));
    }).on("error", reject);
  });
}

async function withCompanion(fn) {
  const port = await freePort();
  const server = await startCompanionServer({ port, repo: process.cwd(), onLog: () => {} });
  try {
    return await fn(port);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

test("a request naming a foreign Host is refused and carries no nonce", async () => {
  await withCompanion(async (port) => {
    const { status, body } = await get(port, `evil.example:${port}`);
    assert.equal(status, 403, `a rebound host was served: ${status} ${body.slice(0, 120)}`);
    assert.doesNotMatch(body, /companion_nonce/);
    assert.doesNotMatch(body, new RegExp(process.cwd().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  });
});

test("the companion's own hosts are still served", async () => {
  await withCompanion(async (port) => {
    for (const host of [`127.0.0.1:${port}`, `localhost:${port}`]) {
      const { status, body } = await get(port, host);
      assert.equal(status, 200, `${host} was refused`);
      assert.match(JSON.parse(body).companion_nonce, /^[a-f0-9]{48}$/);
    }
  });
});

test("the right name on the wrong port is not this companion", async () => {
  await withCompanion(async (port) => {
    const { status } = await get(port, `localhost:${port + 1}`);
    assert.equal(status, 403);
  });
});
