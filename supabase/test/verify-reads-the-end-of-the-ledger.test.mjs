/**
 * THE LONGEST RUNS COULD NEVER EARN A VERDICT.
 *
 * `verify` is the isolate that writes the independent Verdict — the product's
 * central artifact. It loaded its evidence with
 *
 *     .order("seq", { ascending: true }).limit(400)
 *
 * — the FIRST 400 rows of the ledger. Both artifacts it must see are written at
 * the END of a run:
 *
 *   · the `kind: "verify"` VerificationVerdict step, which stwin's supervisor
 *     writes when the work finishes, and
 *   · the `kind: "ledger_head"` step, which report `close` appends at
 *     `max(seq) + 1` — by construction the last row of the mission.
 *
 * On any mission with more than 400 steps neither is in the window.
 * `independentVerdictsFromSteps` returns [], `storedHeadFromSteps` returns null,
 * and `decideVerdictRow` refuses `no_independent_evidence` — a 409 whose text
 * ("no independent VerificationVerdict in storage") is factually false. It IS in
 * storage. verify never read that far. Nothing is inserted, so `attempt` never
 * increments and every retry gives the same 409 for ever.
 *
 * The variant is worse than the absence: if an early attempt wrote a FAILING
 * verify step inside the first 400 and the passing one is outside, verify
 * records `passed: false` — the run is marked failed on stale evidence.
 *
 * So their longest and most expensive governed runs are exactly the ones whose
 * Verdict is unreachable, and the failure names the runtime rather than itself.
 *
 * THE WINDOW IS THE FIX, NOT THE CAP. 400 stays — a long mission can produce
 * thousands and this is the founder's snapshot path — but it is taken from the
 * END, which is where the evidence is. `workspace{action:"mission_detail"}` caps
 * the same table at 400 for DISPLAY and says `steps_truncated`; this one decides
 * a Verdict, so it must also SAY when it did not see the whole chain rather than
 * let a refusal imply it read everything (§ a skipped check must be printed).
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SUPA = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(SUPA, rel), "utf8");
const vw = await import(pathToFileURL(join(SUPA, "functions/_shared/verdict-write.ts")).href);

const VERIFY = read("functions/verify/index.ts");
const REPORT = read("functions/report/index.ts");

const SIGNED_HEAD = Object.freeze({
  keyed: true,
  head_hmac: "a".repeat(32),
  hash: "b".repeat(64),
  seq: 500,
  chain_length: 500,
  chain_ok: true,
});

/** A real long run: 498 ordinary steps, then the verdict, then the head. */
function longLedger({ earlyFail = false } = {}) {
  const steps = [];
  for (let seq = 1; seq <= 498; seq += 1) {
    steps.push({ id: `s${seq}`, seq, kind: "note", title: `step ${seq}`, payload: {} });
  }
  if (earlyFail) {
    steps[9] = {
      id: "s10",
      seq: 10,
      kind: "verify",
      title: "Verified",
      payload: {
        stwin_type: "VerificationVerdict",
        verifier: "independent-verifier",
        verdict: "FAIL",
        // `results` is the evidence a real client sends (`{id, status, judged,
        // detail}` per predicate — evidenceFromVerdictStep). Without it a PASS
        // or FAIL is uncited and migration 20260901093000 records INCONCLUSIVE
        // instead, which is not what this fixture is meant to exercise.
        results: [{ id: "predicate:grep_count", status: "FAIL", judged: "deterministic" }],
      },
    };
  }
  steps.push({
    id: "s499",
    seq: 499,
    kind: "verify",
    title: "Verified",
    payload: {
      stwin_type: "VerificationVerdict",
      verifier: "independent-verifier",
      verdict: "PASS",
      results: [{ id: "predicate:grep_count", status: "PASS", judged: "deterministic" }],
    },
  });
  steps.push({
    id: "s500",
    seq: 500,
    kind: "ledger_head",
    title: "Bound ledger head cited on close",
    payload: { local_head: SIGNED_HEAD, source: "worker_close" },
  });
  return steps;
}

const decide = (steps) =>
  vw.decideVerdictRow({
    workspaceId: "w1",
    missionId: "m1",
    attempt: 1,
    head: vw.storedHeadFromSteps(steps),
    steps,
  });

