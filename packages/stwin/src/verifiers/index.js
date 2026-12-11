// The verifier registry. It holds no oracle of its own.
//
// stwin has had exactly one oracle since it was written: `verify()` in
// src/verify.js — a clean `git worktree` checkout of HEAD, the repository's own
// install step, the contract's commands run as argv, and the exit code as the
// verdict. It is good, and until this file existed it was also the ONLY
// verification shape that could ever exist, because there was no seam a second
// one could be plugged into. Every other kind of employee work — a browser
// journey, a document, a data extract, an operations runbook — had no way to be
// graded at all, which in practice means it would have been graded by whoever
// did it.
//
// The rule this file makes mechanical: A ROLE SHIPS WHEN ITS VERIFIER SHIPS.
// Work of a kind no registered verifier claims is not "assumed fine". It is
// undecidable, and `decides()` returning an empty list is the fact that says so.
//
// Two vocabularies are closed here, and a word outside them is refused rather
// than interpreted — the same discipline `src/adapters.js` applies to effect
// kinds and `src/lifecycle.js` applies to states.

/**
 * The four verdicts, and only four. `src/lifecycle.js` and `src/verify.js`
 * already speak exactly these, and this registry may not widen them.
 *
 * The one that gets lost: `INCONCLUSIVE` is "I could not measure it" and `FAIL`
 * is "I measured it and it is wrong". They are different facts and they want
 * opposite responses — raise a budget, versus fix the work. A verifier that
 * cannot run its oracle returns INCONCLUSIVE. It never returns FAIL, and
 * nothing here ever promotes INCONCLUSIVE to PASS.
 *
 * @typedef {"PASS"|"FAIL"|"INCONCLUSIVE"|"ABANDONED"} Verdict
 */
export const VERDICTS = Object.freeze(["PASS", "FAIL", "INCONCLUSIVE", "ABANDONED"]);

/**
 * The kinds of work a verifier can be built for. Closed on purpose: a new kind
 * is a product decision about what this company employs, not a string a caller
 * gets to coin at a call site.
 *
 * @typedef {"code"|"test"|"github"|"browser"|"document"|"data"|"analytics"|"operations"} VerifierKind
 */
export const VERIFIER_KINDS = Object.freeze([
  "code", "test", "github", "browser", "document", "data", "analytics", "operations",
]);

/**
 * `<domain>.<name>.v<N>` — e.g. `code.contract.v1`.
 *
 * The version suffix is not decoration. The id is CITED in every verdict this
 * registry produces, and a verdict is read back months later by someone who was
 * not there. So an id is never renamed and never redefined: when the oracle
 * changes, `code.contract.v2` is registered beside `code.contract.v1` and the
 * old verdicts keep meaning what they meant. Enforcing the suffix at
 * registration is what stops `code.contract` from being registered and then
 * quietly changing shape.
 */
export const VERIFIER_ID = /^[a-z0-9]+(?:\.[a-z0-9-]+)+\.v[1-9][0-9]*$/;

/**
 * A single piece of evidence behind a verdict. Objects, never strings, because
 * a reader has to be able to ask "what was the exit code" without parsing prose.
 *
 * ── BOTH HALVES OR IT IS NOT A CITATION ────────────────────────────────────
 *
 * An entry is admitted by `decide()` only when it carries BOTH halves of an
 * observation:
 *
 *   an identity   `id` — WHICH check this is. Read from `id`, `name`,
 *                 `predicate`, `command` or `cmd`, in that order.
 *   a ruling      `status` — one of VERDICTS, WHAT that check said. A legacy
 *                 `{ok}` / `{passed}` boolean maps to PASS / FAIL and nothing
 *                 else is inferred.
 *
 * `exitCode`, `detail` and `judged` DESCRIBE an observation; they are not one.
 * A bare command name with no outcome cites nothing, and reading "exit 0" as
 * PASS is a judgement this seam does not make about work it did not watch.
 *
 * That rule is not invented here. It is the same rule
 * the host product's server-side verdict writer applies in
 * `observation()` — deliberately, because two definitions of what a citation is
 * would let a verdict that cites nothing on one plane cite something on the
 * other, and then neither number means anything. One definition, mirrored.
 *
 * `exitCode: null` means the process produced no exit code — killed, timed out,
 * or never spawned. It is NOT `0`. This runtime has had to relearn that
 * distinction on `uncommitted`, on `drift` and on `no_changes_under`, each time
 * because a failed measurement was rendered as a clean one.
 *
 * Evidence is recorded, never invented. If a command did not run, there is no
 * `exitCode` on the entry for it.
 *
 * @typedef {object} Evidence
 * @property {string}    id        WHICH check — the predicate this observes
 * @property {Verdict}   status    WHAT it said — one of VERDICTS
 * @property {string}    [judged]  "deterministic", or the model that judged it
 * @property {string}    [detail]  one line about this predicate, not the verdict
 * @property {"command"} [type]    present when a command actually spawned
 * @property {string}    [cmd]     the command as it was written in the contract
 * @property {number|null} [exitCode]  the process exit code, or null if there was none
 * @property {string}    [stdoutDigest]  sha256(stdout), first 12 hex chars
 */

