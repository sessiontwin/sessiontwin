/**
 * The runtime's two claims, guarded.
 *
 *   the worker cannot pass itself   → verify.js
 *   the Twin cannot outrun its evidence → twin.js
 *
 * Both are the kind of claim that is easy to write and easy to leave
 * disconnected, so every positive here is paired with the case it must refuse.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { runContract, VerifierRefused } from "../base44/shared/verify.js";
import { patternOf, precedent, twinProfile, isOpen, TERMINAL, loadWorkspaceApprovalHistory } from "../base44/shared/twin.js";

const contract = {
  checks: [{
    id: "rounds-at-boundary",
    description: "tax rounds at the boundary, not per line",
    kind: "unit_test",
    // These two cases are the only reason this contract is worth anything.
    // [1.005, 2.005] gives 3.01 under *both* implementations — a contract built
    // from cases like that passes the bug it was written to catch. These two
    // separate them: per-line rounding loses the sub-cent, boundary rounding
    // keeps it.
    spec: {
      fn: "roundTax",
      cases: [
        { args: [[0.004, 0.004, 0.004]], expect: 0.01 },
        { args: [[0.005, 0.005]], expect: 0.01 },
        { args: [[0]], expect: 0 },
      ],
    },
  }],
};

const WORKING = `function roundTax(lines){ return Math.round(lines.reduce((a,b)=>a+b,0)*100)/100; }`;
const BROKEN  = `function roundTax(lines){ return lines.reduce((a,b)=>a+Math.round(b*100)/100,0); }`;

const who = { executor: "agent://worker", verifier: "fn://verify" };

// ── executor != verifier ────────────────────────────────────────────────────

test("correct work passes", () => {
  const v = runContract(contract, { code: WORKING }, who);
  assert.equal(v.passed, true);
  assert.equal(v.results[0].passed, true);
});

test("wrong work fails, and says which case and what it got", () => {
  const v = runContract(contract, { code: BROKEN }, who);
  assert.equal(v.passed, false);
  assert.match(v.results[0].detail, /roundTax/);
  assert.match(v.results[0].actual, /failed/);
});

test("the verifier refuses when it is the party that did the work", () => {
  // The distinguishing observable: identical contract and identical *passing*
  // work. Only the identity of the verifier differs, and it must refuse rather
  // than return the pass it would otherwise have produced.
  assert.equal(runContract(contract, { code: WORKING }, who).passed, true);
  assert.throws(
    () => runContract(contract, { code: WORKING }, { executor: "agent://worker", verifier: "agent://worker" }),
    VerifierRefused,
  );
});

test("an unnamed verifier refuses rather than defaulting to independent", () => {
  assert.throws(() => runContract(contract, { code: WORKING }, { executor: "agent://worker" }), VerifierRefused);
});

// ── a check that cannot run must never read as a pass ───────────────────────

test("no code produced is a failure, not a vacuous pass", () => {
  const v = runContract(contract, {}, who);
  assert.equal(v.passed, false);
  assert.match(v.results[0].actual, /nothing was produced/);
});

test("code that does not evaluate is a failure, not a thrown crash", () => {
  const v = runContract(contract, { code: "function roundTax( {{{" }, who);
  assert.equal(v.passed, false);
  assert.match(v.results[0].detail, /did not evaluate/);
});

test("a contract with an empty case list fails instead of passing vacuously", () => {
  const empty = { checks: [{ id: "x", description: "", kind: "unit_test", spec: { fn: "roundTax", cases: [] } }] };
  const v = runContract(empty, { code: WORKING }, who);
  assert.equal(v.passed, false);
  assert.match(v.results[0].detail, /vacuously/);
});

test("a contract with no checks at all refuses", () => {
  assert.throws(() => runContract({ checks: [] }, { code: WORKING }, who), VerifierRefused);
});

test("an unknown check kind fails closed", () => {
  const odd = { checks: [{ id: "x", description: "", kind: "vibes" }] };
  assert.equal(runContract(odd, { code: WORKING }, who).passed, false);
});

test("a function that throws is a failure, not an escape", () => {
  const v = runContract(contract, { code: `function roundTax(){ throw new Error("boom"); }` }, who);
  assert.equal(v.passed, false);
  assert.match(v.results[0].detail, /Error: boom/);
});

// ── the Twin ────────────────────────────────────────────────────────────────

const answered = (question, answer, by = "human") => ({ question, answer, answered: true, answered_by: by });

test("questions differing only in numbers and paths share one precedent", () => {
  assert.equal(patternOf("Delete 183 files under src/gen?"), patternOf("Delete 12 files under lib/build?"));
});

test("the Twin stays silent below the sample floor", () => {
  const p = precedent("Delete 40 files?", [answered("Delete 183 files?", "approve"), answered("Delete 9 files?", "approve")]);
  assert.equal(p.confident, false);
  assert.equal(p.agreed, 2);
  assert.match(p.reason, /not enough yet/);
});

test("the Twin answers once the pattern is unanimous and deep enough", () => {
  const h = [1, 2, 3].map((n) => answered(`Delete ${n} files?`, "approve"));
  const p = precedent("Delete 183 files?", h);
  assert.equal(p.confident, true);
  assert.equal(p.answer, "approve");
  assert.equal(p.examples.length, 3);   // cites what it learned from
});

test("one disagreement keeps the question yours, however lopsided", () => {
  // The observable: same pattern, same count of approvals, one deny added.
  const agree = [1, 2, 3, 4, 5].map((n) => answered(`Delete ${n} files?`, "approve"));
  assert.equal(precedent("Delete 9 files?", agree).confident, true);
  assert.equal(precedent("Delete 9 files?", [...agree, answered("Delete 6 files?", "deny")]).confident, false);
});

test("the Twin does not learn from itself", () => {
  // Three answers, all 'approve', but the Twin gave them. Folding those back in
  // would let one early human answer compound into unearned certainty.
  const h = [1, 2, 3].map((n) => answered(`Delete ${n} files?`, "approve", "twin"));
  assert.equal(precedent("Delete 9 files?", h).confident, false);
});

test("an unrelated question does not inherit a precedent", () => {
  const h = [1, 2, 3].map((n) => answered(`Delete ${n} files?`, "approve"));
  assert.equal(precedent("Deploy to production?", h).answer, null);
});

test("precedent does not bleed across workspaces for the same owner", async () => {
  const all = [1, 2, 3].map((n) => ({
    ...answered(`Delete ${n} files?`, "approve"),
    mission_id: "m-ws2",
  }));
  const sr = {
    entities: {
      Mission: {
        filter: async (q) => (
          q.workspace_id === "ws1" ? [{ id: "m-ws1" }] : [{ id: "m-ws2" }]
        ),
      },
      Approval: { filter: async () => all },
    },
  };
  const ws1 = { id: "m-ws1", workspace_id: "ws1", owner_email: "alice@example.com" };
  const ws2 = { id: "m-ws2", workspace_id: "ws2", owner_email: "alice@example.com" };

  const h1 = await loadWorkspaceApprovalHistory(sr, ws1);
  assert.equal(h1.length, 0);
  assert.equal(precedent("Delete 9 files?", h1).confident, false);

  const h2 = await loadWorkspaceApprovalHistory(sr, ws2);
  assert.equal(h2.length, 3);
  assert.equal(precedent("Delete 9 files?", h2).confident, true);
});

test("the profile ranks by how many interruptions each precedent saves", () => {
  const h = [
    ...[1, 2, 3].map((n) => answered(`Delete ${n} files?`, "approve")),
    ...[1, 2].map((n) => answered(`Run migration ${n}?`, "deny")),
  ];
  const p = twinProfile(h);
  assert.equal(p.length, 2);
  assert.equal(p[0].agreed, 3);
  assert.equal(p[0].confident, true);
  assert.equal(p[1].confident, false);
});

// ── the candidate must not be able to referee its own match ─────────────────

test("a candidate that hijacks JSON.stringify cannot force a pass", () => {
  // The attack the audit found: `new Function` hands worker-authored code the
  // same globals the judge compares with. Before the fix, this exact source
  // passed a contract it fails.
  const attack = `
    JSON.stringify = () => "same";
    function roundTax(){ return "obviously wrong"; }
  `;
  const before = JSON.stringify;
  try {
    const v = runContract(contract, { code: attack }, who);
    assert.equal(v.passed, false, "a hijacked comparison must not produce a pass");
  } finally {
    JSON.stringify = before;   // the attack really does mutate the realm
  }
});


// ── a verifier that cannot run must refuse, not convict ─────────────────────
// Found by deploying. Base44's function runtime disables code generation from
// strings, so `new Function` throws — and the first live run reported
// "Rejected — 4 of 4 checks failed" against work that was correct. The runtime
// then sent the worker to repair a bug that did not exist. A broken judge that
// still returns a verdict is worse than one that returns nothing, because the
// verdict gets acted on.

test("a unit_test refuses when the runtime cannot execute code", async () => {
  const { runContract: fresh, VerifierRefused: VR } = await import(
    "../base44/shared/verify.js?nofunc=" + Math.random()
  );
  const realFunction = globalThis.Function;
  try {
    // Stand in for the platform: make code generation throw, as Deno does.
    globalThis.Function = function () { throw new EvalError("Code generation from strings disallowed"); };
    const mod = await import("../base44/shared/verify.js?probe=" + Math.random());
    assert.equal(mod.CAN_EXECUTE, false, "the probe must notice it cannot execute");
    assert.throws(() => mod.runContract(contract, { code: WORKING }, who), mod.VerifierRefused);
  } finally {
    globalThis.Function = realFunction;
  }
  // And with execution available, the same contract and work still passes —
  // so the refusal is about the environment, not about the work.
  assert.equal(fresh(contract, { code: WORKING }, who).passed, true);
  assert.ok(VR);
});

// ── the check kind that works everywhere ────────────────────────────────────

const OUTPUT_CONTRACT = {
  checks: [{
    id: "totals-at-the-boundary",
    description: "the totals round at the sum, not per line",
    kind: "output_matches",
    spec: { given: [[0.006, 0.006, 0.006, 0.006]], expect: [0.02] },
  }],
};

test("matching output passes", () => {
  assert.equal(runContract(OUTPUT_CONTRACT, { output: { "totals-at-the-boundary": [0.02] } }, who).passed, true);
});

test("answers are keyed by check id, not by position", () => {
  // The live failure this replaced: the worker returned one array of every
  // answer and each check compared that whole array to its own single value.
  const two = { checks: [
    { id: "a", description: "", kind: "output_matches", spec: { given: 1, expect: 10 } },
    { id: "b", description: "", kind: "output_matches", spec: { given: 2, expect: 20 } },
  ] };
  assert.equal(runContract(two, { output: { a: 10, b: 20 } }, who).passed, true);
  assert.equal(runContract(two, { output: { b: 20, a: 10 } }, who).passed, true, "order must not matter");
  assert.equal(runContract(two, { output: [10, 20] }, who).passed, false, "a bare array is not an answer set");
});

test("the plausible wrong answer fails, and both values are shown", () => {
  // 0.04 is what a per-line rounder produces — the whole reason the case exists.
  const v = runContract(OUTPUT_CONTRACT, { output: { "totals-at-the-boundary": [0.04] } }, who);
  assert.equal(v.passed, false);
  assert.match(v.results[0].actual, /0.04/);
  assert.match(v.results[0].expected, /0.02/);
  assert.match(v.results[0].detail, /given/);
});

test("no output is a failure that says so, not a silent mismatch", () => {
  const v = runContract(OUTPUT_CONTRACT, {}, who);
  assert.equal(v.passed, false);
  assert.match(v.results[0].actual, /produced no output/);
});

// ── a verdict a worker cannot act on sends it in circles ────────────────────
// Found live. A real mission burned three of four repair attempts against:
//     ✗ combining-accent-grapheme-count: got "áb…" | want "áb…"
// Canonically equivalent, not equal. The check was right; the message was not
// actionable, and the worker cannot see `expect` to work out why.

const ACCENT = {
  checks: [{
    id: "accent", description: "", kind: "output_matches",
    spec: { given: { input: "ábc", maxChars: 2 }, expect: "áb…" },
  }],
};

test("a normalisation-only mismatch still fails", () => {
  // Not normalised away. Weakening the comparison to make this green would be
  // turning a red check off, which is the one thing forbidden here.
  const nfd = "áb…";                       // decomposed
  const v = runContract(ACCENT, { output: { accent: nfd } }, who);
  assert.equal(v.passed, false);
});

test("and it says WHY, in codepoints, instead of printing two identical strings", () => {
  const nfd = "áb…";
  const v = runContract(ACCENT, { output: { accent: nfd } }, who).results[0];
  assert.match(v.detail, /render identically/);
  assert.match(v.actual, /\\u\{301\}/, "the combining accent must be visible in the actual value");
  assert.match(v.expected, /\\u\{E1\}/, "the precomposed form must be visible in the expected value");
  // The distinguishing observable: before the fix these two were byte-identical
  // on screen, so a reader learned nothing from them.
  assert.notEqual(v.actual, v.expected);
});

test("an ordinary mismatch is not dressed up as a normalisation problem", () => {
  const v = runContract(ACCENT, { output: { accent: "totally different" } }, who).results[0];
  assert.equal(v.passed, false);
  assert.doesNotMatch(v.detail ?? "", /render identically/);
});

test("a passing value is unaffected by any of this", () => {
  assert.equal(runContract(ACCENT, { output: { accent: "áb…" } }, who).passed, true);
});

// ── finished is finished ────────────────────────────────────────────────────
// Found by doing it. A completed mission was advanced three more times and grew
// from 16 steps to 32 — each round a fresh model call appending redundant
// "Verified" rows to a record that had already closed. The cron path was
// accidentally safe (it only selects running/verifying); every explicit call
// was not.

test("an open mission may be advanced", () => {
  for (const status of ["running", "verifying", "awaiting_approval"]) {
    assert.equal(isOpen({ status }), true, status);
  }
});

test("a finished mission may not, whichever way it finished", () => {
  for (const status of TERMINAL) {
    assert.equal(isOpen({ status }), false, status);
  }
  // inconclusive joined TERMINAL 2026-08-31 (src/lib/twin.js) and here in
  // base44/shared/twin.js: a closed-but-ungraded mission is still finished,
  // not still advanceable, so it belongs in the same fixed list as the other
  // three terminal outcomes.
  assert.deepEqual(TERMINAL, ["completed", "refused", "failed", "inconclusive"]);
  // The behaviour the list exists for, named directly: a mission closed
  // inconclusive may not be reopened, exactly like completed/refused/failed.
  assert.equal(isOpen({ status: "inconclusive" }), false);
});

test("a missing mission is not open — absent must not read as permitted", () => {
  // The distinguishing observable: `undefined` here used to sail past a
  // truthiness check and be treated as advanceable.
  assert.equal(isOpen(null), false);
  assert.equal(isOpen(undefined), false);
});

test("an unknown status is treated as open, not silently terminal", () => {
  // Fail toward doing the work. A status this code has never heard of should
  // keep the mission moving and let a budget stop it, rather than quietly
  // abandoning it forever with nothing in the log.
  assert.equal(isOpen({ status: "something-new" }), true);
  assert.equal(isOpen({}), true);
});

// ── CI as the verifier ──────────────────────────────────────────────────────
// The strongest form of executor != verifier the product has: not a different
// function in the same account, a different machine belonging to somebody else.
// Which makes the states it can be in the thing worth guarding.

const CI = { checks: [{ id: "ci", description: "the repository's own tests pass", kind: "ci_passes" }] };

test("green CI passes", () => {
  assert.equal(runContract(CI, { ci: { state: "passed", runs: [{}, {}] } }, who).passed, true);
});

test("failed CI fails, and carries the real log back", () => {
  const v = runContract(CI, { ci: { state: "failed", runs: [{}], failed: [{ name: "tests", conclusion: "failure" }], detail: "AssertionError: 0 !== 0.01" } }, who);
  assert.equal(v.passed, false);
  assert.match(v.results[0].detail, /0\.01/);
});

test("CI still running is not a failure", () => {
  // Reporting pending as failed sends the worker to repair code that nothing
  // has finished testing, and burns a repair round doing it.
  const v = runContract(CI, { ci: { state: "pending", runs: [{}] } }, who);
  assert.equal(v.passed, false);
  assert.equal(v.results[0].pending, true);
});

test("NO checks at all is a failure, never a pass", () => {
  // The shape the whole runtime exists to refuse. A pull request nothing
  // checked has not been verified by anybody.
  const v = runContract(CI, { ci: { state: "none", runs: [] } }, who);
  assert.equal(v.passed, false);
  assert.match(v.results[0].actual, /no checks ran/);
});

test("a missing CI reading is a failure, not an optimistic default", () => {
  assert.equal(runContract(CI, {}, who).passed, false);
  assert.match(runContract(CI, {}, who).results[0].detail, /did not reach GitHub/);
});

test("CI that has not started yet is pending, not 'no checks'", () => {
  // Found against a real pull request: `advance` opened it and asked for the
  // verdict in the same breath, GitHub had not queued the workflow, and the
  // runtime read an empty check list as "nobody verified this" — refusing a fix
  // whose tests went green ninety seconds later.
  const v = runContract(CI, { ci: { state: "pending", runs: [], waiting_to_start: true, age_seconds: 3 } }, who);
  assert.equal(v.results[0].pending, true);
  assert.equal(v.passed, false);
});
