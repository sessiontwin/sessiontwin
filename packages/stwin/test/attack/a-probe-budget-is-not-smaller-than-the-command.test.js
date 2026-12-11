// A probe that refuses work the verifier would accept is a false negative that
// kills a mission before it exists.
//
// `tryCommand` in src/init.js is the executor `init` runs a contract's commands
// through BEFORE any mission — the outcome probe and the backlog `done_when`
// probe both funnel through it. It carried its own budget: an inlined
// `timeoutMs = 120_000`, chosen for no repository in particular. This
// repository's own suite takes 184s. So `stwin init --done-when 'npm test'`
// here — the exact shape of a self-build mission whose contract IS its suite —
// probed the command, watched it blow a two-minute budget, reported `ran: false`
// and refused the item. The command was fine. The budget was smaller than the
// command, and that is invisible in the word "refused": a command that genuinely
// hangs and a command that merely needs longer than 120s read identically.
//
// The fix lives at the layer the defect lives at — `tryCommand` — not at its two
// call sites. Both sites pass no budget, so both inherit whatever default
// `tryCommand` carries; the cure is to make that default the verifier's own
// (`budgetOrDefault`, the SAME function `predicateTimeoutMs` resolves a
// predicate's budget through) rather than a second number that can drift below
// the first. A caller may still state a SHORTER budget for a command it wants
// bounded more tightly; a malformed or zero one becomes the default rather than
// Node's "no timeout at all"; and a real timeout names the budget it blew.
//
// The distinguishing observables, each asserted below:
//   1. the SAME command is accepted under a budget larger than it and refused
//      under a smaller one — so the budget is real and is read from the caller;
//   2. a malformed or zero budget becomes the default, never `timeout: 0` (which
//      spawnSync reads as no bound at all) — the input that makes a budget stop
//      being a budget (CLAUDE.md rule 11);
//   3. the refusal NAMES the budget it blew, so "raise it" and "debug the hang"
//      stay apart — and a timeout is reported as not-run, never as a FAIL.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { tryCommand } from "../../src/init.js";
import { budgetOrDefault, predicateTimeoutMs, DEFAULT_PREDICATE_TIMEOUT_MS } from "../../src/verify.js";
import { scratch } from "../helpers/scratch.js";

const repo = () => scratch("stwin-probe-budget-");

// A command whose wall-clock runtime is fixed and sits BETWEEN the two budgets
// below. `sleep` sleeps regardless of machine load, so the ordering
// SMALL < runtime < BIG holds on a busy machine as well as a quiet one.
const SLOW = "sleep 2";
const SMALL_MS = 1_000;   // < 2s: the command outruns it → refused, names "1s"
const BIG_MS = 30_000;    // > 2s by a wide margin: the command finishes → accepted

