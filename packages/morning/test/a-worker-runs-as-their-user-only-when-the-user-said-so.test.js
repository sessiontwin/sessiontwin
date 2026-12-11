/**
 * A WORKER RUNS AS THEIR OWN MACOS USER ONLY WHEN THE USER SAID SO, ON THE PAGE.
 *
 * Measured 2026-09-23: on a stranger's Mac `morning watch` stops at the
 * isolation check and never comes online. stwin requires participant isolation
 * by default, an isolated OS user cannot do governed work yet (it cannot reach
 * the ledger key — stwin/src/participant-isolate.js), and the only working
 * posture, same-uid, is refused unless it is asked for by name. The companion
 * started the watch with its own environment, which never asks, so the connect
 * flow could not produce a worker that runs.
 *
 * The founder's ruling (2026-09-23): explicit consent at connect. The page
 * shows a box saying the agent runs as their user and can read any file the user can;
 * the request carries `run_as_my_user: true` only when it is ticked, and only then
 * does the companion start the watch with STWIN_ALLOW_SAME_UID_PARTICIPANT=1
 * and STWIN_PARTICIPANT_SAME_UID=1.
 *
 * SEC-05 (2026-11-13): the tick travels over loopback, and any local process
 * can send it with the nonce /health hands out. So the tick is now necessary
 * but not sufficient: the operator who started the companion on this Mac must
 * also have granted it (`morning companion --run-as-my-user`, the `grant`
 * option). /pair, which this file used to drive, was removed; it drives the
 * real `/connect` handler with the device-code loop stood in, with `spawnFn`
 * injected so no worker is left running, and reads the environment the watch
 * would have been given.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { startCompanionServer, sameUidEnv, withoutSameUid, installLaunchdWatch } from "../lib/companion.js";
import { freePort } from "./helpers/free-port.mjs";

const SAVED = {};
const KEYS = ["HOME", "MORNING_API_BASE", "MORNING_CREDENTIAL_STORE",
  "STWIN_ALLOW_SAME_UID_PARTICIPANT", "STWIN_PARTICIPANT_SAME_UID"];
let home;
let repo;
let plane;
let planePort;

before(async () => {
  for (const k of KEYS) SAVED[k] = process.env[k];
  home = mkdtempSync(join(tmpdir(), "morning-consent-home-"));
  repo = join(home, "repo");
  mkdirSync(repo);
  execFileSync("git", ["init", "-q"], { cwd: repo });
  plane = createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => { raw += d; });
    req.on("end", () => {
      const body = JSON.parse(raw || "{}");
      res.setHeader("content-type", "application/json");
      if (body.action !== "complete_device_pair") {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: "unexpected action" }));
        return;
      }
      res.end(JSON.stringify({ token: "stwin_consenttest", workspace_id: body.workspace_id }));
    });
  });
  await new Promise((r) => plane.listen(0, "127.0.0.1", r));
  planePort = plane.address().port;
  process.env.HOME = home;
  process.env.MORNING_API_BASE = `http://127.0.0.1:${planePort}`;
  process.env.MORNING_CREDENTIAL_STORE = "file";
  // The suite's own script sets this; the parent environment must not be the
  // thing that grants consent, or every case below would pass for that reason.
  delete process.env.STWIN_ALLOW_SAME_UID_PARTICIPANT;
  delete process.env.STWIN_PARTICIPANT_SAME_UID;
});

after(async () => {
  for (const k of KEYS) {
    if (SAVED[k] === undefined) delete process.env[k];
    else process.env[k] = SAVED[k];
  }
  await new Promise((r) => plane.close(() => r()));
  rmSync(home, { recursive: true, force: true });
});

/**
 * Connect through the real /connect handler (the one the page uses; /pair was
 * removed, SEC-05) with the device-code loop stood in by an approval of
 * ws-consent; return the env the watch was spawned with.
 *
 * `grant` is what the operator granted on THIS Mac when the user started the
 * companion (`morning companion --run-as-my-user`). SEC-05: until 2026-11-13
 * the page's tick alone was the grant, and any local caller could send it.
 */
