/**
 * THE FLEET LEDGER CARRIES THE WORD THE VERIFIER SAID.
 *
 * `src/fleet/coordinator.js` used to read the parent contract's verdict and
 * destroy it on the same line:
 *
 *     const v = verify(contract, repo, {...});
 *     parentVerdict = { passed: v.verdict === "PASS", summary: ... };
 *     log.append("FleetRollup", { ..., parent_verdict: parentVerdict.passed ? "PASS" : "FAIL" });
 *
 * `v.verdict` held PASS, FAIL or INCONCLUSIVE. Two lines later the ledger got a
 * boolean re-spelled as two words, so a parent contract that came back
 * INCONCLUSIVE — the verifier could not take its checkout, the done-when command
 * could not spawn, a predicate timed out — was written down as **FAIL**, and
 * `src/fleet/report.js` printed `Parent contract: FAIL` to a founder's terminal
 * for a contract nothing measured.
 *
 * FAIL is "I measured it and the work is wrong"; INCONCLUSIVE is "I could not
 * measure it". They want opposite responses. And the fleet ledger is append-only
 * and hash-chained, so unlike a database column this one cannot be migrated
 * later — the fix has to be at the moment of persistence, which is what these
 * tests pin.
 *
 * ── WHAT THIS FILE IS BUILT TO CATCH, AND IT IS NOT DELETION ────────────────
 *
 * The finding this session was that guards caught the total removal of a check
 * and were blind to half-presence: `security.test.js` stayed 20/20 green while
 * the exact payload that defeated the cloud sailed through. So the weakening
 * named and executed below is not "the field is gone". It is the field still
 * there, still holding a word from the closed four, still PASS on the passing
 * path — and still lying about the third word:
 *
 *     parent_verdict: parentVerdict.verdict === "PASS" ? "PASS" : "FAIL"
 *
 * One line, one ternary, and every green-path assertion in this repository still
 * passes. `WEAKENINGS` below reconstructs that line IN MEMORY and runs the same
 * assertion against it, so the guard is proved to distinguish the two rather
 * than asserted to.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

import { fleetStart, fleetRun, saveManifest, parentVerdictOf } from "../../src/fleet/coordinator.js";
import { formatFleetReport } from "../../src/fleet/report.js";
import { Log } from "../../src/log.js";
import { VERDICTS } from "../../src/verifiers/index.js";

const HERE = dirname(fileURLToPath(import.meta.url));

/**
 * A repository with exactly one commit — the least a `git worktree` checkout of
 * HEAD needs in order to be takeable at all, which is what makes the verdict
 * below INCONCLUSIVE for the command rather than for the checkout.
 */
function scaffoldRepo() {
  const repo = mkdtempSync(join(tmpdir(), "fleet-parent-verdict-"));
  const g = (...a) => spawnSync("git", a, { cwd: repo, stdio: "ignore" });
  g("init", "-q");
  g("config", "user.email", "f@t.dev");
  g("config", "user.name", "fleet");
  g("config", "commit.gpgsign", "false");
  writeFileSync(join(repo, "readme.txt"), "fleet\n");
  g("add", "-A");
  g("commit", "-q", "-m", "init");
  return { repo, git: g, cleanup: () => rmSync(repo, { recursive: true, force: true }) };
}

/**
 * Drive the REAL `fleetRun` rollup to the real `log.append`, with no stream
 * subprocesses at all.
 *
 * Zero streams is not a contrivance to dodge the expensive path — it is the one
 * shape that reaches the parent-contract branch (`verified === streams.length`,
 * 0 === 0) in under a second, so this guard runs on every `npm test` instead of
 * being the suite's third two-minute fleet. Everything downstream of the branch
 * is the production code path: the same `parentVerification`, the same
 * `parentVerdictOf`, the same `FleetRollup` append onto the same hash-chained
 * ledger, the same `endFleetPhase`.
 *
 * `doneWhen` is what steers the verdict: a command that cannot be spawned is
 * INCONCLUSIVE at src/verify.js:1360 ("could not run"), `false` exits non-zero
 * and is FAIL, `true` exits zero and is PASS.
 */