describe("a probe budget is not smaller than the command it is pointed at", () => {
  test("the SAME command is accepted under a larger budget and refused under a smaller one", () => {
    // Larger than the command: it completes, and the probe reports it ran and
    // passed. This is the case the old 120s budget destroyed for any suite
    // longer than two minutes.
    const accepted = tryCommand(repo(), SLOW, { timeoutMs: BIG_MS });
    assert.equal(accepted.ran, true, `a command that finishes inside its budget must run: ${accepted.detail}`);
    assert.equal(accepted.ok, true, accepted.detail);

    // Smaller than the SAME command: it is bounded and refused. Not-run, because
    // nothing was measured — a hung command must never manufacture a verdict.
    const refused = tryCommand(repo(), SLOW, { timeoutMs: SMALL_MS });
    assert.equal(refused.ran, false, "a command that outran its budget measured nothing, so it did not run");
    assert.equal(refused.ok, false);

    // The whole point: identical command string, opposite outcomes, and the only
    // thing that differed was the budget. If the budget were ignored (reinlined,
    // or dropped), these two would agree — and this assertion would go red.
    assert.notEqual(accepted.ran, refused.ran,
      "the same command accepted and refused only because the budget differed — that IS the budget being real");
  });

  test("the refusal names the budget it blew, and reads as not-run rather than as a FAIL", () => {
    const refused = tryCommand(repo(), SLOW, { timeoutMs: SMALL_MS });

    // Names the budget. "timed out after 1s" is a configuration finding you fix
    // by raising the budget; "timed out" alone is a mystery. Math.round(1000/1000).
    assert.match(refused.detail, /timed out after 1s/,
      `a refusal must name the budget it blew, got: ${refused.detail}`);
    // Names the command too, so a log of many probes stays legible.
    assert.match(refused.detail, /sleep 2/, refused.detail);

    // A timeout is INCONCLUSIVE-shaped, not a FAIL. A genuinely failing command
    // (exit 1) is ran:true — the runtime measured it and it lost. The contrast is
    // the guard: if a timeout were folded into the failure path it would look
    // like the participant's bug instead of the operator's budget.
    assert.equal(refused.ran, false, "a timeout did not measure the command, so ran must be false");
    assert.doesNotMatch(refused.detail, /exits \d/,
      "a timeout is not an exit code — reporting one would blame the command for the budget");

    const genuinelyFailed = tryCommand(repo(), "sh -c 'exit 1'");
    // (sh runs argv here; the point is only that a real non-zero exit is ran:true
    //  — the opposite of a timeout — so the two are distinguishable.)
    if (genuinelyFailed.ran) {
      assert.equal(genuinelyFailed.ok, false);
      assert.notEqual(genuinelyFailed.ran, refused.ran,
        "a command that ran and failed and a command that never finished must not report the same `ran`");
    }
  });

  describe("a malformed or zero budget becomes the default, never Node's no-timeout-at-all (rule 11)", () => {
    // This is asserted at `budgetOrDefault`, the layer the coercion lives at,
    // because the only run-time observable that distinguishes `timeout: 0` (no
    // bound) from the 600s default is a command that runs longer than 600s — and
    // waiting that out to prove a bound exists is not a test, it is a hang. The
    // honest, catchable observable is that the number handed to spawnSync is
    // finite and positive rather than 0/NaN.
    for (const [label, value] of [
      ["absent / undefined", undefined],
      ["zero — the one that looks most like a deliberate 'no limit'", 0],
      ["negative", -1],
      ["NaN", NaN],
      ["Infinity", Infinity],
      ["a string that is not a number", "forever"],
      ["null", null],
      ["an object", {}],
    ]) {
      test(`${label} → the default, never unlimited`, () => {
        const ms = budgetOrDefault(value);
        assert.ok(Number.isFinite(ms) && ms > 0,
          `${label} produced ${ms}, which spawnSync would read as no timeout at all`);
        assert.equal(ms, DEFAULT_PREDICATE_TIMEOUT_MS);
      });
    }

    test("a validly stated shorter budget is honoured — a caller can still bound tightly", () => {
      // The control for the coercions above: if everything collapsed to the
      // default, a caller could never ask for less, and the accept/refuse test at
      // the top could not have refused anything.
      assert.equal(budgetOrDefault(500), 500);
      assert.equal(budgetOrDefault("500"), 500, "a JSON contract writes numbers as text");
      assert.equal(budgetOrDefault(SMALL_MS), SMALL_MS);
    });

    test("a malformed budget does not wedge or crash tryCommand — it degrades to a working default", () => {
      // Wiring: a zero budget reaching `tryCommand` must not throw and must not
      // hang; a fast command still runs. (This cannot distinguish the 600s
      // default from `timeout: 0` — both let a fast command through — which is
      // exactly why the distinguishing assertion above is at `budgetOrDefault`.)
      const r = tryCommand(repo(), "true", { timeoutMs: 0 });
      assert.equal(r.ran, true, r.detail);
      assert.equal(r.ok, true);
    });
  });

  describe("the probe's default agrees with the verifier rather than carrying its own number", () => {
    test("init's probe default and the verifier's predicate default are the same number, from the same source", () => {
      // The two probe sites in bin/stwin.js pass no budget, so they inherit this.
      // The verifier resolves a predicate with no stated budget the same way.
      // Equal, because both go through `budgetOrDefault` — not two inlined copies.
      assert.equal(budgetOrDefault(undefined), DEFAULT_PREDICATE_TIMEOUT_MS);
      assert.equal(predicateTimeoutMs({}), budgetOrDefault(undefined),
        "the probe and the verifier must not disagree about how long a command may take");
    });

    test("that shared default is not smaller than this repository's own suite", () => {
      // The regression guard on the original defect. `npm test` here was 184s on
      // a quiet machine; the inlined probe budget was 120s. Anyone dropping the
      // default below the suite makes stwin unable to probe — and therefore
      // unable to accept — a contract that is its own tests, on any repository
      // with a real suite. They find out eight hours later, as a refusal that
      // reads as the participant's fault.
      assert.ok(DEFAULT_PREDICATE_TIMEOUT_MS >= 300_000,
        `the shared probe/verifier default is ${DEFAULT_PREDICATE_TIMEOUT_MS}ms; this repository's ` +
        `suite took 184000ms on 2026-08-10, and a runtime that cannot probe its own suite cannot probe anyone's`);
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// The verifier's default and the command runner's default are ONE number.
//
// On 2026-08-10 a 120s budget against a 184s suite made this runtime record a
// passing suite as a failure. The fix landed in `verify.js` — and only there.
// `runCommand`'s own default stayed at 120_000 for eleven more days, waiting for
// the next caller who omits `timeoutMs`. The selfcheck baseline named both sites
// and said they "must resolve together, because fixing one leaves the other
// rejecting work the fixed one would accept."
//
// Two independently-written defaults are the mechanism by which that happened.
// This test exists so there cannot be two again.
// ─────────────────────────────────────────────────────────────────────────────
describe("one budget, not two", () => {
  test("the command runner's default IS the verifier's default", async () => {
    const { DEFAULT_COMMAND_TIMEOUT_MS } = await import("../../src/command.js");
    assert.equal(DEFAULT_PREDICATE_TIMEOUT_MS, DEFAULT_COMMAND_TIMEOUT_MS,
      "the verifier and the command runner disagree about how long a command may take; "
      + "that disagreement is the 2026-08-10 defect, and it survived in one of its two homes");
  });

  test("a command with no stated budget gets the shared default, not two minutes", async () => {
    const { runCommand, DEFAULT_COMMAND_TIMEOUT_MS } = await import("../../src/command.js");
    let seen = null;
    // `runCommand` uses the argv form unless `shell` is set, so the options are
    // the THIRD argument there and the second in the shell form. Read whichever
    // one actually carries them — a stub that reads the wrong argument reports
    // `undefined` and would fail for a reason that has nothing to do with budgets.
    runCommand("true", {
      cwd: process.cwd(),
      spawn: (...args) => {
        const opts = args.find((a) => a && typeof a === "object" && !Array.isArray(a)) || {};
        seen = opts.timeout;
        return { status: 0, stdout: "", stderr: "" };
      },
    });
    assert.equal(seen, DEFAULT_COMMAND_TIMEOUT_MS,
      `a caller that named no budget was given ${seen}ms — the default must be the shared one`);
    assert.ok(seen >= 300_000,
      `${seen}ms is below this repository's own suite time; that is the defect this file records`);
  });
});
