/**
 * A MAC PAIRS WITH THE PLANE IT IS LINKED TO.
 *
 * Measured 2026-10-28 (production runbook, lane C, case A): a worker with no
 * plane.json and no MORNING_* setting, on a Mac linked before 2026-10-24 —
 * cloud.json `api_base` names its plane, nothing else does. `pinnedApiBase`
 * falls back to that link (it is the Mac's own earlier choice), so the
 * companion PINS the linked plane; but `isAllowedRedeemBase` knew only the
 * configured plane, so the same base was NOT on the redeem allowlist:
 *
 *     pinnedApiBase("")              → https://<linked>.supabase.co/functions/v1
 *     isAllowedRedeemBase(<same>)    → false
 *
 * Two gates, one plane, two answers. The allowlist now admits the plane the
 * companion pins to — the configured plane, else the linked one — and only
 * that: with a plane configured, a different linked plane is still refused
 * (configuration wins, as in `pinnedApiBase`), and a malformed setting admits
 * no linked plane at all (rule 11: a bad value is refused, never skipped).
 *
 * The defect lives in one function and is read at three layers, so three
 * guards (rule 6):
 *
 *   unit   `isAllowedRedeemBase` / `isAllowedCallerRedeemBase` over the link
 *   /connect (was /pair until SEC-05 removed it, 2026-11-13)
 *          the companion honours the caller's base instead of logging
 *          "ignoring caller api_base (not on redeem allowlist)" — the redeem
 *          lands on the linked plane either way (the fallback is that plane),
 *          so the distinguishing observable is the companion's own log line
 *   CLI    `morning connect --api <linked plane>` is refused with "is not a
 *          SessionTwin plane this worker will pair with" before the fix, and
 *          gets past that gate into the pairing attempt after it (since #32
 *          there is no terminal gate after it: a non-terminal run prints the
 *          code to redirected output instead of stopping)
 *
 * Temp HOME and MORNING_HOME, MORNING_CREDENTIAL_STORE=file, `fetch` stubbed
 * for the linked plane, `spawnFn` stubbed: no real plane, keychain or launchd.
 */
import assert from "node:assert/strict";
import { after, before, beforeEach, it } from "node:test";
import { describe } from "./loud-describe.js";
import net from "node:net";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const MORNING_BIN = join(HERE, "..", "bin", "morning.js");

const KEYS = ["HOME", "MORNING_HOME", "MORNING_API_BASE", "MORNING_SUPABASE_REF", "MORNING_CREDENTIAL_STORE", "SESSIONTWIN_API_BASE"];
const SAVED = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
const home = mkdtempSync(join(tmpdir(), "morning-linked-plane-"));
const morningDir = join(home, "morning-state");
const repo = join(home, "repo");
mkdirSync(repo);
process.env.HOME = home;
process.env.MORNING_HOME = morningDir;
process.env.MORNING_CREDENTIAL_STORE = "file";
delete process.env.MORNING_API_BASE;
delete process.env.MORNING_SUPABASE_REF;
delete process.env.SESSIONTWIN_API_BASE;

const LINKED = "https://linked-plane-ref.supabase.co/functions/v1";

const companion = await import("../lib/companion.js");
const plane = await import("../lib/plane.js");
const { saveCloudConfig, clearCloudConfig, cloudConfigPath, loadCloudConfig } = await import("../lib/cloud.js");

const realFetch = globalThis.fetch;
const redeems = [];

