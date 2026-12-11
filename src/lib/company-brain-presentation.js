/**
 * THE COMPANY BRAIN, as words a founder reads.
 *
 * The requirement this file obeys is one line of the directive that produced
 * the layer: *expose decision summaries, rationale, evidence and uncertainty —
 * do not expose hidden chain-of-thought.* The distinction is not privacy, it is
 * honesty. Narrated reasoning reads as insight whether or not any occurred, and
 * a founder shown a paragraph of deliberation will trust the decision more than
 * the evidence behind it warrants.
 *
 * So this renders four things and refuses the fifth:
 *
 *   what is limiting the company   — one cited bottleneck, or UNKNOWN
 *   what it decided, and why       — the closed decision vocabulary, in words
 *   what it does not know          — the unknowns it named while deciding
 *   what is weakest about it       — the self-challenges that did NOT hold
 *
 * and never `options`, `context` or the intermediate record. Those live on the
 * Deliberation row for audit, which is a different job from being read.
 *
 * §38 binds hardest on the metric. Founder attention per successful objective
 * is the number this whole layer is judged by, and it is the easiest thing here
 * to fake: a company that has achieved nothing has no ratio, and printing `0.0`
 * or `—%` would read as a good score. `known: false` becomes a sentence that
 * says what is actually true.
 */
import { UNKNOWN } from "./honest-display.js";

/** What the founder reads when nothing in the rows names a limiting factor. */
export const NO_BOTTLENECK_NAMED = "No row names one";

/**
 * The five decisions, in the founder's words rather than the vocabulary's.
 *
 * `acting: false` on four of the five is the shape of the layer and the labels
 * say so — "Held" and "Waiting" are not failures, and a founder who reads them
 * as failures will start overriding the one thing that protects their attention.
 */
export const DECISION_LABEL = Object.freeze({
  proceed: "Working on it",
  no_action_required: "Nothing owed",
  insufficient_evidence: "Held — acting now would be guessing",
  wait_external_dependency: "Waiting on something outside the company",
  founder_judgment_required: "Needs your judgment",
});

export const BOTTLENECK_LABEL = Object.freeze({
  no_execution_capacity: "No machine is linked",
  not_staffed: "Nobody is hired who could do the work",
  no_direction: "No outcome has been stated",
  founder_attention: "Decisions are waiting on you",
  unverified_work: "Work is claiming done without verification",
  recovery_exhausted: "An approach has spent its recovery budget",
});

/**
 * One founder-facing view of `snapshot.brain`.
 *
 * Returns `null` when there is no Brain section at all — an older snapshot, or
 * a deployment where the entities are not live. A caller renders nothing rather
 * than an empty panel, because a pane that merely looks unpopulated is a claim
 * that the company knows nothing.
 */
export function buildBrainPanel(brain) {
  if (!brain || typeof brain !== "object") return null;

  const bottleneck = brain.bottleneck || {};
  const attention = brain.attention || {};
  const decisions = Array.isArray(brain.decisions) ? brain.decisions : [];

  return {
    bottleneck: {
      known: bottleneck.known === true,
      label: bottleneck.known
        ? (BOTTLENECK_LABEL[bottleneck.bottleneck] || bottleneck.bottleneck)
        : NO_BOTTLENECK_NAMED,
      why: bottleneck.why || null,
      /* Every other candidate the rows also show, so the user is never given one
       * cause as if it were the only one. */
      also: (bottleneck.also || []).map((n) => BOTTLENECK_LABEL[n] || n),
      citations: bottleneck.citations || [],
    },
    attention: {
      known: attention.known === true,
      /* Two decimal places on a ratio of two integers, and the integers beside
       * it. The ratio alone would hide that "1.00" can mean one decision over
       * one outcome — which is a company with almost no history, not a company
       * with a stable metric. */
      value: attention.known ? attention.value.toFixed(2) : UNKNOWN,
      detail: attention.known
        ? `${attention.founder_decisions} decision(s) across ${attention.objectives_achieved} verified outcome(s)`
        : attention.why || null,
    },
    /* How much the company knows, by KIND. Counts, never contents: a surface
     * that printed every belief would be the knowledge dump the design refuses,
     * and the rows are readable on demand for anyone who wants them. */
    knowledge: Object.entries(brain.knowledge || {})
      .map(([kind, count]) => ({ kind, count }))
      .sort((a, b) => (b.count - a.count) || a.kind.localeCompare(b.kind)),
    decisions: decisions.map((d) => ({
      objective_id: d.objective_id || null,
      acting: d.acting === true,
      label: DECISION_LABEL[d.decision] || d.decision,
      why: d.why || null,
      unknowns: (d.unknowns || []).slice(0, 3),
      /* THE PART OF ITS OWN CRITIQUE THAT DID NOT HOLD. This is the only half of
       * a self-challenge worth a human's time — "seven checks passed" is a
       * reassurance, and reassurance is what a layer like this must not sell. */
      weakest_points: (d.weakest_points || []).slice(0, 2),
      citation_count: (d.citations || []).length,
      at: d.at || null,
    })),
    /* Reported so the panel can say "and nothing is being deferred" rather than
     * leaving the founder to infer it from an absence. */
    deciding_count: decisions.length,
    acting_count: decisions.filter((d) => d.acting).length,
  };
}