async function runFleetWithParent(doneWhen) {
  const { repo, git, cleanup } = scaffoldRepo();
  try {
    const manifest = {
      schema_version: 1,
      fleet_id: "fi_PARENTWORD",
      parent: { goal: "carry the word", done_when: doneWhen },
      streams: [],
      stream_results: {},
      policy: { defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [] },
    };
    saveManifest(repo, manifest);
    fleetStart(repo, manifest);
    // The rollup checks this branch out before grading; without it the branch
    // throws a FleetError and nothing is graded at all.
    git("branch", `fleet/${manifest.fleet_id}/integration`);

    const { parentVerdict } = await fleetRun(repo, manifest, { keysHome: repo });
    const events = new Log(join(repo, ".stwin")).read();

    // RULE 5 / RULE 4. The ledger is a side effect, and "the rollup never ran"
    // and "the rollup recorded the wrong word" leave a ledger with no
    // FleetRollup in it either way. Assert the run happened before reading what
    // it said, and say HARNESS when it did not.
    const rollup = events.find((e) => e.type === "FleetRollup");
    assert.ok(rollup, `HARNESS: fleetRun produced no FleetRollup for done_when ${JSON.stringify(doneWhen)} — the rollup branch never ran, so nothing here measured the ledger`);
    assert.ok(parentVerdict, "HARNESS: fleetRun returned no parentVerdict, so the parent contract was never graded");

    return {
      recorded: rollup.payload.parent_verdict,
      parentVerdict,
      phase: events.filter((e) => e.type === "MissionPhaseChanged").at(-1)?.payload?.to ?? null,
      events,
    };
  } finally {
    cleanup();
  }
}

/**
 * THE ONE-LINE WEAKENINGS, RECONSTRUCTED IN MEMORY.
 *
 * Neither is applied to the source tree — the source is never edited to prove a
 * guard, because a mutation left behind is a defect shipped. Each takes the same
 * `verify()`-shaped verdict `parentVerdictOf` takes and returns the word that
 * version of `coordinator.js` would have appended.
 */
const WEAKENINGS = {
  /* The defect exactly as it shipped: the word is read and collapsed to a
   * boolean on the same line, then re-spelled as two words at the append. */
  "collapse to a boolean (the original)": (v) => {
    const pv = { passed: v?.verdict === "PASS" };
    return pv.passed ? "PASS" : "FAIL";
  },
  /* HALF-PRESENCE. `verdict` is carried, the closed vocabulary is honoured, the
   * PASS path is byte-identical — and INCONCLUSIVE still lands as FAIL. This is
   * the edit a reviewer waves through. */
  "carry the word but fold the third one into FAIL": (v) => {
    const pv = parentVerdictOf(v);
    return pv.verdict === "PASS" ? "PASS" : "FAIL";
  },
};

/**
 * The assertion, written once so it can be aimed at the product and at each
 * weakening without drifting between them.
 * @param {string} recorded  the word that would land in the ledger
 */
function theLedgerCarriesTheWord(recorded) {
  assert.notEqual(recorded, "FAIL",
    "an INCONCLUSIVE parent contract was written into the append-only ledger as FAIL — " +
    "FAIL says the work was measured and is wrong; nothing measured it");
  assert.equal(recorded, "INCONCLUSIVE",
    `the ledger recorded ${JSON.stringify(recorded)} for a parent contract the verifier could not run`);
}

