/**
 * "KEEP THE COMPANY ONLINE" SAYS WHEN IT WAS NOT SET UP.
 *
 * The user ticks "Keep the company online after this Mac sleeps" on the connect
 * page; `/connect` carries `install_launchd: true`; after the user approves,
 * `goOnShift` calls `installLaunchdWatch`. When that install refused — a folder
 * that is not a git repository answers "refusing to put a worker on shift at
 * …" — the companion silently fell back to a detached watch that dies with the
 * Mac's sleep, logged nothing about it, kept only `launchd.ok` in memory, and
 * `/health` said neither. The page showed "linked" while the opt-in the user made
 * was never honoured.
 *
 * Now the outcome travels: `/health` `connect.launchd = { ok, detail }` (the
 * contract the connect page renders), and the log line names the refusal.
 *
 * Temp HOME and MORNING_HOME, MORNING_CREDENTIAL_STORE=file, a stub connectFn
 * and spawnFn, an injected launchd installer, and a repo that is not a git
 * repository — no plane, keychain or launchd is reached.
 */
import assert from "node:assert/strict";
import { after, it } from "node:test";
import { describe } from "./loud-describe.js";
import net from "node:net";
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const KEYS = ["HOME", "MORNING_HOME", "MORNING_API_BASE", "MORNING_CREDENTIAL_STORE",
  "STWIN_ALLOW_SAME_UID_PARTICIPANT", "STWIN_PARTICIPANT_SAME_UID"];
const SAVED = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
const home = mkdtempSync(join(tmpdir(), "morning-keep-online-home-"));
const repo = join(home, "not-a-repo");
mkdirSync(repo);
process.env.HOME = home;
process.env.MORNING_HOME = join(home, "morning-state");
process.env.MORNING_CREDENTIAL_STORE = "file";
process.env.MORNING_API_BASE = "http://127.0.0.1:9";
delete process.env.STWIN_ALLOW_SAME_UID_PARTICIPANT;
delete process.env.STWIN_PARTICIPANT_SAME_UID;

const { startCompanionServer } = await import("../lib/companion.js");

after(() => {
  for (const k of KEYS) {
    if (SAVED[k] === undefined) delete process.env[k];
    else process.env[k] = SAVED[k];
  }
  rmSync(home, { recursive: true, force: true });
});

async function freePort() {
  const s = net.createServer();
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const p = s.address().port;
  await new Promise((r) => s.close(r));
  assert.notEqual(p, 19234);
  return p;
}

const REFUSAL = `refusing to put a worker on shift at ${repo}`;

/**
 * A companion whose device-code loop and launchd install are stand-ins.
 *
 * `grant`: what the operator granted on THIS Mac when the user started it
 * (`morning companion --run-as-my-user --keep-online`). Since SEC-05
 * (2026-11-13) the page's ticks only count behind that grant, so the cases
 * about what happens to a tick run with both granted unless they say not.
 */
