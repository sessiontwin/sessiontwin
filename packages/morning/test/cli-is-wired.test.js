/**
 * THE COMMANDS MORNING ADVERTISES ARE CONNECTED TO SOMETHING.
 *
 * This package's documented defect class is a correct mechanism that no caller
 * reaches. Two instances shipped in the CLI itself, and no test anywhere in the
 * repository mentioned `executorUri` or ran `morning fleet status`:
 *
 *   `morning run`           never passed `executorUri`; `runMission` requires it
 *                           ("refuse silent Claude fallback"). EVERY invocation
 *                           exited 1 at `doctor` — the product's headline command
 *                           could not execute a mission. Worse, it failed AFTER
 *                           `recordRun()` spent a free run and after the repo had
 *                           been given contract.json, stwin.policy.json,
 *                           .claude/settings.json, .stwin/ and a started mission.
 *                           Three attempts exhaust a founder's month.
 *   `morning fleet status`  advertised in `morning help`, threw
 *                           `ReferenceError: stwin is not defined` — the import
 *                           was simply absent.
 *
 * So the guards are two: the specific behaviours, and the general one — every
 * command the help text names is reached without a wiring crash. A wiring
 * failure is `ReferenceError` / `is not a function` / `Cannot read properties of
 * undefined`, and it is categorically different from a command that runs and
 * refuses. Refusing is a product decision; crashing is a missing wire.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync, existsSync, symlinkSync, linkSync, cpSync, copyFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const MORNING_BIN = join(HERE, "..", "bin", "morning.js");
const FIXTURE = join(HERE, "..", "demo", "fixture");

const dirs = [];
function tmp(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

/** A repo with the demo fixture, and a $HOME nothing outside this test shares. */
function sandbox(name) {
  const repo = tmp(`cli-${name}-repo-`);
  const home = tmp(`cli-${name}-home-`);
  execFileSync("git", ["init", "-q"], { cwd: repo, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "cli@test.invalid"], { cwd: repo, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "CLI Test"], { cwd: repo, stdio: "ignore" });
  cpSync(FIXTURE, repo, { recursive: true });
  execFileSync("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
  execFileSync("git", ["commit", "-q", "-m", "fixture"], { cwd: repo, stdio: "ignore" });
  return { repo, home };
}

/**
 * A PATH with `node`, `git`, `python3` and `which` — and no agent CLI.
 *
 * Narrowed on purpose: the defect under test is morning's wiring, not which
 * tools this laptop happens to have. But narrowing it is where the first draft
 * of this file went wrong, and the mistake is worth keeping written down.
 *
 * `lib/which.js` shells out to the `which` BINARY, which lives in `/usr/bin`.
 * Setting PATH to node's own directory therefore broke `which` itself, so
 * `detectWorkerTools()` returned `[]` — and "no agent CLI is installed" passed
 * for the reason "the instrument could not run". That is rule 13's exact shape:
 * a gate that silently passes is worse than no gate, because it licenses the
 * claim. `assertPathIsHonest` below is what makes the narrowing measurable
 * rather than assumed.
 */
function toolFreePath() {
  const bin = tmp("cli-path-");
  symlinkSync(process.execPath, join(bin, "node"));
  return `${bin}:/usr/bin:/bin`;
}

/**
 * Prove the narrowed PATH means what the tests below assume: the instrument
 * works, and none of the four agent CLIs is reachable through it.
 */
function assertPathIsHonest(path) {
  const w = spawnSync("which", ["node"], { encoding: "utf8", env: { ...process.env, PATH: path } });
  assert.equal(w.status, 0, `HARNESS FAILURE: \`which\` cannot run under PATH=${path} — "no tools found" would be meaningless`);
  assert.match(w.stdout.trim(), /node$/, "HARNESS FAILURE: `which node` found nothing");
  for (const tool of ["claude", "codex", "cursor", "gemini"]) {
    const r = spawnSync("which", [tool], { encoding: "utf8", env: { ...process.env, PATH: path } });
    assert.notEqual(r.status, 0, `HARNESS FAILURE: ${tool} is reachable on the narrowed PATH — this is not a tool-free machine`);
  }
}

/** Run the real CLI under a controlled PATH and a private $HOME. */
/**
 * A `node` in a directory of its own — only for the cases whose premise is
 * that a tool is ABSENT.
 *
 * `lib/which.js` searches `dirname(execPath)` and `$HOME/.local/bin` as well
 * as PATH, deliberately: under launchd a worker gets a minimal PATH and
 * `claude` is usually linked beside the node launchd spawned. `morning()`
 * already sandboxes HOME, so that half is covered — but it spawns the real
 * node, whose directory here also contains `claude`. TOOL_FREE_PATH therefore
 * hid claude from PATH and execPath handed it straight back, and W3 was green
 * only on machines whose node has no agent CLI beside it.
 *
 * A HARD link, not a symlink: node resolves a symlinked argv[0] back to its
 * real path, so the child's `process.execPath` would still be the nvm bin.
 * Where a hard link is refused, a COPY of the binary. Hard links need one
 * filesystem, and Linux's fs.protected_hardlinks (on by default) refuses
 * EPERM to link a file the caller does not own — which is every CI user
 * whose node was installed by root. The first version of this function
 * then fell back to process.execPath and ran the weaker test: measured
 * 2026-10-20 as uid 65534 with node in /opt/node22/bin, where `claude` sits
 * beside it, W3 went red with `the refusal names what is missing` because
 * the "absent" claude was found beside node. A machine-dependent pass is the
 * trap this file already documents for `which` itself, so there is no third
 * fallback: if neither a link nor a copy can be made, that is a HARNESS
 * failure, not a quieter test.
 *
 * Scoped, not global: W4/W5 want a present executor, and isolating them too
 * would change what they measure.
 */
let ISOLATED_NODE = null;
function isolatedNode() {
  if (ISOLATED_NODE) return ISOLATED_NODE;
  const link = join(tmp("cli-node-"), "node");
  try {
    linkSync(process.execPath, link);
  } catch (linkErr) {
    try {
      copyFileSync(process.execPath, link);
      chmodSync(link, 0o755);
    } catch (copyErr) {
      throw new Error(`HARNESS FAILURE: cannot place a node with nothing beside it — hard link: ${linkErr.code},`
        + ` copy: ${copyErr.code}. W3's "no agent CLI" would be measured against ${dirname(process.execPath)}`);
    }
  }
  ISOLATED_NODE = link;
  return ISOLATED_NODE;
}

function morning(args, { home, repo, path = null, env = {}, isolateNode = false } = {}) {
  const r = spawnSync(isolateNode ? isolatedNode() : process.execPath, [MORNING_BIN, ...args], {
    cwd: repo,
    encoding: "utf8",
    timeout: 120_000,
    env: {
      ...process.env,
      HOME: home,
      PATH: path || TOOL_FREE_PATH,
      MORNING_CREDENTIAL_STORE: "file",
      NO_COLOR: "1",
      ...env,
    },
  });
  return {
    status: r.status,
    signal: r.signal,
    out: `${r.stdout || ""}${r.stderr || ""}`,
    // Rule 5: a CLI that never started and a CLI that misbehaved leave the same
    // empty directory. `spawnSync` reporting no status at all is a harness fact.
    ran: r.status !== null || r.signal !== null,
  };
}

/** The shapes that mean "nobody connected this", never "the product refused". */
const WIRING_CRASH = /ReferenceError|is not a function|Cannot read properties of (undefined|null)|is not defined|ERR_MODULE_NOT_FOUND/;

let TOOL_FREE_PATH;

describe("the CLI is wired — every advertised command reaches its mechanism", () => {
  let box;
  before(() => {
    TOOL_FREE_PATH = toolFreePath();
    assertPathIsHonest(TOOL_FREE_PATH);
    box = sandbox("wired");
  });
  after(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

  it("W1 `morning fleet status` reaches stwin instead of throwing ReferenceError", () => {
    const r = morning(["fleet", "status"], box);
    assert.equal(r.ran, true, "HARNESS FAILURE: the CLI never started");
    // The DISTINGUISHING observable. Before the missing import this said
    // `ReferenceError: stwin is not defined`; now it reaches stwin, which
    // correctly reports that this repo has no fleet manifest.
    assert.doesNotMatch(r.out, WIRING_CRASH, `wiring crash, not a refusal:\n${r.out}`);
    assert.match(r.out, /fleet/i, `the command must actually say something about a fleet:\n${r.out}`);
  });

  it("W2 every command `morning help` advertises is reachable without a wiring crash", () => {
    const help = morning(["help"], box);
    assert.equal(help.ran, true, "HARNESS FAILURE: help did not run");

    // Read the advertised commands out of the help text itself, so a command
    // added to the help and to nothing else is caught by this test rather than
    // by a customer. Pinning a hand-written list here would guard the list.
    const advertised = new Set();
    for (const line of help.out.split("\n")) {
      const m = /^\s{2,}morning\s+([a-z-]+)(?:\s+([a-z-]+))?/.exec(line);
      if (!m) continue;
      advertised.add(m[2] && !m[2].startsWith("-") ? `${m[1]} ${m[2]}` : m[1]);
    }
    // The harness must be able to say it found nothing (rule 5): an empty set
    // would make every assertion below vacuously true.
    assert.ok(advertised.size >= 5, `HARNESS FAILURE: parsed ${advertised.size} commands from help:\n${help.out}`);

    // Commands that would spend money, spawn a model, or block forever are
    // exercised through their own refusal path instead of being run for real.
    const skip = new Set(["demo", "watch", "run", "fleet", "upgrade"]);
    const crashed = [];
    for (const cmd of advertised) {
      if (skip.has(cmd)) continue;
      const r = morning(cmd.split(" "), box);
      if (!r.ran) { crashed.push(`${cmd}: HARNESS FAILURE — never started`); continue; }
      if (WIRING_CRASH.test(r.out)) crashed.push(`${cmd}: ${r.out.split("\n").find((l) => WIRING_CRASH.test(l))}`);
    }
    assert.deepEqual(crashed, [], `advertised commands that are not connected:\n${crashed.join("\n")}`);
  });
});

describe("`morning run` names its executor, and refuses before it charges", () => {
  before(() => {
    TOOL_FREE_PATH = toolFreePath();
    assertPathIsHonest(TOOL_FREE_PATH);
  });
  after(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

  it("W3 with no agent CLI on the machine it refuses — writing nothing and charging nothing", () => {
    const box = sandbox("no-tools");
    const r = morning(["run", "fix divide()"], { ...box, isolateNode: true });

    assert.equal(r.ran, true, "HARNESS FAILURE: the CLI never started");
    assert.notEqual(r.status, 0, "a mission with no tool to run it must not succeed");
    assert.doesNotMatch(r.out, WIRING_CRASH, `wiring crash, not a refusal:\n${r.out}`);
    assert.match(r.out, /no agent CLI/i, "the refusal names what is missing");
    assert.match(r.out, /install one/i, "and names the way out (rule 7)");

    // FAIL BEFORE YOU CHARGE. These are the observables that separate the fixed
    // ordering from the broken one — the old code refused with exactly the same
    // exit code, having already done all of this.
    assert.equal(existsSync(join(box.repo, "contract.json")), false, "no contract written");
    assert.equal(existsSync(join(box.repo, "stwin.policy.json")), false, "no policy written");
    assert.equal(existsSync(join(box.repo, ".stwin")), false, "no mission started");
    assert.equal(existsSync(join(box.repo, ".claude")), false, "no hooks installed");
    assert.equal(
      existsSync(join(box.home, ".morning", "state.json")), false,
      "a refusal must not spend one of the operator's free runs",
    );
  });

  it("W4 an executor the machine does not have is refused BY NAME — never silently swapped for Claude", () => {
    const box = sandbox("wrong-tool");
    const r = morning(["run", "fix divide()", "--executor", "cli://codex"], box);

    assert.equal(r.ran, true, "HARNESS FAILURE: the CLI never started");
    assert.notEqual(r.status, 0);
    // §25 vendor neutrality. The old gate was hardcoded to "Claude Code CLI",
    // so a machine that had asked for Codex was told to install Claude.
    assert.match(r.out, /Codex/i, "the refusal names the tool that was actually asked for");
    assert.doesNotMatch(r.out, /install claude/i, "and must not redirect the operator to a different vendor");
    assert.equal(existsSync(join(box.home, ".morning", "state.json")), false, "nothing charged");
  });

  it("W5 CONTROL a named, present executor gets PAST the gate — the fix is not a blanket refusal", () => {
    // The control for W3/W4 (rule 4). Without it, `die()` at the top of the
    // command would satisfy every assertion above while making `morning run`
    // permanently impossible — which is the bug, not the fix.
    //
    // `node` is the one executable guaranteed present, and `cli://script` is the
    // executor it backs. Reaching the mission is the observable; the scripted
    // executor is demo-only, so what happens after the gate is not this test's
    // business.
    const box = sandbox("control");
    const r = morning(["run", "fix divide()", "--executor", "cli://script", "--no-cloud"], box);

    assert.equal(r.ran, true, "HARNESS FAILURE: the CLI never started");
    assert.doesNotMatch(r.out, WIRING_CRASH, `wiring crash:\n${r.out}`);
    assert.doesNotMatch(r.out, /no agent CLI|not ready for/i, `refused at the executor gate it should have passed:\n${r.out}`);
    assert.match(r.out, /Morning run/, "the command announced the mission");
    assert.match(r.out, /tool cli:\/\/script/, "and named the tool it resolved");
    // It got far enough to charge and to set the mission up — which is exactly
    // what W3 proves does NOT happen when the gate refuses.
    assert.equal(
      existsSync(join(box.home, ".morning", "state.json")), true,
      "a run that starts does spend a run — the charge follows the gate, not the other way round",
    );
    assert.equal(existsSync(join(box.repo, "contract.json")), true, "the mission was really set up");
  });
});
