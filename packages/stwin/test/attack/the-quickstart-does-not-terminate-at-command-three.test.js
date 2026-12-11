// Every command stwin tells you to run next must be one you can actually run.
//
// This repository has now shipped the same defect three times, one command
// further along each time:
//
//   `init` printed `next: stwin start`  → `start` refused (already recorded
//                                          above `cmdInit`, fixed by routing both
//                                          through `contractSatisfiedAlready`)
//   `init` printed `next: stwin run`    → `run` refused, because `governed()`
//                                          will not hand a mission to a
//                                          hook-governed agent whose hooks are
//                                          absent — and `init` never mentioned
//                                          `stwin hooks install`
//   the published build printed
//   `next: stwin hooks install`         → that build has no `hooks` command
//                                          (`✗ unknown command: hooks`)
//
// Measured on a customer walkthrough, 2026-08-05, against a fresh clone of the
// published repository: clone → init → start → run ended ABANDONED after 351
// seconds with ZERO `Effect*` events, the work done but never committed, and the
// agent asking a human for approval. The identical journey with hooks installed
// completes in 50 seconds. The runtime was not the problem; the advertised path
// was one step short.
//
// THE DISTINGUISHING OBSERVABLE (rule 4): the presence of the `stwin hooks
// install` line in `init`'s output, and its ABSENCE once the hooks are there.
// Both directions are asserted, because a hint that always fires is a nag and a
// hint that never fires is the defect.
//
// The second describe closes the class rather than the instance: any command
// this CLI advertises in its own output must exist in the same build. That is
// what the published repo violated, and no test could see it.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { scratch } from "../helpers/scratch.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLI = join(ROOT, "bin", "stwin.js");

const run = (args, cwd) =>
  spawnSync(process.execPath, [CLI, ...args], {
    cwd, encoding: "utf8", env: { ...process.env, STWIN_REPO: cwd, NO_COLOR: "1" },
  });

/** A repo whose one test fails — the shape `init` is designed for. */
function project() {
  // A path with a space, because the product's own demos were broken by an
  // unquoted variable for years and the folder it ships from has one.
  const d = scratch("stwin quickstart-");
  mkdirSync(join(d, "src"), { recursive: true });
  mkdirSync(join(d, "tests"), { recursive: true });
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"],
                   ["config", "commit.gpgsign", "false"]]) {
    execFileSync("git", a, { cwd: d, stdio: "ignore" });
  }
  writeFileSync(join(d, "src", "calc.py"), "def divide(a, b):\n    return a / b\n");
  writeFileSync(join(d, "src", "__init__.py"), "");
  writeFileSync(join(d, "tests", "__init__.py"), "");
  writeFileSync(join(d, "tests", "test_calc.py"),
    "import unittest\nfrom src.calc import divide\n" +
    "class T(unittest.TestCase):\n    def test_z(self):\n" +
    "        with self.assertRaises(ValueError):\n            divide(1, 0)\n");
  execFileSync("git", ["add", "-A"], { cwd: d, stdio: "ignore" });
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: d, stdio: "ignore" });
  return d;
}

const DONE_WHEN = "python3 -m unittest discover -s tests -t . -q";

