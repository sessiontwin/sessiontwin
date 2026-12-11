/**
 * THE OFFICE IS CONFIGURATION — THIS SERVER NAMES NO BUILT-IN ONE.
 *
 * Until 2026-10-24 the prompts hard-coded the hosted product's address for
 * Needs You and the Daily Brief, and /docs redirected there. The code is open
 * source now, so a self-hosted MCP without configuration sent its founder to
 * answer their approvals in somebody else's office, silently.
 *
 * The distinguishing observable, per route:
 *   /docs with STWIN_OFFICE_URL set   → 302 to that origin
 *   /docs with it unset               → 404 reason office_url_not_configured
 *                                       (before: 302 to the hosted site)
 * and no `https://<the hosted site>` literal survives in mcp/src code.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { createApp } from "../src/app.js";
import { officeOrigin } from "../src/config.js";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "src");

let server;
let port;
let saved;

function get(path) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, path, method: "GET", headers: { Host: "localhost" } },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (body += c));
        res.on("end", () => resolve({ status: res.statusCode, location: res.headers.location, body }));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

before(async () => {
  saved = process.env.STWIN_OFFICE_URL;
  const app = createApp({ oauth: false });
  await new Promise((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
  port = server.address().port;
});

after(() => {
  server?.close();
  if (saved === undefined) delete process.env.STWIN_OFFICE_URL;
  else process.env.STWIN_OFFICE_URL = saved;
});

describe("officeOrigin", () => {
  it("is the origin of STWIN_OFFICE_URL, whatever path it carries", () => {
    assert.equal(officeOrigin({ STWIN_OFFICE_URL: "https://office.example.test/os?x=1" }), "https://office.example.test");
    assert.equal(officeOrigin({ STWIN_OFFICE_URL: "http://localhost:5173" }), "http://localhost:5173");
  });

  it("is null — not a built-in address — when unset, blank, unparseable or not http(s)", () => {
    for (const v of [undefined, "", "   ", "not a url", "javascript:alert(1)", "ftp://office.example.test"]) {
      assert.equal(officeOrigin({ STWIN_OFFICE_URL: v }), null, `STWIN_OFFICE_URL=${JSON.stringify(v)}`);
    }
  });
});

describe("/docs", () => {
  it("redirects to the configured office", async () => {
    process.env.STWIN_OFFICE_URL = "https://office.example.test";
    const r = await get("/docs");
    assert.equal(r.status, 302, r.body);
    assert.equal(r.location, "https://office.example.test");
  });

  it("with no office configured, refuses by name instead of redirecting anywhere", async () => {
    delete process.env.STWIN_OFFICE_URL;
    const r = await get("/docs");
    assert.equal(r.status, 404, `got ${r.status} ${r.location || ""}`);
    assert.equal(r.location, undefined);
    assert.equal(JSON.parse(r.body).reason, "office_url_not_configured");
  });
});

describe("no built-in office address in mcp/src", () => {
  it("no code line names the hosted site with a scheme", () => {
    const hits = [];
    for (const f of readdirSync(SRC, { recursive: true })) {
      if (!String(f).endsWith(".js")) continue;
      const code = readFileSync(join(SRC, String(f)), "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, (b) => b.replace(/[^\n]/g, ""))
        .replace(/^\s*\/\/.*$/gm, "");
      code.split("\n").forEach((line, i) => {
        if (/https?:\/\/(?:www\.)?sessiontwin\.ai\b/.test(line)) hits.push(`${f}:${i + 1}`);
      });
    }
    assert.deepEqual(hits, []);
  });
});
