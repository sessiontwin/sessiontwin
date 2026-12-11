/**
 * THE COMPANION CLI GRANTS ONLY WHAT ITS FLAGS SAY, AND GOES AWAY WHEN IDLE
 * (SEC-05, verifier round 2, 2026-11-13).
 *
 * The other SEC-05 tests inject `grant` into startCompanionServer, so they
 * cannot see bin/morning.js. The verifier hard-wired `runAsMyUser: true` there
 * and switched the idle timeout off, and the suite stayed green. This file
 * drives the real `morning companion` process.
 *
 * THE OBSERVABLES:
 *   grant   POST /connect with the page's tick → the 202's `run_as_my_user`
 *           (true only with --run-as-my-user) and `not_granted`. An exported
 *           STWIN_ALLOW_SAME_UID_PARTICIPANT is not a flag and grants nothing.
 *   idle    the process exits 0 by itself, having logged that it closed idle;
 *           with --idle-minutes 0 it is still listening after the same wait.
 *
 * The plane is http://127.0.0.1:9 (nothing listens): the device-code loop the
 * 202 starts fails at once, opens no browser, and links nothing.
 */
import assert from "node:assert/strict";
import { after, it } from "node:test";
import { describe } from "./loud-describe.js";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { freePort } from "./helpers/free-port.mjs";

const BIN = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "morning.js");
const scratch = mkdtempSync(join(tmpdir(), "morning-companion-cli-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

/** Start `morning companion` with `flags`; resolves once it listens. */
async function companion(flags, extraEnv = {}) {
  const home = mkdtempSync(join(scratch, "home-"));
  const repo = join(home, "repo");
  mkdirSync(repo);
  const port = await freePort();
  const env = { ...process.env, HOME: home, MORNING_HOME: join(home, ".morning"), MORNING_CREDENTIAL_STORE: "file",
    MORNING_API_BASE: "http://127.0.0.1:9", NO_COLOR: "1", ...extraEnv };
  delete env.STWIN_ALLOW_SAME_UID_PARTICIPANT;
  delete env.STWIN_PARTICIPANT_SAME_UID;
  Object.assign(env, extraEnv);
  const child = spawn(process.execPath, [BIN, "companion", "--repo", repo, "--port", String(port), ...flags], { env });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { out += d; });
  const exited = new Promise((r) => child.on("exit", (code, signal) => r({ code, signal })));
  const deadline = Date.now() + 20_000;
  while (!/listening on http:\/\/127\.0\.0\.1/.test(out)) {
    if (Date.now() > deadline || child.exitCode !== null) {
      child.kill("SIGKILL");
      throw new Error(`harness failure — morning companion never listened:\n${out}`);
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  const base = `http://127.0.0.1:${port}`;
  return {
    base, child, exited, out: () => out,
    async connect(body) {
      const h = await (await fetch(`${base}/health`)).json();
      const res = await fetch(`${base}/connect`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ companion_nonce: h.companion_nonce, start_watch: false, ...body }),
      });
      return { status: res.status, body: await res.json() };
    },
    stop() { if (child.exitCode === null) child.kill("SIGKILL"); return exited; },
  };
}

describe("morning companion: the grant is the operator's flag", () => {
  it("no flag: the page's tick is not granted, and the page is told so", async () => {
    const c = await companion([]);
    try {
      const r = await c.connect({ run_as_my_user: true, install_launchd: true });
      assert.equal(r.status, 202, `harness failure — /connect answered ${r.status}: ${JSON.stringify(r.body)}`);
      assert.equal(r.body.run_as_my_user, false, "the CLI granted run-as-my-user with no flag");
      assert.equal(r.body.install_launchd, false, "the CLI granted keep-online with no flag");
      assert.match(String(r.body.not_granted), /run_as_my_user and install_launchd/);
    } finally {
      await c.stop();
    }
  });

  it("an exported same-uid variable is not a flag, and grants nothing", async () => {
    const c = await companion([], { STWIN_ALLOW_SAME_UID_PARTICIPANT: "1", STWIN_PARTICIPANT_SAME_UID: "1" });
    try {
      const r = await c.connect({ run_as_my_user: true });
      assert.equal(r.status, 202, JSON.stringify(r.body));
      assert.equal(r.body.run_as_my_user, false, "an exported variable granted run-as-my-user");
    } finally {
      await c.stop();
    }
  });

  it("CONTROL — --run-as-my-user --keep-online: the tick is granted", async () => {
    const c = await companion(["--run-as-my-user", "--keep-online"]);
    try {
      const r = await c.connect({ run_as_my_user: true, install_launchd: true });
      assert.equal(r.status, 202, JSON.stringify(r.body));
      assert.equal(r.body.run_as_my_user, true, `the flag did not grant: ${JSON.stringify(r.body)}`);
      assert.equal(r.body.install_launchd, true);
      assert.equal(r.body.not_granted, null);
    } finally {
      await c.stop();
    }
  });
});

describe("morning companion: an idle companion goes away by itself", () => {
  it("--idle-minutes 0.02 (~1.2s): it logs that it closed and exits 0", async () => {
    const c = await companion(["--idle-minutes", "0.02"]);
    const timeout = new Promise((r) => setTimeout(() => r("still running"), 15_000));
    const outcome = await Promise.race([c.exited, timeout]);
    await c.stop();
    assert.notEqual(outcome, "still running", `an idle companion kept listening:\n${c.out()}`);
    assert.deepEqual(outcome, { code: 0, signal: null }, `it did not exit by itself:\n${c.out()}`);
    assert.match(c.out(), /companion idle for \d+s — closing/);
  });

  it("CONTROL — --idle-minutes 0 never closes: still answering after the same wait", async () => {
    const c = await companion(["--idle-minutes", "0"]);
    try {
      await new Promise((r) => setTimeout(r, 2500));
      assert.equal(c.child.exitCode, null, `it exited:\n${c.out()}`);
      const h = await (await fetch(`${c.base}/health`)).json();
      assert.equal(h.service, "morning-companion");
    } finally {
      await c.stop();
    }
  });
});
