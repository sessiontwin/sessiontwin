/**
 * WHAT FINISHED — and how much of it anybody actually graded, on the ONE
 * screen every founder opens first.
 *
 * Measured on the live plane 2026-09-03: 284 missions, 59 carrying a verdict;
 * of 81 completed, 46 are UNVERIFIED. A founder reading "81 completed" in a
 * 12.5px sub-line concludes 81 things worked. §38 (No Fiction) calls that gap
 * a fabrication even though every digit in it is real: the number is true and
 * the word above it is read as a claim the number does not support.
 *
 * These four functions are OverviewView.jsx's whole correction —
 * `finishedOutcomes`, `finishedLine`, `companyProblems`, `whatHappensNext` —
 * sliced out with the same `loadFn` idiom
 * `test/a-heading-reads-its-own-evidence.test.js:42` already uses for
 * `activityHeadline`, so this file follows that mechanism rather than
 * inventing a second one.
 *
 * Mutation: any of the following turns this file red —
 *   - an unread missions payload (`undefined`) reads as "nothing finished"
 *     instead of Unknown;
 *   - a `completed` row with no verdict is counted as `pass` instead of
 *     `unverified` (the 46-of-81 guard);
 *   - `inconclusive` is counted as `pass` or `fail` instead of `unverified`;
 *   - a `verdict_state_source: "unreadable"` row is trusted as PASS;
 *   - `run_failed` (a worker's own report) is promoted into `fail` (a
 *     grader's verdict) — §21;
 *   - a cut missions read stops being told it is a floor;
 *   - `companyProblems` stops naming the machine gap `WorkerShiftBanner`
 *     cannot cover (it is silent for both "operational" and "unknown");
 *   - `companyProblems` starts deriving a key from `needs_founder` /
 *     employee cards, standing up a second judgment queue beside
 *     `buildJudgmentQueue`;
 *   - `whatHappensNext` predicts instead of quoting.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { UNKNOWN } from "../src/lib/honest-display.js";
import { isTerminalMission } from "../src/lib/machine-claim.js";
import { companyMacState } from "../src/lib/company-mac-state.js";
import { missionHonestyWords } from "../src/lib/os-presentation.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const VIEW = join(ROOT, "src/components/os/views/OverviewView.jsx");
const src = readFileSync(VIEW, "utf8");

function loadFn(source, name, deps = {}) {
  const start = source.indexOf(`export function ${name}(`);
  assert.ok(start >= 0, `${name} is not exported from OverviewView.jsx`);
  const end = source.indexOf("\n}\n", start);
  assert.ok(end > start, `${name} has no top-level close brace`);
  const body = source.slice(start, end + 2).replace(/^export /, "");
  const keys = Object.keys(deps);
  return new Function(...keys, `${body}\nreturn ${name};`)(...keys.map((k) => deps[k]));
}

const DEPS = { missionHonestyWords, isTerminalMission, companyMacState, UNKNOWN };

const finishedOutcomes = loadFn(src, "finishedOutcomes", DEPS);
const finishedLine = loadFn(src, "finishedLine", DEPS);
const companyProblems = loadFn(src, "companyProblems", DEPS);
const whatHappensNext = loadFn(src, "whatHappensNext", DEPS);

describe("finishedOutcomes — an unread payload is never 'nothing finished'", () => {
  it("1. undefined is unmeasured, and finishedLine says Unknown", () => {
    const outcome = finishedOutcomes(undefined);
    assert.equal(outcome.measured, false);
    assert.equal(outcome.finished, null);
    assert.match(finishedLine(outcome), new RegExp(UNKNOWN));
  });

  it("2. an empty array is a fact: 0 finished, not Unknown", () => {
    const outcome = finishedOutcomes([]);
    assert.equal(outcome.measured, true);
    assert.equal(outcome.finished, 0);
    assert.equal(finishedLine(outcome), "Nothing has finished yet.");
  });

  it("3. THE 46-OF-81 GUARD: completed with no verdict counts as unverified, not pass", () => {
    const outcome = finishedOutcomes([{ status: "completed" }]);
    assert.equal(outcome.finished, 1);
    assert.equal(outcome.pass, 0);
    assert.equal(outcome.fail, 0);
    assert.equal(outcome.unverified, 1);
  });

  it("4. inconclusive counts as unverified — never pass, never fail", () => {
    const outcome = finishedOutcomes([{ status: "inconclusive" }]);
    assert.equal(outcome.finished, 1);
    assert.equal(outcome.pass, 0);
    assert.equal(outcome.fail, 0);
    assert.equal(outcome.unverified, 1);
  });

  it("5. a read that failed is not a PASS", () => {
    const outcome = finishedOutcomes([{
      status: "completed",
      verdict_label: "PASS",
      verdict_state_source: "unreadable",
    }]);
    assert.equal(outcome.finished, 1);
    assert.equal(outcome.pass, 0);
    assert.equal(outcome.unverified, 1);
  });

  it("6. §21: a failed run increments run_failed, and NOT fail — the worker is not a grader", () => {
    const outcome = finishedOutcomes([{ status: "failed" }]);
    assert.equal(outcome.run_failed, 1);
    assert.equal(outcome.fail, 0);
  });
});

describe("finishedLine — a cut read is a floor", () => {
  it("7. cut=true says 'shown'", () => {
    const outcome = finishedOutcomes([{ status: "completed" }]);
    assert.match(finishedLine(outcome, true), /shown/);
  });
});

describe("companyProblems — the gap WorkerShiftBanner cannot cover", () => {
  it("8. health: null (unmeasured machine) surfaces machine_unknown", () => {
    const outcome = finishedOutcomes([]);
    const problems = companyProblems({ outcome, health: null });
    assert.ok(problems.some((p) => p.key === "machine_unknown"));
  });

  it("9. no key is ever derived from needs_founder / employee cards — buildJudgmentQueue stays the one queue", () => {
    const outcome = finishedOutcomes([{ status: "completed" }]);
    const problems = companyProblems({
      outcome,
      health: { workspace: { cli_linked: true, worker_online: true, repos_registered: 1, watched_repos: ["a/b"], work_claimable: true } },
      needs_founder: true,
      employees: [{ needs_founder: true }],
    });
    const keys = problems.map((p) => p.key);
    assert.ok(!keys.some((k) => /needs_founder|judgment|blocked/.test(k)));
  });
});

describe("whatHappensNext — quoted, never predicted", () => {
  it("10. runningMeasured: false says Unknown; every other line is a run count or a verbatim if_nothing clause", () => {
    const unmeasured = whatHappensNext({ runningMeasured: false });
    assert.equal(unmeasured.length, 1);
    assert.match(unmeasured[0], new RegExp(UNKNOWN));

    const withClauses = whatHappensNext({
      running: 2,
      runningMeasured: true,
      ifNothing: ["the deploy stalls", "nobody reviews it"],
    });
    assert.equal(withClauses[0], "2 missions keep running without you.");
    assert.equal(withClauses[1], "If you do nothing: the deploy stalls");
    assert.equal(withClauses[2], "If you do nothing: nobody reviews it");
  });
});