async function pairWith(extra, grant = { runAsMyUser: true }) {
  const port = await freePort();
  let spawnedEnv = null;
  const spawnFn = (_bin, _args, opts) => {
    spawnedEnv = opts.env;
    return { pid: 4242, unref() {} };
  };
  const connectFn = async () => ({ ok: true, workspace_id: "ws-consent" });
  const server = await startCompanionServer({ port, repo, onLog: () => {}, spawnFn, connectFn, grant });
  try {
    const health = await (await fetch(`http://127.0.0.1:${port}/health`)).json();
    const res = await fetch(`http://127.0.0.1:${port}/connect`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        companion_nonce: health.companion_nonce,
        start_watch: true,
        ...extra,
      }),
    });
    const body = await res.json();
    assert.equal(res.status, 202, `harness failure — /connect answered ${res.status}: ${JSON.stringify(body)}`);
    let state = null;
    for (let i = 0; i < 200 && state !== "linked"; i += 1) {
      const h = await (await fetch(`http://127.0.0.1:${port}/health`)).json();
      state = h.connect?.state;
      if (state === "failed") break;
      if (state !== "linked") await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(state, "linked", "harness failure — the stand-in approval never linked");
    assert.ok(spawnedEnv, "harness failure — /connect did not start a watch");
    return { env: spawnedEnv, body };
  } finally {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(() => r()));
  }
}

describe("the watch's environment follows their tick, and nothing else", () => {
  it("ticked: the watch is told, by name, to run as their user", async () => {
    const { env, body } = await pairWith({ run_as_my_user: true });
    assert.equal(env.STWIN_ALLOW_SAME_UID_PARTICIPANT, "1");
    assert.equal(env.STWIN_PARTICIPANT_SAME_UID, "1");
    assert.equal(body.run_as_my_user, true, "the page is not told what was granted");
  });

  it("not ticked: nothing is granted, so the watch stops at isolation and says why", async () => {
    const { env, body } = await pairWith({});
    assert.equal(env.STWIN_ALLOW_SAME_UID_PARTICIPANT, undefined);
    assert.equal(env.STWIN_PARTICIPANT_SAME_UID, undefined);
    assert.equal(body.run_as_my_user, false);
  });

  it("not ticked, from a shell that exports the names: still nothing is granted", async () => {
    process.env.STWIN_ALLOW_SAME_UID_PARTICIPANT = "1";
    process.env.STWIN_PARTICIPANT_SAME_UID = "1";
    try {
      const { env, body } = await pairWith({});
      assert.equal(env.STWIN_ALLOW_SAME_UID_PARTICIPANT, undefined, "the companion's own shell granted same-uid");
      assert.equal(env.STWIN_PARTICIPANT_SAME_UID, undefined);
      assert.equal(body.run_as_my_user, false);
    } finally {
      delete process.env.STWIN_ALLOW_SAME_UID_PARTICIPANT;
      delete process.env.STWIN_PARTICIPANT_SAME_UID;
    }
  });

  it("SEC-05 — ticked on the page but NOT granted on this Mac: nothing is granted, and the page is told why", async () => {
    // A local caller can send `run_as_my_user: true` with the nonce it read
    // from /health. Before 2026-11-13 that alone put the worker on shift as them
    // uid. Now only the operator who started this companion can grant it.
    const { env, body } = await pairWith({ run_as_my_user: true, install_launchd: true }, null);
    assert.equal(env.STWIN_ALLOW_SAME_UID_PARTICIPANT, undefined, "the wire granted same-uid");
    assert.equal(env.STWIN_PARTICIPANT_SAME_UID, undefined, "the wire granted same-uid");
    assert.equal(body.run_as_my_user, false, "the page was told it got what this Mac did not grant");
    assert.equal(body.install_launchd, false, "the page was told it got launchd this Mac did not grant");
    assert.match(String(body.not_granted || ""), /did not grant run_as_my_user and install_launchd/);
  });

  it("SEC-05 — a grant on this Mac that is not strictly `true` is no grant", async () => {
    for (const g of [{ runAsMyUser: "true" }, { runAsMyUser: 1 }, {}, null]) {
      const { env } = await pairWith({ run_as_my_user: true }, g);
      assert.equal(env.STWIN_ALLOW_SAME_UID_PARTICIPANT, undefined, `grant ${JSON.stringify(g)} granted same-uid`);
    }
  });

  it("withoutSameUid drops exactly the two names", () => {
    assert.deepEqual(withoutSameUid({ PATH: "/x", STWIN_ALLOW_SAME_UID_PARTICIPANT: "1", STWIN_PARTICIPANT_SAME_UID: "1" }), { PATH: "/x" });
  });

  it("a truthy value that is not `true` is not a consent", async () => {
    for (const v of ["true", 1, "yes"]) {
      const { env } = await pairWith({ run_as_my_user: v });
      assert.equal(env.STWIN_ALLOW_SAME_UID_PARTICIPANT, undefined, `run_as_my_user: ${JSON.stringify(v)} granted same-uid`);
    }
  });

  it("sameUidEnv adds the two names and keeps the rest", () => {
    const env = sameUidEnv({ PATH: "/x", HOME: "/h" });
    assert.deepEqual(env, {
      PATH: "/x", HOME: "/h", STWIN_ALLOW_SAME_UID_PARTICIPANT: "1", STWIN_PARTICIPANT_SAME_UID: "1",
    });
  });
});

