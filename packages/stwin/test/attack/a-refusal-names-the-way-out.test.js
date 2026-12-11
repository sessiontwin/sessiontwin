// B1b — every refusal ends with the command that resolves it.
//
// `✗ blocked — mission is DRAFT, not EXECUTING` is true, correct, and a dead
// end. It is the exact sentence that stopped an agent session on the author's
// machine: every Bash, Write and Edit call refused, and nothing anywhere said
// what to do about it. Every other refusal in this product ends with
// `run: stwin hooks install …`; that one ended by restating the rule it had
// just applied.
//
// A dead end inside an unattended runtime is an abandoned night. This file is
// the guard, and it is behavioural: it DRIVES each refusal and reads what came
// back, rather than grepping the source for a call shape.
//
// THE CONTRACT, stated so it can be argued with:
//   a refusal must contain either
//     (a) a `stwin <subcommand>` naming what to run next, or
//     (b) the word "final" — a refusal that is genuinely the end of the road for
//         the participant, which is itself an instruction: stop and route around.
//   Anything else is a message that tells you the rule and leaves you in it.
//
// THREE-CASE OBSERVABLE, per refusal — the value is the stderr text:
//   healthy      no refusal at all              -> exit 0, nothing to check
//   refused      a refusal WITH an action       -> the assertion below passes
//   dead end     a refusal with no action       -> this file goes red, naming it
// The third case is not hypothetical: it is what shipped, and reverting any one
// of the fixes reproduces it.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { startedMission, completedMission } from "../helpers/mission.js";
import { scrubbedStwinEnv } from "../helpers/env.js";
import { installParticipantBin } from "../../src/hooks.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "..", "..", "bin", "stwin.js");
const PRE_TOOL = join(HERE, "..", "..", "hooks", "pre-tool.mjs");

