/**
 * THE HELPER CONNECTS THIS MAC BY A CODE THE USER APPROVES — NO SECRET FROM THE PAGE (F254).
 *
 * The connect page used to mint a device pair and POST its `exchange_token` to
 * whatever answered on 127.0.0.1:19234. A process squatting that port (another
 * macOS user, the isolated participant) received a capability that mints them
 * company's CLI token, and no value the page reads over loopback can tell the
 * real helper from a squatter.
 *
 * So the page hands nothing over. It asks the helper to START the device-code
 * pairing the plane already serves (`device_code_start` / `device_code_poll`,
 * `lib/device-connect.js`, the same loop as `morning connect`): the helper
 * opens the approval page with its code on this Mac, the user approves it signed in
 * as the owner, and the credential arrives at the helper from the plane. The
 * page's request carries their consent ticks and the helper's nonce — and the
 * helper's answer carries no code, so a page (or a process) that asked cannot
 * approve the pairing for a company of its own choosing.
 *
 * This drives the real `/connect` handler with `connectFn` and `spawnFn`
 * injected, so no plane is called and no worker is left running.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { startCompanionServer } from "../lib/companion.js";
import { connectWithDeviceCode } from "../lib/device-connect.js";
import { freePort } from "./helpers/free-port.mjs";

const SAVED = {};
const KEYS = ["HOME", "MORNING_API_BASE", "MORNING_CREDENTIAL_STORE",
  "STWIN_ALLOW_SAME_UID_PARTICIPANT", "STWIN_PARTICIPANT_SAME_UID"];
let home;
let repo;
const PLANE = "http://127.0.0.1:9";
const USER_CODE = "BCDF-GHJK";

before(() => {
  for (const k of KEYS) SAVED[k] = process.env[k];
  home = mkdtempSync(join(tmpdir(), "morning-connect-home-"));
  repo = join(home, "repo");
  mkdirSync(repo);
  execFileSync("git", ["init", "-q"], { cwd: repo });
  process.env.HOME = home;
  process.env.MORNING_API_BASE = PLANE;
  process.env.MORNING_CREDENTIAL_STORE = "file";
  delete process.env.STWIN_ALLOW_SAME_UID_PARTICIPANT;
  delete process.env.STWIN_PARTICIPANT_SAME_UID;
});

after(() => {
  for (const k of KEYS) {
    if (SAVED[k] === undefined) delete process.env[k];
    else process.env[k] = SAVED[k];
  }
  rmSync(home, { recursive: true, force: true });
});


/**
 * A companion whose device-code loop is a stand-in: it records how it was
 * called, "prints" a code the way the real loop does, and resolves when the
 * test says so.
 */
async function companion({ grant = { runAsMyUser: true } } = {}) {
  const port = await freePort();
  const calls = [];
  const spawned = [];
  const logs = [];
  let settle;
  const connectFn = (opts) => {
    calls.push(opts);
    opts.log?.(`  2. Check the code shows  ${USER_CODE}`);
    return new Promise((r) => { settle = r; });
  };
  const spawnFn = (_bin, args, opts) => {
    spawned.push({ args, env: opts.env });
    return { pid: 5151, unref() {} };
  };
  const server = await startCompanionServer({
    port, repo, onLog: (m) => logs.push(m), spawnFn, connectFn, grant,
  });
  const base = `http://127.0.0.1:${port}`;
  const health = async () => {
    const res = await fetch(`${base}/health`);
    return { raw: await res.clone().text(), body: await res.json() };
  };
  const post = async (body) => {
    const res = await fetch(`${base}/connect`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: res.status, raw: await res.clone().text(), body: await res.json().catch(() => ({})) };
  };
  const until = async (pred) => {
    for (let i = 0; i < 100; i += 1) {
      const h = await health();
      if (pred(h.body)) return h;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error("harness failure — /health never reached the expected state");
  };
  const close = async () => {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(() => r()));
  };
  return { calls, spawned, logs, health, post, until, close, settle: (v) => settle(v) };
}

