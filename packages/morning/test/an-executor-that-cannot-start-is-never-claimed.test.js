/**
 * AN EXECUTOR THAT CANNOT START IS NEVER CLAIMED.
 *
 * Measured on a maintainer's Mac: the real-repo worker completed 5 of 49 claims,
 * mostly because `claude` could not start — and every failure happened AFTER
 * `cloudClaim`, spending one of the mission's three lifetime claims on a
 * machine that never could have run it. The pre-claim gate was PATH presence
 * only (`executorOnPath`), so a `claude` that is installed but broken, or
 * installed with no credential, passed it.
 *
 * The observable here is the fake cloud's own request log, never morning's
 * self-report: a worker whose executor cannot start makes ZERO `claim` calls.
 * The control row (an executor that starts) proves the same harness does
 * claim, so a zero below means the gate, not a broken harness.
 *
 * Every `claude` here is a shell script in a scratch directory; the real one
 * is never run, and HOME is a scratch directory (no real ~/.morning is read).
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, chmodSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { startFakeCloud } from "./helpers/fake-cloud.mjs";

process.env.MORNING_CREDENTIAL_STORE = "file";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const made = [];
function tempDir(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  made.push(d);
  return d;
}

function seedRepo() {
  const repo = tempDir("morning-nostart-");
  const git = (...a) => execFileSync("git", a, { cwd: repo, stdio: "ignore" });
  git("init", "-q", ".");
  git("config", "user.email", "test@morning.dev");
  git("config", "user.name", "morning test");
  writeFileSync(join(repo, "f.txt"), "x\n");
  git("add", "-A");
  git("commit", "-qm", "seed");
  execFileSync(process.execPath, [join(ROOT, "node_modules", "stwin", "bin", "stwin.js"), "init", "--done-when", "false"], {
    cwd: repo, env: { ...process.env, STWIN_REPO: repo }, stdio: "ignore",
  });
  return repo;
}

/** Fake `claude` bodies. Each appends its argv to $FAKE_CLAUDE_LOG. */
const LOG_LINE = 'echo "$*" >> "$FAKE_CLAUDE_LOG"\n';
const CLAUDES = {
  works: `#!/bin/sh\n${LOG_LINE}`
    + 'if [ "$1" = "--version" ]; then echo "2.1.0 (Claude Code)"; exit 0; fi\n'
    + 'if [ "$1" = "auth" ]; then echo \'{"loggedIn": true, "authMethod": "claude.ai"}\'; exit 0; fi\n'
    + "exit 0\n",
  broken: `#!/bin/sh\n${LOG_LINE}`
    + 'echo "Error: Cannot find module \'/opt/claude/cli.js\'" >&2\nexit 1\n',
  signedOut: `#!/bin/sh\n${LOG_LINE}`
    + 'if [ "$1" = "--version" ]; then echo "2.1.0 (Claude Code)"; exit 0; fi\n'
    + 'if [ "$1" = "auth" ]; then echo \'{"loggedIn": false, "authMethod": "none"}\'; exit 1; fi\n'
    + "exit 0\n",
  // `sleep` as a CHILD of sh, not exec'd: the grandchild inherits stdout and
  // holds the pipe open — the exact shape that outwaits spawnSync's timeout.
  hangs: `#!/bin/sh\n${LOG_LINE}sleep 30\necho never\n`,
};

let home;
let bin;
let prevHome;
let prevPath;
let prevTimeout;

function installClaude(kind) {
  writeFileSync(join(bin, "claude"), CLAUDES[kind]);
  chmodSync(join(bin, "claude"), 0o755);
  writeFileSync(process.env.FAKE_CLAUDE_LOG, "");
}

function claudeCalls() {
  const p = process.env.FAKE_CLAUDE_LOG;
  return existsSync(p) ? readFileSync(p, "utf8").split("\n").filter(Boolean) : [];
}