describe("PREMISE — the evidence is written at the end, by construction", () => {
  it("report close appends the ledger head at max(seq) + 1", () => {
    const at = REPORT.indexOf('kind: "ledger_head"');
    assert.ok(at > 0, "HARNESS: report close no longer writes a ledger_head step");
    const block = REPORT.slice(Math.max(0, at - 700), at);
    assert.match(block, /\.order\("seq", \{ ascending: false \}\)/);
    assert.match(block, /seq: Number\(last\?\.seq \|\| 0\) \+ 1/);
  });

  it("and the readers take the LAST of each", () => {
    const steps = longLedger();
    assert.equal(vw.storedHeadFromSteps(steps), steps[steps.length - 1].payload.local_head);
    const verdicts = vw.independentVerdictsFromSteps(longLedger({ earlyFail: true }));
    assert.equal(verdicts.length, 2);
    assert.equal(verdicts[verdicts.length - 1].passed, true, "the latest verdict decides");
  });
});

describe("THE DEFECT — the first 400 rows of a 500-step run", () => {
  const head400 = longLedger().slice(0, 400);

  it("carry neither artifact", () => {
    assert.equal(vw.independentVerdictsFromSteps(head400).length, 0);
    assert.equal(vw.storedHeadFromSteps(head400), null);
  });

  it("so the Verdict is refused, and the refusal is factually wrong", () => {
    const d = decide(head400);
    assert.equal(d.ok, false);
    assert.equal(d.reason, "no_independent_evidence");
    assert.match(d.error, /no independent VerificationVerdict in storage/);
  });

  it("and an early FAIL inside the window would be recorded instead", () => {
    const poisoned = longLedger({ earlyFail: true }).slice(0, 400);
    const d = decide(poisoned);
    assert.equal(d.ok, true, "a stale FAIL inside the window is treated as the verdict");
    assert.equal(d.row.passed, false, "the run is failed on evidence 490 steps out of date");
  });
});

describe("the last 400 rows carry the run's own answer", () => {
  const tail400 = longLedger().slice(-400);

  it("both artifacts are in the window", () => {
    assert.equal(vw.independentVerdictsFromSteps(tail400).length, 1);
    assert.notEqual(vw.storedHeadFromSteps(tail400), null);
  });

  it("and the Verdict is written, bound", () => {
    const d = decide(tail400);
    assert.equal(d.ok, true);
    assert.equal(d.row.passed, true);
    assert.equal(d.row.unbound, false);
  });

  it("a stale early FAIL no longer decides — the latest verdict does", () => {
    const d = decide(longLedger({ earlyFail: true }).slice(-400));
    assert.equal(d.ok, true);
    assert.equal(d.row.passed, true);
  });
});

describe("verify reads the end of the ledger, and says when it did not read all of it", () => {
  it("THE FIX: the evidence window is taken from the newest rows", () => {
    const at = VERIFY.indexOf('.from("mission_steps")');
    assert.ok(at > 0, "HARNESS: verify no longer reads mission_steps");
    const block = VERIFY.slice(at, at + 400);
    assert.match(
      block,
      /\.order\("seq", \{ ascending: false \}\)/,
      "verify still reads the FIRST rows of the ledger, where the evidence never is",
    );
  });

  it("the helpers are still handed the steps in ledger order", () => {
    // Both are order-insensitive (they sort by seq), but a reversed array is a
    // trap for the next reader, and `storedHeadFromSteps` documents itself as
    // taking the last.
    assert.match(VERIFY, /\.reverse\(\)/);
  });

  it("a refusal over a truncated ledger says the ledger was truncated", () => {
    /* Anchored on the REFUSAL body. Matching `steps_truncated` anywhere in the
     * file kept this green when the field was deleted from the response — the
     * local variable and the comment that explains it both survived. A check
     * its own mutation cannot turn red is not a check. */
    const at = VERIFY.indexOf("if (!decision.ok)");
    assert.ok(at > 0, "HARNESS: verify no longer refuses on an undecidable verdict");
    const refusal = VERIFY.slice(at, VERIFY.indexOf("}", VERIFY.indexOf("}, 409);", at)));
    assert.match(refusal, /steps_truncated: stepsTruncated/, "a 409 implies the whole chain was read");
    assert.match(refusal, /steps_window: STEP_WINDOW/);
  });
});
