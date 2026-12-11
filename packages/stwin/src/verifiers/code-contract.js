// `code.contract.v1` — the oracle stwin already had, given an id and a seam.
//
// This file adds NO verification logic. Every decision it reports was made by
// `verify()` in src/verify.js: the clean `git worktree` checkout of HEAD, the
// inferred install step, the argv-only command execution, the exit code, the
// independence refusal, the toolchain-shadow downgrade, the never-promote-
// INCONCLUSIVE rule. That function is the company's best-tested asset and it is
// wrapped here, deliberately, rather than restated — a second copy of a verdict
// rule is a second copy that drifts.
//
// What the wrapper adds is the three things a REGISTRY of verifiers needs and a
// single hardcoded one never did:
//
//   - an id that is cited on the verdict, so a reader months later knows WHICH
//     oracle said it;
//   - a `decides()` claim, so work of a kind this verifier cannot grade falls
//     through to nothing rather than being graded by the nearest oracle to hand;
//   - a refusal boundary. `verify()` throws — `git worktree add` fails, the
//     temp directory cannot be made, the repo path is not a repo. Under the
//     closed vocabulary a thrown oracle is INCONCLUSIVE ("I could not measure
//     it"), never FAIL ("I measured it and the work is wrong"). Today that
//     throw propagates to whichever caller happens to be holding it, and
//     src/supervise.js:1418 records in as many words that one call site wraps it
//     and another does not. Through this seam it has one answer.

import { verify } from "../verify.js";

/**
 * The kinds of work this verifier claims.
 *
 * `code` and nothing else, and the omission is the point. It would be easy to
 * also claim `test` — a test suite is code in a git repository and this oracle
 * would happily run it. But the question a test-authoring role has to be graded
 * on is "does this test fail when the thing it guards is broken", and a green
 * suite cannot answer it: 44 of 45 guards in this repository went red when
 * broken one at a time, and the whole value of that measurement is that it is a
 * DIFFERENT measurement from `npm test`. A verifier that claims a kind it cannot
 * actually decide is worse than no verifier for that kind, because it licenses
 * the work. `decides("test")` is therefore false until something ships that can.
 */
const CLAIMED = Object.freeze(["code"]);

/** @type {import("./index.js").Verifier} */
export const codeContractVerifier = {
  // Never renamed. Superseded by `code.contract.v2` if the oracle changes, so
  // that every verdict already written keeps meaning what it meant.
  id: "code.contract.v1",
  kind: "code",

  /**
   * Normalised the way `sameActor` in src/verify.js normalises actor names, and
   * for the same reason: `"Code"` and `" code "` are the same word to a human
   * writing a workflow, and a claim that turned on byte equality would silently
   * not apply. A non-string is not a claim at all.
   *
   * @param {string} workflowKind
   * @returns {boolean}
   */
  decides(workflowKind) {
    if (typeof workflowKind !== "string") return false;
    return CLAIMED.includes(workflowKind.trim().toLowerCase());
  },

  /**
   * Grade a contract against a clean checkout of what was committed.
   *
   * @param {object} ctx
   * @param {object} ctx.contract              `{invariants[], outcomes[], independence}`
   * @param {string} ctx.repo                  path to the git repository
   * @param {string} [ctx.executor]            who did the work
   * @param {string} [ctx.verifier]            who is grading it
   * @param {string} [ctx.baseRev]             the revision the mission started from
   * @param {boolean} [ctx.preflight]          evaluating the contract at second zero
   * @param {object} [ctx.toolchainBaseline]   shadowing binaries seen at launch
   * @param {object} [ctx.spec]                the executed baseline `stwin start` recorded (src/spec.js)
   * @returns {import("./index.js").VerifierResult & {result?: object}}
   */
  run(ctx = {}) {
    const { contract, repo, executor, verifier, baseRev, preflight = false, toolchainBaseline = null, spec = null } = ctx;

    // The oracle's own preconditions. Missing them is "I could not measure it",
    // which is INCONCLUSIVE — grading absent inputs as FAIL would tell a founder
    // their correct work is wrong, the exact misgrade src/verify.js:1176 records
    // being made on a dependency-less checkout in 2026-08.
    if (!contract || typeof contract !== "object") {
      return notMeasured("no contract was supplied, so there was nothing to grade against", verifier);
    }
    if (typeof repo !== "string" || !repo.trim()) {
      return notMeasured("no repository path was supplied, so no clean checkout of HEAD could be taken", verifier);
    }

    let r;
    try {
      r = verify(contract, repo, { executor, verifier, baseRev, preflight, toolchainBaseline, spec });
    } catch (err) {
      // A clean checkout that could not be taken measured nothing about the work.
      return notMeasured(`the clean checkout of HEAD could not be graded: ${err.message}`, verifier, err);
    }

    return {
      verdict: r.verdict,
      evidence: citations(r),
      // Derived in src/verify.js from how each check was judged, not asserted
      // here. This oracle is deterministic, so on a contract of deterministic
      // checks it is 1 — and it stops being 1 on its own if that ever changes.
      confidence: r.confidence ?? 0,
      reason: r.reason ?? `${r.verdict} with no reason stated`,
      // The full verdict, unchanged and unabridged: `results`, `uncommitted`,
      // `uncommittedTests`, `setup`, `foreignProvenance`, `checkout`, `note`.
      // A caller that moves onto this seam must not lose a field it had, and
      // `uncommittedTests` in particular is the number that says how much of the
      // suite was not in HEAD.
      result: r,
    };
  },
};

