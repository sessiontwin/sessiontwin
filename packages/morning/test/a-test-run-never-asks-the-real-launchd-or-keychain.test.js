/**
 * A TEST RUN NEVER ASKS THE REAL LAUNCHD OR KEYCHAIN.
 *
 * `a-test-home-never-reaches-the-real-keychain-or-launchd.test.js` fenced the two
 * WRITES: an isolated-home `watch install` registers nothing, an isolated-home
 * `link` stores nothing in the login keychain. The READS were still open. Loop
 * round 4 put a logging `launchctl` and `security` first on PATH and ran the
 * whole suite (`MORNING_CREDENTIAL_STORE=file npm test`, morning 6e7d8ab,
 * darwin 25.2.0, node 22.22.0): 38 calls, 16 to launchctl and 22 to security.
 *
 *   · `launchctl print gui/501/<label>` + `launchctl list <label>` — the
 *     default launchctl in `watchAgentStatus`, reached through `morning doctor`
 *     → doctorAll → workerChecks, from four test files whose HOME was a temp dir.
 *     launchd's gui/<uid> domain is the account's real one whatever HOME says,
 *     so the answer ("not loaded") was a fact about the founder's machine,
 *     presented as a fact about the test's.
 *   · `security find-generic-password … -s "Claude Code-credentials"` — the
 *     real `claude` CLI, spawned by the executor-start probe (`claude auth
 *     status`) and by session-learnings (`claude -p`), reading the founder's
 *     own Claude credential out of the login keychain.
 *
 * This file pins the launchd half where it lives (lib/watch.js): from an
 * isolated home — the same test `installWatchAgent` already refuses on,
 * `supervisorHomeRefusal`, reused and not copied — the DEFAULT launchctl is
 * never spawned. Status says so as a third state (`loaded: null`,
 * `launchctl_not_asked: true`, and a sentence), doctor renders it as UNKNOWN and
 * never as "not on shift", and uninstall does not fall through to
 * `launchctl unload`. An INJECTED launchctl is a seam and is never fenced.
 *
 * The keychain half is fixed in the callers (each test gets a fake `claude`),
 * and graded by the loop's done-when: the whole suite with logging fakes first
 * on PATH must leave the log empty. The CLI arm below drives `morning doctor`
 * with a fake `claude` and asserts neither logging fake ran.
 *
 * NOTHING REAL IS EVER CALLED. A fake `launchctl` and `security` sit at the
 * front of PATH; each answers `--whoami` with a sentinel and otherwise appends
 * its argv to a log and exits 1. Before any arm spawns anything, every name is
 * resolved through the arm's own env and must answer the sentinel.
 *
 * RED ON 6e7d8ab (measured 2026-10-08): every arm below except the CONTROL —
 * the launchctl log held `print gui/<uid>/…` and `list …`, `loaded` was
 * `false`, doctor said "no launchd worker for this repo", uninstall ran
 * `launchctl unload -w <plist>`, and `morning doctor` spawned both.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "..", "bin", "morning.js");

const made = [];
function tempDir(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  made.push(d);
  return d;
}

let FAKEBIN;
let CLAUDEBIN;
let LOGS;
const FAKED = ["launchctl", "security"];
const sentinel = (name) => `fake-${name}-never-asked`;
const logOf = (name) => join(LOGS, `${name}.log`);
const readLog = (name) => (existsSync(logOf(name)) ? readFileSync(logOf(name), "utf8") : "");
const resetLogs = () => { for (const n of [...FAKED, "claude"]) rmSync(logOf(n), { force: true }); };

function writeFakes() {
  FAKEBIN = tempDir("morning-ask-bin-");
  CLAUDEBIN = tempDir("morning-ask-claude-");
  LOGS = tempDir("morning-ask-logs-");
  for (const name of FAKED) {
    writeFileSync(join(FAKEBIN, name), `#!/bin/sh
[ "$1" = "--whoami" ] && { echo ${sentinel(name)}; exit 0; }
printf '%s\\n' "$*" >> "${logOf(name)}"
exit 1
`, { mode: 0o755 });
  }
  // The executor the CLI arm's doctor probes: answers --version, is signed out.
  writeFileSync(join(CLAUDEBIN, "claude"), `#!/bin/sh
[ "$1" = "--whoami" ] && { echo ${sentinel("claude")}; exit 0; }
printf '%s\\n' "$*" >> "${logOf("claude")}"
[ "$1" = "--version" ] && { echo "0.0.0 (fake claude)"; exit 0; }
[ "$1" = "auth" ] && { echo '{"loggedIn":false}'; exit 1; }
exit 1
`, { mode: 0o755 });
}

/** Harness guard: each name, resolved through THIS env's PATH, must be the fake. */
function assertFakesAnswer(env, names = FAKED) {
  for (const name of names) {
    const r = spawnSync(name, ["--whoami"], { env, encoding: "utf8", timeout: 5_000 });
    assert.equal(String(r.stdout || "").trim(), sentinel(name),
      `HARNESS — \`${name}\` on this env's PATH is not the fake; aborting before the real one can be reached`);
  }
}

