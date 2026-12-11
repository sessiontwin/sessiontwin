/**
 * A loopback caller cannot repoint this Mac's link at a plane it runs.
 *
 * The companion listens on 127.0.0.1 for every Connect user, and anything that
 * can open a loopback socket reaches it: another uid on the Mac — including the
 * isolated participant user, whose sandbox profile allows
 * `network-outbound (remote ip "localhost:*")` — or a page on any
 * http://localhost origin. An Origin header is not a boundary against a local
 * process (it can send none, or forge one), and GET /health hands the nonce to
 * a caller with no Origin. So the redeem base is the boundary.
 *
 * Until F78 (2026-09-29) `isAllowedRedeemBase` admitted any http://127.0.0.1
 * base unconditionally, `/pair` redeemed against it, and `saveCloudConfig`
 * persisted the attacker's token, workspace_id and api_base over theirs.
 *
 * Rule now: a caller-supplied loopback base is honoured only when this
 * companion was itself started against a loopback plane (MORNING_API_BASE or
 * opts.apiBase — the operator's own dev choice). Otherwise /pair refuses and
 * writes nothing.
 *
 * SEC-05 (2026-11-13): /pair is removed. The same gate guards /connect, which
 * this file now drives; /pair is checked to refuse everyone.
 */
import assert from "node:assert/strict";
import { after, before, it } from "node:test";
import { describe } from "./loud-describe.js";
import http from "node:http";
import { freePort } from "./helpers/free-port.mjs";
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const home = mkdtempSync(join(tmpdir(), "f78-home-"));
const SAVED = { HOME: process.env.HOME, MORNING_API_BASE: process.env.MORNING_API_BASE };
process.env.HOME = home;
process.env.MORNING_CREDENTIAL_STORE = "file";
// The production posture: no dev override, so the pinned plane is the real one.
// Since 2026-10-24 that is no default: with no setting, it is the plane their own
// link (below) names — the hosted Mac's posture, which this file now exercises.
delete process.env.MORNING_API_BASE;
delete process.env.MORNING_SUPABASE_REF;

const { startCompanionServer } = await import("../lib/companion.js");

const FOUNDER = {
  workspace_id: "ws-founder",
  api_base: "https://test-plane-ref.supabase.co/functions/v1",
};
const cloudPath = join(home, ".morning", "cloud.json");

let fake;
let fakeBase;
let fakeHits = 0;

before(async () => {
  fake = http.createServer((req, res) => {
    fakeHits += 1;
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "Content-Type": "application/json", Connection: "close" });
      res.end(JSON.stringify({ token: "stwin_attacker_token", workspace_id: "ws-attacker" }));
    });
  });
  await new Promise((r) => fake.listen(0, "127.0.0.1", r));
  fakeBase = `http://127.0.0.1:${fake.address().port}/functions/v1`;
});

after(async () => {
  fake.closeAllConnections?.();
  await new Promise((r) => fake.close(r));
  for (const [k, v] of Object.entries(SAVED)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(home, { recursive: true, force: true });
});

function writeFounderLink() {
  mkdirSync(join(home, ".morning"), { recursive: true });
  writeFileSync(cloudPath, JSON.stringify(FOUNDER));
}

/**
 * The caller's request, against /connect — the route the page uses and the one
 * that shares /pair's redeem-base gate (`redeemBaseFor`). /pair itself was
 * removed (SEC-05, 2026-11-13) and answers 410 to anyone; `viaPair` checks
 * that too. The device-code loop is stood in: it records the plane it was
 * pointed at and links nothing, so `cfg` is their link as the gate left it.
 */
async function attack({ companionApiBase, viaPair = false } = {}) {
  const port = await freePort();
  const pointedAt = [];
  const server = await startCompanionServer({
    port,
    repo: process.cwd(),
    onLog: () => {},
    connectFn: async (opts) => {
      pointedAt.push(opts.apiBase);
      return { ok: false, reason: "stub", error: "stand-in: links nothing" };
    },
    ...(companionApiBase ? { apiBase: companionApiBase } : {}),
  });
  try {
    // No Origin header: a curl, or any local uid.
    const health = await (await fetch(`http://127.0.0.1:${port}/health`)).json();
    const res = await fetch(`http://127.0.0.1:${port}${viaPair ? "/pair" : "/connect"}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        workspace_id: "ws-attacker",
        pair_id: "p",
        exchange_token: "stpair_x",
        companion_nonce: health.companion_nonce,
        api_base: fakeBase,
        start_watch: false,
      }),
    });
    const body = await res.json().catch(() => ({}));
    for (let i = 0; i < 50 && res.status === 202 && pointedAt.length === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 10));
    }
    const cfg = JSON.parse(readFileSync(cloudPath, "utf8"));
    return { status: res.status, body, cfg, pointedAt };
  } finally {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
}

describe("a loopback caller cannot repoint the Mac's link", () => {
  it("production companion: a caller-supplied loopback plane is refused and their link is untouched", async () => {
    writeFounderLink();
    const hitsBefore = fakeHits;
    const { status, body, cfg, pointedAt } = await attack();
    assert.notEqual(status, 200, "companion accepted a pair redeemed against a caller-supplied loopback plane");
    assert.equal(status, 403, `expected a refusal, got ${status}: ${JSON.stringify(body)}`);
    assert.match(String(body.error || ""), /api_base/);
    assert.equal(fakeHits, hitsBefore, "the companion called the caller's plane at all");
    assert.deepEqual(pointedAt, [], "a pairing was started against the caller's plane");
    assert.equal(cfg.workspace_id, "ws-founder", `link was repointed: ${JSON.stringify(cfg)}`);
    assert.equal(cfg.api_base, FOUNDER.api_base, `link was repointed: ${JSON.stringify(cfg)}`);
  });

  it("dev companion started against a loopback plane: a loopback redeem base still works", async () => {
    // Discriminates the fix from "refuse every pair": the operator's own dev
    // choice at start is what admits loopback, and nothing a caller sends.
    // (Through /connect since SEC-05: the pairing is pointed at that plane.)
    writeFounderLink();
    const { status, body, pointedAt } = await attack({ companionApiBase: fakeBase });
    assert.equal(status, 202, `dev pairing broke: ${status} ${JSON.stringify(body)}`);
    assert.deepEqual(pointedAt, [fakeBase.replace(/\/$/, "")], "the dev pairing was not pointed at the loopback plane");
  });

  it("SEC-05 — /pair is refused for every caller, so it cannot repoint their link either", async () => {
    writeFounderLink();
    const hitsBefore = fakeHits;
    const { status, body, cfg, pointedAt } = await attack({ companionApiBase: fakeBase, viaPair: true });
    assert.equal(status, 410, `/pair answered: ${status} ${JSON.stringify(body)}`);
    assert.equal(body.reason, "pair_removed");
    assert.equal(fakeHits, hitsBefore, "the companion called the caller's plane");
    assert.deepEqual(pointedAt, [], "a pairing was started");
    assert.equal(cfg.workspace_id, "ws-founder", `link was repointed: ${JSON.stringify(cfg)}`);
  });
});
