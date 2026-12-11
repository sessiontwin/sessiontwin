/**
 * `_shared/verdict-evidence.ts` — `missionVerdictState()` + `verdictEvidence()`.
 *
 * Pure, no I/O, handed over by edge-hand with no test of its own. Migration
 * 20260830093000 says the law in its own words: "UNVERIFIED is a DERIVED
 * state — a mission with NO verdict row — and absence is how it is expressed,
 * never a written row saying so." Three properties this file exists to
 * outlive any future reader who "simplifies" them:
 *
 *   1. UNVERIFIED comes ONLY from a missing row. Nothing may widen
 *      `verdicts.passed` into an enum that can spell it — migration cd0469b
 *      deliberately kept that out.
 *   2. `self_critique_path: null` is DATA, never a synthesized FAIL. The
 *      column comment says so; this file proves the state derivation cannot
 *      even see the column.
 *   3. `attempt_cost.usd` absent stays `null`, never `0`. This repo has a
 *      scar on exactly this shape: a `toFixed(0)` once printed `SPEND: $0`
 *      for a mission that had honestly measured $0.0038.
 *
 * And the conflation `decideVerdictRow` (`_shared/verdict-write.ts:254`)
 * writes on purpose: `passed = independentPassed && !unbound`, so "the
 * verifier said FAIL" and "the verifier said PASS and nothing binds it" both
 * land as `passed: false`. INCONCLUSIVE is the word for the second one —
 * FAIL there would be a claim about work nothing can be shown about, the same
 * over-claim as PASS pointed the other way. Pinned below so nobody folds the
 * unbound branch back into FAIL because the two rows look alike.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

const evidenceMod = await import(
  pathToFileURL(join(ROOT, "functions/_shared/verdict-evidence.ts")).href
);
const { missionVerdictState, verdictEvidence, VERDICT_STATES, UNVERIFIED } = evidenceMod;

const writeSrc = read("functions/_shared/verdict-write.ts");
const evidenceSrc = read("functions/_shared/verdict-evidence.ts");

/** A verdict row that throws if `missionVerdictState` reads a key it must not. */
function guardedVerdict(base, forbiddenKeys) {
  return new Proxy(base, {
    get(target, prop, receiver) {
      if (typeof prop === "string" && forbiddenKeys.includes(prop)) {
        throw new Error(`FORBIDDEN READ: state derivation touched "${prop}"`);
      }
      return Reflect.get(target, prop, receiver);
    },
  });
}

const EVIDENCE_KEYS = [
  "self_critique_path",
  "self_critique_digest",
  "pack_digest",
  "skills_granted",
  "attempt_cost",
];

describe("missionVerdictState — the four states, only from a row or its absence", () => {
  it("no mission, no verdict → UNVERIFIED / absence / no_verdict_row", () => {
    const state = missionVerdictState(null, null);
    assert.equal(state.state, "UNVERIFIED");
    assert.equal(state.state_source, "absence");
    assert.equal(state.state_reason, "no_verdict_row");
    assert.equal(state.verdict_present, false);
    assert.equal(state.loop_failed, false);
  });

  it("mission present, verdict undefined → still UNVERIFIED / absence", () => {
    const state = missionVerdictState({ id: "m1", status: "completed" }, undefined);
    assert.equal(state.state, UNVERIFIED);
    assert.equal(state.state_source, "absence");
  });

  it("a non-row verdict (array) is absence, not a row", () => {
    const state = missionVerdictState({ id: "m1" }, []);
    assert.equal(state.state, "UNVERIFIED");
    assert.equal(state.state_source, "absence");
    assert.equal(state.verdict_present, false);
  });

  it("unbound===true → INCONCLUSIVE, not FAIL, not PASS", () => {
    const state = missionVerdictState({ status: "completed" }, { passed: true, unbound: true });
    assert.equal(state.state, "INCONCLUSIVE");
    assert.equal(state.state_source, "verdict");
    assert.equal(state.state_reason, "ledger_not_bound");
    assert.equal(state.verdict_present, true);
  });

  it("ledger_unbound===true alone also reads INCONCLUSIVE", () => {
    const state = missionVerdictState({}, { passed: true, ledger_unbound: true });
    assert.equal(state.state, "INCONCLUSIVE");
    assert.equal(state.state_reason, "ledger_not_bound");
  });

  it("binding===\"unbound\" alone also reads INCONCLUSIVE", () => {
    const state = missionVerdictState({}, { passed: true, binding: "unbound" });
    assert.equal(state.state, "INCONCLUSIVE");
    assert.equal(state.state_reason, "ledger_not_bound");
  });

  it("passed===true, not unbound → PASS", () => {
    const state = missionVerdictState({ status: "completed" }, { passed: true, unbound: false });
    assert.equal(state.state, "PASS");
    assert.equal(state.state_source, "verdict");
    assert.equal(state.state_reason, "verdict_passed");
  });

  it("passed===false, not unbound → FAIL", () => {
    const state = missionVerdictState({ status: "completed" }, { passed: false, unbound: false });
    assert.equal(state.state, "FAIL");
    assert.equal(state.state_source, "verdict");
    assert.equal(state.state_reason, "verdict_failed");
  });

  for (const passed of [null, undefined, 1, 0, "true", "false", "PASS"]) {
    it(`passed neither true nor false (${JSON.stringify(passed)}) → INCONCLUSIVE`, () => {
      const state = missionVerdictState({}, { passed });
      assert.equal(state.state, "INCONCLUSIVE");
      assert.equal(state.state_source, "verdict");
      assert.equal(state.state_reason, "verdict_says_nothing");
    });
  }

  it("loop_failed is carried beside the state, never folded into it", () => {
    for (const status of ["failed", "cancelled"]) {
      const state = missionVerdictState({ status }, { passed: true, unbound: false });
      assert.equal(state.loop_failed, true, status);
      assert.equal(state.state, "PASS", status);
    }
    const ok = missionVerdictState({ status: "completed" }, { passed: true, unbound: false });
    assert.equal(ok.loop_failed, false);
    const noMission = missionVerdictState(undefined, { passed: true, unbound: false });
    assert.equal(noMission.loop_failed, false);
  });
});