/* 2026-09-24 · "Keep the company online after this Mac sleeps" goes through
 * launchd, not a detached watch. Until today that path shelled to a script in
 * the founder's workspace, missing on every downloaded install, and ran with
 * the companion's own environment — so the tick never reached the plist. */
describe("the launchd worker carries the same grant, and only that grant", () => {
  function capture() {
    const calls = [];
    return { calls, installer: (args) => { calls.push(args); return { ok: true, action: "installed", plist: "/tmp/x.plist" }; } };
  }

  it("ticked: the plist env carries both names", () => {
    const c = capture();
    const r = installLaunchdWatch("/repo", { env: sameUidEnv({ PATH: "/x", SECRET: "s" }), installer: c.installer });
    assert.equal(r.ok, true);
    assert.deepEqual(c.calls[0].env, { STWIN_ALLOW_SAME_UID_PARTICIPANT: "1", STWIN_PARTICIPANT_SAME_UID: "1" });
    assert.equal(c.calls[0].repo, "/repo");
  });

  it("not ticked: nothing is minted into the plist", () => {
    const c = capture();
    installLaunchdWatch("/repo", { env: { PATH: "/x" }, installer: c.installer });
    assert.deepEqual(c.calls[0].env, {});
  });

  it("forwards, never copies the whole environment", () => {
    const c = capture();
    installLaunchdWatch("/repo", { env: { MORNING_CREDENTIAL_STORE: "file", AWS_SECRET: "no" }, installer: c.installer });
    assert.deepEqual(c.calls[0].env, { MORNING_CREDENTIAL_STORE: "file" });
  });

  it("/connect hands launchd the env its tick and this Mac's grant built", async () => {
    const src = readFileSync(new URL("../lib/companion.js", import.meta.url), "utf8")
      .split("\n").filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join("\n");
    assert.match(src, /launchd = installLaunchdWatch\(repo, \{ env: watchEnv \}\);/);
    assert.match(src, /const watchEnv = runAsMe \? sameUidEnv\(process\.env\) : withoutSameUid\(process\.env\);/);
    assert.doesNotMatch(src, /install-morning-watch-launchd\.sh/, "the out-of-package installer is back");
  });
});