describe("the quickstart does not terminate at command three", () => {
  test("init names `hooks install` when the hooks are missing", () => {
    const d = project();
    const r = run(["init", "--done-when", DONE_WHEN], d);
    // R5 — assert the process RAN. "the CLI never started" and "the CLI printed
    // the wrong thing" leave the same absent substring.
    assert.equal(r.status, 0, `harness failure: init exited ${r.status}\n${r.stderr}`);
    assert.match(r.stdout, /next:/, "harness failure: init printed no next-step block");

    assert.match(r.stdout, /stwin hooks install/,
      "`run` refuses a hook-governed agent whose hooks are absent, so an init that " +
      "does not name `hooks install` is advertising a path that stops at command three");
  });

  test("and stays quiet once they are installed", () => {
    const d = project();
    assert.equal(run(["init", "--done-when", DONE_WHEN], d).status, 0);
    const h = run(["hooks", "install"], d);
    assert.equal(h.status, 0, `harness failure: hooks install exited ${h.status}\n${h.stderr}`);

    const again = run(["init", "--force", "--done-when", DONE_WHEN], d);
    assert.equal(again.status, 0);
    assert.doesNotMatch(again.stdout, /stwin hooks install/,
      "a repository that is already governed must not be told to govern itself again");
  });

  test("the hint is driven by governed(), not by a hand-written adapter", () => {
    // The first attempt at this fix asked `governed({id:"claude-code"}, repo)`
    // with a literal. `governed()` keys on `governance: "hooks"`, which a literal
    // does not carry — so it answered ok, and the hint silently never fired in
    // EITHER direction. R11: the check did not fail, it ceased to exist.
    const src = readFileSync(join(ROOT, "bin", "stwin.js"), "utf8");
    assert.match(src, /governed\(new ParticipantRegistry\(\)\.get\("claude-code"\), REPO\)/,
      "the hint must ask the REAL adapter — a literal carries no governance field " +
      "and turns this check into a constant");
  });
});

