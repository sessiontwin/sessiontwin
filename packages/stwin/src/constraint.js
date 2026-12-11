// A constraint the contract does not carry is a constraint nothing enforces.
//
// MEASURED 2026-08-19. A mission declared four non-negotiables. `stwin init`
// wrote `"constraints": []`, so none of them reached the grader, and a
// successor shipped a matcher that hangs forever on adversarial input while
// `stwin verify` said PASS. Ported 2026-10-01 from the archived rescue branch
// (7220f92 / ae36a0f), where this module first existed.
//
// TWO THINGS THIS MODULE REFUSES TO DO.
//
// It does not infer constraints from prose. Everywhere else this runtime could
// guess, it declines: `done-when` takes a command rather than a sentence, and an
// adapter is proven by a recorded observation rather than by a field asserting
// it. A constraint parsed out of a paragraph would be a guess wearing a
// contract's authority. Constraints are DECLARED (`stwin init --constraint`).
//
// It does not pretend a prose constraint is graded. `budget.js` already settled
// the shape for money: `unenforceable()` names the caps nothing has measured,
// because "$0" and "nobody ever measured this" must not look the same on a
// screen. A constraint with no predicate is the same fact in another currency.
// It is carried, shown to the participant, and named on the verdict as
// UNGRADED — never counted as met.
//
// ONE THING THE RESCUE VERSION GOT WRONG, corrected on the port. `contractFor`
// derives `never modify <p>/**` for every protected path it finds, and the
// `protected-paths` invariant (`no_changes_under`) grades exactly that. The
// rescue module called every string constraint ungraded, so a repository with a
// protected path was told on every verdict that its one MEASURED constraint was
// on the participant's honour — a false sentence of the kind this module exists
// to remove. A derived constraint is graded when the invariant that grades it
// is in the same contract; the match is on this runtime's own generated
// wording, never on prose.

/** The sentence `contractFor` (src/init.js) writes for a protected path. */
export const protectedPathConstraint = (p) => `never modify ${String(p).replace(/\/+$/, "")}/**`;

/** A constraint that can be graded has a command; one that cannot, has words. */
export function normalizeConstraints(list) {
  if (!Array.isArray(list)) return [];
  return list.map((c, i) => {
    if (typeof c === "string") return { id: `constraint-${i + 1}`, text: c.trim(), run: null };
    if (c === null || typeof c !== "object") return { id: `constraint-${i + 1}`, text: "", run: null };
    const run = typeof c.run === "string" && c.run.trim() ? c.run.trim() : null;
    // A constraint may carry a predicate and no prose. Every constraint has
    // something a human can read, or the brief prints an empty bullet and the
    // handover question has an empty key.
    const text = String(c.text ?? c.constraint ?? c.path ?? "").trim() || (run ? `graded by: ${run}` : "");
    return {
      id: typeof c.id === "string" && c.id ? c.id : `constraint-${i + 1}`, text, run,
      // Carried, not dropped: a command that arrived off the wire is named as
      // such on the verdict, the same as an outcome's (src/verify.js).
      ...(typeof c.provenance === "string" && c.provenance ? { provenance: c.provenance } : {}),
      // SEC-10 round 3. These were dropped here, so `expect: {exit: 1}` on a
      // constraint never reached the verifier and exit 0 graded PASS. Carried
      // as written — the verifier validates and grades them — together with
      // any key no constraint has, so the verifier can REFUSE it rather than
      // never see it.
      ...(c.expect !== undefined ? { expect: c.expect } : {}),
      ...(c.timeout_ms !== undefined ? { timeout_ms: c.timeout_ms } : {}),
      ...unknownKeys(c),
    };
  }).filter((c) => c.text || c.run);
}

/** The keys a constraint object may carry: its prose, and a run predicate's. */
export const CONSTRAINT_KEYS = new Set(["id", "text", "constraint", "path", "run", "provenance", "expect", "timeout_ms"]);

function unknownKeys(c) {
  const out = {};
  for (const k of Object.keys(c)) if (!CONSTRAINT_KEYS.has(k)) out[k] = c[k];
  return out;
}

/** Why a constraint object carries a key nothing reads, or null (SEC-10 round 3). */
export function constraintKeyProblem(c) {
  if (!c || typeof c !== "object" || Array.isArray(c)) return null;
  const unknown = Object.keys(c).filter((k) => !CONSTRAINT_KEYS.has(k));
  if (unknown.length) {
    return `carries ${unknown.map((k) => `"${k}"`).join(", ")}, which no constraint has — known: ${[...CONSTRAINT_KEYS].join(", ")}`;
  }
  const hasRun = typeof c.run === "string" && c.run.trim();
  for (const k of ["expect", "timeout_ms"]) {
    if (c[k] !== undefined && !hasRun) return `carries \`${k}\` but no \`run\` — only a graded constraint has a command to apply it to`;
  }
  return null;
}

/** The prose a reader sees for one constraint, whatever shape it was written in. */
export function constraintText(c) {
  return typeof c === "string" ? c : normalizeConstraints([c])[0]?.text ?? "";
}

/** The `never modify …` sentences an invariant in this contract actually grades. */
function gradedByInvariant(invariants) {
  const out = new Set();
  for (const inv of Array.isArray(invariants) ? invariants : []) {
    if (inv?.assert !== "no_changes_under" || !Array.isArray(inv.paths)) continue;
    for (const p of inv.paths) out.add(protectedPathConstraint(p));
  }
  return out;
}

/**
 * Which declared constraints can refuse nothing, because nothing grades them.
 * Named, not counted — a number tells a reader that something is unenforced
 * without telling them WHICH promise is on the participant's honour.
 *
 * @param {Array<string|object>} constraints
 * @param {object[]} [invariants] the same contract's invariants
 * @returns {string[]}
 */
export function ungraded(constraints, invariants = []) {
  const graded = gradedByInvariant(invariants);
  return normalizeConstraints(constraints)
    .filter((c) => !c.run && !graded.has(c.text))
    .map((c) => c.text);
}

/** The constraints that CAN be graded, in the shape a predicate runner takes. */
export function gradable(constraints) {
  return normalizeConstraints(constraints)
    .filter((c) => c.run)
    .map((c) => ({
      id: c.id.startsWith("constraint") ? c.id : `constraint-${c.id}`, run: c.run,
      ...(c.provenance ? { provenance: c.provenance } : {}),
      // Everything else `normalizeConstraints` carried — `expect`, `timeout_ms`,
      // and any unknown key — goes to the verifier, which grades the first two
      // and refuses the rest (src/verify.js `predicateKeyProblem`).
      ...Object.fromEntries(Object.entries(c).filter(([k]) => !["id", "text", "run", "provenance"].includes(k))),
    }));
}

/** The line a participant is owed when a promise is on its honour. */
export function honourLine(texts) {
  return `UNGRADED CONSTRAINTS — declared, but no predicate measures them, so the verifier ` +
         `cannot catch a violation. They bind you anyway:\n` +
         texts.map((t) => `- ${t}`).join("\n");
}
