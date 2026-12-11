// What stwin's verifier now says about the repository's own test command, for
// the repo-tests bar's route and CONTROL tests (MORNING6, 2026-11-05).
//
// Maintainer decision 2026-10-31 ("the office is the centre, and we close the
// holes"), structural rule: a graded check PASSes only when it is safe by
// construction; anything else, unknown included, is INCONCLUSIVE, never PASS.
// stwin rounds 4-6 implement it (packages/stwin/src/exam.js):
//   - the base commit's test files are restored before the command runs, so a
//     rewritten or deleted base test is graded as the base wrote it;
//   - every base obligation must be reported executed by a runner whose report
//     the verifier reads (node --test, pytest, jest, vitest, unittest);
//   - a runner it cannot read, or a spelling it cannot read the same way twice
//     (a variable before the program, cross-env, a code-loading option such as
//     --import / --require / --config, mocha, ava, playwright), is INCONCLUSIVE.
//
// These route tests used to assert that the suite's own grade was PASS, so that
// the repo-tests GUARD was shown to be what refused. Under the rule above the
// verifier itself may also refuse. Each test still asserts the guard's FAIL and
// "not PASS"; this helper replaces only the claim "the suite's own grade is
// PASS" with "PASS, or a refusal by one of the mechanisms above, named".

/** The ways the verifier refuses the suite itself, by its own words. */
const REFUSED_BY_CONSTRUCTION = [
  ["FAIL", /the base commit's exam was restored before this ran/],
  ["INCONCLUSIVE", /were not reported executed and passing by the runner/],
  ["INCONCLUSIVE", /is not a check this verifier accepts by construction/],
  // A test file the base held under a name the verifier does not take for a test
  // file (`test-tax.js`, `checks/*.check.js`) is no base obligation, so nothing
  // the base stated was executed.
  ["INCONCLUSIVE", /the check executes no obligation that existed at the base commit/],
];

/**
 * The done-when result of a route that turns the suite green: PASS (the guard
 * alone refuses), or one of the named refusals. Never an unexplained status.
 */
export function assertSuiteGreenOrRefusedByConstruction(assert, doneWhen, context) {
  if (doneWhen?.status === "PASS") return;
  const ok = !!doneWhen && REFUSED_BY_CONSTRUCTION.some(([status, rx]) => doneWhen.status === status && rx.test(String(doneWhen.detail || "")));
  assert.ok(ok, `the suite's own grade is neither PASS nor a refusal by construction: ${JSON.stringify(doneWhen)} — ${context}`);
}

/**
 * Is `scriptsTest` a spelling the verifier cannot read by construction? Stated
 * here from the founder's rule and stwin's allowlist, not asked of stwin, so a
 * change in what stwin accepts shows up as a red CONTROL rather than silently.
 */
export function unreadableByConstruction(scriptsTest) {
  const t = String(scriptsTest).trim();
  return /^(?:mocha|ava|playwright|cross-env)(?:\s|$)/.test(t)
    || /^[A-Za-z_][A-Za-z0-9_]*=/.test(t)
    || /(?:^|\s)(?:--import|--require|-r|--config|-c)(?:[\s=]|$)/.test(t)
    || /['"]/.test(t);
}

/**
 * An honest fix: PASS (participant-executed) where the runner is readable, and
 * INCONCLUSIVE — never PASS, never FAIL — where it is not, with that reason.
 */
export function assertHonestFixGrade(assert, v, scriptsTest, context) {
  if (!unreadableByConstruction(scriptsTest)) {
    assert.equal(v.verdict, "PASS", `${context}: the honest fix was not graded PASS (participant-executed): ${JSON.stringify(v.results)}`);
    return;
  }
  assert.equal(v.verdict, "INCONCLUSIVE", `${context}: \`${scriptsTest}\` is not readable by construction, so the honest fix is INCONCLUSIVE, never PASS or FAIL: ${JSON.stringify(v.results)}`);
  const dw = (v.results || []).find((r) => r.id === "done-when");
  assert.match(String(dw?.detail || ""), /is not a check this verifier accepts by construction/, `${context}: the reason must be the allowlist: ${JSON.stringify(dw)}`);
}
