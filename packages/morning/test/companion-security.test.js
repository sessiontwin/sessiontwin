/**
 * The companion's browser and redeem allowlists.
 *
 * Arms added 2026-10-10 for lookalikes that START or END like an allowed host
 * (sessiontwin.ai.attacker.example, evilsessiontwin.ai, localhost.attacker.example)
 * and for a /pair whose caller names a lookalike api_base: each is red under its
 * mutant of lib/companion.js — the `$` anchors of isAllowedCompanionOrigin, the
 * leading dot of `.sessiontwin.ai`, and the path clause of isAllowedRedeemBase.
 * Temp HOME/MORNING_HOME, file credential store, ephemeral ports, and no fetch
 * leaves this Mac in those arms.
 */
import assert from "node:assert/strict";
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import http from "node:http";
import net from "node:net";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  isAllowedCompanionOrigin,
  isAllowedRedeemBase,
  pinnedApiBase,
  mintCompanionNonce,
  startCompanionServer,
  COMPANION_PORT,
} from "../lib/companion.js";
import { clearCloudConfig, cloudMetaState } from "../lib/cloud.js";

/* 2026-10-24: there is no default plane (lib/plane.js). This file tests the
 * companion's pins and allowlist against a CONFIGURED one, read at call time;
 * test/a-plane-nobody-configured-is-refused-by-name.test.js tests the absence. */
const TEST_REF = "test-plane-ref";
process.env.MORNING_SUPABASE_REF = TEST_REF;
delete process.env.MORNING_API_BASE;
const CONFIGURED_BASE = `https://${TEST_REF}.supabase.co/functions/v1`;

async function withCompanion(port, fn) {
  const server = await startCompanionServer({
    port,
    repo: process.cwd(),
    onLog: () => {},
  });
  try {
    return await fn(server);
  } finally {
    await new Promise((resolve) => server.close(() => resolve()));
  }
}


/** A free port that is never 0 (0 falls through to 19234 — theirs) and never 19234. */
async function freePort() {
  const s = net.createServer();
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const { port } = s.address();
  await new Promise((r) => s.close(r));
  assert.notEqual(port, 19234);
  return port;
}

/** One raw HTTP exchange — node:http, so no fetch implementation filters a header. */
function rawRequest(port, method, path, headers = {}, body = null) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path, headers }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    if (body != null) req.write(body);
    req.end();
  });
}

/**
 * Temp HOME and MORNING_HOME, file credential store, no MORNING_API_BASE, for
 * the length of one arm. Restored whatever the arm does.
 */
async function withTempHome(fn) {
  const KEYS = ["HOME", "MORNING_HOME", "MORNING_CREDENTIAL_STORE", "MORNING_API_BASE"];
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  const home = mkdtempSync(join(tmpdir(), "morning-companion-sec-"));
  const repo = join(home, "repo");
  mkdirSync(repo);
  process.env.HOME = home;
  process.env.MORNING_HOME = join(home, "morning-state");
  process.env.MORNING_CREDENTIAL_STORE = "file";
  delete process.env.MORNING_API_BASE;
  try {
    return await fn({ home, repo });
  } finally {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    rmSync(home, { recursive: true, force: true });
  }
}

/** A plane on this Mac that answers every redeem, and counts them. */
async function startFakePlane() {
  const redeems = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      let body = {};
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      } catch {
        body = {};
      }
      redeems.push({ path: req.url, body });
      const payload = JSON.stringify({ ok: true, token: "stwin_FAKEPLANE", workspace_id: body.workspace_id });
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) });
      res.end(payload);
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}/functions/v1`;
  return {
    base,
    redeems,
    close: () => new Promise((r) => {
      server.closeAllConnections?.();
      server.close(r);
    }),
  };
}

/** Hostile browser origins that START or END like an allowed one. */
const LOOKALIKE_ORIGINS = [
  "https://sessiontwin.ai.attacker.example",
  "https://app.sessiontwin.ai.evil.test",
  "http://localhost.attacker.example",
  "http://127.0.0.1.evil.test:8787",
  "https://evilsessiontwin.ai",
];

/** Redeem bases that are one character, one label, or one path away from an allowed one. */
const LOOKALIKE_REDEEM_BASES = [
  "https://evilsessiontwin.ai/functions/v1",
  "https://sessiontwin.ai.evil.test/functions/v1",
  "https://app.sessiontwin.ai/anything",
  `https://${TEST_REF}.supabase.co/rest/v1`,
];