async function cycle(tag, missions) {
  const cloud = await startFakeCloud();
  cloud.onAction("claim", () => ({ code: 409, json: { error: "stop here — this file is about whether claim is called", claimed: true } }));
  const repo = seedRepo();
  const stamp = `${tag}-${Date.now()}`;
  const { saveCloudConfig } = await import(`../lib/cloud.js?t=${stamp}`);
  const { watchOnce } = await import(`../lib/watch.js?t=${stamp}`);
  saveCloudConfig({ workspace_id: "ws-nostart", api_base: cloud.apiBase, token: cloud.token });
  for (const m of missions) cloud.addMission(m);
  const t0 = Date.now();
  const out = await watchOnce({ repo, cloud: true });
  const elapsed = Date.now() - t0;
  const claims = cloud.calls("claim").map((c) => c.mission_id);
  const pendings = cloud.calls("pending").length;
  await cloud.close();
  return { out, claims, pendings, elapsed, repo };
}

describe("a worker whose executor cannot start never calls claim", () => {
  before(() => {
    prevHome = process.env.HOME;
    prevPath = process.env.PATH;
    prevTimeout = process.env.MORNING_EXECUTOR_PROBE_TIMEOUT_MS;
    home = tempDir("morning-nostart-home-");
    process.env.HOME = home;
    bin = join(home, "bin");
    mkdirSync(bin, { recursive: true });
    process.env.PATH = `${bin}:/usr/bin:/bin`;
    process.env.FAKE_CLAUDE_LOG = join(home, "claude-calls.log");
    process.env.MORNING_EXECUTOR_PROBE_TIMEOUT_MS = "750";
  });
  after(() => {
    process.env.HOME = prevHome;
    process.env.PATH = prevPath;
    if (prevTimeout === undefined) delete process.env.MORNING_EXECUTOR_PROBE_TIMEOUT_MS;
    else process.env.MORNING_EXECUTOR_PROBE_TIMEOUT_MS = prevTimeout;
    delete process.env.FAKE_CLAUDE_LOG;
    for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it("CONTROL — an executor that starts and is signed in IS claimed (the harness can see a claim)", async () => {
    installClaude("works");
    const { claims, out } = await cycle("works", [{ id: "m-ok", goal: "Fix the login bug", executor: "cli://claude-code" }]);
    assert.deepEqual(claims, ["m-ok"], `expected one claim; phase ${out.phase}, error ${out.error}`);
    assert.ok(claudeCalls().includes("--version"), "the gate actually ran `claude --version`");
    assert.ok(claudeCalls().includes("auth status"), "the gate actually asked `claude auth status`");
  });

  it("a claude that is on PATH but exits non-zero on --version claims nothing, and says why", async () => {
    installClaude("broken");
    const { claims, out, pendings } = await cycle("broken", [{ id: "m-broken", goal: "Fix it", executor: "cli://claude-code" }]);
    assert.ok(pendings >= 1, "the queue was asked — this is the pre-claim gate, not an earlier one");
    assert.deepEqual(claims, [], "a claim spent on a machine that cannot start the executor burns a lifetime claim");
    assert.equal(out.ok, false);
    assert.equal(out.phase, "executor");
    assert.equal(out.executor_probe.stage, "version");
    assert.match(out.error, /--version.*exited 1/);
    assert.match(out.error, /Cannot find module/, "the executor's own words are carried, not paraphrased away");
    assert.match(out.blocked.do, /no claim was spent/);
  });

  it("a claude with no credential claims nothing, and names `claude auth login`", async () => {
    installClaude("signedOut");
    const { claims, out } = await cycle("signedout", [{ id: "m-cred", goal: "Fix it", executor: "cli://claude-code" }]);
    assert.deepEqual(claims, []);
    assert.equal(out.phase, "executor");
    assert.equal(out.executor_probe.stage, "credential");
    assert.equal(out.executor_probe.credential, "absent");
    assert.match(out.error, /loggedIn: false/);
    assert.match(out.blocked.do, /claude auth login/);
  });

  it("a claude that hangs (with a grandchild holding the pipe) is killed on the deadline and claims nothing", async () => {
    installClaude("hangs");
    const { claims, out, elapsed } = await cycle("hangs", [{ id: "m-hang", goal: "Fix it", executor: "cli://claude-code" }]);
    assert.deepEqual(claims, []);
    assert.equal(out.phase, "executor");
    assert.match(out.error, /did not answer within/);
    // 750ms probe bound; the sleep is 30s. Anything near 30s means the probe
    // waited on the grandchild's pipe — the launchd hang this replaced.
    assert.ok(elapsed < 20_000, `the cycle must not outwait a hung executor (took ${elapsed}ms)`);
  });

  it("the refusal is written where /health reads it, not only returned", async () => {
    installClaude("signedOut");
    const { out, repo } = await cycle("health", [{ id: "m-h", goal: "Fix it", executor: "cli://claude-code" }]);
    assert.equal(out.phase, "executor");
    const { readWatchFailure } = await import("../lib/companion.js");
    const rec = readWatchFailure(repo);
    assert.ok(rec, "a refusal record exists for this repo");
    assert.equal(rec.phase, "executor");
    assert.match(rec.blocked.do, /claude auth login/);
  });

  it("five queued missions for one broken executor cost one probe, not five", async () => {
    installClaude("broken");
    const missions = [1, 2, 3, 4, 5].map((n) => ({ id: `m-q${n}`, goal: `Task ${n}`, executor: "cli://claude-code" }));
    const { claims } = await cycle("memo", missions);
    assert.deepEqual(claims, []);
    assert.equal(claudeCalls().filter((l) => l === "--version").length, 1, `calls: ${JSON.stringify(claudeCalls())}`);
  });
});

describe("probeExecutorStart answers about the machine it is asked about", () => {
  let dir;
  before(() => {
    dir = tempDir("morning-probe-");
  });
  after(() => {
    for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  function envWith(kind) {
    const b = join(dir, kind);
    mkdirSync(b, { recursive: true });
    writeFileSync(join(b, "claude"), CLAUDES[kind]);
    chmodSync(join(b, "claude"), 0o755);
    return { PATH: `${b}:/usr/bin:/bin`, HOME: dir, FAKE_CLAUDE_LOG: join(dir, `${kind}.log`) };
  }
  const nowhere = "/nonexistent-execpath/node";

  it("ready only when version AND credential answer", async () => {
    const { probeExecutorStart } = await import("../lib/executor-ready.js");
    const ok = await probeExecutorStart("cli://claude-code", { env: envWith("works"), execPath: nowhere, timeoutMs: 2000 });
    assert.equal(ok.ok, true, ok.detail);
    assert.equal(ok.credential, "present");
    const out = await probeExecutorStart("cli://claude-code", { env: envWith("signedOut"), execPath: nowhere, timeoutMs: 2000 });
    assert.equal(out.ok, false);
    assert.equal(out.stage, "credential");
  });

  it("a credential it has no way to check is `not_checked`, never `present`", async () => {
    const { probeExecutorStart } = await import("../lib/executor-ready.js");
    const b = join(dir, "codex");
    mkdirSync(b, { recursive: true });
    writeFileSync(join(b, "codex"), '#!/bin/sh\necho "codex-cli 0.1"\n');
    chmodSync(join(b, "codex"), 0o755);
    const r = await probeExecutorStart("cli://codex", { env: { PATH: `${b}:/usr/bin:/bin`, HOME: dir }, execPath: nowhere, timeoutMs: 2000 });
    assert.equal(r.ok, true, r.detail);
    assert.equal(r.credential, "not_checked");
    assert.match(r.detail, /credential not checked/);
  });

  it("an absent binary is refused at the path stage", async () => {
    const { probeExecutorStart } = await import("../lib/executor-ready.js");
    const r = await probeExecutorStart("cli://claude-code", { env: { PATH: "/usr/bin:/bin", HOME: dir }, execPath: nowhere, timeoutMs: 2000 });
    assert.equal(r.ok, false);
    assert.equal(r.stage, "path");
  });
});
