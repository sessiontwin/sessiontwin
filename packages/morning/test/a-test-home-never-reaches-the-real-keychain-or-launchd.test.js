/**
 * A TEST HOME NEVER REACHES THE REAL KEYCHAIN OR LAUNCHD.
 *
 * 2026-10-07: a test drove `morning watch install` with a temporary HOME and a
 * REAL launchd job was registered in the founder's account. A temporary HOME
 * moves the plist; it does not move launchd — `launchctl bootstrap gui/<uid>`
 * registers into the one real per-user domain whatever HOME says. And the macOS
 * login Keychain ignores HOME entirely: `security add-generic-password` from a
 * process whose HOME is /var/folders/… writes into the founder's own keychain.
 * An isolated-HOME run reaching the real keychain is the leading suspect for the
 * 2026-10-08 credential loss.
 *
 * So, two fences, each applying ONLY to the platform default — never to an
 * explicit seam:
 *   · credentialStoreMode: on darwin, the default store is the file store when
 *     HOME is not the account's passwd home, or MORNING_HOME sits under a temp
 *     root. MORNING_CREDENTIAL_STORE=keychain|file is still honoured exactly
 *     (three existing tests force keychain against a fake `security`).
 *   · installWatchAgent / installSystemdWatchUnit with the DEFAULT launchctl /
 *     systemctl refuse before any spawn and before writing a plist or unit when
 *     HOME is foreign or temporary, or MORNING_HOME is temporary. An injected
 *     fake installs exactly as before.
 *
 * NOTHING REAL IS EVER CALLED. A fake `security`, `launchctl`, `systemctl` and
 * `loginctl` sit at the front of PATH; each answers `--whoami` with a sentinel
 * and otherwise appends its argv to a log. Before any arm runs, every name is
 * spawned with the arm's own env and must answer the sentinel, or the arm
 * throws before it spawns anything. ~/.morning and ~/Library are never touched.
 *
 * RED ON MAIN (b1a2648, darwin 25.2.0, node 22.22.0), measured 2026-10-08 with
 * this file and lib/ at main:
 *   arm 1  link under a temp HOME            RED — security log held
 *          `-i` (add-generic-password went to "the keychain"), no file token
 *   arm 1b credentialStoreMode               RED — temp HOME → "keychain";
 *          real HOME + temp MORNING_HOME → "keychain"; forced keychain GREEN
 *   arm 2  watch install under a temp HOME   RED — launchctl log held
 *          `bootstrap gui/<uid> …plist`; stderr never named the temp HOME
 *   arm 3  injected fakes still install      GREEN on main (the control; it
 *          must stay green). The default-seam halves are RED on main: the
 *          lib spawned `launchctl print` / `bootstrap` and wrote the plist;
 *          installSystemdWatchUnit spawned `systemctl --user daemon-reload`.
 *   arm 4  repo-wide keychain-seam scan      GREEN on main (a ratchet: all
 *          three keychain-forcing tests already fake `security`); its planted
 *          defect — a file forcing keychain with no fake — is RED, so the scan
 *          discriminates.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import {
  mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, readdirSync, realpathSync,
} from "node:fs";
import { spawnSync, execFileSync } from "node:child_process";
import { tmpdir, userInfo } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const CLI = join(ROOT, "bin", "morning.js");
const DAY = 24 * 60 * 60 * 1000;
const darwinOnly = process.platform !== "darwin" && "keychain and launchd defaults are macOS-only";

const made = [];
function tempDir(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  made.push(d);
  return d;
}

/* ───────────── the fakes, and the guard that proves they are the ones run ───────────── */