describe("THE CONFLATION — decideVerdictRow's own passed:false shape", () => {
  /* Both rows below are exactly what `decideVerdictRow` (verdict-write.ts:254,
   * 259-273) writes: `passed = independentPassed && !unbound`. Same
   * `passed: false`; only `unbound`/`ledger_unbound`/`binding` differ, because
   * only those fields say which of the two very different things happened. */
  it("verifier PASSED, ledger unbound → INCONCLUSIVE, never FAIL", () => {
    const row = {
      workspace_id: "w1", mission_id: "m1", attempt: 1,
      passed: false, unbound: true, ledger_unbound: true, binding: "unbound",
      head_authenticated: false,
    };
    const state = missionVerdictState({ status: "completed" }, row);
    assert.equal(state.state, "INCONCLUSIVE");
    assert.equal(state.state_reason, "ledger_not_bound");
    assert.notEqual(state.state, "FAIL");
  });

  it("verifier FAILED, ledger bound → FAIL — the other passed:false", () => {
    const row = {
      workspace_id: "w1", mission_id: "m1", attempt: 1,
      passed: false, unbound: false, ledger_unbound: false, binding: "abc123hash",
      head_authenticated: false,
    };
    const state = missionVerdictState({ status: "completed" }, row);
    assert.equal(state.state, "FAIL");
    assert.equal(state.state_reason, "verdict_failed");
  });
});