describe("a refusal leads with the way out", () => {
  test("the abandon summary is per-participant, and lifts the `run:` instruction out", () => {
    const d = project();
    assert.equal(run(["init", "--done-when", DONE_WHEN], d).status, 0);
    assert.equal(run(["start", "make divide raise ValueError"], d).status, 0);

    // No hooks installed, no other agent on PATH ⇒ nothing can be handed the
    // mission, which is the commonest abandon a new user meets.
    //
    // "No hooks" is the premise, so `claude` itself must be ON PATH: a new
    // user who followed the quickstart has it. Without this stub the row
    // depended on the machine — green where the author had Claude Code
    // installed, red on every CI runner, where the abandon reason is "not on
    // PATH" and the hooks hint rightly never appears.
    const bin = scratch("stwin quickstart-bin-");
    writeFileSync(join(bin, "claude"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const r = spawnSync(process.execPath, [CLI, "run", "--failover", "claude-code", "--max-launches", "2"], {
      cwd: d, encoding: "utf8",
      env: { ...process.env, STWIN_REPO: d, NO_COLOR: "1", PATH: `${bin}:${process.env.PATH}` },
    });
    // CHANGED 2026-10-20 BY D11 (spec/decisions/B3.json): this refusal comes
    // before any launch and no longer abandons the mission — exit 12, not 7, and
    // the headline says it was refused rather than naming a phase it did not
    // reach. Every assertion about the summary's SHAPE is unchanged.
    assert.equal(r.status, 12, `harness failure: expected the precondition-refusal exit, got ${r.status}`);

    const out = r.stdout + r.stderr;
    assert.match(out, /refused before any launch — no participant could be handed the mission/,
      "the headline must be the one-line cause, not the whole paragraph");
    assert.match(out, /→ stwin hooks install --claude/,
      "the actionable instruction must be lifted onto its own line — it was " +
      "present and unfindable inside a 2,111-byte paragraph");
    assert.match(out, /the full reason is on the ledger/,
      "and the reader must be told where the complete text lives");

    // The paragraph itself must not be re-printed in the summary block.
    const summary = out.slice(out.indexOf("refused before any launch —"));
    assert.doesNotMatch(summary, /no participant could be handed the mission: claude-code:/,
      "the joined paragraph belongs to the ledger, not to the terminal summary");
  });

  test("the ledger still carries the complete reason — evidence is not summarised", () => {
    const d = project();
    assert.equal(run(["init", "--done-when", DONE_WHEN], d).status, 0);
    assert.equal(run(["start", "g"], d).status, 0);
    run(["run", "--failover", "claude-code", "--max-launches", "2"], d);

    const events = readFileSync(join(d, ".stwin", "events.jsonl"), "utf8")
      .trim().split("\n").map((l) => JSON.parse(l));
    // D11: the decision is a refusal now, not an abandon. Same reason, same field.
    const abandon = events.find(
      (e) => e.type === "SupervisorDecision" && e.payload.action === "refuse-precondition");
    assert.ok(abandon, "the refusal must be on the ledger");
    assert.match(abandon.payload.reason, /claude-code:.*script:.*codex:/s,
      "the ledger keeps every participant's reason — a ledger that summarises is not evidence");
  });

  test("the live progress stream is bounded, so it cannot restate the paragraph", () => {
    const d = project();
    assert.equal(run(["init", "--done-when", DONE_WHEN], d).status, 0);
    assert.equal(run(["start", "g"], d).status, 0);
    const out = run(["run", "--failover", "claude-code", "--max-launches", "2"], d).stdout;

    for (const line of out.split("\n")) {
      // The stream is a progress indicator. Bounding it is what stopped the fix
      // appearing twice — once unreadably, and that one first.
      assert.ok(line.length <= 200,
        `a progress line ran to ${line.length} chars; the stream must stay scannable:\n${line.slice(0, 120)}…`);
    }
  });
});

describe("the quickstart does not terminate at command FOUR either", () => {
  // The fourth occurrence of this file's own subject, measured 2026-08-21. On a
  // host where participant isolation is required and no participant user
  // resolves — every machine a stranger installs this on, since `stwin-agent`
  // does not exist until somebody provisions it — the whole advertised journey
  // runs and then dies on its last command:
  //
  //   init → hooks install → start → run --failover claude-code
  //     claude-code  participant isolation required …
  //     cursor       participant isolation required …
  //
  // The line that sent their there ended "# then walk away".
  //
  // BOTH DIRECTIONS, because the sibling check above documents the R11 shape
  // this repository keeps hitting: a hint that quietly ceases to exist is not a
  // failing check, it is a deleted one. A warning that always fires is a nag; one
  // that never fires is the defect returning unseen.

  /** A machine where isolation is required and nothing can satisfy it. */
  const blocked = { STWIN_DEFAULT_PARTICIPANT_USER: "stwin-agent-that-does-not-exist" };
  /** A machine where a participant can actually be launched. */
  const launchable = { STWIN_ALLOW_SAME_UID_PARTICIPANT: "1", STWIN_PARTICIPANT_SAME_UID: "1" };

  const initWith = (extraEnv, cwd) =>
    spawnSync(process.execPath, [CLI, "init", "--done-when", DONE_WHEN], {
      cwd, encoding: "utf8",
      env: { ...process.env, STWIN_REPO: cwd, NO_COLOR: "1", ...extraEnv },
    });

  test("init says so when `run` could not start a participant here", () => {
    const d = project();
    const r = initWith({ ...blocked, STWIN_ALLOW_SAME_UID_PARTICIPANT: "", STWIN_PARTICIPANT_SAME_UID: "" }, d);

    assert.equal(r.status, 0, `the CLI did not run: ${r.stderr}`);
    assert.match(r.stdout, /cannot start a participant on this machine yet/);
    // And it must name a way out that actually works, not one that does not.
    assert.match(r.stdout, /STWIN_ALLOW_SAME_UID_PARTICIPANT=1/);
  });

  test("and it does NOT promise a walk-away it cannot deliver", () => {
    const d = project();
    const r = initWith({ ...blocked, STWIN_ALLOW_SAME_UID_PARTICIPANT: "", STWIN_PARTICIPANT_SAME_UID: "" }, d);

    assert.doesNotMatch(
      r.stdout, /then walk away/,
      "telling someone to walk away, one command before every participant is refused, is the defect",
    );
  });

  test("on a machine that CAN launch one, the warning is absent and walk-away returns", () => {
    const d = project();
    const r = initWith(launchable, d);

    assert.equal(r.status, 0, `the CLI did not run: ${r.stderr}`);
    assert.match(r.stdout, /then walk away/);
    assert.doesNotMatch(
      r.stdout, /cannot start a participant/,
      "a warning that fires on a healthy machine is a nag, and gets ignored on the day it matters",
    );
  });
});
