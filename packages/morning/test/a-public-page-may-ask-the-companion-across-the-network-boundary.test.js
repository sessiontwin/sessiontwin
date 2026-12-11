import assert from "node:assert/strict";
import http from "node:http";
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import { startCompanionServer } from "../lib/companion.js";
import { freePort } from "./helpers/free-port.mjs";

/*
 * The onboarding door on https://sessiontwin.ai calls this companion at
 * http://127.0.0.1:<port>. Chrome treats a public page reaching loopback as a
 * private-network request: its CORS preflight carries
 * `Access-Control-Request-Private-Network: true`, and unless the answer says
 * `Access-Control-Allow-Private-Network: true` the browser drops the real
 * request — the door then reports "This Mac is not ready yet" with the
 * companion running. The grant goes only to an origin the companion already
 * allows; a foreign origin is refused exactly as before.
 */

function preflight(port, origin, { privateNetwork = true } = {}) {
  return new Promise((resolve, reject) => {
    const headers = {
      Host: `127.0.0.1:${port}`,
      Origin: origin,
      "Access-Control-Request-Method": "GET",
    };
    if (privateNetwork) headers["Access-Control-Request-Private-Network"] = "true";
    const req = http.request({ host: "127.0.0.1", port, method: "OPTIONS", path: "/health", headers }, (res) => {
      res.resume();
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers }));
    });
    req.on("error", reject);
    req.end();
  });
}

async function withCompanion(fn) {
  const port = await freePort();
  const server = await startCompanionServer({ port, repo: process.cwd(), onLog: () => {} });
  try {
    return await fn(port);
  } finally {
    await new Promise((resolve) => server.close(() => resolve()));
  }
}

describe("a public page may ask the companion across the private-network boundary", () => {
  it("an allowed origin's private-network preflight is granted", async () => {
    await withCompanion(async (port) => {
      const r = await preflight(port, "https://sessiontwin.ai");
      assert.equal(r.status, 204);
      assert.equal(r.headers["access-control-allow-origin"], "https://sessiontwin.ai");
      assert.equal(r.headers["access-control-allow-private-network"], "true");
    });
  });

  it("a foreign origin is refused and never granted the private network", async () => {
    await withCompanion(async (port) => {
      const r = await preflight(port, "https://attacker.example");
      assert.equal(r.status, 403);
      assert.equal(r.headers["access-control-allow-private-network"], undefined);
      assert.notEqual(r.headers["access-control-allow-origin"], "https://attacker.example");
    });
  });

  it("a preflight that did not ask for the private network is answered as before", async () => {
    await withCompanion(async (port) => {
      const r = await preflight(port, "https://sessiontwin.ai", { privateNetwork: false });
      assert.equal(r.status, 204);
      assert.equal(r.headers["access-control-allow-origin"], "https://sessiontwin.ai");
      assert.equal(r.headers["access-control-allow-private-network"], undefined);
    });
  });
});