describe("POST /connect — the page asks, the plane hands over", () => {
  it("refuses a caller without this helper's nonce, and starts nothing", async () => {
    const c = await companion();
    try {
      const r = await c.post({ run_as_my_user: true });
      assert.equal(r.status, 403);
      assert.equal(c.calls.length, 0, "a pairing was started for a caller without the nonce");
    } finally {
      await c.close();
    }
  });

  it("starts the device-code loop against the pinned plane and answers with no code", async () => {
    const c = await companion();
    try {
      const { body: h } = await c.health();
      const r = await c.post({ companion_nonce: h.companion_nonce, start_watch: true, run_as_my_user: true });
      assert.equal(r.status, 202, r.raw);
      assert.equal(r.body.state, "waiting");
      assert.equal(c.calls.length, 1);
      assert.equal(c.calls[0].apiBase, PLANE);
      assert.equal(typeof c.calls[0].openBrowser, "function", "the helper does not open the approval page on this Mac");
      for (const raw of [r.raw, (await c.health()).raw]) {
        assert.ok(!raw.includes(USER_CODE), `the code left the helper over loopback: ${raw}`);
        assert.doesNotMatch(raw, /user_code|device_code|verification_uri|"token"/);
      }
      assert.ok(c.logs.some((l) => l.includes(USER_CODE)), "the code is not shown on the Mac");
      c.settle({ ok: false, reason: "denied", error: "denied" });
      await c.until((b) => b.connect?.state !== "waiting");
    } finally {
      await c.close();
    }
  });

  it("a caller-supplied loopback plane is refused, as on /pair (F78)", async () => {
    process.env.MORNING_API_BASE = "https://test-plane-ref.supabase.co/functions/v1";
    const c = await companion();
    try {
      const { body: h } = await c.health();
      const r = await c.post({ companion_nonce: h.companion_nonce, api_base: "http://127.0.0.1:4000" });
      assert.equal(r.status, 403, r.raw);
      assert.equal(c.calls.length, 0);
    } finally {
      process.env.MORNING_API_BASE = PLANE;
      await c.close();
    }
  });

  it("one pairing at a time: a second ask while one waits starts nothing", async () => {
    const c = await companion();
    try {
      const { body: h } = await c.health();
      assert.equal((await c.post({ companion_nonce: h.companion_nonce })).status, 202);
      const again = await c.post({ companion_nonce: h.companion_nonce });
      assert.equal(again.status, 409, again.raw);
      assert.equal(c.calls.length, 1);
      c.settle({ ok: false, reason: "expired", error: "expired" });
      await c.until((b) => b.connect?.state !== "waiting");
    } finally {
      await c.close();
    }
  });
});

describe("after the user approves — the watch follows their tick (behind this Mac's grant), and nothing else", () => {
  it("approved, ticked: linked, and the watch runs as their user", async () => {
    const c = await companion();
    try {
      const { body: h } = await c.health();
      await c.post({ companion_nonce: h.companion_nonce, start_watch: true, run_as_my_user: true });
      assert.equal(c.spawned.length, 0, "a watch started before the user approved anything");
      c.settle({ ok: true, workspace_id: "ws-theirs", token_prefix: "stwin_abcdef…" });
      const { body } = await c.until((b) => b.connect?.state !== "waiting");
      assert.equal(body.connect.state, "linked");
      assert.equal(body.last_pair?.workspace_id, "ws-theirs");
      assert.equal(c.spawned.length, 1);
      assert.equal(c.spawned[0].env.STWIN_ALLOW_SAME_UID_PARTICIPANT, "1");
      assert.equal(c.spawned[0].env.STWIN_PARTICIPANT_SAME_UID, "1");
    } finally {
      await c.close();
    }
  });

  it("SEC-05 — approved, ticked on the page, NOT granted on this Mac: linked, and nothing is granted", async () => {
    const c = await companion({ grant: null });
    try {
      const { body: h } = await c.health();
      const r = await c.post({ companion_nonce: h.companion_nonce, start_watch: true, run_as_my_user: true });
      assert.equal(r.body.run_as_my_user, false, "the page was told it got a grant this Mac never made");
      c.settle({ ok: true, workspace_id: "ws-theirs", token_prefix: "stwin_abcdef…" });
      await c.until((b) => b.connect?.state === "linked");
      assert.equal(c.spawned.length, 1);
      assert.equal(c.spawned[0].env.STWIN_ALLOW_SAME_UID_PARTICIPANT, undefined, "the wire granted same-uid");
      assert.equal(c.spawned[0].env.STWIN_PARTICIPANT_SAME_UID, undefined, "the wire granted same-uid");
    } finally {
      await c.close();
    }
  });

  it("approved, not ticked: linked, and nothing is granted", async () => {
    const c = await companion();
    try {
      const { body: h } = await c.health();
      await c.post({ companion_nonce: h.companion_nonce, start_watch: true });
      c.settle({ ok: true, workspace_id: "ws-theirs", token_prefix: "stwin_abcdef…" });
      await c.until((b) => b.connect?.state === "linked");
      assert.equal(c.spawned.length, 1);
      assert.equal(c.spawned[0].env.STWIN_ALLOW_SAME_UID_PARTICIPANT, undefined);
      assert.equal(c.spawned[0].env.STWIN_PARTICIPANT_SAME_UID, undefined);
    } finally {
      await c.close();
    }
  });

  it("denied: nothing is started, and /health names the reason", async () => {
    const c = await companion();
    try {
      const { body: h } = await c.health();
      await c.post({ companion_nonce: h.companion_nonce, start_watch: true, run_as_my_user: true });
      c.settle({ ok: false, reason: "denied", error: "the owner denied this Mac — nothing was stored" });
      const { body } = await c.until((b) => b.connect?.state !== "waiting");
      assert.equal(body.connect.state, "failed");
      assert.equal(body.connect.reason, "denied");
      assert.equal(c.spawned.length, 0);
      assert.equal(body.last_pair, null);
    } finally {
      await c.close();
    }
  });
});

describe("the loop the helper runs is the real one", () => {
  it("the default connectFn is connectWithDeviceCode", async () => {
    const src = (await import("node:fs")).readFileSync(new URL("../lib/companion.js", import.meta.url), "utf8");
    assert.match(src, /const connectFn = opts\.connectFn \|\| connectWithDeviceCode;/);
    assert.equal(typeof connectWithDeviceCode, "function");
  });
});