let FAKEBIN;
let LOGS;
const sentinel = (name) => `fake-${name}-fence`;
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
  FAKEBIN = tempDir("morning-fence-bin-");
  LOGS = tempDir("morning-fence-logs-");
  // Written one by one, by name, so the keychain-seam scan below sees this file
  // put a fake named `security` on PATH like every other keychain-forcing test.
  writeFileSync(join(FAKEBIN, "security"),
    fakeScript("security", `[ "$1" = "find-generic-password" ] && exit 44`), { mode: 0o755 });
  writeFileSync(join(FAKEBIN, "launchctl"), fakeScript("launchctl"), { mode: 0o755 });
  writeFileSync(join(FAKEBIN, "systemctl"), fakeScript("systemctl"), { mode: 0o755 });
  writeFileSync(join(FAKEBIN, "loginctl"), fakeScript("loginctl"), { mode: 0o755 });
}

const FAKED = ["security", "launchctl", "systemctl", "loginctl"];

/** Harness guard: every faked name, spawned with THIS env, must be the fake. Throws otherwise. */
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

/** The child's env: fakes first, the credential store left to the platform default. */
function childEnv(extra = {}) {
  const env = {
    ...process.env,
    PATH: `${FAKEBIN}:${process.env.PATH}`,
    NODE_TEST_CONTEXT: "",
    MORNING_CLOUD_TIMEOUT_MS: "1500",
    ...extra,
  };
  delete env.MORNING_CREDENTIAL_STORE;
  for (const [k, v] of Object.entries(extra)) if (v === undefined) delete env[k];
  return env;
}

