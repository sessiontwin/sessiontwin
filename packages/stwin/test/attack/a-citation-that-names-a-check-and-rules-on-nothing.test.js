/**
 * A CITATION THAT NAMES A CHECK AND RULES ON NOTHING.
 *
 * `decide()` (src/verifiers/index.js) refuses a PASS or a FAIL that cites
 * nothing measured. One shape of that rule was pinned when it was written — the
 * empty array, test/security.test.js — and the empty array is not the shape that
 * defeated the cloud. The shape that did is an entry carrying an IDENTITY AND NO
 * RULING:
 *
 *     {type: "command", cmd: "npm test"}      names WHICH check, says nothing
 *     {id: "done-when"}                       about WHAT it found
 *     {type: "command", cmd: "npm test", exitCode: 0}
 *
 * One string field, and a PASS is minted out of it. `exitCode`, `detail` and
 * `judged` DESCRIBE an observation; they cannot carry one, and reading "exit 0"
 * as PASS is a judgement this seam did not watch anyone make. The runtime's
 * `citationOf` mirrors `observation()` in
 * the cloud product's shared verdict-write module, deliberately, so this
 * file grades the runtime's copy the way the cloud's copy was graded.
 *
 * The honest direction is graded in the same file and is not decoration: a
 * citation carrying both halves must still record PASS, INCONCLUSIVE and
 * ABANDONED may still cite nothing, and the legacy `{command, ok:true}` shape is
 * still a citation. A guard that refuses everything is not a guard — it is an
 * outage with a good reason, and it would be found by its users, not its tests.
 *
 * ─── MEASURED 2026-08-31, node v22.22.0, darwin 25.2.0 ─────────────────────
 *
 * Against src/verifiers/index.js as it stands: 14 tests, 14 pass, 0 fail.
 *
 * Then six mutations, each applied to a COPY of src/ outside the repository
 * (src/ belongs to runtime-core-hand this wave and was not edited), control run
 * green at 14/14 first. Every test in this file is red under at least one:
 *
 *   MA  the cites-evidence rule deleted outright from `judge()` 7 pass, 7 FAIL
 *   MB  the HALF-RULE — `cited = offered`, i.e. count the
 *       entries instead of the citations. This is what the
 *       rule looks like if it is written to satisfy the
 *       empty-array test alone, and it is the cloud's own
 *       defeat                                                 7 pass, 7 FAIL
 *   MC  `citationOf` returns null for everything — the guard
 *       that refuses everything                                9 pass, 5 FAIL
 *   MD  the rule broadened to all four verdicts, so
 *       INCONCLUSIVE must fake a citation too                 12 pass, 2 FAIL
 *   ME  a word outside the closed four falls through to the
 *       legacy `{ok}` boolean instead of being refused        13 pass, 1 FAIL
 *   MF  `decideSync` stops sharing `judge()` — two doors,
 *       one of them ungoverned                                13 pass, 1 FAIL
 *
 * MB is the one worth reading twice. It is a plausible implementation, it
 * satisfies the only test that existed for this rule this morning, and under it
 * `{verdict:"PASS", evidence:[{cmd:"npm test"}]}` is a PASS. Measured, not
 * argued: test/security.test.js run against the MB copy is 20 tests, 20 pass,
 * 0 fail, while this file is 7 red. Against the MA copy — the rule gone
 * altogether — security.test.js is 19 pass, 1 fail (its empty-array pin). So
 * the existing pin sees the rule's absence and cannot see its half-presence,
 * which is the gap this file is here to hold.
 *
 * Note for whoever reads security.test.js next: the two describes there still
 * headed "HOLE, LEFT RED" both PASS now — the holes they name were fixed today.
 * Their prose is stale, not their assertions; that is a note, not a finding, and
 * that file is not this territory's to edit.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { register, decide, decideSync, VERDICTS } from "../../src/verifiers/index.js";

/** Register a verifier that answers with exactly this, and ask decide() for it. */
let n = 0;
async function answering(result) {
  const id = `test.citation-${++n}.v1`;
  register({ id, kind: "code", decides: () => true, run: async () => result });
  return decide(id, {});
}

/** The same, through the synchronous door. */
function answeringSync(result) {
  const id = `test.citation-sync-${++n}.v1`;
  register({ id, kind: "code", decides: () => true, run: () => result });
  return decideSync(id, {});
}

const PASS_ = (evidence) => ({ verdict: "PASS", evidence, confidence: 1, reason: "the suite was green" });
const FAIL_ = (evidence) => ({ verdict: "FAIL", evidence, confidence: 1, reason: "the suite was red" });

