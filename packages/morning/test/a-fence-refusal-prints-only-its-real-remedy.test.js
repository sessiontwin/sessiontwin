/**
 * A FENCE REFUSAL PRINTS ONLY ITS REAL REMEDY — and the lines a stranger reads
 * when the user links and installs a worker say what actually happened.
 *
 * Three defects, found by the round-2 verifier (docs/loop/BACKLOG.md #14, #17, #18):
 *
 *   #14 · `morning watch install --repo X --force` under an isolated HOME is
 *         refused by the home fence (supervisorHomeRefusal) — and the refusal
 *         then advised "say it deliberately … --repo <path>" and "override every
 *         finding above … --force". The user had already typed both. Neither moves the
 *         fence; only running from the real HOME does. A fence refusal is told
 *         apart from a target refusal by a FIELD on the result (`fenced`), never
 *         by matching the error text.
 *   #17 · `morning link` / `morning connect` printed the static line
 *         "credential store · Keychain on macOS" and "local token TTL · 30 days",
 *         whatever the store and TTL were. Under MORNING_CREDENTIAL_STORE=file (or
 *         a keychain that fell back to the file) the token is in a 0600 file, and
 *         MORNING_TOKEN_TTL_MS=0 disables the local expiry. The line now prints the
 *         store cloud.json RECORDED for this link, and the TTL tokenTtlMs() returns.
 *   #18 · Each fence check survived deletion on its own, because a temp HOME trips
 *         both "not this account's home" (M2) and "is a temporary directory" (M3).
 *         An arm with a foreign but NOT temporary HOME isolates M2. And /var/tmp
 *         was not a temp root in either list (watch.js and credential-store.js).
 *
 * NOTHING REAL IS EVER CALLED. Fake `launchctl`, `systemctl`, `loginctl` and
 * `security` sit first on PATH, for this process and every child; each answers
 * `--whoami` with a sentinel and otherwise appends its argv to a log. Every arm
 * proves the fakes are the ones on PATH before it spawns anything, and asserts
 * the supervisor log is EMPTY wherever a refusal is expected. The foreign HOMEs
 * are directories under this worktree (non-temporary by construction), so even a
 * deleted fence writes its plist there and reaches only the fake launchctl.
 *
 * RED ON e6cf178 (darwin 25.2.0, node 22.22.0), measured 2026-10-08 — recorded in
 * the commit body of the change that turned it green.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import {
  mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, realpathSync,
} from "node:fs";
import { spawnSync, execFileSync } from "node:child_process";
import { tmpdir, userInfo } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const CLI = join(ROOT, "bin", "morning.js");
const DAY = 24 * 60 * 60 * 1000;
const darwinOnly = process.platform !== "darwin" && "launchd and the keychain default are macOS-only";

const made = [];
function tempDir(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  made.push(d);
  return d;
}

/* A non-temporary directory: under this worktree, removed in after(). */
let SCRATCH;
function nonTempDir(name) {
  const d = join(SCRATCH, `${name}-${randomBytes(4).toString("hex")}`);
  mkdirSync(d, { recursive: true, mode: 0o700 });
  return d;
}

/* ───────────── the fakes, and the guard that proves they are the ones run ───────────── */

let FAKEBIN;
let LOGS;
const sentinel = (name) => `fake-${name}-honest-output`;
const logOf = (name) => join(LOGS, `${name}.log`);
const readLog = (name) => (existsSync(logOf(name)) ? readFileSync(logOf(name), "utf8") : "");

function fakeScript(name, extra = "") {
  return `#!/bin/sh
[ "$1" = "--whoami" ] && { echo ${sentinel(name)}; exit 0; }
printf '%s\\n' "$*" >> "${logOf(name)}"
${extra}
exit 0
`;
}

