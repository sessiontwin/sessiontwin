/**
 * MEASURED 2026-08-27, running morning against its own repository — the first
 * governed mission SessionTwin attempted against its own code.
 *
 * `sessiontwin/contract.json` already existed (`fleet-ok → npm run build`). A
 * `--done-when` naming three specific test files was passed to `morning run`.
 * The CLI accepted it, said nothing, and ran a completely different contract:
 *
 *   morning/lib/run.js:335 (before this file)
 *     if (existsSync(join(repo, "contract.json")) && !force) return { ok: true, skipped: true };
 *
 * `doneWhen` was never read once `contract.json` existed. "Your done-when was
 * applied" and "your done-when was discarded" looked IDENTICAL to the operator
 * — nothing in the return value, the exit code, or the console said which one
 * happened. What actually caught it was `contractAlreadyMet()`, downstream in
 * stwin, refusing because the STALE contract's own outcome had already passed
 * — a guard against one shape of the consequence, not the cause: an old
 * contract that is currently FAILING would sail a swapped `doneWhen` straight
 * through a real participant launch and report a verdict about a command
 * nobody asked for.
 *
 * A second silent drop was found on the same incident: `bin/morning.js`'s
 * `run` command took `--force` on its argv and did nothing with it — only
 * `watch install` read it. The refusal this file proves now names `--force`
 * as its remedy, so the remedy has to actually work, or naming it is a lie
 * (rule 7 — a refusal you cannot act on is a dead end).
 *
 * THE DISTINGUISHING OBSERVABLE (rule 4): the `run` field morning actually
 * wrote into `contract.json`. "Silently discarded" and "silently applied" are
 * both invisible from the process exit code alone; only the file on disk (and,
 * for the CLI cases, the operator's own terminal text) tells them apart.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { ensureInit, runMission } from "../lib/run.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const MORNING_BIN = join(ROOT, "bin", "morning.js");

const made = [];
function tempDir(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  made.push(d);
  return d;
}

/** A guaranteed-false command, so neither `stwin init`'s own "already
 * satisfied" precondition nor `contractAlreadyMet()` downstream can fire for
 * reasons unrelated to what this file is proving. */
const OLD_DONE_WHEN = "false";
const NEW_DONE_WHEN = "test -f /nonexistent-marker-for-morning-tests";

