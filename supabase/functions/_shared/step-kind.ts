/**
 * Closed vocabulary for `mission_steps.kind`.
 *
 * `kind` arrives from a machine credential and used to be stored verbatim
 * (`String(item.kind || "note")`). `kind` is not cosmetic: `verdict-write.ts`
 * treats `kind === "verify"` as the marker of independent evidence, so an
 * open `kind` field let a caller pick its own evidence class.
 *
 * Fail soft, not closed: an unknown kind becomes `note` rather than a 400, so
 * a newer morning emitting a kind this deploy has not seen still reports its
 * work instead of losing the step. Downgrading is safe because `note` is the
 * least-privileged class — it can never become a Verdict.
 *
 * The mirror of this list on the machine side is `morning/lib/ledger.js`.
 */

/**
 * Every kind `morning/lib/ledger.js` emits, plus the two `report` writes itself,
 * plus `assistant`: the model's own prose, which morning's
 * `session-learnings.js` transcriptProseSteps posts and the SPA labels as the
 * model's words by this kind alone. Stored as `note` it read as a plain
 * timeline fact. It is not evidence — only `verify` is.
 */
export const STEP_KINDS = Object.freeze([
  "approval",
  "assistant",
  "command",
  "completed",
  "ledger_head",
  "note",
  "plan",
  "refuse",
  "think",
  "verify",
] as const);

export type StepKind = (typeof STEP_KINDS)[number];

const KNOWN = new Set<string>(STEP_KINDS);

/** The one class a caller must never be able to self-assign. Every site that
 * decides on the evidence class reads this constant, never a bare "verify":
 * report/index.ts (scan-claim and forged-verdict downgrades) and
 * verdict-write.ts (verifier/work split, Verdict minting). Pinned by
 * supabase/test/the-evidence-kind-is-named-once.test.mjs. */
export const EVIDENCE_KIND = "verify";

export function isKnownStepKind(kind: unknown): boolean {
  return KNOWN.has(String(kind || "").trim());
}

/**
 * Map caller input onto the closed vocabulary. Unknown / empty → `note`.
 * Never throws: callers store the result directly.
 */
export function coerceStepKind(kind: unknown): StepKind {
  const k = String(kind || "").trim().slice(0, 40);
  return (KNOWN.has(k) ? k : "note") as StepKind;
}
