// A refusal over a PASSING verdict must not say the work failed.
//
// Measured by the fourth adversarial pass (rescued from
// rescue/adversarial-passes-4-5, where the fix landed with no test of its own).
// With `verdict: PASS` on the ledger and `work-happened` unmet, `stwin complete`
// printed:
//
//     ✗ REJECTED — the work does not pass
//     no repair from VERIFYING — verdict-fail. This needs a human.
//
// Both sentences were false. The verdict was recorded and green, and there was
// no verdict-fail — `verdict-fail` is the name of a guard on the REPAIRING
// transition, unsatisfied precisely BECAUSE the verdict passed. The real reason,
// that no effect was ever proposed, appeared nowhere. A founder reading it goes
// to fix tests that are already green.
//
// THE SCENARIO: the contract's file is committed directly with git, so the
// verifier grades HEAD and PASSES, but no effect was ever proposed through the
// runtime, so `work-happened` refuses COMPLETED. That is the exact state the
// pass measured, reached through the CLI and not by constructing a context.
//
// DISTINGUISHING OBSERVABLE: the refusal's words. Exit code (5) and ledger
// events are identical on the broken and the fixed build — the refusal itself
// was always correct; what it SAID was the defect. So this test reads stdout,
// and the control below proves the same words still appear when they are true.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { startedMission, MARKER } from "../helpers/mission.js";

// eslint-disable-next-line no-control-regex
const plain = (s) => String(s || "").replace(/\x1b\[[0-9;]*m/g, "");

function refuse({ commitMarker }) {
  const m = startedMission({ prefix: "stwin-refusal-words-" });
  try {
    if (commitMarker) {
      // The contract becomes true at HEAD without any effect being proposed.
      writeFileSync(join(m.repo, MARKER), "done\n");
      m.git("add", MARKER);
      m.git("commit", "-q", "-m", "work nobody proposed");
    }
    const r = m.cli("complete");
    const verdicts = m.events().filter((e) => e.type === "VerificationVerdict");
    const phases = m.events().filter((e) => e.type === "MissionPhaseChanged").map((e) => e.payload?.to);
    return {
      status: r.status,
      out: plain(r.stdout) + plain(r.stderr),
      verdict: verdicts.at(-1)?.payload?.verdict,
      completed: m.count("MissionCompleted"),
      rejected: m.count("CompletionRejected"),
      phases,
    };
  } finally {
    m.cleanup();
  }
}

describe("a refusal over a passing verdict names the real reason", () => {
  test("THE MEASURED FAILURE: verdict PASS, work-happened unmet", () => {
    const r = refuse({ commitMarker: true });

    // Premise — or every assertion below is about some other refusal.
    assert.equal(r.verdict, "PASS",
      `harness: the verifier was supposed to PASS on the committed ${MARKER}; got ${r.verdict}\n${r.out}`);
    assert.equal(r.completed, 0, "harness: the mission completed — work-happened was supposed to refuse it");
    assert.equal(r.rejected, 1, `harness: expected one CompletionRejected\n${r.out}`);
    assert.match(r.out, /refused by: work-happened/, `harness: refused for another reason\n${r.out}`);

    assert.doesNotMatch(r.out, /the work does not pass/,
      "the headline says the work failed over a verdict the ledger records as PASS");
    assert.doesNotMatch(r.out, /verdict-fail/,
      "the refusal names a failing verdict where there was none");
    assert.match(r.out, /no effect was ever proposed/,
      "the refusal never says the real reason — that no effect was ever proposed");
    assert.ok(!r.phases.includes("REPAIRING"),
      `a passing verdict has nothing to repair, and the mission moved to REPAIRING: ${r.phases.join(" → ")}`);
  });

  test("CONTROL: a verdict that genuinely FAILS still says the work does not pass", () => {
    const r = refuse({ commitMarker: false });
    assert.equal(r.verdict, "FAIL", `harness: expected a failing verdict with no ${MARKER}; got ${r.verdict}\n${r.out}`);
    assert.equal(r.completed, 0);
    assert.match(r.out, /the work does not pass/,
      "the fix must not have silenced the headline when it is true");
  });
});
