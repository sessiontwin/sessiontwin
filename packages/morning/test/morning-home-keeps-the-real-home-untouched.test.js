/**
 * MORNING_HOME: WITH IT SET, THE REAL ~/.morning IS NEITHER READ NOR WRITTEN.
 *
 * Until 2026-10-07 morning kept every piece of its own state under
 * `join(homedir(), ".morning")` with no override, so a second worker on one
 * Mac sharing the operator's $HOME could only share — and overwrite — their live
 * production link.
 * `lib/paths.js` `morningHome()` is now the one resolver, and every
 * morning-owned path asks it.
 *
 * How this is graded. Each child process runs with a FAKE $HOME whose
 * `.morning` holds sentinels (a linked cloud.json, a token file, a service env
 * with a key nobody else sets). With MORNING_HOME pointed elsewhere:
 *   · the fake home's tree — every path, size, mtime and content hash — is
 *     identical afterwards (nothing written);
 *   · no sentinel reaches the process (nothing read);
 *   · the state the calls wrote is in MORNING_HOME instead.
 * The CONTROL arm runs the same calls with MORNING_HOME unset and must change
 * the fake home and see the sentinels — without it, "the tree is unchanged"
 * could be true because the calls write nothing at all.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, lstatSync, readFileSync, existsSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const MORNING = join(ROOT, "bin", "morning.js");
const LIB = (f) => JSON.stringify(join(ROOT, "lib", f));

function scratch() {
  return realpathSync(mkdtempSync(join(tmpdir(), "morning-home-")));
}

/** A fake $HOME whose .morning is full of things that must never be used. */
function fakeHome(base) {
  const home = join(base, "home");
  const dot = join(home, ".morning");
  // 0700, as morning leaves its own state directory (cloud.js writeMetaFile
  // and the credential store's fileSet both chmod it). Without the mode this
  // was 0777 & ~umask: 0755 under umask 022, 0775 under the Debian/Ubuntu
  // per-user-group umask 002 — a directory the SEC-30 credential store
  // rightly refuses, so the CONTROL arm failed there on the fixture, not the
  // product.
  mkdirSync(join(dot, "claims"), { recursive: true, mode: 0o700 });
  writeFileSync(join(dot, "cloud.json"), JSON.stringify({
    workspace_id: "sentinel-real-ws",
    api_base: "http://127.0.0.1:9/functions/v1",
    credential_store: "file",
    linked_at: new Date().toISOString(),
  }));
  writeFileSync(join(dot, "cli.token.sentinel-real-ws"), "stwin_sentinel_real_home_token_0000\n", { mode: 0o600 });
  writeFileSync(join(dot, "sessiontwin-service.env"), "MORNING_SENTINEL_FROM_REAL_HOME=leaked\n", { mode: 0o600 });
  writeFileSync(join(dot, "machine-id"), "mac-deadbeef\n");
  writeFileSync(join(dot, "allowed-commands"), "echo sentinel-real-home\n", { mode: 0o600 });
  return home;
}

/** Every path under `dir`, with what would change if anything wrote to it. */
function snapshot(dir) {
  const out = {};
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      const st = lstatSync(p);
      const key = relative(dir, p);
      if (st.isDirectory()) {
        out[key] = `dir mode=${(st.mode & 0o777).toString(8)} mtime=${st.mtimeMs}`;
        walk(p);
      } else {
        const sha = createHash("sha256").update(readFileSync(p)).digest("hex").slice(0, 16);
        out[key] = `file size=${st.size} mode=${(st.mode & 0o777).toString(8)} mtime=${st.mtimeMs} sha=${sha}`;
      }
    }
  };
  walk(dir);
  return out;
}

function gitRepo(base) {
  const repo = join(base, "repo");
  mkdirSync(repo, { recursive: true });
  const g = (...a) => spawnSync("git", a, { cwd: repo, encoding: "utf8" });
  g("init", "-q");
  g("-c", "user.email=t@t.test", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "base");
  return repo;
}

function childEnv(home, morningHome) {
  const env = {
    HOME: home,
    PATH: process.env.PATH,
    USER: process.env.USER || "",
    TMPDIR: tmpdir(),
    MORNING_CREDENTIAL_STORE: "file",
    NO_COLOR: "1",
  };
  if (morningHome) env.MORNING_HOME = morningHome;
  return env;
}