describe("UNVERIFIED is derived from absence, and structurally cannot be written", () => {
  it("VERDICT_STATES names exactly four states — no fifth smuggled in", () => {
    assert.deepEqual([...VERDICT_STATES].sort(), ["FAIL", "INCONCLUSIVE", "PASS", "UNVERIFIED"]);
  });

  it("state===UNVERIFIED if and only if state_source===\"absence\", across every row shape", () => {
    const rows = [
      null, undefined, [],
      { passed: true, unbound: true },
      { passed: false, unbound: true },
      { passed: true, unbound: false },
      { passed: false, unbound: false },
      { passed: null },
      { passed: "PASS" },
      { ledger_unbound: true },
      { binding: "unbound" },
    ];
    for (const verdict of rows) {
      const state = missionVerdictState({ status: "completed" }, verdict);
      assert.equal(
        state.state === "UNVERIFIED",
        state.state_source === "absence",
        `row ${JSON.stringify(verdict)} broke the absence<->UNVERIFIED equivalence`,
      );
      // The half that matters most: a present row can NEVER read UNVERIFIED.
      if (state.verdict_present) assert.notEqual(state.state, "UNVERIFIED");
    }
  });

  it("STRUCTURAL: state derivation never reads the evidence columns at all", () => {
    const forbidden = EVIDENCE_KEYS;
    const passing = guardedVerdict({ passed: true, unbound: false }, forbidden);
    assert.doesNotThrow(() => missionVerdictState({ status: "completed" }, passing));
    assert.equal(missionVerdictState({ status: "completed" }, passing).state, "PASS");

    const failing = guardedVerdict({ passed: false, unbound: false }, forbidden);
    assert.doesNotThrow(() => missionVerdictState({ status: "completed" }, failing));
    assert.equal(missionVerdictState({ status: "completed" }, failing).state, "FAIL");

    const unbound = guardedVerdict({ passed: false, unbound: true }, forbidden);
    assert.doesNotThrow(() => missionVerdictState({ status: "completed" }, unbound));
  });

  it("SOURCE GUARD: `passed` is never compared against a string, and stays boolean-typed in the writer", () => {
    // The migration this module documents (20260830093000) deliberately did NOT
    // widen `passed` into a state enum. If a later edit starts comparing
    // `passed` to a string state word, that widening has begun.
    assert.doesNotMatch(evidenceSrc, /verdict\.passed\s*===?\s*["']/);
    assert.doesNotMatch(writeSrc, /passed:\s*["']/);
    assert.match(writeSrc, /passed:\s*boolean;/, "decideVerdictRow's row type must still declare passed as boolean");
  });
});

describe("verdictEvidence — self_critique_path: null is data, never a synthesized FAIL", () => {
  it("no verdict row → verdictEvidence returns null, not an object of nulls", () => {
    assert.equal(verdictEvidence(null), null);
    assert.equal(verdictEvidence(undefined), null);
    assert.equal(verdictEvidence([]), null);
  });

  it("self_critique_path: null leaves a PASS as PASS", () => {
    const verdict = { passed: true, unbound: false, self_critique_path: null };
    const state = missionVerdictState({ status: "completed" }, verdict);
    assert.equal(state.state, "PASS");
    const evidence = verdictEvidence(verdict);
    assert.equal(evidence.self_critique.present, false);
    assert.equal(evidence.self_critique.path, null);
  });

  it("self_critique_path: null leaves a FAIL as FAIL — absence cuts neither way", () => {
    const verdict = { passed: false, unbound: false, self_critique_path: null };
    assert.equal(missionVerdictState({ status: "completed" }, verdict).state, "FAIL");
    assert.equal(verdictEvidence(verdict).self_critique.present, false);
  });

  it("self_critique_path present, with digest → carried and trimmed", () => {
    const evidence = verdictEvidence({
      self_critique_path: "  .sessiontwin/self-critique.md  ",
      self_critique_digest: "deadbeef",
    });
    assert.equal(evidence.self_critique.present, true);
    assert.equal(evidence.self_critique.path, ".sessiontwin/self-critique.md");
    assert.equal(evidence.self_critique.digest, "deadbeef");
  });

  it("self_critique_path whitespace-only → treated as absent", () => {
    const evidence = verdictEvidence({ self_critique_path: "   " });
    assert.equal(evidence.self_critique.present, false);
    assert.equal(evidence.self_critique.path, null);
  });
});

describe("attempt_cost.usd — absent stays null, never 0, and $0.0038 is not rounded away", () => {
  it("attempt_cost absent entirely → null, not an object of zeros", () => {
    const evidence = verdictEvidence({ passed: true });
    assert.equal(evidence.attempt_cost, null);
  });

  it("attempt_cost present, usd missing → usd:null, excluded from measured_keys, wall_seconds still counted", () => {
    const evidence = verdictEvidence({
      attempt_cost: { wall_seconds: 42, input_tokens: 100 },
    });
    assert.equal(evidence.attempt_cost.usd, null);
    assert.equal(evidence.attempt_cost.wall_seconds, 42);
    assert.equal(evidence.attempt_cost.input_tokens, 100);
    assert.equal(evidence.attempt_cost.output_tokens, null);
    assert.deepEqual(evidence.attempt_cost.measured_keys.sort(), ["input_tokens", "wall_seconds"]);
    assert.equal(evidence.attempt_cost.measured_keys.includes("usd"), false);
    // The exact scar: nothing here may render or return 0 for a missing dollar figure.
    assert.notEqual(evidence.attempt_cost.usd, 0);
  });

  it("usd: 0.0038 is preserved exactly — the scar this test is named for", () => {
    const evidence = verdictEvidence({
      attempt_cost: { wall_seconds: 9, usd: 0.0038, usd_source: "ledger" },
    });
    assert.equal(evidence.attempt_cost.usd, 0.0038);
    assert.equal(typeof evidence.attempt_cost.usd, "number");
    assert.ok(evidence.attempt_cost.measured_keys.includes("usd"));
    assert.equal(evidence.attempt_cost.usd_source, "ledger");
    // A `toFixed(0)` reader would print "0" for this value; assert the module
    // itself does not perform that rounding — the raw float survives.
    assert.notEqual(String(evidence.attempt_cost.usd), "0");
  });

  it("usd: 0 (a genuinely free attempt) is measured — not the same fact as absent", () => {
    const evidence = verdictEvidence({ attempt_cost: { usd: 0 } });
    assert.equal(evidence.attempt_cost.usd, 0);
    assert.ok(evidence.attempt_cost.measured_keys.includes("usd"));
  });

  it("usd garbage (negative, NaN, string) is null — never coerced into a number", () => {
    for (const bad of [-1, NaN, "0.5", Infinity, true]) {
      const evidence = verdictEvidence({ attempt_cost: { usd: bad } });
      assert.equal(evidence.attempt_cost.usd, null, JSON.stringify(bad));
      assert.equal(evidence.attempt_cost.measured_keys.includes("usd"), false, JSON.stringify(bad));
    }
  });

  it("usd_source is only carried when usd was actually measured", () => {
    const evidence = verdictEvidence({ attempt_cost: { usd_source: "ledger" } });
    assert.equal(evidence.attempt_cost.usd, null);
    assert.equal(evidence.attempt_cost.usd_source, null);
  });
});

describe("skills_granted — null (not recorded) and [] (recorded, empty) are different facts", () => {
  it("absent/null → skills_granted:null, skills_granted_count:null", () => {
    const a = verdictEvidence({ passed: true });
    assert.equal(a.skills_granted, null);
    assert.equal(a.skills_granted_count, null);
    const b = verdictEvidence({ skills_granted: null });
    assert.equal(b.skills_granted, null);
    assert.equal(b.skills_granted_count, null);
  });

  it("[] → skills_granted:[], skills_granted_count:0 — and this is NOT the same fact as null", () => {
    const evidence = verdictEvidence({ skills_granted: [] });
    assert.deepEqual(evidence.skills_granted, []);
    assert.equal(evidence.skills_granted_count, 0);
    assert.notEqual(JSON.stringify(evidence.skills_granted), JSON.stringify(null));
    assert.notEqual(evidence.skills_granted, null);
  });

  it("entries carry {slug, version}; entries without a slug are dropped; version defaults null", () => {
    const evidence = verdictEvidence({
      skills_granted: [
        { slug: "a-check-that-ceased-to-exist", version: "3" },
        { slug: "predicate-authoring" },
        { version: "1" },
        "not-an-object",
      ],
    });
    assert.deepEqual(evidence.skills_granted, [
      { slug: "a-check-that-ceased-to-exist", version: "3" },
      { slug: "predicate-authoring", version: null },
    ]);
    assert.equal(evidence.skills_granted_count, 2);
  });

  it("skills_granted not an array (garbage) → null, same as absent", () => {
    const evidence = verdictEvidence({ skills_granted: { slug: "x" } });
    assert.equal(evidence.skills_granted, null);
    assert.equal(evidence.skills_granted_count, null);
  });
});

describe("attempt — carried through exactly", () => {
  it("attempt: 2 carried through unchanged", () => {
    assert.equal(verdictEvidence({ attempt: 2 }).attempt, 2);
  });

  it("attempt absent → null", () => {
    assert.equal(verdictEvidence({ passed: true }).attempt, null);
  });

  it("attempt as a numeric string is not coerced → null", () => {
    assert.equal(verdictEvidence({ attempt: "2" }).attempt, null);
  });
});

describe("head_authenticated — only strict true counts", () => {
  it("truthy non-boolean values do not authenticate the head", () => {
    for (const v of [1, "true", "yes", {}]) {
      assert.equal(verdictEvidence({ head_authenticated: v }).head_authenticated, false, JSON.stringify(v));
    }
    assert.equal(verdictEvidence({ head_authenticated: true }).head_authenticated, true);
    assert.equal(verdictEvidence({}).head_authenticated, false);
  });
});

describe("wired: workspace/index.ts reads both functions from this module, not a copy", () => {
  it("mission_detail imports missionVerdictState and verdictEvidence from _shared/verdict-evidence", () => {
    const src = read("functions/workspace/index.ts");
    assert.match(src, /import \{ missionVerdictState, verdictEvidence \} from "\.\.\/_shared\/verdict-evidence\.ts"/);
    assert.match(src, /verdictEvidence\(verdict as Record<string, unknown> \| null\)/);
    assert.match(src, /verdict_evidence: verdictEvidenceOut/);
    assert.match(src, /verdict_state: verdictState\.state/);
  });
});