describe("an INCONCLUSIVE parent contract is not written into the fleet ledger as FAIL", () => {
  it("records INCONCLUSIVE when the parent's done-when could not be run", { timeout: 60000 }, async () => {
    // A binary that does not exist. `execFileSync` fails with ENOENT, which
    // src/verify.js grades INCONCLUSIVE ("could not run"), never FAIL — nothing
    // about the work was measured.
    const { recorded, parentVerdict, phase } = await runFleetWithParent("stwin-no-such-binary-xyz --version");

    theLedgerCarriesTheWord(recorded);

    // The returned verdict and the recorded word are the same fact. If they can
    // disagree, one of them is decoration.
    assert.equal(parentVerdict.verdict, "INCONCLUSIVE");
    assert.equal(parentVerdict.passed, false,
      "INCONCLUSIVE is never promoted to a pass — `passed` stays exactly `verdict === \"PASS\"`");

    // DEFECT 1(b), made mechanical rather than argued. The phase word stays
    // ABANDONED, because `src/lifecycle.js:17` closes STATES without a FAILED
    // and `morning/lib/run.js:579` archives only {COMPLETED, ABANDONED} — a
    // twelfth word would leave this ledger unarchived and the NEXT fleet dead on
    // "a mission already exists". What makes the collision unreadable is not a
    // rename, it is that the FleetRollup one event earlier says which kind of
    // ending this was.
    assert.equal(phase, "ABANDONED", "a fleet that ended must record a terminal phase or it closes the lane");
    assert.notEqual(recorded, phase,
      "the phase word and the verdict word landed identical, so the ledger no longer distinguishes " +
      "'the attempt stopped ungraded' from 'the parent contract was graded'");
  });

  it("goes red against each one-line weakening, reconstructed in memory", { timeout: 60000 }, async () => {
    const { parentVerdict, events } = await runFleetWithParent("stwin-no-such-binary-xyz --version");
    assert.equal(parentVerdict.verdict, "INCONCLUSIVE", "HARNESS: the arm under test is not INCONCLUSIVE");

    // The verdict shape the coordinator handed `parentVerdictOf`, rebuilt from
    // what it recorded — so each weakening is fed the same input the product got.
    const asVerified = { verdict: parentVerdict.verdict, results: [{ id: "fleet-ok", status: "INCONCLUSIVE" }] };

    for (const [name, weakened] of Object.entries(WEAKENINGS)) {
      const wrong = weakened(asVerified);
      assert.equal(wrong, "FAIL", `HARNESS: the weakening "${name}" did not reproduce the defect it is named for`);
      assert.throws(
        () => theLedgerCarriesTheWord(wrong),
        assert.AssertionError,
        `the guard stayed green against the weakening "${name}" — it is not measuring the thing it is named for`,
      );
    }

    // …and the guard is not green merely because it is strict about everything:
    // the real run's word survives the same assertion.
    const rollup = events.find((e) => e.type === "FleetRollup");
    assert.doesNotThrow(() => theLedgerCarriesTheWord(rollup.payload.parent_verdict));
  });

  it("still records PASS, and still completes, when the parent contract passes", { timeout: 60000 }, async () => {
    // The fix must not be bought by breaking the green path — the case every
    // other fleet suite asserts on.
    const { recorded, parentVerdict, phase } = await runFleetWithParent("test -d .")   /* Round 4: `true` is no check by construction */;
    assert.equal(recorded, "PASS");
    assert.equal(parentVerdict.passed, true);
    assert.equal(phase, "COMPLETED");
  });

  it("still records FAIL — and only FAIL — when the parent contract was measured and is wrong", { timeout: 60000 }, async () => {
    // The other half of rule 4: a guard that refuses FAIL everywhere would pass
    // this file and destroy the distinction in the other direction.
    const { recorded, parentVerdict, phase } = await runFleetWithParent("false");
    assert.equal(recorded, "FAIL",
      "a parent contract that ran and exited non-zero WAS measured; recording anything but FAIL loses that");
    assert.equal(parentVerdict.passed, false);
    assert.equal(phase, "ABANDONED");
  });
});

describe("parentVerdictOf never invents a verdict and never rules against unmeasured work", () => {
  for (const word of VERDICTS) {
    it(`carries ${word} through unchanged`, () => {
      const out = parentVerdictOf({ verdict: word, results: [{ id: "fleet-ok", status: word }] });
      assert.equal(out.verdict, word);
      assert.equal(out.passed, word === "PASS",
        "`passed` is exactly `verdict === \"PASS\"` — the exit code in bin/stwin.js reads it");
      assert.equal(out.summary, `fleet-ok: ${word}`);
    });
  }

  it("normalises a word outside the closed four to INCONCLUSIVE, never to FAIL", () => {
    // Same rule as `judge()` in src/verifiers/index.js: an unrecognised verdict
    // is refused, not interpreted, and refusing to interpret it is not the same
    // as ruling that the work is wrong.
    for (const v of [{ verdict: "WOBBLE" }, { verdict: "pass" }, { verdict: 42 }, {}, null, undefined]) {
      const out = parentVerdictOf(v);
      assert.equal(out.verdict, "INCONCLUSIVE", `${JSON.stringify(v)} was interpreted rather than refused`);
      assert.equal(out.passed, false, `${JSON.stringify(v)} was promoted to a pass`);
      assert.notEqual(out.verdict, "FAIL");
    }
  });

  it("only ever produces a word from the closed four", () => {
    for (const v of [{ verdict: "PASS" }, { verdict: "FAIL" }, { verdict: "INCONCLUSIVE" },
      { verdict: "ABANDONED" }, { verdict: "WOBBLE" }, null]) {
      assert.ok(VERDICTS.includes(parentVerdictOf(v).verdict),
        `a fifth word escaped: ${JSON.stringify(parentVerdictOf(v).verdict)}`);
    }
  });
});