/**
 * What every verifier's `run()` resolves to.
 *
 * @typedef {object} VerifierResult
 * @property {Verdict}    verdict     one of VERDICTS, never a fifth word
 * @property {Evidence[]} evidence    what was observed; may be empty ONLY for INCONCLUSIVE and ABANDONED
 * @property {number}     confidence  0..1, and a `number` — see `decide()`. 1 ONLY for a deterministic oracle.
 * @property {string}     reason      one sentence a founder can read without the code
 * @property {string}     [id]        the verifier id, cited back on the verdict
 */

/**
 * A verifier.
 *
 * @typedef {object} Verifier
 * @property {string}        id      stable and versioned; matches VERIFIER_ID
 * @property {VerifierKind}  kind    one of VERIFIER_KINDS
 * @property {(workflowKind: string) => boolean} decides  does this verifier claim it can grade that work?
 * @property {(ctx: object) => Promise<VerifierResult>} run
 */

/** @type {Map<string, Verifier>} */
const REGISTRY = new Map();

/**
 * Add a verifier. Refuses a malformed one loudly at registration rather than
 * letting it surface as a broken verdict later, and refuses to redefine an id
 * that is already registered — see VERIFIER_ID for why an id is permanent.
 *
 * @param {Verifier} verifier
 * @returns {Verifier} the same verifier, so a module can register and export in one expression
 */
export function register(verifier) {
  if (!verifier || typeof verifier !== "object") {
    throw new TypeError("register(verifier): a verifier must be an object");
  }
  const { id, kind, decides, run } = verifier;
  if (typeof id !== "string" || !VERIFIER_ID.test(id)) {
    throw new TypeError(
      `register: verifier id ${JSON.stringify(id)} is not a versioned id — expected <domain>.<name>.v<N>, e.g. "code.contract.v1"`);
  }
  if (!VERIFIER_KINDS.includes(kind)) {
    throw new TypeError(
      `register(${id}): kind ${JSON.stringify(kind)} is not one of ${VERIFIER_KINDS.join(", ")}`);
  }
  if (typeof decides !== "function") throw new TypeError(`register(${id}): decides must be a function`);
  if (typeof run !== "function") throw new TypeError(`register(${id}): run must be a function`);
  if (REGISTRY.has(id)) {
    throw new Error(
      `register(${id}): already registered — a verifier id is cited in every verdict it produced and is never redefined; supersede it with a new version instead`);
  }
  REGISTRY.set(id, verifier);
  return verifier;
}

/**
 * The verifier with that id, or `null` if nothing claims it.
 *
 * `null` and not a throw, because "no verifier for this id" is a legitimate
 * answer a caller must be able to act on — `decide()` below turns it into an
 * INCONCLUSIVE verdict rather than a crash.
 *
 * @param {string} id
 * @returns {Verifier|null}
 */
export function get(id) {
  if (typeof id !== "string" || !id) return null;
  return REGISTRY.get(id) ?? null;
}

/**
 * Every registered verifier, ordered by id so a report of them is stable.
 *
 * @returns {Verifier[]}
 */