function writeFakes() {
  FAKEBIN = tempDir("morning-honest-bin-");
  LOGS = tempDir("morning-honest-logs-");
  // FAKE_SECURITY_FAIL=1 makes every keychain call fail, so the store falls back to the file.
  writeFileSync(join(FAKEBIN, "security"),
    fakeScript("security", `[ "$FAKE_SECURITY_FAIL" = "1" ] && exit 1\n[ "$1" = "find-generic-password" ] && exit 44`),
    { mode: 0o755 });
  writeFileSync(join(FAKEBIN, "launchctl"), fakeScript("launchctl"), { mode: 0o755 });
  writeFileSync(join(FAKEBIN, "systemctl"), fakeScript("systemctl"), { mode: 0o755 });
  writeFileSync(join(FAKEBIN, "loginctl"), fakeScript("loginctl"), { mode: 0o755 });
}

const FAKED = ["security", "launchctl", "systemctl", "loginctl"];

function assertFakesAnswer(env) {
  for (const name of FAKED) {
    const r = spawnSync(name, ["--whoami"], { env, encoding: "utf8", timeout: 5_000 });
    assert.equal(String(r.stdout || "").trim(), sentinel(name),
      `HARNESS — \`${name}\` on this env's PATH is not the fake; aborting before the real one can be reached`);
  }
}

function resetLogs() {
  for (const name of FAKED) rmSync(logOf(name), { force: true });
}

function childEnv(extra = {}) {
  const env = {
    ...process.env,
    PATH: `${FAKEBIN}:${process.env.PATH}`,
    NODE_TEST_CONTEXT: "",
    MORNING_CLOUD_TIMEOUT_MS: "1500",
    MORNING_CREDENTIAL_STORE: "file",
    ...extra,
  };
  delete env.MORNING_TOKEN_TTL_MS;
  for (const [k, v] of Object.entries(extra)) if (v === undefined) delete env[k];
  else env[k] = v;
  return env;
}

function seedRepo(parent, { origin = true } = {}) {
  const repo = join(parent, "repo");
  mkdirSync(repo, { recursive: true });
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  const git = (...a) => execFileSync("git", a, { cwd: repo, stdio: "ignore", env });
  git("init", "-q", ".");
  git("config", "user.email", "test@morning.dev");
  git("config", "user.name", "morning test");
  git("config", "commit.gpgsign", "false");
  if (origin) git("remote", "add", "origin", "https://github.com/example-org/fence-fixture.git");
  writeFileSync(join(repo, "f.txt"), "x\n");
  git("add", "-A");
  git("commit", "-qm", "seed");
  return repo;
}

/** Link a MORNING_HOME in file mode with a live token, as the round-2 grader links. */
function seedLink(mhome, workspace = "ws-honest") {
  mkdirSync(mhome, { recursive: true, mode: 0o700 });
  const now = Date.now();
  writeFileSync(join(mhome, "cloud.json"), `${JSON.stringify({
    workspace_id: workspace,
    api_base: "http://127.0.0.1:1/functions/v1",
    credential_store: "file",
    linked_at: new Date(now - DAY).toISOString(),
    token_expires_at: new Date(now + 20 * DAY).toISOString(),
  }, null, 2)}\n`, { mode: 0o600 });
  writeFileSync(join(mhome, `cli.token.${workspace}`), `stwin_${"b2".repeat(16)}\n`, { mode: 0o600 });
}

const savedPath = process.env.PATH;
const savedHome = process.env.HOME;
const savedMorningHome = process.env.MORNING_HOME;
const WORKABLE = { verdict: "workable", findings: [] };
const REFUSE = { verdict: "refuse", findings: [{ id: "git", state: "fail", detail: "x" }], repo: "/nowhere" };

function restoreEnv() {
  process.env.HOME = savedHome;
  if (savedMorningHome === undefined) delete process.env.MORNING_HOME;
  else process.env.MORNING_HOME = savedMorningHome;
}

before(() => {
  SCRATCH = join(ROOT, `.fence-honest-scratch-${process.pid}-${randomBytes(3).toString("hex")}`);
  mkdirSync(SCRATCH, { recursive: true, mode: 0o700 });
  writeFakes();
  process.env.PATH = `${FAKEBIN}:${savedPath}`;
  assertFakesAnswer(process.env);
});

after(() => {
  process.env.PATH = savedPath;
  restoreEnv();
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
  if (SCRATCH) rmSync(SCRATCH, { recursive: true, force: true });
});