const saved = { PATH: process.env.PATH, HOME: process.env.HOME, MORNING_HOME: process.env.MORNING_HOME };
function restore(key) {
  if (saved[key] === undefined) delete process.env[key];
  else process.env[key] = saved[key];
}

before(() => {
  writeFakes();
  process.env.PATH = `${FAKEBIN}:${CLAUDEBIN}:${saved.PATH}`;
  assertFakesAnswer(process.env, [...FAKED, "claude"]);
});

after(() => {
  for (const k of Object.keys(saved)) restore(k);
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Run `fn` with HOME (and MORNING_HOME) pointed at fresh temp dirs. */
async function underTempHome(fn) {
  const home = tempDir("morning-ask-home-");
  const mhome = tempDir("morning-ask-mhome-");
  process.env.HOME = home;
  process.env.MORNING_HOME = mhome;
  try {
    return await fn({ home, mhome, repo: tempDir("morning-ask-repo-") });
  } finally {
    restore("HOME");
    restore("MORNING_HOME");
  }
}

const watch = () => import("../lib/watch.js");

describe("status from an isolated home: launchd is not asked, and the answer says so", () => {
  it("watchAgentStatus with the DEFAULT launchctl spawns nothing and reports loaded: null, not false", async () => {
    const { watchAgentStatus } = await watch();
    resetLogs();
    await underTempHome(({ home, repo }) => {
      const s = watchAgentStatus({ repo });
      assert.equal(readLog("launchctl"), "", "an isolated-home status asked the account's real launchd");
      assert.equal(s.loaded, null, "an unasked question is not 'not loaded'");
      assert.equal(s.launchctl_not_asked, true);
      assert.equal(s.launchctl_unavailable, false, "launchctl was not unavailable — it was deliberately not asked");
      assert.equal(s.pid, null);
      assert.match(s.evidence, /not asked/i);
      assert.ok(s.evidence.includes(home), `the evidence names the isolated HOME: ${s.evidence}`);
    });
  });

  it("CONTROL an INJECTED launchctl under a temp HOME is still asked — the seam is never fenced", async () => {
    const { watchAgentStatus } = await watch();
    resetLogs();
    await underTempHome(({ repo }) => {
      const calls = [];
      const lc = (args) => {
        calls.push(args.join(" "));
        return { ok: true, status: 0, stdout: "state = waiting\n", stderr: "" };
      };
      const s = watchAgentStatus({ repo, launchctl: lc });
      assert.ok(calls.some((c) => c.startsWith("print gui/")), calls.join("\n"));
      assert.equal(s.loaded, true);
      assert.notEqual(s.launchctl_not_asked, true);
      assert.equal(readLog("launchctl"), "");
    });
  });

  it("workerChecks (darwin, DEFAULT launchctl) renders it UNKNOWN with ok: false — never 'not on shift' as a fact", async () => {
    const { workerChecks } = await watch();
    const { checkState } = await import("../lib/doctor.js");
    resetLogs();
    await underTempHome(({ repo }) => {
      const checks = workerChecks(repo, { platform: "darwin", agents: [] });
      assert.equal(readLog("launchctl"), "", "doctor's worker row asked the account's real launchd");
      const shift = checks.find((c) => c.name === "Worker on shift");
      assert.ok(shift, checks.map((c) => c.name).join(", "));
      assert.equal(shift.ok, false);
      assert.ok(["skip", "warn"].includes(checkState(shift)), `state ${checkState(shift)}`);
      assert.match(shift.detail, /^UNKNOWN/);
      assert.match(shift.detail, /not asked/i);
      assert.doesNotMatch(shift.detail, /no launchd worker for this repo|NO LIVE PROCESS|off shift/,
        "an unasked launchd was reported as an observed absence");
    });
  });

  it("listWatchAgents({ probe: true }) with the DEFAULT launchctl spawns nothing", async () => {
    const { listWatchAgents, watchAgentLabel } = await watch();
    resetLogs();
    await underTempHome(({ home, repo }) => {
      const dir = join(home, "Library", "LaunchAgents");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${watchAgentLabel(repo)}.plist`), "<plist></plist>\n");
      const all = listWatchAgents({ probe: true, dir, assess: false });
      assert.equal(readLog("launchctl"), "", "a probing list asked the account's real launchd");
      assert.equal(all.length, 1);
      assert.equal(all[0].loaded, null);
    });
  });
});

describe("uninstall from an isolated home does not fall through to launchctl", () => {
  it("a plist under a temp HOME is removed with no `launchctl unload` and no `bootout`, and the result says launchd was not asked", async () => {
    const { uninstallWatchAgent, watchAgentPlistPath } = await watch();
    resetLogs();
    await underTempHome(async ({ repo }) => {
      const plist = watchAgentPlistPath(repo);
      mkdirSync(dirname(plist), { recursive: true });
      writeFileSync(plist, "<plist></plist>\n");
      const r = await uninstallWatchAgent({ repo });
      assert.equal(readLog("launchctl"), "",
        "an isolated-home uninstall spawned the default launchctl against the account's real domain");
      assert.equal(existsSync(plist), false, "the plist under the isolated home is still there");
      assert.equal(r.launchctl_not_asked, true);
      assert.match(r.detail, /launchd was not asked/i);
    });
  });
});

describe("`morning doctor` from an isolated home spawns neither launchctl nor security", () => {
  it("with a fake claude on PATH, the logging launchctl and security are never run", () => {
    const home = tempDir("morning-ask-cli-home-");
    const mhome = tempDir("morning-ask-cli-mhome-");
    const repo = tempDir("morning-ask-cli-repo-");
    const env = {
      ...process.env,
      PATH: `${FAKEBIN}:${CLAUDEBIN}:${saved.PATH}`,
      HOME: home,
      MORNING_HOME: mhome,
      MORNING_CREDENTIAL_STORE: "file",
      MORNING_DOCTOR_NO_NETWORK: "1",
      NODE_TEST_CONTEXT: "",
      NO_COLOR: "1",
    };
    assertFakesAnswer(env, [...FAKED, "claude"]);
    resetLogs();
    const r = spawnSync(process.execPath, [CLI, "doctor"], { cwd: repo, env, encoding: "utf8", timeout: 60_000 });
    const out = `${r.stdout || ""}${r.stderr || ""}`;
    assert.notEqual(r.status, null, `doctor did not exit: ${r.signal}\n${out}`);
    assert.equal(readLog("launchctl"), "", `\`morning doctor\` under a temp HOME asked the real launchd:\n${out}`);
    assert.equal(readLog("security"), "", `\`morning doctor\` under a temp HOME read the login keychain:\n${out}`);
    // The probe still ran — against the fake, which is what makes this arm mean something.
    assert.match(readLog("claude"), /^auth status$/m, `the executor-start probe never reached the fake claude:\n${out}`);
  });
});