async function companion({ installResult, grant = { runAsMyUser: true, keepOnline: true } }) {
  const port = await freePort();
  const calls = [];
  const installs = [];
  const spawned = [];
  const logs = [];
  let settle;
  const connectFn = (opts) => {
    calls.push(opts);
    return new Promise((r) => { settle = r; });
  };
  const spawnFn = (_bin, args, opts) => {
    spawned.push({ args, env: opts.env });
    return { pid: 7171, unref() {} };
  };
  const launchdInstaller = (args) => {
    installs.push(args);
    return installResult;
  };
  const server = await startCompanionServer({
    port, repo, onLog: (m) => logs.push(m), spawnFn, connectFn, openBrowser: () => {}, launchdInstaller, grant,
  });
  const base = `http://127.0.0.1:${port}`;
  const health = async () => (await fetch(`${base}/health`)).json();
  /* The connect page: an allowed browser Origin. */
  const browserHealth = async () => (await fetch(`${base}/health`, { headers: { Origin: "http://localhost:5173" } })).json();
  const post = async (body) => {
    const res = await fetch(`${base}/connect`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  };
  const until = async (pred) => {
    for (let i = 0; i < 200; i += 1) {
      const h = await health();
      if (pred(h)) return h;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error("harness failure — /health never reached the expected state");
  };
  const close = async () => {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(() => r()));
  };
  return { calls, installs, spawned, logs, health, browserHealth, post, until, close, settle: (v) => settle(v) };
}

describe("keep-online: the page is told whether launchd was installed", () => {
  it("a refused install is on /health as connect.launchd {ok:false, detail}, and in the log", async () => {
    const c = await companion({ installResult: { ok: false, action: "refused", error: REFUSAL } });
    try {
      const h = await c.health();
      const r = await c.post({ companion_nonce: h.companion_nonce, start_watch: true, install_launchd: true });
      assert.equal(r.status, 202, JSON.stringify(r.body));
      c.settle({ ok: true, workspace_id: "ws-theirs", token_prefix: "stwin_abcdef…" });
      const body = await c.until((b) => b.connect?.state === "linked");
      assert.ok(body.connect.launchd, `/health says linked and nothing about launchd: ${JSON.stringify(body.connect)}`);
      assert.equal(body.connect.launchd.ok, false);
      assert.equal(body.connect.launchd.detail, REFUSAL);
      assert.ok(
        c.logs.some((l) => l.includes(`· launchd NOT installed: ${REFUSAL}`)),
        `the log says nothing about the refused install: ${JSON.stringify(c.logs)}`,
      );
      assert.equal(c.installs.length, 1, "harness failure — the injected installer was not the one called");
    } finally {
      await c.close();
    }
  });

  it("CONTROL — an install that succeeded says so, with its detail", async () => {
    const c = await companion({ installResult: { ok: true, action: "installed", plist: "/nowhere/x.plist" } });
    try {
      const h = await c.health();
      await c.post({ companion_nonce: h.companion_nonce, start_watch: true, install_launchd: true });
      c.settle({ ok: true, workspace_id: "ws-theirs", token_prefix: "stwin_abcdef…" });
      const body = await c.until((b) => b.connect?.state === "linked");
      assert.deepEqual(body.connect.launchd, { ok: true, detail: "installed · /nowhere/x.plist" });
      assert.equal(c.installs.length, 1);
      assert.equal(c.spawned.length, 0, "a detached watch was started beside a launchd worker");
    } finally {
      await c.close();
    }
  });

  it("SEC-05 — ticked on the page but NOT granted on this Mac: no install, connect.launchd null, and the page is told why", async () => {
    const c = await companion({ installResult: { ok: true, action: "installed" }, grant: null });
    try {
      const h = await c.health();
      const r = await c.post({ companion_nonce: h.companion_nonce, start_watch: true, install_launchd: true });
      assert.equal(r.status, 202, JSON.stringify(r.body));
      assert.equal(r.body.install_launchd, false, "the page was told launchd will be installed");
      assert.match(String(r.body.not_granted || ""), /did not grant install_launchd/);
      c.settle({ ok: true, workspace_id: "ws-theirs", token_prefix: "stwin_abcdef…" });
      const body = await c.until((b) => b.connect?.state === "linked");
      assert.equal(c.installs.length, 0, "a caller's tick installed a launchd agent this Mac never granted");
      assert.equal(body.connect.launchd, null);
      assert.equal(body.connect.install_launchd, false);
      assert.match(String(body.connect.not_granted || ""), /did not grant install_launchd/);
      assert.equal(c.spawned.length, 1, "harness failure — the watch was not started");
    } finally {
      await c.close();
    }
  });

  it("CONTROL — not ticked: no install was attempted, and connect.launchd is null", async () => {
    const c = await companion({ installResult: { ok: true, action: "installed" } });
    try {
      const h = await c.health();
      await c.post({ companion_nonce: h.companion_nonce, start_watch: true });
      c.settle({ ok: true, workspace_id: "ws-theirs", token_prefix: "stwin_abcdef…" });
      const body = await c.until((b) => b.connect?.state === "linked");
      assert.equal(body.connect.launchd, null);
      assert.equal(c.installs.length, 0);
    } finally {
      await c.close();
    }
  });
});

/* /connect takes run_as_my_user and install_launchd from whichever local
 * caller posts first (behind this Mac's own grant since SEC-05); a second
 * caller got 409 without being told what the pending pairing will do. The
 * page must be able to show it. */
describe("the pending pairing's posture is visible", () => {
  it("/health connect carries the first caller's run_as_my_user and install_launchd", async () => {
    const c = await companion({ installResult: { ok: true, action: "installed" } });
    try {
      const h = await c.health();
      const first = await c.post({ companion_nonce: h.companion_nonce, run_as_my_user: true, install_launchd: true });
      assert.equal(first.status, 202, JSON.stringify(first.body));
      const body = await c.health();
      assert.equal(body.connect?.state, "waiting");
      assert.equal(body.connect.run_as_my_user, true, `/health hides what the pending pairing will grant: ${JSON.stringify(body.connect)}`);
      assert.equal(body.connect.install_launchd, true);
      c.settle({ ok: false, reason: "expired", error: "expired" });
      await c.until((b) => b.connect?.state !== "waiting");
    } finally {
      await c.close();
    }
  });

  it("a second caller's 409 says what the first one chose, and changes nothing", async () => {
    const c = await companion({ installResult: { ok: true, action: "installed" } });
    try {
      const h = await c.health();
      assert.equal((await c.post({ companion_nonce: h.companion_nonce, run_as_my_user: true, install_launchd: true })).status, 202);
      const again = await c.post({ companion_nonce: h.companion_nonce, run_as_my_user: false, install_launchd: false });
      assert.equal(again.status, 409, JSON.stringify(again.body));
      assert.equal(again.body.state, "waiting");
      assert.equal(again.body.run_as_my_user, true, `the 409 does not say the pending pairing runs as their user: ${JSON.stringify(again.body)}`);
      assert.equal(again.body.install_launchd, true);
      assert.equal(c.calls.length, 1, "a second pairing was started");
      const body = await c.health();
      assert.equal(body.connect.run_as_my_user, true, "the second caller changed the pending posture");
      c.settle({ ok: false, reason: "expired", error: "expired" });
      await c.until((b) => b.connect?.state !== "waiting");
    } finally {
      await c.close();
    }
  });

  it("CONTROL — not ticked reads false, never absent", async () => {
    const c = await companion({ installResult: { ok: true, action: "installed" } });
    try {
      const h = await c.health();
      await c.post({ companion_nonce: h.companion_nonce, run_as_my_user: "yes" });
      const body = await c.health();
      assert.equal(body.connect.run_as_my_user, false);
      assert.equal(body.connect.install_launchd, false);
      c.settle({ ok: false, reason: "expired", error: "expired" });
      await c.until((b) => b.connect?.state !== "waiting");
    } finally {
      await c.close();
    }
  });
});

/* The verifier's refutation of the first fix (2026-10-08): connect.launchd's
 * detail carried the Mac's absolute paths (/Users/<account>/…, the repo's
 * absolute path, the plist under ~/Library) to a browser origin. /health
 * already withholds the repo path from a browser and tildes the watch paths;
 * the launchd outcome follows the same rule. A curl (no Origin) still reads
 * the absolute path, as it does for every other field. */
describe("keep-online: a browser is told the outcome, not their account name", () => {
  const realHome = realpathSync(home);
  const realRepo = realpathSync(repo);

  function assertNoAbsolutePath(body, label) {
    const text = JSON.stringify(body);
    for (const p of new Set([home, realHome, repo, realRepo])) {
      assert.ok(!text.includes(p), `${label}: /health handed a browser the absolute path ${p}: ${JSON.stringify(body.connect)}`);
    }
  }

  it("a refused install's detail names ~/…, never the absolute repo path", async () => {
    // watch.js names the repo as the target resolved it; on macOS that can be
    // the /private realpath of a path under their home.
    const refusal = `refusing to put a worker on shift at ${realRepo}`;
    const c = await companion({ installResult: { ok: false, action: "refused", error: refusal } });
    try {
      const h = await c.browserHealth();
      assert.equal((await c.post({ companion_nonce: h.companion_nonce, start_watch: true, install_launchd: true })).status, 202);
      c.settle({ ok: true, workspace_id: "ws-theirs", token_prefix: "stwin_abcdef…" });
      await c.until((b) => b.connect?.state === "linked");
      const body = await c.browserHealth();
      assert.equal(body.connect?.launchd?.ok, false, `harness failure — ${JSON.stringify(body.connect)}`);
      assertNoAbsolutePath(body, "refused install");
      assert.equal(body.connect.launchd.detail, "refusing to put a worker on shift at ~/not-a-repo");
      // CONTROL — the same companion, asked by a curl, keeps the absolute path.
      assert.equal((await c.health()).connect.launchd.detail, refusal);
    } finally {
      await c.close();
    }
  });

  it("an installed plist under their home is named ~/Library/…", async () => {
    const plist = join(home, "Library", "LaunchAgents", "ai.sessiontwin.morning.watch.x.plist");
    const c = await companion({ installResult: { ok: true, action: "installed", plist } });
    try {
      const h = await c.browserHealth();
      await c.post({ companion_nonce: h.companion_nonce, start_watch: true, install_launchd: true });
      c.settle({ ok: true, workspace_id: "ws-theirs", token_prefix: "stwin_abcdef…" });
      await c.until((b) => b.connect?.state === "linked");
      const body = await c.browserHealth();
      assertNoAbsolutePath(body, "installed");
      assert.deepEqual(body.connect.launchd, {
        ok: true,
        detail: "installed · ~/Library/LaunchAgents/ai.sessiontwin.morning.watch.x.plist",
      });
      assert.equal((await c.health()).connect.launchd.detail, `installed · ${plist}`);
    } finally {
      await c.close();
    }
  });
});