const plain = (s) => String(s || "").replace(/\x1b\[[0-9;]*m/g, "");

/** The contract, in one place, so a change to it is a visible change. */
const NAMES_AN_ACTION = /`?stwin [a-z]+/;
const IS_FINAL = /\bfinal\b/i;

function assertNamesTheWayOut(stderr, what) {
  const said = plain(stderr).trim();
  assert.ok(said.length, `${what}: refused with an empty message`);
  assert.ok(NAMES_AN_ACTION.test(said) || IS_FINAL.test(said),
    `${what}: the refusal names no next action and is not declared final —\n${said}`);
}

const EFFECT = (kind = "file.write", path = "a.txt") => JSON.stringify({
  kind, target: { path }, idempotencyKey: `k-${kind}-${path}`, reversibility: "REVERSIBLE",
});

/** A repo with a contract and a policy, and no mission yet. */
function bareRepo(prefix) {
  const repo = mkdtempSync(join(tmpdir(), prefix));
  const g = (...a) => spawnSync("git", a, { cwd: repo, stdio: "ignore" });
  g("init", "-q"); g("config", "user.email", "t@t.dev"); g("config", "user.name", "t");
  writeFileSync(join(repo, "f.txt"), "x");
  writeFileSync(join(repo, "contract.json"), JSON.stringify({
    version: 1, constraints: [], invariants: [],
    outcomes: [{ id: "ok", run: "test -f done.txt" }], independence: "required", maxRepairs: 3,
  }));
  writeFileSync(join(repo, "stwin.policy.json"), JSON.stringify({
    defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [],
  }));
  g("add", "-A"); g("commit", "-q", "-m", "init");
  const env = scrubbedStwinEnv();
  env.STWIN_REPO = repo;
  return {
    repo, env,
    cli: (...args) => spawnSync("node", [CLI, ...args], { cwd: repo, encoding: "utf8", env }),
    cleanup: () => rmSync(repo, { recursive: true, force: true }),
  };
}

describe("a refusal names the way out — the CLI", () => {
  test("no mission at all", () => {
    const m = bareRepo("stwin-way-none-");
    try {
      const r = m.cli("effect", "propose", EFFECT());
      assert.notEqual(r.status, 0, "harness failure — this was supposed to refuse");
      assertNamesTheWayOut(r.stderr, "no mission");
    } finally { m.cleanup(); }
  });

  test("an empty ledger", () => {
    const m = bareRepo("stwin-way-empty-");
    try {
      const start = m.cli("start", "make done.txt");
      assert.equal(start.status, 0, `harness failure — start: ${start.stderr}`);
      writeFileSync(join(m.repo, ".stwin", "events.jsonl"), "");
      const r = m.cli("effect", "propose", EFFECT());
      assert.notEqual(r.status, 0, "harness failure — this was supposed to refuse");
      assertNamesTheWayOut(r.stderr, "empty ledger");
    } finally { m.cleanup(); }
  });

  test("a mission that is not EXECUTING — the sentence that stopped the session", () => {
    // This test used to reach a DRAFT mission through 14-a: `--budget-usd abc`
    // created the mission, planning refused, and DRAFT was where it stayed. That
    // is fixed — a refused start now leaves nothing behind — so DRAFT is no
    // longer reachable from the command line, and the test that depended on it
    // went red for the right reason.
    //
    // A COMPLETED mission is the reachable non-EXECUTING phase, and it exercises
    // the same refusal at `effect propose`. What is asserted has not moved: the
    // phase-keyed refusal must name an action.
    const m = completedMission({ prefix: "stwin-way-phase-" });
    try {
      const r = m.cli("effect", "propose", EFFECT("file.write", "later.txt"));
      assert.notEqual(r.status, 0, "harness failure — a settled mission was supposed to refuse");
      assert.match(plain(r.stderr), /not EXECUTING/, "harness failure — this is not the phase path");
      assertNamesTheWayOut(r.stderr, "non-EXECUTING phase");
    } finally { m.cleanup(); }
  });

  test("…and DRAFT is no longer reachable, which is why the case above changed", () => {
    // Pinned so the reason is not lost: if a refused start ever starts leaving a
    // mission behind again, this goes red and points at 14-a rather than letting
    // the phase test quietly find a DRAFT mission again.
    const m = bareRepo("stwin-way-nodraft-");
    try {
      const start = m.cli("start", "make done.txt", "--budget-usd", "abc");
      assert.notEqual(start.status, 0, "harness failure — the malformed budget was supposed to refuse");
      const r = m.cli("status");
      assert.notEqual(r.status, 0, "a refused start must leave no mission (14-a)");
      assert.doesNotMatch(plain(r.stdout), /DRAFT/, "…and certainly not a DRAFT one");
    } finally { m.cleanup(); }
  });

  test("a planning refusal names the remedy for the guard that failed, not a generic one", () => {
    // `F0-c`. The refusal printed one hint for every guard —
    // "check contract.json: every predicate needs `run` …" — so a malformed
    // budget flag sent the operator to a file that was fine. The guard was
    // always named correctly; the remedy was wrong, which is the half that costs
    // the time.
    const m = bareRepo("stwin-way-f0c-");
    try {
      const r = m.cli("start", "make done.txt", "--budget-usd", "abc");
      assert.notEqual(r.status, 0, "harness failure — expected a planning refusal");
      const said = plain(r.stderr);
      assert.match(said, /budget-declared/, "the failing guard is named");
      assert.match(said, /--budget-usd/, "and the remedy points at the budget, not the contract");
      assert.doesNotMatch(said, /every predicate needs/,
        "the contract hint belongs to the contract guard only");
      assertNamesTheWayOut(r.stderr, "planning refusal");
    } finally { m.cleanup(); }
  });

  test("…and the contract guard still gets the contract remedy", () => {
    // The control: the per-guard mapping must not have replaced one wrong
    // universal hint with another.
    const m = bareRepo("stwin-way-f0c-contract-");
    try {
      writeFileSync(join(m.repo, "contract.json"), JSON.stringify({
        version: 1, constraints: [], invariants: [],
        outcomes: [{ id: "ok", assert: "not a thing the engine runs" }],
        independence: "required", maxRepairs: 3,
      }));
      const r = m.cli("start", "make done.txt");
      assert.notEqual(r.status, 0, "harness failure — expected a planning refusal");
      assert.match(plain(r.stderr), /contract-executable/);
      assert.match(plain(r.stderr), /contract\.json/);
    } finally { m.cleanup(); }
  });

  test("an effect the policy will not classify — queued for a human", () => {
    const m = startedMission({ prefix: "stwin-way-queued-" });
    try {
      const r = m.cli("effect", "propose", EFFECT("deploy.release", "prod"));
      assert.notEqual(r.status, 0, "harness failure — this was supposed to refuse");
      assertNamesTheWayOut(r.stderr, "queued for decision");
    } finally { m.cleanup(); }
  });

  test("a budget that has been spent", () => {
    const m = startedMission({ prefix: "stwin-way-budget-" });
    try {
      const cost = m.cli("cost", "--usd", "9999");
      assert.equal(cost.status, 0, `harness failure — cost: ${cost.stderr}`);
      const r = m.cli("effect", "propose", EFFECT("file.write", "b.txt"));
      assert.notEqual(r.status, 0, "harness failure — this was supposed to refuse");
      assertNamesTheWayOut(r.stderr, "budget exhausted");
    } finally { m.cleanup(); }
  });
});

describe("a refusal names the way out — the hook", () => {
  // The runtime's own CLI first on PATH, the layout a launch gives the participant
  // (`installParticipantBin` in src/hooks.js, prepended by src/participant.js).
  // Since KNOWN-LIMITS §4 gap 7 was closed (HOOKS3, 2026-10-31), the hook admits a
  // bare `stwin` unproposed only when it can SEE that the bare name reaches the
  // runtime; with no `stwin` on its PATH at all it refuses. This harness used to
  // run with none, and its admissions rested on that gap.
  // CLAUDE_PROJECT_DIR: the vendor sets it for every hook it runs (it is the
  // session anchor since HOOKS3, 2026-10-31). This hook copy has no config.json
  // beside it — a plugin layout — and without the variable it now fails closed
  // in sight of a mission, so the harness passes what the vendor passes.
  const runHook = (m, tool, toolInput) => spawnSync("node", [PRE_TOOL], {
    cwd: m.repo, encoding: "utf8",
    env: { ...m.env, STWIN_BIN: CLI, STWIN_REPO: m.repo, CLAUDE_PROJECT_DIR: m.repo,
      PATH: `${installParticipantBin(m.repo)}:${m.env.PATH || process.env.PATH}` },
    input: JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s", cwd: m.repo,
      tool_name: tool, tool_input: toolInput }),
  });

  test("refusing a write to the machinery that governs the participant", () => {
    const m = startedMission({ prefix: "stwin-way-tamper-" });
    try {
      const r = runHook(m, "Write", { file_path: join(m.repo, ".claude", "settings.json") });
      assert.equal(r.status, 2, "harness failure — tampering was supposed to be refused");
      assertNamesTheWayOut(r.stderr, "hook: tamper");
    } finally { m.cleanup(); }
  });

  test("refusing an effect that is queued for a human", () => {
    const m = startedMission({ prefix: "stwin-way-hookq-" });
    try {
      const r = runHook(m, "Bash", { command: "curl https://example.com" });
      assert.equal(r.status, 2, "harness failure — an unclassified command was supposed to queue");
      assertNamesTheWayOut(r.stderr, "hook: queued");
    } finally { m.cleanup(); }
  });

  test("and an ordinary authorised write says nothing at all", () => {
    // The healthy case. If this ever starts printing a refusal, the two above
    // are passing for the wrong reason.
    const m = startedMission({ prefix: "stwin-way-ok-" });
    try {
      const r = runHook(m, "Write", { file_path: join(m.repo, "a.txt") });
      assert.equal(r.status, 0, `an authorised write must not be refused: ${r.stderr}`);
    } finally { m.cleanup(); }
  });
});