/**
 * WHAT THIS VERDICT CITES — one entry per predicate that was actually decided.
 *
 * `verify()` returns the two halves of an observation in two different arrays,
 * and neither is a citation on its own:
 *
 *   `results`   `{id, status, judged, detail}` — WHICH check and WHAT it said.
 *               One per predicate, structural predicates included.
 *   `evidence`  `{id, type, cmd, exitCode, stdoutDigest}` — HOW it was observed.
 *               One per predicate that actually SPAWNED something, so a
 *               contract of purely structural predicates legitimately has none.
 *
 * `decide()` in ./index.js admits an entry only when it carries both an
 * identity and a ruling drawn from the closed four. Handing it `r.evidence`
 * alone therefore cited nothing at all: a spawn record names a command and
 * rules on nothing, and "exit 0" is not a ruling — reading it as PASS is a
 * judgement. Handing it `r.results` alone would throw away the exit code and
 * the stdout digest, which are the only fields that say a process ran.
 *
 * So the two are JOINED on `pred.id`, which src/verify.js:1333 records on the
 * spawn record for exactly this purpose. NOTHING IS INVENTED HERE — every field
 * on every entry is copied from one of the two arrays `verify()` returned, and
 * a predicate that spawned no command simply has no `exitCode` rather than a
 * fabricated one. That is the same rule the `Evidence` typedef states: recorded,
 * never invented.
 *
 * A consequence worth stating out loud, because it is a defect being closed and
 * not a side effect: `verify()` computes its verdict as
 * `failed > 0 ? FAIL : inconclusive > 0 ? INCONCLUSIVE : PASS` over `results`,
 * which returns **PASS** when `results` is empty. Through this seam an empty
 * contract now produces zero citations, and `decide()` refuses a PASS that
 * cites nothing. The "`[].every` is true on empty" scar loses one more exit.
 *
 * @param {{results?: object[], evidence?: object[]}} r  a verify() verdict
 * @returns {import("./index.js").Evidence[]}
 */
function citations(r) {
  const spawned = new Map();
  for (const e of r.evidence ?? []) if (e && e.id !== undefined) spawned.set(e.id, e);
  return (r.results ?? []).map((res) => {
    const ran = spawned.get(res.id);
    return {
      id: res.id,
      status: res.status,
      ...(res.judged ? { judged: res.judged } : {}),
      ...(res.detail ? { detail: res.detail } : {}),
      // Only when a command actually spawned. An absent `exitCode` is "no
      // process", which is a different fact from `exitCode: null` ("a process
      // that produced no exit code") and from `0`.
      ...(ran ? { type: ran.type, cmd: ran.cmd, exitCode: ran.exitCode, stdoutDigest: ran.stdoutDigest } : {}),
    };
  });
}

/**
 * The one shape for "this oracle did not run". Never FAIL: nothing was measured.
 *
 * ── IT CARRIES A `result`, AND THAT IS THE POINT OF THE SEAM ────────────────
 *
 * `verify()` throws — `git worktree add` fails, TMPDIR is full, a leaked
 * registration makes `commondir` unreadable. Before this file existed, every
 * caller decided for itself what that meant, and src/supervise.js:1418 records
 * the consequence in as many words: `contractAlreadyMet()` wrapped its
 * `verify()` in try/catch, `attemptCompletion()` did not, and `bin/stwin.js`
 * re-throws. One transient git failure ended a night with a mission sitting in
 * VERIFYING carrying no verdict at all.
 *
 * A caller cannot move onto this seam and keep its ledger unless the seam hands
 * back something `verdictEvent()` can persist. So the refusal is rendered HERE,
 * once, in `verify()`'s own shape — `{verdict, results, note, verifier}` — and
 * it is byte-for-byte the object `attemptCompletion()` used to build inline:
 * one `results` entry with `id: "verifier"`, `status: "INCONCLUSIVE"`,
 * `judged: "deterministic"` and `detail: "the verifier could not run: <first
 * line>"`. `verdictEvent()` persists `verdict`, `results`, `verifier`,
 * `checkout`, `uncommitted` and `uncommittedTests` by name, so an absent
 * `checkout` and the two `?? null` defaults keep every ledger byte identical to
 * what the inline version wrote.
 *
 * FIRST LINE ONLY, deliberately. A git stack trace in `detail` is a paragraph
 * in the morning report, and the sentence a founder acts on is the first one.
 *
 * @param {string} reason             one sentence, in this verifier's own voice
 * @param {string} [verifier]         who was grading — read back by the
 *                                    `verifier-not-executor` guard (src/lifecycle.js:66)
 * @param {unknown} [err]             the throw, when there was one
 */
function notMeasured(reason, verifier, err) {
  const why = err === undefined
    ? reason
    : (err?.message ? String(err.message).split("\n")[0] : String(err));
  return {
    verdict: "INCONCLUSIVE",
    evidence: [],
    // The refusal itself is a deterministic fact about the inputs, even though
    // it is a verdict about no work at all.
    confidence: 1,
    reason: `not graded: ${reason}`,
    result: {
      verdict: "INCONCLUSIVE",
      results: [{
        id: "verifier",
        status: "INCONCLUSIVE",
        judged: "deterministic",
        detail: `the verifier could not run: ${why}`,
      }],
      note: `refused: the verifier could not run — ${why}`,
      verifier: verifier ?? "runtime",
      // `uncommitted` and `uncommittedTests` are deliberately NOT set.
      // `verdictEvent()` already writes `result.uncommitted ?? null`, so stating
      // them again changes nothing — and the PROPERTY still holds: null means
      // "could not be measured", absent means "this verdict predates the field".
    },
  };
}