/* ───────────────────────────── #14 — the fence's own remedy ───────────────────────────── */

const FALSE_ADVICE = [
  "say it deliberately",
  "--repo <path>",
  "override every finding above",
  "(or --force",
];

describe("#14 — `watch install --repo X --force` under an isolated HOME prints only the fence and its remedy", () => {
  it("launchd: no --force advice, no 'say it deliberately', the real remedy named, launchctl never run", { skip: darwinOnly }, () => {
    const home = tempDir("morning-honest-home-");
    const mhome = tempDir("morning-honest-mhome-");
    seedLink(mhome);
    // The fixture is non-temporary with an origin remote, so the TARGET is workable
    // and has no findings: every line of advice printed comes from the refusal.
    const repo = seedRepo(nonTempDir("fixture"));
    const env = childEnv({ HOME: home, MORNING_HOME: mhome });
    assertFakesAnswer(env);
    resetLogs();

    const r = spawnSync(process.execPath, [CLI, "watch", "install", "--repo", repo, "--force"], {
      env, encoding: "utf8", timeout: 30_000, cwd: repo,
    });
    const out = `${r.stdout}\n${r.stderr}`;

    assert.equal(readLog("launchctl"), "", `launchctl was run under an isolated HOME:\n${readLog("launchctl")}`);
    assert.notEqual(r.status, 0, `exit 0 — the fence did not refuse:\n${out}`);
    assert.match(r.stderr, /refusing to register a launchd job from an isolated home/,
      `the refusal is not the home fence:\n${out}`);
    for (const phrase of FALSE_ADVICE) {
      assert.ok(!out.includes(phrase), `the fence refusal still advises "${phrase}":\n${out}`);
    }
    assert.doesNotMatch(out, /--force/, `--force is offered as advice, but the user already passed it:\n${out}`);
    assert.doesNotMatch(out, /claim real company missions/, `target-refusal text on a fence refusal:\n${out}`);
    assert.match(r.stderr, /real HOME/, `the real remedy (run from the real HOME) is not named:\n${out}`);
    assert.match(r.stderr, /without a temporary MORNING_HOME/, `the MORNING_HOME half of the remedy is missing:\n${out}`);
  });

  it("a target refusal still gives its own advice — the fence change did not swallow it", { skip: darwinOnly }, async () => {
    // In-process with an INJECTED launchctl (a seam: never fenced), so the only refusal is the target's.
    const { installWatchAgent } = await import("../lib/watch.js");
    const home = tempDir("morning-honest-home-");
    process.env.HOME = home;
    try {
      const calls = [];
      const r = installWatchAgent({
        repo: seedRepo(nonTempDir("fixture")),
        launchctl: (a) => { calls.push(a.join(" ")); return { ok: true, status: 0, stdout: "", stderr: "" }; },
        target: REFUSE,
        enforceTarget: true,
      });
      assert.equal(r.action, "refused");
      assert.ok(!r.fenced, "a target refusal was marked as the home fence");
      assert.deepEqual(calls, []);
    } finally {
      restoreEnv();
    }
  });

  it("the fence is a FIELD on the result: launchd and systemd both set `fenced: true`", async () => {
    const { installWatchAgent, installSystemdWatchUnit } = await import("../lib/watch.js");
    assertFakesAnswer(process.env);
    resetLogs();
    const home = tempDir("morning-honest-home-");
    const repo = seedRepo(nonTempDir("fixture"));
    process.env.HOME = home;
    try {
      if (process.platform === "darwin") {
        const l = installWatchAgent({ repo, target: WORKABLE, enforceTarget: true, force: true, namedRepo: true });
        assert.equal(readLog("launchctl"), "", "the default launchctl was spawned under a temp HOME");
        assert.equal(l.action, "refused");
        assert.equal(l.fenced, true, `launchd fence refusal carries no fenced field: ${JSON.stringify(l)}`);
      }
      const unitDir = join(home, ".config", "systemd", "user");
      const s = installSystemdWatchUnit({
        repo, platform: "linux", loginctl: () => ({ ok: true, status: 0, stdout: "yes\n", stderr: "" }),
        unitDir, logPath: join(home, "watch.log"), target: WORKABLE, settle: { budgetMs: 0 },
        enforceTarget: true, force: true, namedRepo: true,
      });
      assert.equal(readLog("systemctl"), "", "the default systemctl was spawned under a temp HOME");
      assert.equal(s.action, "refused");
      assert.equal(s.fenced, true, `systemd fence refusal carries no fenced field: ${JSON.stringify(s)}`);
    } finally {
      restoreEnv();
    }
  });
});