describe("THE SHAPE THAT DEFEATED THE CLOUD — an identity with no ruling", () => {
  test("`{type:'command', cmd:'x'}` names a check, rules on nothing, and cannot mint a PASS", async () => {
    const r = await answering(PASS_([{ type: "command", cmd: "npm test" }]));
    assert.equal(r.verdict, "INCONCLUSIVE",
      "one string field named WHICH check ran and nothing said WHAT it found — that is not a measurement");
    assert.match(r.reason, /citing nothing that was measured/);
    assert.match(r.reason, /1 entry was offered/,
      `the refusal must distinguish 'cited nothing' from 'offered something unusable': ${r.reason}`);
    assert.doesNotMatch(r.reason, /its evidence list was empty/,
      "the list was NOT empty — saying so would describe a different event than the one that happened");
  });

  test("`{id:'x'}` alone is not an observation either", async () => {
    const r = await answering(PASS_([{ id: "done-when" }]));
    assert.equal(r.verdict, "INCONCLUSIVE");
    assert.equal(r.confidence, 0, "a refused verdict claims no confidence");
  });

  test("the same shape cannot mint a FAIL — a fabricated accusation is refused like a fabricated PASS", async () => {
    const r = await answering(FAIL_([{ type: "command", cmd: "npm test" }]));
    assert.equal(r.verdict, "INCONCLUSIVE",
      "FAIL claims a measurement too, and an unmeasured FAIL is an accusation nobody made");
  });

  test("three unusable entries are counted, not collapsed into 'empty'", async () => {
    const r = await answering(PASS_([
      { type: "command", cmd: "npm test", exitCode: 0 },
      { cmd: "npm run lint", detail: "clean" },
      { id: "done-when", judged: "deterministic" },
    ]));
    assert.equal(r.verdict, "INCONCLUSIVE");
    assert.match(r.reason, /3 entries were offered/,
      `three refused candidates and an empty array are different events: ${r.reason}`);
  });

  test("`exitCode: 0` is not a ruling — reading it as PASS is a judgement this seam did not make", async () => {
    const r = await answering(PASS_([{ type: "command", cmd: "npm test", exitCode: 0, stdoutDigest: "abc123def456" }]));
    assert.equal(r.verdict, "INCONCLUSIVE",
      "the process exited 0; whether that satisfied the contract is the thing nobody wrote down");
  });
});

describe("a ruling outside the closed four is refused, not interpreted", () => {
  test("`status: 'VERIFIED'` is a fifth word, and it does not fall through to the legacy boolean", async () => {
    const r = await answering(PASS_([{ id: "done-when", status: "VERIFIED", ok: true }]));
    assert.equal(r.verdict, "INCONCLUSIVE",
      `a caller that wrote an unknown word has not been silent — it said something this side does not understand, ` +
      `and ${VERDICTS.join("/")} is the whole vocabulary`);
  });

  test("`{status:'PASS', ok:false}` contradicts itself and is still a citation — both halves are there", async () => {
    // THE LIMIT OF THIS SEAM, NAMED: `citationOf` resolves this entry DOWNWARD to
    // FAIL, and `decide()` passes evidence through unchanged, so which way it was
    // resolved is not observable from here. Both PASS and FAIL are admissible
    // words, so what is gradeable at this layer is admission, and only that is
    // asserted. The resolution direction is the cloud's rule, tested there.
    const r = await answering(FAIL_([{ id: "done-when", status: "PASS", ok: false }]));
    assert.equal(r.verdict, "FAIL", "a self-contradicting entry still names a check and still rules");
  });
});

describe("the honest direction — a guard that refuses everything is not a guard", () => {
  test("an id and a ruling from the closed four record PASS, unchanged", async () => {
    const r = await answering(PASS_([{ id: "done-when", status: "PASS", type: "command", cmd: "npm test", exitCode: 0 }]));
    assert.equal(r.verdict, "PASS", "both halves are present; refusing this would make the rule refuse everything");
    assert.equal(r.confidence, 1);
    assert.equal(r.reason, "the suite was green", "the verifier's own sentence survives, not a refusal's");
    assert.equal(r.evidence.length, 1, "evidence is recorded as offered, never rewritten");
  });

  test("a legacy `{command, ok:true}` entry is a citation — identity from `command`, ruling from the boolean", async () => {
    const r = await answering(PASS_([{ command: "npm test", ok: true }]));
    assert.equal(r.verdict, "PASS");
  });

  test("one usable citation among unusable ones is enough", async () => {
    const r = await answering(PASS_([
      { type: "command", cmd: "npm run lint" },
      { id: "done-when", status: "PASS" },
    ]));
    assert.equal(r.verdict, "PASS", "the rule is 'cites something measured', not 'cites nothing unmeasured'");
  });

  test("INCONCLUSIVE may cite nothing, and is not rewritten into a refusal of itself", async () => {
    const r = await answering({ verdict: "INCONCLUSIVE", evidence: [], confidence: 0, reason: "the toolchain was not trustworthy" });
    assert.equal(r.verdict, "INCONCLUSIVE");
    assert.equal(r.reason, "the toolchain was not trustworthy",
      "INCONCLUSIVE admits there was no measurement — forcing it to fake a citation would be the same defect twice");
  });

  test("ABANDONED may cite nothing", async () => {
    const r = await answering({ verdict: "ABANDONED", evidence: [], confidence: 0, reason: "the budget ran out first" });
    assert.equal(r.verdict, "ABANDONED");
    assert.equal(r.reason, "the budget ran out first");
  });
});

describe("the second entry point is the same rule, not a second policy", () => {
  // `decideSync` was added to src/verifiers/index.js because this runtime's real
  // verification path cannot await. Two doors into one judgement is the shape
  // this repository keeps producing defects in — two lists for one question —
  // so the citation rule is asked through BOTH doors here. Today they share
  // `judge()`; the day one of them stops sharing it, these go red.
  test("an identity with no ruling cannot mint a PASS through `decideSync` either", () => {
    const r = answeringSync(PASS_([{ type: "command", cmd: "npm test", exitCode: 0 }]));
    assert.equal(r.verdict, "INCONCLUSIVE",
      "a caller that cannot await is not a caller that may be lied to");
    assert.match(r.reason, /citing nothing that was measured/);
  });

  test("and a real citation still records PASS through `decideSync`", () => {
    const r = answeringSync(PASS_([{ id: "done-when", status: "PASS" }]));
    assert.equal(r.verdict, "PASS");
  });
});