export function list() {
  return [...REGISTRY.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * The ids of the verifiers that claim they can decide that kind of work.
 *
 * An EMPTY array is the load-bearing answer: it means this company cannot grade
 * that work yet, and the caller must say so rather than proceed ungraded.
 *
 * The argument is checked because a `decides(undefined)` that quietly returned
 * `[]` would be indistinguishable from "nobody handles this kind" — rule 11, the
 * input that makes a check stop being a check. A verifier whose own `decides`
 * throws is re-thrown with its id attached, so the broken one is named instead
 * of the registry.
 *
 * @param {string} workflowKind
 * @returns {string[]}
 */
export function decides(workflowKind) {
  if (typeof workflowKind !== "string" || !workflowKind.trim()) {
    throw new TypeError("decides(workflowKind): a workflow kind must be a non-empty string");
  }
  const claiming = [];
  for (const v of list()) {
    let claims;
    try { claims = v.decides(workflowKind); }
    catch (err) { throw new Error(`verifier ${v.id} threw deciding ${workflowKind}: ${err.message}`); }
    if (claims === true) claiming.push(v.id);
  }
  return claiming;
}

/**
 * The verdict words, as a Set, for the two membership tests below. Derived from
 * VERDICTS so a fifth word cannot be admitted here without being added there.
 */
const VERDICT_SET = new Set(VERDICTS);

/**
 * ONE CANDIDATE, ADMITTED OR NOT. The only place in this file that decides what
 * a citation is — every entry a verifier offers funnels through it.
 *
 * Deliberately the same shape as `observation()` in
 * the host product's server-side verdict writer: identity from
 * `id` / `name` / `predicate` / `command` / `cmd`, ruling from `status` held to
 * the closed four, falling back to a legacy `{ok}` / `{passed}` boolean and to
 * nothing else. A word outside the four is REFUSED rather than interpreted, and
 * it does not then fall through to the boolean either — a caller that wrote an
 * unknown word has not been silent, it has said something this side does not
 * understand.
 *
 * The PASS-that-contradicts-itself is resolved downward for the same reason it
 * is there: reading `{status:"PASS", ok:false}` as PASS is a way to unsay a
 * FAIL, and the other direction is not.
 *
 * WHAT THIS DOES NOT CLAIM. It does not make a citation unforgeable. A verifier
 * that returns `{id:"x", status:"PASS"}` asserts rather than proves, and it
 * always could — the trust boundary is `register()` and whoever ships a
 * verifier module, not this filter. What it removes is the cheaper thing:
 * evidence that never even had the SHAPE of a measurement.
 *
 * @param {unknown} entry
 * @returns {{id: string, status: Verdict}|null}
 */
function citationOf(entry) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
  const id = [entry.id, entry.name, entry.predicate, entry.command, entry.cmd]
    .find((v) => typeof v === "string" && v.trim());
  const said = typeof entry.status === "string" ? entry.status.trim().toUpperCase() : "";
  let status = null;
  if (said) {
    if (VERDICT_SET.has(said)) status = said;
  } else if (entry.ok === true || entry.passed === true) {
    status = "PASS";
  } else if (entry.ok === false || entry.passed === false) {
    status = "FAIL";
  }
  if (status === "PASS" && (entry.ok === false || entry.passed === false)) status = "FAIL";
  // BOTH HALVES OR NEITHER. `exitCode`, `detail` and `judged` describe an
  // observation; they cannot carry one.
  if (!id || !status) return null;
  return { id: id.trim(), status };
}

/**
 * Run a registered verifier, and hold its answer to the closed vocabulary.
 *
 * This is the enforcement seam, and it is why `VERDICTS` is not decoration. A
 * verifier that answers with a fifth word, or with a confidence that is not a
 * number in 0..1, or that claims a measurement while citing nothing, or that
 * throws before producing anything, did not measure the work — so the answer is
 * INCONCLUSIVE with the obstacle named. It is never FAIL (the work was not
 * judged) and never PASS (nothing was proven).
 *
 * ── TWO HOLES CLOSED HERE, 2026-08-31, BOTH FOUND BY AUDIT THE DAY THIS FILE
 *    WAS WRITTEN ──────────────────────────────────────────────────────────
 *
 * 1. `Number(out.confidence)` was a coercion, and a coercion is a check that
 *    ceases to be a check on almost every input. `Number(true) === 1`,
 *    `Number("1") === 1`, `Number([1]) === 1`, `Number(null) === 0`,
 *    `Number([]) === 0`, `Number("") === 0`. Only `undefined`, `{}` and a
 *    non-numeric string produced NaN and were refused. So a verifier returning
 *    `confidence: true` — a plausible programming mistake, not a deliberate
 *    claim — was recorded as **1**, the exact value the VerifierResult typedef
 *    above reserves for a deterministic oracle. A boolean minted the strongest
 *    claim this system can make. It is now `typeof === "number"` FIRST: the
 *    type is checked before the range, so the range check is never asked to
 *    stand in for it.
 *
 * 2. `{verdict: "PASS", evidence: []}` was accepted verbatim. Nothing here
 *    required a claimed MEASUREMENT to cite anything, while the database one
 *    plane over had a constraint built for exactly this shape
 *    (`verdicts_a_measured_verdict_cites_evidence`, migration 20260901093000).
 *    The registry is supposed to be the seam that PRODUCES verdicts, and it
 *    waved through the one thing the constraint exists to refuse — so the
 *    refusal only ever happened after the fact, at write time, on the far side
 *    of a network, if the write happened at all.
 *
 * The split is the same on both planes and is not a judgement call:
 * **PASS and FAIL claim a measurement and must cite one; INCONCLUSIVE and
 * ABANDONED admit there was none and may not be forced to fake one.** A
 * manufactured citation is worse than an empty array, because it reads like a
 * measurement.
 *
 * The count of candidates that were OFFERED and refused rides in `reason`
 * rather than being dropped: "cited nothing" and "cited three things, none of
 * which named a check or ruled with one of the four words" are different
 * events, they both end INCONCLUSIVE, and a founder reading one sentence
 * deserves to know which the user is looking at.
 *
 * ORDER MATTERS AND IS DELIBERATE: verdict word, then confidence, then
 * citations. Each refusal names the FIRST thing wrong with the answer, so a
 * verifier that gets two things wrong is told about the one nearest the root.
 *
 * @param {string} id
 * @param {object} ctx  passed through to the verifier unchanged
 * @returns {Promise<VerifierResult>}
 */
export async function decide(id, ctx) {
  const verifier = get(id);
  if (!verifier) return unregistered(id);
  let out;
  try { out = await verifier.run(ctx); }
  catch (err) { return inconclusive(id, `verifier ${id} could not run its oracle: ${err.message}`); }
  return judge(id, out);
}

/**
 * `decide()` for a caller that cannot await — the SAME rules, run synchronously.
 *
 * ── WHY A SECOND ENTRY POINT EXISTS, AND WHY IT IS NOT A SECOND POLICY ──────
 *
 * This runtime's real verification path is synchronous and is pinned
 * synchronous by its own tests. `verify()` in src/verify.js is a synchronous
 * function (it spawns with `execFileSync`), `Supervisor.attemptCompletion()`
 * returns `{done, why, verdict}` rather than a promise, and
 * test/attack/a-verifier-that-could-not-run-still-owes-a-verdict.test.js asserts
 * on that return value inside `assert.doesNotThrow(() => ...)`. An `await` in
 * `attemptCompletion()` would make that guard pass vacuously on a rejected
 * promise, which is the one thing a guard against "the night ended with no
 * verdict" must never do.
 *
 * So a registry that could only be consumed with `await` could not grade the
 * mission it was built for. That is a fact about the caller, not a reason to
 * relax anything — which is why the two entry points share `judge()` and differ
 * nowhere else. THE ONLY REFUSAL THAT IS UNIQUE TO THIS ONE is the extra one
 * below: a verifier whose `run()` returns a thenable has not finished when the
 * answer is needed, so it measured nothing yet, so it is INCONCLUSIVE. That is
 * strictly more conservative than `decide()`, never less.
 *
 * The stray promise is defused rather than dropped. An unobserved rejection
 * takes the whole process down on Node, and a registry whose refusal can kill
 * the supervisor is the defect it exists to prevent, one layer up.
 *
 * @param {string} id
 * @param {object} ctx  passed through to the verifier unchanged
 * @returns {VerifierResult}
 */
export function decideSync(id, ctx) {
  const verifier = get(id);
  if (!verifier) return unregistered(id);
  let out;
  try {
    out = verifier.run(ctx);
    if (out && typeof out.then === "function") {
      out.then(() => {}, () => {});   // observed, so a rejection cannot kill the process
      return inconclusive(id,
        `verifier ${id} is asynchronous and was asked for a synchronous decision, so its oracle had not finished when the answer was needed`);
    }
  } catch (err) { return inconclusive(id, `verifier ${id} could not run its oracle: ${err.message}`); }
  return judge(id, out);
}

/**
 * WHAT A VERIFIER'S ANSWER HAS TO SURVIVE. Written once, on purpose: two copies
 * of a verdict rule are two copies that drift, and this one is the whole of the
 * enforcement both entry points above exist to apply.
 *
 * @param {string} id
 * @param {unknown} out  whatever the verifier's `run()` produced
 * @returns {VerifierResult}
 */
function judge(id, out) {
  if (!out || typeof out !== "object") {
    return inconclusive(id, `verifier ${id} returned no result, so nothing was measured`);
  }
  if (!VERDICTS.includes(out.verdict)) {
    return inconclusive(id, `verifier ${id} answered ${JSON.stringify(out.verdict)}, which is not one of ${VERDICTS.join(", ")} — an unrecognised verdict is refused, not interpreted`);
  }
  // TYPE BEFORE RANGE. `typeof === "number"` is the whole of hole 1: it is what
  // stops `true`, `"1"` and `[1]` from reaching the comparison already looking
  // like a number. `Number.isFinite` then removes NaN and the infinities, which
  // ARE numbers and are not confidences.
  const confidence = out.confidence;
  if (typeof confidence !== "number" || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
    return inconclusive(id, `verifier ${id} reported confidence ${JSON.stringify(out.confidence)}, which is not a number in 0..1`);
  }

  const offered = Array.isArray(out.evidence) ? out.evidence : [];
  const cited = offered.filter((e) => citationOf(e) !== null);
  if ((out.verdict === "PASS" || out.verdict === "FAIL") && cited.length === 0) {
    const discarded = offered.length;
    return inconclusive(id,
      `verifier ${id} answered ${out.verdict} citing nothing that was measured` +
      (discarded
        ? ` — ${discarded} ${discarded === 1 ? "entry was" : "entries were"} offered as evidence and none carried both a check name and a ruling in ${VERDICTS.join(", ")}`
        : ` — its evidence list was empty`) +
      `, and a verdict that cites nothing cannot claim a measurement`);
  }

  return {
    ...out,
    id,
    confidence,
    evidence: offered,
    reason: typeof out.reason === "string" && out.reason.trim() ? out.reason : `${id} returned ${out.verdict} without stating a reason`,
  };
}

/** The one shape every refusal above returns. Written once so the four cannot drift apart. */
function inconclusive(id, reason) {
  return { id, verdict: "INCONCLUSIVE", evidence: [], confidence: 0, reason };
}

/**
 * Nothing claims that id. Written once so `decide()` and `decideSync()` cannot
 * come to say different things about the same missing oracle — the sentence is
 * what a founder reads when work was done that this company cannot grade.
 */
function unregistered(id) {
  return inconclusive(id, `no verifier is registered as ${JSON.stringify(id)}, so this work has no oracle and was not graded`);
}

// ---------------------------------------------------------------------------
// Built-ins.
//
// Registered here, at load, so that `get("code.contract.v1")` answers for any
// importer rather than only for one that happened to import the right module
// first. The import direction is one-way — this file imports the verifier, the
// verifier imports src/verify.js, and src/verify.js imports neither — so there
// is no cycle to reason about.
// ---------------------------------------------------------------------------
import { codeContractVerifier } from "./code-contract.js";

register(codeContractVerifier);