/* ───────────────────────────── #17 — the store that received the token ───────────────────────────── */

function link(extra) {
  const home = tempDir("morning-honest-home-");
  const mhome = tempDir("morning-honest-mhome-");
  const env = childEnv({ HOME: home, MORNING_HOME: mhome, ...extra });
  assertFakesAnswer(env);
  resetLogs();
  const token = `stwin_test_${randomBytes(12).toString("hex")}`;
  const r = spawnSync(process.execPath, [
    CLI, "link", "--token", token, "--workspace", "w", "--api", "http://127.0.0.1:1",
  ], { env, encoding: "utf8", timeout: 30_000 });
  return { r, mhome, token, out: `${r.stdout}\n${r.stderr}` };
}

describe("#17 — `morning link` names the store that actually holds the token", () => {
  it("MORNING_CREDENTIAL_STORE=file: no Keychain claim, the file store named, TTL 30 days", () => {
    const { r, mhome, token, out } = link({});
    assert.equal(r.status, 0, `link exited ${r.status}:\n${out}`);
    assert.equal(readLog("security"), "", "a file-store link ran `security`");
    assert.equal(readFileSync(join(mhome, "cli.token.w"), "utf8").trim(), token, "the token is not in the file store");
    assert.doesNotMatch(r.stdout, /keychain/i, `the link claims the Keychain, but the token is in a file:\n${out}`);
    assert.match(r.stdout, /credential store · .*cli\.token\.w/, `the file store is not named:\n${out}`);
    assert.ok(r.stdout.includes(mhome) || r.stdout.includes(realpathSync(mhome)),
      `the file store is not named under this MORNING_HOME ${mhome}:\n${out}`);
    assert.match(r.stdout, /local token TTL\s+· 30 days/, `the TTL line is missing or wrong:\n${out}`);
  });

  it("MORNING_TOKEN_TTL_MS=0: the TTL line says disabled, not 30 days", () => {
    const { r, out } = link({ MORNING_TOKEN_TTL_MS: "0" });
    assert.equal(r.status, 0, `link exited ${r.status}:\n${out}`);
    assert.match(r.stdout, /local token TTL\s+· disabled/, `TTL disabled, but the line says otherwise:\n${out}`);
    assert.doesNotMatch(r.stdout, /30 days/, `TTL disabled, but the line still says 30 days:\n${out}`);
  });

  it("forced keychain that FALLS BACK to the file: the line names the file, not the Keychain", { skip: darwinOnly }, () => {
    const { r, mhome, out } = link({ MORNING_CREDENTIAL_STORE: "keychain", FAKE_SECURITY_FAIL: "1" });
    assert.equal(r.status, 0, `link exited ${r.status}:\n${out}`);
    assert.notEqual(readLog("security"), "", "HARNESS — the keychain path was never tried, so no fallback was exercised");
    const meta = JSON.parse(readFileSync(join(mhome, "cloud.json"), "utf8"));
    assert.equal(meta.credential_store, "file", "HARNESS — the store did not fall back");
    assert.doesNotMatch(r.stdout, /credential store · .*keychain/i, `the keychain fell back, the line still says Keychain:\n${out}`);
    assert.match(r.stdout, /credential store · .*cli\.token\.w/, `the fallback file is not named:\n${out}`);
  });

  it("forced keychain that SUCCEEDS (a fake `security`): the line names the Keychain", { skip: darwinOnly }, () => {
    const { r, mhome, out } = link({ MORNING_CREDENTIAL_STORE: "keychain" });
    assert.equal(r.status, 0, `link exited ${r.status}:\n${out}`);
    const meta = JSON.parse(readFileSync(join(mhome, "cloud.json"), "utf8"));
    assert.equal(meta.credential_store, "keychain", "HARNESS — the fake keychain did not accept the token");
    assert.match(r.stdout, /credential store · .*Keychain/, `the Keychain held the token, the line does not say so:\n${out}`);
    assert.doesNotMatch(r.stdout, /cli\.token\.w/, `the line names a file the token is not in:\n${out}`);
  });
});