describe("the fleet report prints the word, not a boolean re-spelled", () => {
  const MANIFEST = { fleet_id: "fi_R", parent: { goal: "probe" } };
  const RESULTS = [{ stream_key: "alpha", status: "completed", detail: "verified" }];

  it("says INCONCLUSIVE for a parent contract nothing measured", () => {
    const out = formatFleetReport(MANIFEST, RESULTS, parentVerdictOf({ verdict: "INCONCLUSIVE", results: [] }));
    assert.match(out, /Parent contract: INCONCLUSIVE/);
    assert.doesNotMatch(out, /Parent contract: FAIL/,
      "the terminal told a founder their work is wrong about a contract that was never graded");
  });

  it("still says PASS and FAIL for the two words that were always right", () => {
    assert.match(formatFleetReport(MANIFEST, RESULTS, parentVerdictOf({ verdict: "PASS", results: [] })),
      /Parent contract: PASS/);
    assert.match(formatFleetReport(MANIFEST, RESULTS, parentVerdictOf({ verdict: "FAIL", results: [] })),
      /Parent contract: FAIL/);
  });

  it("does not guess FAIL for a manifest written before the word was recorded", () => {
    // `.stwin/fleet/manifest.json` on a disk somewhere carries `{passed, summary}`
    // and nothing else. `passed: false` really could have been either word — the
    // information was destroyed at write time and cannot be recovered at read
    // time. Guessing FAIL here would reproduce the defect at the point of display
    // after it was fixed at the point of persistence.
    const legacy = formatFleetReport(MANIFEST, RESULTS, { passed: false, summary: "fleet-ok: ?" });
    assert.doesNotMatch(legacy, /Parent contract: FAIL/);
    assert.match(legacy, /Parent contract: NOT PASS \(word not recorded\)/);

    // `passed: true` is safe in the other direction and must stay readable.
    assert.match(formatFleetReport(MANIFEST, RESULTS, { passed: true, summary: "fleet-ok: PASS" }),
      /Parent contract: PASS/);
  });
});

describe("the coordinator does not re-derive the word from the boolean", () => {
  it("the FleetRollup append reads parentVerdict.verdict, not parentVerdict.passed", async () => {
    // A call-site guard, the shape test/wiring.test.js uses, and here for the
    // reason that file gives: the unit above is correct, and the defect was that
    // the correct value was not the one handed to `log.append`. A unit test over
    // `parentVerdictOf` alone cannot see a caller that ignores it (rule 6).
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(join(HERE, "..", "..", "src", "fleet", "coordinator.js"), "utf8");

    const rollups = src.match(/log\.append\(\s*"FleetRollup"[\s\S]*?\}\s*,\s*"human"\s*\)/g) || [];
    assert.equal(rollups.length, 2,
      "expected exactly two FleetRollup appends in src/fleet/coordinator.js — the graded branch and " +
      "the SKIPPED branch. This count is the guard: a third one added without carrying the verdict " +
      "word must break this rather than slip past it");

    const graded = rollups.find((r) => !/"SKIPPED"/.test(r));
    assert.ok(graded, "HARNESS: neither FleetRollup append looks like the graded branch");
    assert.match(graded, /parent_verdict:\s*parentVerdict\.verdict/,
      "the graded FleetRollup no longer appends the verdict word");
    assert.doesNotMatch(graded, /parent_verdict:[^,\n]*passed/,
      "the graded FleetRollup derives its ledger word from the boolean again — " +
      "that is the defect, and INCONCLUSIVE lands as FAIL");
  });
});