function seedRepo(home) {
  const repo = tempDir("morning-fence-repo-");
  const env = { ...process.env, HOME: home, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  const git = (...a) => execFileSync("git", a, { cwd: repo, stdio: "ignore", env });
  git("init", "-q", ".");
  git("config", "user.email", "test@morning.dev");
  git("config", "user.name", "morning test");
  git("config", "commit.gpgsign", "false");
  writeFileSync(join(repo, "f.txt"), "x\n");
  git("add", "-A");
  git("commit", "-qm", "seed");
  return repo;
}

const savedPath = process.env.PATH;
const savedHome = process.env.HOME;

before(() => {
  writeFakes();
  // In-process arms spawn through process.env.PATH; the fakes go first here too.
  process.env.PATH = `${FAKEBIN}:${savedPath}`;
  assertFakesAnswer(process.env);
});

after(() => {
  process.env.PATH = savedPath;
  process.env.HOME = savedHome;
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

/* ───────────────────────────── arm 1 — the keychain ───────────────────────────── */

describe("arm 1 — `morning link` under a temporary HOME never reaches the keychain", () => {
  it("the token lands in the file store and `security` is never run", { skip: darwinOnly }, () => {
    const home = tempDir("morning-fence-home-");
    const mhome = tempDir("morning-fence-mhome-");
    const env = childEnv({ HOME: home, MORNING_HOME: mhome });
    assertFakesAnswer(env);
    resetLogs();

    const token = `stwin_${"0123456789abcdef".repeat(2)}`;
    const r = spawnSync(process.execPath, [
      CLI, "link", "--token", token, "--workspace", "ws-x", "--api", "http://127.0.0.1:9/functions/v1",
    ], { env, encoding: "utf8", timeout: 30_000 });

    assert.equal(r.status, 0, `link exited ${r.status}: ${r.stderr}`);
    assert.equal(readLog("security"), "", "a temp-HOME `morning link` ran `security` — that is the founder's login keychain");
    const stored = join(mhome, "cli.token.ws-x");
    assert.ok(existsSync(stored), `the token is not in the file store at ${stored}`);
    assert.equal(readFileSync(stored, "utf8").trim(), token);
    const meta = JSON.parse(readFileSync(join(mhome, "cloud.json"), "utf8"));
    assert.equal(meta.credential_store, "file");
  });
});

describe("arm 1b — credentialStoreMode: the default moves, the seam does not", () => {
  it("a temp HOME with the store unset is the file store; forced keychain is still keychain", async () => {
    const { credentialStoreMode } = await import("../lib/credential-store.js");
    const home = tempDir("morning-fence-home-");
    process.env.HOME = home;
    try {
      assert.equal(credentialStoreMode({}), "file", "a temporary HOME defaulted to the real keychain");
      assert.equal(credentialStoreMode({ MORNING_CREDENTIAL_STORE: "keychain" }), "keychain",
        "the explicit keychain seam three tests rely on was taken away");
      assert.equal(credentialStoreMode({ MORNING_CREDENTIAL_STORE: "file" }), "file");
    } finally {
      process.env.HOME = savedHome;
    }
  });

  it("the real HOME with a temp MORNING_HOME is the file store; without it, the platform default", { skip: darwinOnly }, async () => {
    const { credentialStoreMode } = await import("../lib/credential-store.js");
    // A pure read: credentialStoreMode only realpaths HOME. Nothing is written.
    process.env.HOME = userInfo().homedir;
    try {
      const mhome = tempDir("morning-fence-mhome-");
      assert.equal(credentialStoreMode({ MORNING_HOME: mhome }), "file",
        "a MORNING_HOME under the temp root defaulted to the real keychain");
      assert.equal(credentialStoreMode({ MORNING_HOME: realpathSync(mhome) }), "file");
      assert.equal(credentialStoreMode({}), "keychain", "the real account's default must stay the keychain");
      assert.equal(credentialStoreMode({ MORNING_HOME: mhome, MORNING_CREDENTIAL_STORE: "keychain" }), "keychain");
    } finally {
      process.env.HOME = savedHome;
    }
  });
});

/* ───────────────────────────── arm 2 — launchd, through the CLI ───────────────────────────── */

describe("arm 2 — `morning watch install` under a temporary HOME registers nothing", () => {
  it("no bootstrap/load/enable/kickstart, a non-zero exit, and stderr names the temp HOME", { skip: darwinOnly }, () => {
    const home = tempDir("morning-fence-home-");
    // Linked in file mode with a live token, as a-cloud-credential-is-named-before-it-dies links.
    mkdirSync(join(home, ".morning"), { recursive: true, mode: 0o700 });
    const now = Date.now();
    writeFileSync(join(home, ".morning", "cloud.json"), `${JSON.stringify({
      workspace_id: "ws-fence",
      api_base: "http://127.0.0.1:9/functions/v1",
      credential_store: "file",
      linked_at: new Date(now - DAY).toISOString(),
      token_expires_at: new Date(now + 20 * DAY).toISOString(),
    }, null, 2)}\n`, { mode: 0o600 });
    writeFileSync(join(home, ".morning", "cli.token.ws-fence"), `stwin_${"a1".repeat(16)}\n`, { mode: 0o600 });
    const repo = seedRepo(home);

    const env = childEnv({ HOME: home, MORNING_HOME: undefined });
    assertFakesAnswer(env);
    resetLogs();

    const r = spawnSync(process.execPath, [CLI, "watch", "install", "--repo", repo], {
      env, encoding: "utf8", timeout: 30_000, cwd: repo,
    });

    const lc = readLog("launchctl");
    assert.doesNotMatch(lc, /^(bootstrap|load|enable|kickstart)\b/m,
      `a temp-HOME install registered a launchd job:\n${lc}`);
    assert.notEqual(r.status, 0, `exit 0 — stdout:\n${r.stdout}`);
    assert.ok(r.stderr.includes(home) || r.stderr.includes(realpathSync(home)),
      `stderr does not name the temporary HOME ${home}:\n${r.stderr}`);
    assert.match(r.stderr, /no launchd job was registered/i);
    assert.equal(existsSync(join(home, "Library", "LaunchAgents")), false, "a plist was written");
  });
});

/* ───────────────────────────── arm 3 — the seams ───────────────────────────── */

function fakeLaunchctlFn(calls) {
  let loaded = false;
  return (args) => {
    calls.push(args.join(" "));
    if (args[0] === "bootstrap") loaded = true;
    if (args[0] === "print" && loaded) {
      return { ok: true, status: 0, stdout: `state = running\npid = ${process.pid}\n`, stderr: "" };
    }
    if (args[0] === "print" || args[0] === "list") return { ok: false, status: 113, stdout: "", stderr: "not found" };
    return { ok: true, status: 0, stdout: "", stderr: "" };
  };
}

function fakeSystemctlFn(calls) {
  let started = false;
  return (args) => {
    calls.push(args.join(" "));
    if (args.includes("restart")) started = true;
    if (args.includes("show")) {
      return {
        ok: true, status: 0, stderr: "",
        stdout: started
          ? `LoadState=loaded\nActiveState=active\nSubState=running\nMainPID=${process.pid}\nUnitFileState=enabled\n`
          : "LoadState=not-found\nActiveState=inactive\nSubState=dead\nMainPID=0\n",
      };
    }
    return { ok: true, status: 0, stdout: "", stderr: "" };
  };
}

const WORKABLE = { verdict: "workable", findings: [] };
const noLinger = () => ({ ok: true, status: 0, stdout: "yes\n", stderr: "" });

describe("arm 3 — an injected supervisor installs exactly as before; the default one is fenced", () => {
  it("CONTROL installWatchAgent with an injected launchctl and a temp HOME still installs", async () => {
    const { installWatchAgent } = await import("../lib/watch.js");
    const home = tempDir("morning-fence-home-");
    const repo = seedRepo(home);
    process.env.HOME = home;
    try {
      const calls = [];
      const r = installWatchAgent({ repo, launchctl: fakeLaunchctlFn(calls), target: WORKABLE });
      assert.equal(r.ok, true, r.error);
      assert.equal(r.action, "installed");
      assert.ok(existsSync(r.plist), "the plist was not written");
      assert.ok(calls.some((c) => c.startsWith("bootstrap ")), calls.join("\n"));
    } finally {
      process.env.HOME = savedHome;
    }
  });

  it("CONTROL installSystemdWatchUnit on linux with an injected systemctl and a temp HOME still installs", async () => {
    const { installSystemdWatchUnit } = await import("../lib/watch.js");
    const home = tempDir("morning-fence-home-");
    const repo = seedRepo(home);
    process.env.HOME = home;
    try {
      const calls = [];
      const unitDir = join(home, ".config", "systemd", "user");
      const r = installSystemdWatchUnit({
        repo, platform: "linux", systemctl: fakeSystemctlFn(calls), loginctl: noLinger,
        unitDir, logPath: join(home, "watch.log"), target: WORKABLE, settle: { budgetMs: 0 },
      });
      assert.equal(r.ok, true, r.error);
      assert.equal(r.action, "installed");
      assert.ok(existsSync(r.unit_path), "the unit was not written");
      assert.ok(calls.some((c) => c.includes("enable")), calls.join("\n"));
    } finally {
      process.env.HOME = savedHome;
    }
  });

  it("installWatchAgent with the DEFAULT launchctl and a temp HOME refuses before any spawn or write", { skip: darwinOnly }, async () => {
    const { installWatchAgent } = await import("../lib/watch.js");
    assertFakesAnswer(process.env);
    resetLogs();
    const home = tempDir("morning-fence-home-");
    const repo = seedRepo(home);
    process.env.HOME = home;
    try {
      const r = installWatchAgent({ repo, target: WORKABLE });
      assert.equal(readLog("launchctl"), "", "the default launchctl was spawned under a temp HOME");
      assert.equal(r.ok, false);
      assert.equal(r.action, "refused");
      assert.equal(r.changed, false);
      assert.ok(r.error.includes(home), r.error);
      assert.match(r.error, /no launchd job was registered/i);
      assert.equal(existsSync(r.plist), false, "the plist was written");
    } finally {
      process.env.HOME = savedHome;
    }
  });

  it("installSystemdWatchUnit with the DEFAULT systemctl and a temp HOME refuses before any spawn or write", async () => {
    const { installSystemdWatchUnit } = await import("../lib/watch.js");
    assertFakesAnswer(process.env);
    resetLogs();
    const home = tempDir("morning-fence-home-");
    const repo = seedRepo(home);
    process.env.HOME = home;
    try {
      const unitDir = join(home, ".config", "systemd", "user");
      const r = installSystemdWatchUnit({
        repo, platform: "linux", loginctl: noLinger, unitDir, logPath: join(home, "watch.log"),
        target: WORKABLE, settle: { budgetMs: 0 },
      });
      assert.equal(readLog("systemctl"), "", "the default systemctl was spawned under a temp HOME");
      assert.equal(r.ok, false);
      assert.equal(r.action, "refused");
      assert.equal(r.changed, false);
      assert.ok(r.error.includes(home), r.error);
      assert.match(r.error, /no systemd (job|unit) was registered/i);
      assert.equal(existsSync(r.unit_path), false, "the unit was written");
    } finally {
      process.env.HOME = savedHome;
    }
  });

  it("the default seam refuses a temp MORNING_HOME the install would render, naming it", async () => {
    const { installWatchAgent } = await import("../lib/watch.js");
    assertFakesAnswer(process.env);
    resetLogs();
    const home = tempDir("morning-fence-home-");
    const mhome = tempDir("morning-fence-mhome-");
    const repo = seedRepo(home);
    process.env.HOME = home;
    try {
      const r = installWatchAgent({ repo, target: WORKABLE, env: { MORNING_HOME: mhome } });
      assert.equal(readLog("launchctl"), "");
      assert.equal(r.action, "refused");
      assert.ok(r.error.includes(mhome), r.error);
    } finally {
      process.env.HOME = savedHome;
    }
  });
});

/* ───────────────────────────── arm 4 — the keychain seam, repo-wide ───────────────────────────── */

const FORCES_KEYCHAIN = /MORNING_CREDENTIAL_STORE["']?\s*[:=]\s*["'`]keychain["'`]/;
const FAKES_SECURITY = /join\([^()]*,\s*["'`]security["'`]\)/;
const TOUCHES_PATH = /\bPATH\b/;

/** Every test file that forces the keychain store must put a fake named `security` on PATH. */
function keychainSeamOffenders(dir) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith(".test.js")) continue;
    const src = readFileSync(join(dir, name), "utf8");
    if (!FORCES_KEYCHAIN.test(src)) continue;
    if (!FAKES_SECURITY.test(src) || !TOUCHES_PATH.test(src)) out.push(name);
  }
  return out;
}

describe("arm 4 — no test forces the keychain without a fake `security` on PATH", () => {
  it("every test/*.test.js that sets MORNING_CREDENTIAL_STORE to keychain writes a fake `security`", () => {
    const forcing = readdirSync(HERE).filter((n) => n.endsWith(".test.js")
      && FORCES_KEYCHAIN.test(readFileSync(join(HERE, n), "utf8")));
    assert.ok(forcing.length >= 3, `the scan found only ${forcing.length} keychain-forcing files — it went blind`);
    assert.deepEqual(keychainSeamOffenders(HERE), []);
  });

  it("PLANTED — a file forcing keychain with no fake is named; adding the fake clears it", () => {
    const dir = tempDir("morning-fence-scan-");
    const forcing = `const r = storeCliToken("w", "t", { ...process.env, MORNING_CREDENTIAL_STORE: "keychain" });\n`;
    writeFileSync(join(dir, "bad.test.js"), forcing);
    writeFileSync(join(dir, "good.test.js"),
      `const fake = join(sandbox, "security");\nprocess.env.PATH = sandbox + ":" + process.env.PATH;\n${forcing}`);
    writeFileSync(join(dir, "unrelated.test.js"), `process.env.MORNING_CREDENTIAL_STORE = "file";\n`);
    assert.deepEqual(keychainSeamOffenders(dir), ["bad.test.js"]);
  });
});