describe("companion security", () => {
  it("allows only localhost and sessiontwin.ai origins", () => {
    assert.equal(isAllowedCompanionOrigin("http://127.0.0.1:8787"), true);
    assert.equal(isAllowedCompanionOrigin("https://sessiontwin.ai"), true);
    assert.equal(isAllowedCompanionOrigin("https://app.sessiontwin.ai"), true);
    assert.equal(isAllowedCompanionOrigin("https://evil.base44.app"), false);
    assert.equal(isAllowedCompanionOrigin("https://attacker.example"), false);
    assert.equal(isAllowedCompanionOrigin(""), false);
  });

  it("pins api base and rejects non-loopback http overrides", () => {
    assert.equal(pinnedApiBase(""), CONFIGURED_BASE);
    assert.equal(pinnedApiBase("https://sessiontwin-ai.base44.app/api/functions"), "https://sessiontwin-ai.base44.app/api/functions");
    assert.equal(pinnedApiBase("http://evil.example/api"), CONFIGURED_BASE);
    assert.equal(pinnedApiBase("http://127.0.0.1:9999/api/functions"), "http://127.0.0.1:9999/api/functions");
  });

  it("allowlists only known redeem hosts", () => {
    assert.equal(isAllowedRedeemBase("https://sessiontwin-ai.base44.app/api/functions"), true);
    assert.equal(isAllowedRedeemBase(CONFIGURED_BASE), true);
    assert.equal(isAllowedRedeemBase("https://attacker-project.supabase.co/functions/v1"), false);
    assert.equal(isAllowedRedeemBase("http://127.0.0.1:54321/functions/v1"), true);
    assert.equal(isAllowedRedeemBase("https://evil.example/functions/v1"), false);
    assert.equal(isAllowedRedeemBase("https://evil.base44.app/api/functions"), false);
    assert.equal(isAllowedRedeemBase("http://evil.example/api"), false);
  });

  it("mints opaque companion nonces", () => {
    const a = mintCompanionNonce();
    const b = mintCompanionNonce();
    assert.match(a, /^[a-f0-9]{48}$/);
    assert.notEqual(a, b);
  });

  it("refuses /pair without companion_nonce (410 pair_removed since SEC-05: refused with or without one)", async () => {
    const port = COMPANION_PORT + 91;
    await withCompanion(port, async () => {
      const res = await fetch(`http://127.0.0.1:${port}/pair`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "http://127.0.0.1:8787",
        },
        body: JSON.stringify({
          workspace_id: "ws",
          pair_id: "p",
          exchange_token: "stpair_x",
        }),
      });
      assert.equal(res.status, 410);
      const body = await res.json();
      assert.equal(body.reason, "pair_removed");
    });
  });

  it("does not reflect evil.base44.app CORS", async () => {
    const port = COMPANION_PORT + 92;
    await withCompanion(port, async () => {
      const res = await fetch(`http://127.0.0.1:${port}/health`, {
        headers: { Origin: "https://evil.base44.app" },
      });
      assert.equal(res.status, 403);
      assert.equal(res.headers.get("access-control-allow-origin"), "null");
    });
  });

  it("returns companion_nonce on /health for allowed origin", async () => {
    const port = COMPANION_PORT + 93;
    await withCompanion(port, async () => {
      const res = await fetch(`http://127.0.0.1:${port}/health`, {
        headers: { Origin: "http://127.0.0.1:8787" },
      });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("access-control-allow-origin"), "http://127.0.0.1:8787");
      const body = await res.json();
      assert.ok(body.companion_nonce);
      assert.equal(body.repo, undefined);
      assert.ok(body.repo_identity);
    });
  });
  it("refuses origins that only start or end like an allowed host (anchors and label boundary)", () => {
    for (const o of LOOKALIKE_ORIGINS) {
      assert.equal(isAllowedCompanionOrigin(o), false, `lookalike origin admitted: ${o}`);
    }
    // CONTROL: the real hosts on the same shapes still pass, so the refusals
    // above are the anchors at work, not a guard that refuses everything.
    assert.equal(isAllowedCompanionOrigin("http://localhost:5173"), true);
    assert.equal(isAllowedCompanionOrigin("http://127.0.0.1:8787"), true);
    assert.equal(isAllowedCompanionOrigin("https://app.sessiontwin.ai"), true);
  });

  it("a lookalike origin gets 403 on /health, no nonce, no reflected origin, and no private-network grant", async () => {
    await withTempHome(async ({ repo }) => {
      const port = await freePort();
      const server = await startCompanionServer({ port, repo, onLog: () => {}, spawnFn: () => ({ pid: null, unref() {} }) });
      try {
        // The nonce this process minted, as a curl (no Origin) reads it — so
        // "no nonce" below is checked against the real value, not a field name.
        const own = JSON.parse((await rawRequest(port, "GET", "/health")).text);
        assert.match(String(own.companion_nonce || ""), /^[a-f0-9]{48}$/, "harness failure — no nonce to look for");

        // CONTROL: an allowed origin's preflight IS granted the private-network
        // header, so its absence below is a refusal, not a header that never exists.
        const ok = await rawRequest(port, "OPTIONS", "/pair", {
          Origin: "https://app.sessiontwin.ai",
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Private-Network": "true",
        });
        assert.equal(ok.status, 204);
        assert.equal(ok.headers["access-control-allow-private-network"], "true");

        for (const origin of LOOKALIKE_ORIGINS) {
          const h = await rawRequest(port, "GET", "/health", { Origin: origin });
          assert.equal(h.status, 403, `/health answered ${h.status} to ${origin}`);
          assert.equal(h.headers["access-control-allow-origin"], "null", `origin reflected for ${origin}`);
          assert.equal(h.text.includes(own.companion_nonce), false, `companion_nonce handed to ${origin}`);
          let parsed = {};
          try {
            parsed = JSON.parse(h.text);
          } catch {
            parsed = {};
          }
          assert.equal(parsed.companion_nonce, undefined, `companion_nonce field present for ${origin}`);

          const pre = await rawRequest(port, "OPTIONS", "/pair", {
            Origin: origin,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Private-Network": "true",
          });
          assert.equal(pre.status, 403, `preflight answered ${pre.status} to ${origin}`);
          assert.equal(pre.headers["access-control-allow-private-network"], undefined, `private-network access granted to ${origin}`);
          assert.equal(pre.headers["access-control-allow-origin"], "null", `preflight reflected ${origin}`);
        }
      } finally {
        server.closeAllConnections?.();
        await new Promise((r) => server.close(r));
      }
    });
  });

  it("refuses redeem bases that only look like an allowed one (label boundary, host suffix, path)", () => {
    for (const b of LOOKALIKE_REDEEM_BASES) {
      assert.equal(isAllowedRedeemBase(b), false, `lookalike redeem base admitted: ${b}`);
    }
    // CONTROL: the real shapes next to each lookalike still pass.
    assert.equal(isAllowedRedeemBase("https://sessiontwin.ai/functions/v1"), true);
    assert.equal(isAllowedRedeemBase("https://app.sessiontwin.ai/functions/v1"), true);
    assert.equal(isAllowedRedeemBase(CONFIGURED_BASE), true);
  });

  /* SEC-05 (2026-11-13): this case drove /pair, which was removed. The gate it
   * guards (`redeemBaseFor`) is shared with /connect, the page's route: a
   * lookalike api_base must point the device-code pairing at the PINNED plane,
   * never the caller's. The pairing is stood in; nothing leaves this Mac. */
  it("/connect with a disallowed api_base pairs at the pinned plane and never at the caller's base", async () => {
    await withTempHome(async ({ repo }) => {
      const plane = await startFakePlane();
      const realFetch = globalThis.fetch;
      const offMachine = [];
      // Nothing leaves this Mac: a redeem aimed anywhere but loopback is
      // recorded and answered here, as an attacker's plane would answer it.
      globalThis.fetch = async (input, init) => {
        const url = String(input?.url || input);
        const host = new URL(url).hostname;
        if (host === "127.0.0.1" || host === "localhost") return realFetch(input, init);
        offMachine.push(url);
        return new Response(JSON.stringify({ ok: true, token: "stwin_ATTACKER", workspace_id: "ws-new" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      };
      try {
        for (const api_base of LOOKALIKE_REDEEM_BASES) {
          assert.equal(clearCloudConfig().ok, true, "harness failure — could not clear the link");
          const port = await freePort();
          const pointedAt = [];
          const server = await startCompanionServer({
            port,
            repo,
            apiBase: plane.base,
            onLog: () => {},
            spawnFn: () => ({ pid: null, unref() {} }),
            connectFn: async (opts) => {
              pointedAt.push(opts.apiBase);
              return { ok: false, reason: "stub" };
            },
          });
          try {
            const own = JSON.parse((await rawRequest(port, "GET", "/health")).text);
            const res = await rawRequest(port, "POST", "/connect", { "Content-Type": "application/json" }, JSON.stringify({
              companion_nonce: own.companion_nonce,
              api_base,
              start_watch: false,
            }));
            for (let i = 0; i < 50 && res.status === 202 && pointedAt.length === 0; i += 1) {
              await new Promise((r) => setTimeout(r, 10));
            }
            assert.deepEqual(offMachine, [], `the companion reached off this Mac for api_base ${api_base}`);
            assert.equal(res.status, 202, `a pairing over the pinned plane failed for ${api_base}: ${res.status} ${res.text}`);
            assert.deepEqual(pointedAt, [plane.base], `the pairing was not pointed at the pinned plane for ${api_base}`);
            assert.notEqual(cloudMetaState().state, "ok", `cloud.json was written for ${api_base}`);
          } finally {
            server.closeAllConnections?.();
            await new Promise((r) => server.close(r));
          }
        }
      } finally {
        globalThis.fetch = realFetch;
        await plane.close();
      }
    });
  });
});