/* ───────────────────────────── #18 — the fence's coverage ───────────────────────────── */

describe("#18 — each fence check stands on its own, and /var/tmp is temporary", () => {
  it("M2 alone: a foreign, NON-temporary HOME is refused as not this account's home", { skip: darwinOnly }, async () => {
    const { installWatchAgent } = await import("../lib/watch.js");
    assertFakesAnswer(process.env);
    resetLogs();
    const home = nonTempDir("foreign-home");
    const mhome = join(home, ".morning");
    mkdirSync(mhome, { recursive: true, mode: 0o700 });
    const repo = seedRepo(nonTempDir("fixture"));
    process.env.HOME = home;
    // MORNING_HOME is the one the install would RENDER (and the one morningHome()
    // resolves anyway: $HOME/.morning). It is not exported in this process: the
    // path resolver refuses a MORNING_HOME inside a git repository, and this one
    // is under the worktree — exported, a deleted M2 would show as that throw
    // instead of as what it is, an install that reaches launchctl.
    delete process.env.MORNING_HOME;
    try {
      const r = installWatchAgent({ repo, target: WORKABLE, env: { MORNING_HOME: mhome } });
      assert.equal(readLog("launchctl"), "", `launchctl was run from a foreign HOME:\n${readLog("launchctl")}`);
      assert.equal(r.action, "refused", `a foreign non-temp HOME was not refused: ${JSON.stringify(r)}`);
      assert.equal(r.fenced, true);
      assert.ok(r.error.includes("is not this account's home"), r.error);
      assert.ok(!r.error.includes("temporary directory"), `HARNESS — the arm is not M2 alone: ${r.error}`);
      assert.equal(existsSync(r.plist), false, "a plist was written");
    } finally {
      restoreEnv();
    }
  });

  it("/var/tmp: a MORNING_HOME there is refused by the fence and kept off the keychain", { skip: darwinOnly }, async () => {
    const { installWatchAgent } = await import("../lib/watch.js");
    const { credentialStoreMode } = await import("../lib/credential-store.js");
    assertFakesAnswer(process.env);
    resetLogs();
    const mhome = mkdtempSync("/var/tmp/morning-honest-mhome-");
    try {
      // The fence: HOME is foreign but non-temporary, so the only TEMPORARY reason
      // the refusal can give is the /var/tmp MORNING_HOME.
      const home = nonTempDir("foreign-home");
      const repo = seedRepo(nonTempDir("fixture"));
      process.env.HOME = home;
      process.env.MORNING_HOME = mhome;
      const r = installWatchAgent({ repo, target: WORKABLE, env: { MORNING_HOME: mhome } });
      assert.equal(readLog("launchctl"), "");
      assert.equal(r.action, "refused");
      assert.ok(r.error.includes(`MORNING_HOME=${mhome} is a temporary directory`),
        `/var/tmp is not named as temporary: ${r.error}`);
      restoreEnv();

      // The keychain default: the REAL HOME (a pure read — credentialStoreMode only
      // realpaths it) with a /var/tmp MORNING_HOME must default to the file store.
      process.env.HOME = userInfo().homedir;
      assert.equal(credentialStoreMode({ MORNING_HOME: mhome }), "file",
        "a MORNING_HOME under /var/tmp defaulted to the real keychain");
      assert.equal(credentialStoreMode({ MORNING_HOME: realpathSync(mhome) }), "file");
    } finally {
      restoreEnv();
      rmSync(mhome, { recursive: true, force: true });
    }
  });
});