before(() => {
  globalThis.fetch = async (input, init) => {
    const url = String(input?.url || input);
    if (url.startsWith(LINKED)) {
      redeems.push({ url, body: JSON.parse(String(init?.body || "{}")) });
      return new Response(JSON.stringify({ ok: true, token: "stwin_RELINKED", workspace_id: "ws_linked" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return realFetch(input, init);
  };
});

after(() => {
  globalThis.fetch = realFetch;
  for (const k of KEYS) {
    if (SAVED[k] === undefined) delete process.env[k];
    else process.env[k] = SAVED[k];
  }
  rmSync(home, { recursive: true, force: true });
});

/** A Mac linked before 2026-10-24: a credential, cloud.json `api_base`, no office, no plane.json. */
function seedLegacyLink() {
  delete process.env.MORNING_SUPABASE_REF;
  delete process.env.MORNING_API_BASE;
  clearCloudConfig();
  saveCloudConfig({ token: "stwin_LINKED_BEFORE", workspace_id: "ws_linked", api_base: LINKED });
  assert.equal(loadCloudConfig()?.api_base, LINKED, "harness failure — the legacy link was not seeded");
  // The case is "nothing but the link names a plane". If a plane.json or a
  // setting named one, this file would be testing case B, not case A.
  assert.equal(plane.configuredApiBase(), "", "harness failure — a plane is configured, so this is not the linked-only case");
  assert.equal(companion.pinnedApiBase(""), LINKED, "harness failure — the companion does not pin the linked plane");
}

beforeEach(() => {
  redeems.length = 0;
});

describe("a Mac pairs with the plane it is linked to", () => {
  it("unit: the redeem allowlist admits the linked plane the companion pins to (case A)", () => {
    seedLegacyLink();
    assert.equal(companion.isAllowedRedeemBase(LINKED), true,
      "the companion pins the linked plane, and its own redeem allowlist refuses it");
    assert.equal(companion.isAllowedRedeemBase(`${LINKED}/`), true, "a trailing slash is the same plane");
    assert.equal(companion.isAllowedCallerRedeemBase(LINKED, companion.pinnedApiBase("")), true);
  });

  it("unit: the linked plane admits nothing else", () => {
    seedLegacyLink();
    assert.equal(companion.isAllowedRedeemBase("https://another-project.supabase.co/functions/v1"), false);
    assert.equal(companion.isAllowedRedeemBase("https://linked-plane-ref.supabase.co/rest/v1"), false, "another path on the linked host");
    assert.equal(companion.isAllowedRedeemBase("https://linked-plane-ref.supabase.co.evil.example/functions/v1"), false);
  });

  it("unit: with a plane configured, a different linked plane is not admitted (configuration wins, as in pinnedApiBase)", () => {
    seedLegacyLink();
    process.env.MORNING_SUPABASE_REF = "configured-plane-ref";
    try {
      assert.equal(companion.pinnedApiBase(""), "https://configured-plane-ref.supabase.co/functions/v1");
      assert.equal(companion.isAllowedRedeemBase("https://configured-plane-ref.supabase.co/functions/v1"), true);
      assert.equal(companion.isAllowedRedeemBase(LINKED), false,
        "the allowlist admitted a linked plane the companion does not pin");
    } finally {
      delete process.env.MORNING_SUPABASE_REF;
    }
  });

  it("unit: a malformed setting admits no linked plane (refused, never skipped — rule 11)", () => {
    seedLegacyLink();
    process.env.MORNING_SUPABASE_REF = "Not A Ref!";
    try {
      assert.equal(companion.pinnedApiBase(""), "", "harness failure — a malformed setting did not refuse");
      assert.equal(companion.isAllowedRedeemBase(LINKED), false,
        "a malformed setting fell through to the linked plane");
    } finally {
      delete process.env.MORNING_SUPABASE_REF;
    }
  });

  it("unit: an unreadable cloud.json admits no linked plane", () => {
    seedLegacyLink();
    writeFileSync(cloudConfigPath(), "{ not json");
    try {
      assert.equal(companion.pinnedApiBase(""), "", "harness failure — an unreadable link still pinned a plane");
      assert.equal(companion.isAllowedRedeemBase(LINKED), false);
    } finally {
      clearCloudConfig();
    }
  });

  /* SEC-05 (2026-11-13): this layer drove /pair, which was removed. The same
   * gate (`redeemBaseFor`) guards /connect, the route the page uses, so the
   * layer is now proven there: the caller's base equal to the linked plane is
   * the base the device-code pairing is pointed at, with no "ignoring" line. */
  it("/connect: the caller's base equal to the linked plane is honoured, not ignored, and the pairing is pointed there", async () => {
    seedLegacyLink();
    const s = net.createServer();
    await new Promise((r) => s.listen(0, "127.0.0.1", r));
    const { port } = s.address();
    await new Promise((r) => s.close(r));
    assert.notEqual(port, 19234);
    const logs = [];
    const pointedAt = [];
    const server = await companion.startCompanionServer({
      port,
      repo,
      onLog: (m) => logs.push(String(m)),
      spawnFn: () => ({ pid: 7373, unref() {} }),
      connectFn: async (opts) => {
        pointedAt.push(opts.apiBase);
        return { ok: false, reason: "stub" };
      },
    });
    let status;
    let body;
    try {
      const health = await (await realFetch(`http://127.0.0.1:${port}/health`)).json();
      assert.ok(health.companion_nonce, `harness failure — /health gave no nonce: ${JSON.stringify(health)}`);
      const res = await realFetch(`http://127.0.0.1:${port}/connect`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          companion_nonce: health.companion_nonce,
          api_base: LINKED,
          start_watch: false,
        }),
      });
      status = res.status;
      body = await res.json().catch(() => ({}));
      for (let i = 0; i < 50 && pointedAt.length === 0; i += 1) await new Promise((r) => setTimeout(r, 10));
    } finally {
      server.closeAllConnections?.();
      await new Promise((r) => server.close(r));
    }
    assert.equal(status, 202, `a pairing on their own plane was refused: ${status} ${JSON.stringify(body)}`);
    assert.deepEqual(pointedAt, [LINKED], "the pairing was not pointed at their linked plane");
    assert.deepEqual(logs.filter((l) => /ignoring caller api_base/.test(l)), [],
      `the companion called its own linked plane "not on redeem allowlist":\n${logs.join("\n")}`);
  });

  it("CLI: `morning connect --api <linked plane>` is not refused as a foreign plane", () => {
    const cliHome = mkdtempSync(join(tmpdir(), "morning-linked-plane-cli-"));
    try {
      mkdirSync(join(cliHome, ".morning"), { recursive: true });
      // The credential store refuses a .morning other accounts can write, and
      // a group-writable umask makes mkdir's default exactly that — the dir
      // gets the mode `morning` itself would have given it.
      chmodSync(join(cliHome, ".morning"), 0o700);
      writeFileSync(join(cliHome, ".morning", "cloud.json"), JSON.stringify({ workspace_id: "ws_linked", api_base: LINKED }));
      const r = spawnSync(process.execPath, [MORNING_BIN, "connect", "--api", LINKED, "--no-browser"], {
        cwd: cliHome,
        encoding: "utf8",
        timeout: 60_000,
        stdio: ["pipe", "pipe", "pipe"],
        env: {
          PATH: process.env.PATH,
          HOME: cliHome,
          TMPDIR: process.env.TMPDIR || tmpdir(),
          MORNING_CREDENTIAL_STORE: "file",
          NO_COLOR: "1",
          MORNING_CLOUD_TIMEOUT_MS: "1",
        },
      });
      const out = `${r.stdout || ""}${r.stderr || ""}`;
      // The process ran and said something (rule 5): a CLI that never started
      // is a harness failure, not a pass.
      assert.equal(r.error, undefined, `harness failure — morning did not start: ${r.error}`);
      assert.equal(typeof r.status, "number", `harness failure — morning did not exit normally (signal ${r.signal}):\n${out}`);
      assert.doesNotMatch(out, /is not a SessionTwin plane this worker will pair with/,
        `the CLI refused the plane this Mac is linked to:\n${out}`);
      // Past the plane gate there is no terminal gate any more (#32): the run
      // goes on to the pairing attempt itself, and its outcome — linked, or a
      // named failure to reach/answer at that plane — is what it reports.
      assert.match(out, /Linked|Not linked/, `harness failure — connect did not get past the plane gate into the pairing attempt:\n${out}`);
      assert.notEqual(r.status, 0);
    } finally {
      rmSync(cliHome, { recursive: true, force: true });
    }
  });
});