/** Every morning-owned writer and reader this lane routed, called once. */
const BATTERY = `
const out = {};
const repo = process.env.T_REPO;
const cloud = await import(${LIB("cloud.js")});
out.sentinelCloudSeen = cloud.loadCloudConfig()?.workspace_id === "sentinel-real-ws";
cloud.saveCloudConfig({ token: "stwin_0123456789abcdef0123456789abcdef", workspace_id: "ws-iso", api_base: "http://127.0.0.1:9/functions/v1" });
out.cloud = cloud.cloudConfigPath();
const cred = await import(${LIB("credential-store.js")});
out.token = cred.fileSecretPath("ws-iso");
const lic = await import(${LIB("license.js")});
lic.recordRun();
const lock = await import(${LIB("repo-lock.js")});
out.lockOk = Boolean(lock.acquireRepoLock(repo)?.ok ?? true);
out.lock = lock.repoLockPath(repo);
const run = await import(${LIB("run.js")});
out.claim = run.cloudStatePath(repo);
const watch = await import(${LIB("watch.js")});
out.machineId = watch.machineIdFor(repo);
watch.acquireManagementLease("ws-iso");
out.mgmtLease = watch.managementLeasePath("ws-iso");
out.mgmtJournal = watch.managementJournalPath("ws-iso");
out.heartbeat = watch.watchHeartbeatPath(repo);
const env = {};
watch.applyMorningServiceEnv(env);
out.serviceEnvLeaked = env.MORNING_SENTINEL_FROM_REAL_HOME === "leaked";
const dw = await import(${LIB("done-when.js")});
out.allowedSeen = dw.readAllowedCommands().commands?.has?.("echo sentinel-real-home") === true;
dw.allowCommand("npm test");
out.allowed = dw.allowedCommandsPath();
const db = await import(${LIB("decision-bridge.js")});
out.decisions = db.decisionJournalPath("m-iso");
const plan = await import(${LIB("plan-tick.js")});
out.plans = plan.planJournalPath();
const comp = await import(${LIB("companion.js")});
out.companionWatch = comp.watchStateDir();
const kp = await import(${LIB("knowledge-pack.js")});
out.packs = kp.packsRoot();
console.log("BATTERY " + JSON.stringify(out));
`;

function runBattery(home, morningHome, repo) {
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", BATTERY], {
    cwd: repo,
    env: { ...childEnv(home, morningHome), T_REPO: repo },
    encoding: "utf8",
    timeout: 60_000,
  });
  const line = String(r.stdout || "").split("\n").find((l) => l.startsWith("BATTERY "));
  assert.ok(line, `the battery did not report (exit ${r.status}):\n${r.stdout}\n${r.stderr}`);
  return JSON.parse(line.slice("BATTERY ".length));
}

const PATH_KEYS = ["cloud", "token", "lock", "claim", "mgmtLease", "mgmtJournal", "heartbeat", "allowed", "decisions", "plans", "companionWatch", "packs"];

