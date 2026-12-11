/**
 * The verifier. It runs the contract's checks against what the worker produced
 * and returns a verdict the worker had no hand in.
 *
 * Two properties matter more than the checking itself:
 *
 *   executor != verifier — asserted here, not assumed. If the caller cannot
 *     name two different parties, this refuses rather than returning a pass.
 *     A guard that trusts its caller to have been honest about independence is
 *     not a guard.
 *
 *   a check that cannot run is a failure — never a pass, never a skip. The
 *     whole class of defects this product exists for is the check that quietly
 *     stops being a check: a missing argument, a thrown exception swallowed
 *     into an optimistic default, a comparison against NaN. Every one of those
 *     reads as success unless something insists otherwise.
 */

/** Raised when the verdict cannot be trusted, rather than reported as a fail. */
export class VerifierRefused extends Error {
  constructor(reason) {
    super(`verification refused: ${reason}`);
    this.name = "VerifierRefused";
  }
}

/**
 * The comparison primitives, captured at module load — before any worker-authored
 * source has been evaluated in this realm.
 *
 * `new Function` gives the code being judged access to the same globals the judge
 * uses. Left alone, a worker could ship `JSON.stringify = () => "whatever"` and its
 * next line would pass every case, because the judge would be calling the
 * defendant's own implementation of the comparison. Holding references from before
 * the code ran closes that: reassigning the global afterwards no longer reaches us.
 *
 * What this does NOT fix, stated plainly: the candidate still shares a realm, so it
 * can exhaust memory, loop forever, or read anything else the isolate can see. A
 * complete answer is a separate isolate or a Worker with no permissions. Until that
 * exists, do not run this against source you would not run anyway.
 */
const SAFE = {
  stringify: JSON.stringify,
};

/**
 * Make a mismatch legible when the two values render identically.
 *
 * A live mission failed three attempts on this verdict:
 *
 *     ✗ combining-accent-grapheme-count: got "áb…" | want "áb…"
 *
 * The strings are canonically equivalent and not equal — precomposed U+00E1
 * against U+0061 U+0301. The check was right to fail; the message was useless.
 * The worker cannot see `expect`, so it had no way to learn which normalisation
 * was wanted, and it burned its whole repair budget guessing.
 *
 * Normalising before comparison was the tempting fix and is the wrong one: it
 * weakens the check to make a red thing green. Instead the difference is shown.
 * A verdict a worker cannot act on is a verdict that sends it in circles.
 */
function escapeCodepoints(v) {
  if (typeof v !== "string") return SAFE.stringify(v);
  return `"${[...v].map((ch) => {
    const c = ch.codePointAt(0);
    return c > 126 || c < 32 ? `\\u{${c.toString(16).toUpperCase()}}` : ch;
  }).join("")}"`;
}

/** Do these two render the same to a human, while differing to the machine? */
function looksIdentical(a, b) {
  return typeof a === "string" && typeof b === "string" && a !== b &&
    SAFE.stringify(a).normalize("NFC") === SAFE.stringify(b).normalize("NFC");
}

/**
 * Can this environment execute a candidate at all?
 *
 * Measured once, not assumed. Base44's function runtime is Deno 1.40 with code
 * generation from strings disabled, no `Worker`, and no writable filesystem.
 * A literal `data:` import in deployed source does run; a computed `data:` URL
 * cannot be imported — so no string a worker supplies can become running code.
 * That is a fact about the platform, discovered by deploying and probing it,
 * and it changes what a contract is allowed to promise.
 */
export const CAN_EXECUTE = (() => {
  try { new Function("return 1")(); return true; } catch { return false; }
})();

/**
 * Run one candidate function against a check's cases, in a fresh scope.
 *
 * @param {string} source  the function source the worker wrote
 * @param {{fn: string, cases: {args: any[], expect: any}[]}} spec
 */
function runUnitTest(source, spec) {
  if (!CAN_EXECUTE) {
    // Refuse, never fail. This distinction is the entire product: the first
    // live run reported "Rejected — 4 of 4 checks failed" on work that was
    // correct, because the verifier could not run and said so in the language
    // of a verdict. A broken judge that returns a verdict is worse than one
    // that returns nothing, because the verdict gets acted on — the worker was
    // sent to repair a bug that did not exist.
    throw new VerifierRefused(
      "this runtime cannot execute submitted code (code generation from strings is disabled), " +
      "so a unit_test check cannot be decided here. It must not be reported as a failure of the work.",
    );
  }
  if (!source || typeof source !== "string") {
    return { passed: false, expected: "a function", actual: "nothing was produced", detail: "the worker wrote no code for this check" };
  }
  if (!spec || !Array.isArray(spec.cases) || spec.cases.length === 0) {
    // An empty case list would pass vacuously. That is the exact shape of a
    // check that has ceased to be one.
    return { passed: false, expected: "at least one case", actual: "none", detail: "the contract declared no cases, so this check could only ever pass vacuously" };
  }

  let fn;
  try {
    // eslint-disable-next-line no-new-func
    fn = new Function(`${source}\n; return typeof ${spec.fn} === "function" ? ${spec.fn} : null;`)();
  } catch (e) {
    return { passed: false, expected: `a definition of ${spec.fn}`, actual: `${e.name}: ${e.message}`, detail: "the produced code did not evaluate" };
  }
  if (typeof fn !== "function") {
    return { passed: false, expected: `function ${spec.fn}`, actual: typeof fn, detail: `the produced code does not define ${spec.fn}` };
  }

  const failures = [];
  for (const c of spec.cases) {
    let got, threw = null;
    try {
      // Spread, not `.apply` — the engine's internal call path does not consult
      // Function.prototype.apply, so routing through a captured `apply` would
      // have defended against nothing while looking like it defended something.
      got = fn(...(c.args ?? []));
    } catch (e) {
      threw = `${e?.name}: ${e?.message}`;
    }
    // Every comparison below uses the pre-captured stringify, never the global.
    const ok = threw === null && SAFE.stringify(got) === SAFE.stringify(c.expect);
    if (!ok) {
      const args = (c.args ?? []).map((a) => SAFE.stringify(a)).join(", ");
      failures.push(`${spec.fn}(${args}) → ${threw ?? SAFE.stringify(got)}, expected ${SAFE.stringify(c.expect)}`);
    }
  }

  return failures.length === 0
    ? { passed: true, expected: `${spec.cases.length} cases`, actual: `${spec.cases.length} passed` }
    : { passed: false, expected: `${spec.cases.length} passed`, actual: `${spec.cases.length - failures.length} passed, ${failures.length} failed`, detail: failures.join("\n") };
}