/** A git repo whose `contract.json` already names `OLD_DONE_WHEN`. */
function seedRepo(prefix = "morning-donewhen-swallow-") {
  const repo = tempDir(prefix);
  execFileSync("git", ["init", "-q", "."], { cwd: repo, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@morning.dev"], { cwd: repo, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "morning test"], { cwd: repo, stdio: "ignore" });
  writeFileSync(join(repo, "f.txt"), "x\n");
  execFileSync("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
  execFileSync("git", ["commit", "-qm", "seed"], { cwd: repo, stdio: "ignore" });
  writeFileSync(join(repo, "contract.json"), `${JSON.stringify({
    version: 1,
    constraints: [],
    invariants: [],
    outcomes: [{ id: "done-when", run: OLD_DONE_WHEN }],
    independence: "required",
    maxRepairs: 3,
  }, null, 2)}\n`);
  return repo;
}

function contractRun(repo) {
  return JSON.parse(readFileSync(join(repo, "contract.json"), "utf8")).outcomes?.[0]?.run;
}

describe("a --done-when against an existing contract.json is surfaced, not swallowed", () => {
  let prevHome;
  let home;

  before(() => {
    prevHome = process.env.HOME;
    home = tempDir("morning-donewhen-swallow-home-");
    process.env.HOME = home;
  });

  after(() => {
    process.env.HOME = prevHome;
    for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  describe("ensureInit — the unit under repair", () => {
    it("a requested done_when that disagrees with the existing contract refuses, and names --force as the remedy", () => {
      const repo = seedRepo();
      const r = ensureInit(repo, { doneWhen: NEW_DONE_WHEN, requested: true, provenance: "local" });

      assert.equal(r.ok, false, "the mismatch must be a refusal, not a silent skip");
      // A refusal you cannot act on is a dead end.
      assert.ok(r.blocked?.missing && r.blocked?.why && r.blocked?.do, `no blocked block: ${JSON.stringify(r)}`);
      assert.match(r.blocked.do, /--force/, "the remedy must name --force");
      assert.match(r.blocked.why, /never applied|never called/i);
      // The distinguishing observable: nothing was rewritten.
      assert.equal(contractRun(repo), OLD_DONE_WHEN, "the stale contract must be left exactly as it was");
    });

    it("the identical done_when the contract already runs is a silent skip — nothing was lost", () => {
      const repo = seedRepo();
      const r = ensureInit(repo, { doneWhen: OLD_DONE_WHEN, requested: true, provenance: "local" });
      assert.equal(r.ok, true);
      assert.equal(r.skipped, true);
      assert.equal(r.blocked, undefined, "nothing to refuse — the operator got what they asked for");
    });

    it("an UNrequested done_when (the DEFAULT_DONE_WHEN fallback) never refuses — nobody asked for anything", () => {
      // This is the ordinary, unremarkable case every existing caller relies
      // on: a mission with no opinion about done_when at all, against a repo
      // that already has a contract. `requested: false` is what tells
      // `ensureInit` this is the fallback and not an operator's own ask.
      const repo = seedRepo();
      const r = ensureInit(repo, { doneWhen: "python3 -m unittest discover -s tests -t . -q", requested: false, provenance: "local" });
      assert.equal(r.ok, true);
      assert.equal(r.skipped, true);
      assert.equal(r.blocked, undefined);
      assert.equal(contractRun(repo), OLD_DONE_WHEN, "unchanged, as it always was for this case");
    });

    it("--force bypasses the refusal AND actually rewrites the contract — the remedy is real", () => {
      const repo = seedRepo();
      const refused = ensureInit(repo, { doneWhen: NEW_DONE_WHEN, requested: true, provenance: "local" });
      assert.equal(refused.ok, false, "precondition: this would have refused without --force");

      const forced = ensureInit(repo, { doneWhen: NEW_DONE_WHEN, requested: true, force: true, provenance: "local" });
      assert.equal(forced.ok, true, forced.error);
      assert.equal(contractRun(repo), NEW_DONE_WHEN, "the contract must now run what was asked for");
    });
  });

  describe("runMission is the choke point — a caller cannot forget the gate", () => {
    it("a local --done-when against an existing contract stops at phase 'init' with a nameable remedy", async () => {
      // NOT `demo: true` — the demo participant ALWAYS force-inits (see the
      // `force: demo || …` in `runMission`, unchanged by this fix and correct:
      // the proof harness needs a contract it controls, every time). That
      // would bypass the very check this test exists to prove, and silently —
      // the demo path is not where an operator's own `--done-when` travels.
      // `cli://script` + `demo:false` is `runMission`'s ordinary local path
      // with a resolvable executor and nothing else stubbed.
      const repo = seedRepo();
      const out = await runMission({
        repo, goal: "prove the swallow is fixed", doneWhen: NEW_DONE_WHEN,
        executorUri: "cli://script", demo: false, cloud: false,
      });
      assert.equal(out.ok, false);
      assert.equal(out.phase, "init", `must stop BEFORE hooks or a mission start: ${JSON.stringify(out)}`);
      assert.ok(out.blocked?.do, "the operator needs to know what to do");
      assert.match(out.blocked.do, /--force/);
      assert.equal(contractRun(repo), OLD_DONE_WHEN, "the stale contract is untouched");
      // Nothing downstream of init was reached either — no mission was ever
      // begun against the wrong contract.
      assert.equal(existsSync(join(repo, ".stwin", "events.jsonl")), false);
    });

    it("the same call with force:true proceeds past init, carrying the new done_when", async () => {
      const repo = seedRepo();
      const out = await runMission({
        repo, goal: "prove force works", doneWhen: NEW_DONE_WHEN, force: true,
        demo: true, cloud: false,
      });
      assert.notEqual(out.phase, "init", `force must get past init: ${JSON.stringify(out)}`);
      assert.equal(contractRun(repo), NEW_DONE_WHEN, "the contract now runs what --force asked for");
    });
  });
});

describe("the real CLI output an operator sees (bin/morning.js run)", () => {
  const dirs = [];
  function tmp(prefix) {
    const d = mkdtempSync(join(tmpdir(), prefix));
    dirs.push(d);
    return d;
  }

  function sandbox(name) {
    const repo = tmp(`cli-donewhen-${name}-repo-`);
    const home = tmp(`cli-donewhen-${name}-home-`);
    execFileSync("git", ["init", "-q"], { cwd: repo, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "cli@test.invalid"], { cwd: repo, stdio: "ignore" });
    execFileSync("git", ["config", "user.name", "CLI Test"], { cwd: repo, stdio: "ignore" });
    writeFileSync(join(repo, "f.txt"), "x\n");
    execFileSync("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
    execFileSync("git", ["commit", "-q", "-m", "seed"], { cwd: repo, stdio: "ignore" });
    writeFileSync(join(repo, "contract.json"), `${JSON.stringify({
      version: 1,
      constraints: [],
      invariants: [],
      outcomes: [{ id: "done-when", run: OLD_DONE_WHEN }],
      independence: "required",
      maxRepairs: 3,
    }, null, 2)}\n`);
    return { repo, home };
  }

  /* A fake `security`, first on PATH. The stwin run behind `--force` asks the
   * login keychain for "Claude Code-credentials" before it launches a participant
   * (stwin src/inject-claude-oauth.js), whatever HOME says — loop round 4
   * measured this file doing it twice. This one has no such item, which is what
   * `security` says on a machine with no Claude sign-in (exit 44). */
  let fakeSecurityDir = null;
  function fakeSecurityPath() {
    if (!fakeSecurityDir) {
      fakeSecurityDir = tmp("cli-donewhen-fake-security-");
      writeFileSync(join(fakeSecurityDir, "security"), `#!/bin/sh
[ "$1" = "find-generic-password" ] && exit 44
exit 1
`, { mode: 0o755 });
    }
    return `${fakeSecurityDir}:${process.env.PATH}`;
  }

  function morning(args, { home, repo }) {
    const r = spawnSync(process.execPath, [MORNING_BIN, ...args], {
      cwd: repo,
      encoding: "utf8",
      timeout: 120_000,
      env: {
        ...process.env,
        HOME: home,
        // node + git + which is all `morning run --executor cli://script`
        // needs to reach (and refuse past) the gate this file is proving —
        // behind a fake `security`, so the keychain is not.
        PATH: fakeSecurityPath(),
        MORNING_CREDENTIAL_STORE: "file",
        NO_COLOR: "1",
      },
    });
    return { status: r.status, out: `${r.stdout || ""}${r.stderr || ""}` };
  }

  after(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

  it("`morning run --done-when` against an existing contract.json refuses, on the operator's own terminal", () => {
    const box = sandbox("refuse");
    const r = morning(
      ["run", "prove the swallow is fixed", "--executor", "cli://script", "--no-cloud", "--done-when", NEW_DONE_WHEN],
      box,
    );
    assert.notEqual(r.status, 0, `must not exit clean:\n${r.out}`);
    assert.match(r.out, /never applied|never called/i, `the operator must be told, on this exact terminal:\n${r.out}`);
    assert.match(r.out, /--force/, `and given the remedy:\n${r.out}`);
    assert.equal(contractRun(box.repo), OLD_DONE_WHEN, "the stale contract was not silently kept OR silently swapped without a word — it is simply untouched");
  });

  it("…and `--force` on `run` is no longer a silent no-op: it is the way out this refusal names", () => {
    const box = sandbox("force");
    const before = morning(
      ["run", "prove the swallow is fixed", "--executor", "cli://script", "--no-cloud", "--done-when", NEW_DONE_WHEN],
      box,
    );
    assert.match(before.out, /--force/, `precondition — the refusal must fire first:\n${before.out}`);
    assert.equal(contractRun(box.repo), OLD_DONE_WHEN);

    const after = morning(
      ["run", "prove the swallow is fixed", "--executor", "cli://script", "--no-cloud", "--done-when", NEW_DONE_WHEN, "--force"],
      box,
    );
    assert.doesNotMatch(after.out, /never applied|never called/i, `--force must get past the refusal this time:\n${after.out}`);
    assert.equal(contractRun(box.repo), NEW_DONE_WHEN, "the contract was really rewritten — the remedy is real, not just printed");
  });
});