test("with MORNING_HOME set, every morning-owned path lives there and the real home is neither read nor written", () => {
  const base = scratch();
  try {
    const home = fakeHome(base);
    const repo = gitRepo(base);
    const mh = join(base, "isolated-morning");
    const before = snapshot(home);

    const out = runBattery(home, mh, repo);

    assert.deepEqual(snapshot(home), before, "the fake HOME changed — something morning owns was written under $HOME/.morning");
    assert.equal(out.sentinelCloudSeen, false, "loadCloudConfig read the link from $HOME/.morning");
    assert.equal(out.serviceEnvLeaked, false, "applyMorningServiceEnv read $HOME/.morning/sessiontwin-service.env");
    assert.equal(out.allowedSeen, false, "readAllowedCommands read $HOME/.morning/allowed-commands");
    for (const k of PATH_KEYS) {
      assert.ok(String(out[k]).startsWith(`${mh}/`), `${k} resolved to ${out[k]}, not under MORNING_HOME ${mh}`);
    }
    // …and what was written landed in MORNING_HOME.
    for (const f of ["cloud.json", "cli.token.ws-iso", "state.json", "machine-id", "allowed-commands"]) {
      assert.ok(existsSync(join(mh, f)), `${f} was not written under MORNING_HOME`);
    }
    assert.ok(existsSync(out.lock), "the repo lock was not written under MORNING_HOME");
    assert.ok(existsSync(out.mgmtLease), "the management lease was not written under MORNING_HOME");
    assert.equal(readFileSync(join(mh, "cloud.json"), "utf8").includes("ws-iso"), true);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("CONTROL — the same calls with MORNING_HOME unset DO read and write $HOME/.morning (the check above can fail)", () => {
  const base = scratch();
  try {
    const home = fakeHome(base);
    const repo = gitRepo(base);
    const before = snapshot(home);

    const out = runBattery(home, null, repo);

    assert.notDeepEqual(snapshot(home), before, "the default path wrote nothing — the isolation test above would be vacuous");
    assert.equal(out.sentinelCloudSeen, true, "the default path did not read $HOME/.morning/cloud.json");
    assert.equal(out.serviceEnvLeaked, true, "the default path did not read the service env");
    for (const k of PATH_KEYS) {
      assert.ok(String(out[k]).startsWith(`${home}/.morning/`), `${k} resolved to ${out[k]}, not the default ~/.morning`);
    }
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("the CLI end to end — `morning link` then `morning watch --once` — under MORNING_HOME leaves the real home untouched", () => {
  const base = scratch();
  try {
    const home = fakeHome(base);
    const repo = gitRepo(base);
    const mh = join(base, "isolated-morning");
    const before = snapshot(home);
    const env = { ...childEnv(home, mh), MORNING_CLOUD_TIMEOUT_MS: "1500" };

    const link = spawnSync(process.execPath, [MORNING, "link", "--token", "stwin_0123456789abcdef0123456789abcdef",
      "--workspace", "ws-cli", "--api", "http://127.0.0.1:9/functions/v1"], { cwd: repo, env, encoding: "utf8", timeout: 60_000 });
    assert.equal(link.status, 0, `${link.stdout}\n${link.stderr}`);
    // A plane nobody answers on: the worker does its local bookkeeping, then fails to reach it.
    spawnSync(process.execPath, [MORNING, "watch", "--once", "--demo", "--repo", repo, "--interval", "1"],
      { cwd: repo, env, encoding: "utf8", timeout: 90_000 });

    assert.deepEqual(snapshot(home), before, "the CLI wrote under $HOME/.morning with MORNING_HOME set");
    assert.ok(existsSync(join(mh, "cloud.json")), "the link was not written to MORNING_HOME");
    assert.ok(existsSync(join(mh, "cli.token.ws-cli")), "the credential was not written to MORNING_HOME");
    assert.ok(readFileSync(join(mh, "cloud.json"), "utf8").includes("ws-cli"));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("MORNING_HOME is refused when relative or inside a git repository, and the default is unchanged", async () => {
  const { morningHome } = await import("../lib/paths.js");
  const base = scratch();
  try {
    assert.equal(morningHome({ env: {}, home: "/Users/someone" }), "/Users/someone/.morning");
    assert.equal(morningHome({ env: { MORNING_HOME: "" }, home: "/h" }), "/h/.morning", "an empty value is unset, not the cwd");
    assert.throws(() => morningHome({ env: { MORNING_HOME: "rel/morning" } }), /absolute/);
    assert.throws(() => morningHome({ env: { MORNING_HOME: "./morning" } }), /absolute/);
    const repo = gitRepo(base);
    assert.throws(() => morningHome({ env: { MORNING_HOME: join(repo, "state") } }), /inside the git repository/);
    assert.throws(() => morningHome({ env: { MORNING_HOME: join(repo, "a", "b", "c") } }), /inside the git repository/,
      "a not-yet-existing directory deep inside a repo is still inside it");
    const outside = join(base, "outside", "morning");
    assert.equal(morningHome({ env: { MORNING_HOME: outside }, home: "/ignored" }), outside, "MORNING_HOME wins over a passed home");
    assert.equal(morningHome({ env: { MORNING_HOME: `${outside}/x/..` } }), outside, "normalised");

    // A refused MORNING_HOME stops the CLI before it touches anything.
    const home = fakeHome(base);
    const before = snapshot(home);
    const r = spawnSync(process.execPath, [MORNING, "link", "--token", "stwin_0123456789abcdef0123456789abcdef", "--workspace", "w"],
      { cwd: base, env: childEnv(home, "relative/morning"), encoding: "utf8", timeout: 60_000 });
    assert.notEqual(r.status, 0, "a relative MORNING_HOME was accepted by the CLI");
    assert.match(`${r.stdout}${r.stderr}`, /MORNING_HOME must be an absolute path/);
    assert.deepEqual(snapshot(home), before, "a refused MORNING_HOME fell back to $HOME/.morning");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