/**
 * @param {object} contract
 * @param {{code?: string, artifacts?: Record<string,string>}} work  what the worker produced
 * @param {{executor: string, verifier: string, attempt?: number}} who
 */
export function runContract(contract, work, who) {
  if (!who || !who.executor || !who.verifier) {
    throw new VerifierRefused("the executor and verifier must both be named");
  }
  if (who.executor === who.verifier) {
    throw new VerifierRefused(`the verifier (${who.verifier}) is the party that did the work`);
  }
  if (!contract || !Array.isArray(contract.checks) || contract.checks.length === 0) {
    throw new VerifierRefused("the contract declares no checks, so passing it would mean nothing");
  }

  const results = contract.checks.map((check) => {
    let r;
    if (check.kind === "unit_test") {
      r = runUnitTest(work?.code, check.spec);
    } else if (check.kind === "ci_passes") {
      // The verdict is not computed here. It was computed by GitHub Actions, on
      // a clean checkout, in a process the worker has no token for — this only
      // reads it. That is the strongest form of "the executor is not the
      // verifier" the product has: not a different function in the same
      // account, a different machine belonging to somebody else.
      const ci = work?.ci;
      if (!ci || !ci.state) {
        r = { passed: false, expected: "a verdict from CI", actual: "none was read", detail: "the runtime did not reach GitHub, so nothing has judged this work" };
      } else if (ci.state === "passed") {
        r = { passed: true, expected: "CI green", actual: `${ci.runs?.length ?? 0} checks passed` };
      } else if (ci.state === "pending") {
        // Not a failure. Reporting it as one would send the worker back to
        // repair code that nothing has finished testing.
        r = { passed: false, pending: true, expected: "CI green", actual: "still running", detail: "the tests have not finished" };
      } else if (ci.state === "none") {
        // The shape this whole file exists to refuse: a pull request that
        // nothing checked is not a pull request that passed.
        r = { passed: false, expected: "CI green", actual: "no checks ran at all", detail: "no workflow ran against this commit, so nobody has verified it" };
      } else {
        r = {
          passed: false,
          expected: "CI green",
          actual: `${ci.failed?.length ?? 0} of ${ci.runs?.length ?? 0} checks failed`,
          detail: ci.detail ? String(ci.detail).slice(0, 6000) : (ci.failed ?? []).map((f) => `${f.name}: ${f.conclusion}`).join("\n"),
        };
      }
    } else if (check.kind === "output_matches") {
      // Decidable anywhere: compare what the worker produced against what the
      // contract says it should be. No execution, so no dependence on a
      // runtime's willingness to run submitted code.
      //
      // Keyed by check id, never by position. The first live run returned one
      // array of every answer and each check compared that whole array against
      // its own single value, so four correct answers read as four failures.
      // A positional contract between two parties that never see each other is
      // a contract one of them will eventually get wrong.
      const got = work?.output && typeof work.output === "object" && !Array.isArray(work.output)
        ? work.output[check.id]
        : undefined;
      const want = check.spec?.expect;
      const same = SAFE.stringify(got) === SAFE.stringify(want);
      const twins = looksIdentical(got, want);
      const notes = [];
      if (check.spec?.given !== undefined) notes.push(`given ${SAFE.stringify(check.spec.given)}`);
      if (twins) {
        notes.push(
          "these render identically but are different strings — Unicode normalisation.",
          `  got  ${escapeCodepoints(got)}`,
          `  want ${escapeCodepoints(want)}`,
        );
      }
      r = same
        ? { passed: true, expected: SAFE.stringify(want), actual: "identical" }
        : {
            passed: false,
            expected: twins ? escapeCodepoints(want) : SAFE.stringify(want),
            actual: got === undefined
              ? "the worker produced no output"
              : twins ? escapeCodepoints(got) : SAFE.stringify(got),
            detail: notes.length ? notes.join("\n") : undefined,
          };
    } else if (check.kind === "artifact_exists") {
      const name = check.spec?.name;
      const present = Boolean(work?.artifacts && work.artifacts[name]);
      r = present
        ? { passed: true, expected: name, actual: "present" }
        : { passed: false, expected: name, actual: "missing", detail: `the worker did not produce ${name}` };
    } else if (check.kind === "human_review") {
      // Not something a machine may decide. Reported as unmet rather than
      // skipped, so it cannot silently disappear from the bar.
      r = { passed: false, expected: "a human verdict", actual: "not reviewed", detail: "this check requires a person" };
    } else {
      r = { passed: false, expected: "a known check kind", actual: String(check.kind), detail: "unknown check kinds fail closed" };
    }
    return { id: check.id, ...r };
  });

  return {
    passed: results.every((r) => r.passed),
    verifier: who.verifier,
    executor: who.executor,
    attempt: who.attempt ?? 1,
    results,
  };
}
