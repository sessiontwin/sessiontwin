// The mission lifecycle.
//
// Two rules make this different from a status field:
//
//   1. Every transition is guarded, and a violated guard is a crash — not a
//      warning, not a log line, not a best-effort continue. A mission that
//      cannot legally advance must stop rather than advance illegally.
//
//   2. Every transition is an *event*, carrying the guards that were checked
//      and their results. So "why is this mission VERIFYING?" is answerable
//      from the ledger years later, by someone who was not there.
//
// Phase is therefore never assigned. It is recorded, and then derived.

import { PREDICATE_KINDS } from "./verify.js";

export const STATES = [
  "DRAFT", "PLANNED", "EXECUTING", "VERIFYING", "REPAIRING",
  "WAITING_DECISION", "RECOVERING", "QUARANTINED",
  "COMPLETED", "ABANDONED", "ARCHIVED",
];

/**
 * Whether a repair strategy actually declares a difference from the previous
 * attempt, or merely asks to repeat it in other words.
 *
 * `strategy !== lastStrategy` was the whole check, and on the FIRST repair
 * `lastStrategy` is null — so any non-empty string passed, including
 * `"try again"`, which is the literal absence of a difference. A gate that a
 * restatement satisfies is decorative.
 *
 * Two refusals, both deterministic — this runtime does not ask a model to
 * judge (§19, worker is not the governor):
 *
 *   restatement   normalised (case, punctuation, whitespace) equality with the
 *                 previous strategy. "Use the --force flag!" after
 *                 "use the force flag" is the same attempt wearing a hat.
 *   no content    strip the words that only say "do it again" — try, retry,
 *                 again, harder, same, once more, and their filler. If nothing
 *                 remains, the declaration names no difference. "try again",
 *                 "just try harder", "run it once more" all reduce to nothing;
 *                 "rerun with --force after clearing the cache" does not.
 *
 * Bounded on purpose: a participant that WANTS to lie can dress a repeat in
 * novel words, and no word list stops that — the verifier catches it on the
 * next failed attempt, and the repair cap ends it. What this refuses is the
 * measured failure mode: a model restating "try again" and burning the budget.
 */
const RETRY_FILLER = new Set([
  "try", "trying", "tries", "retry", "retrying", "again", "rerun", "re-run",
  "run", "running", "do", "doing", "redo", "repeat", "repeating", "attempt",
  "attempting", "it", "this", "that", "the", "a", "an", "same", "thing",
  "approach", "once", "more", "one", "time", "times", "please", "just",
  "harder", "better", "differently", "now", "and", "then", "will", "i", "we",
  "let", "lets", "us", "to", "of", "with", "should", "shall",
]);

export function declaresDifference(strategy, lastStrategy) {
  const norm = (s) => String(s || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s_.\/-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const a = norm(strategy);
  if (!a) return false;
  if (lastStrategy != null && a === norm(lastStrategy)) return false;
  // `.`/`/`/`-` survive normalisation so `--force` and `src/a.js` stay words of
  // substance — but "again." must still be "again", so edges are trimmed per
  // word before the filler lookup.
  const bare = (w) => w.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "");
  return a.split(" ").some((w) => bare(w) && !RETRY_FILLER.has(bare(w)));
}

export class GuardViolation extends Error {
  constructor(from, to, violations) {
    super(`illegal transition ${from} → ${to}: ${violations.join(", ")}`);
    this.name = "GuardViolation";
    this.from = from; this.to = to; this.violations = violations;
  }
}

// ── Guards ────────────────────────────────────────────────────────────────
// Each is a pure predicate over a context. Named, so a refusal is legible in
// the ledger rather than being an opaque boolean.

const G = {
  "goal-present": (c) => Boolean(c.state.goal && c.state.goal.trim()),

  // Catch an unexecutable predicate at minute zero rather than at hour eight,
  // where it would surface as INCONCLUSIVE after the work is already done.
  "contract-executable": (c) => {
    const preds = [...(c.state.contract?.outcomes || []), ...(c.state.contract?.invariants || [])];
    // maxRepairs is part of what makes the contract executable: `"two"` makes
    // `repairs < "two"` NaN-false (repairs impossible, the night abandoned)
    // and `1e999` JSON-parses to Infinity (the cap removed outright).
    const mr = c.state.contract?.maxRepairs;
    return preds.length > 0 && preds.every((p) => p.run || PREDICATE_KINDS.includes(p.assert)) &&
      (mr === undefined || (Number.isInteger(mr) && mr >= 0));
  },

  "policy-resolves": (c) => Array.isArray(c.state.policy?.rules),

  "budget-declared": (c) => {
    const b = c.state.budget;
    // `tokens` is newer than some ledgers, and the two absences differ:
    // a budget with NO tokens key predates the dimension (legacy — legal),
    // while a budget whose tokens key is null was declared as NaN this run
    // (`--budget-tokens abc`; NaN never survives JSON) — a ceiling that
    // would silently not exist, refused like every other unreadable dimension.
    // Finite numbers, not mere presence: a ledger carrying `"usd": "two
    // hundred"` used to pass this guard, and then `c.usd >= "two hundred"`
    // was NaN-false at every check — the money cap ceased to exist while
    // still being displayed.
    return Boolean(b) && ["usd", "wallClockMs", "irreversibleEffects"]
      .every((k) => Number.isFinite(b[k])) &&
      b.blastRadius !== undefined && b.blastRadius !== null &&
      (!("tokens" in b) || b.tokens !== null);
  },

  "lease-held": (c) => c.state.fencingToken > 0 && c.state.participantAlive,
  "handover-acknowledged": (c) => c.state.handoverAcknowledged === true,
  "frontier-non-empty": (c) => c.frontier.length > 0,
  "frontier-empty": (c) => c.frontier.length === 0,

  // The world must be in a known state before anyone measures it.
  "ambiguity-set-empty": (c) => ![...c.state.effects.values()].some((e) => e.status === "STARTED"),
  "all-effects-resolved": (c) =>
    ![...c.state.effects.values()].some((e) => ["PROPOSED", "AUTHORIZED", "STARTED", "UNKNOWN", "DEFERRED"].includes(e.status)),

  "verdict-pass": (c) => c.verdict?.verdict === "PASS",
  "verdict-fail": (c) => c.verdict?.verdict === "FAIL",
  "no-inconclusive": (c) => !(c.verdict?.results || []).some((r) => r.status === "INCONCLUSIVE"),
  "verifier-not-executor": (c) => c.verdict?.verifier && c.verdict.verifier !== c.state.participant,

  // A mission may never complete on a model's opinion alone.
  "non-model-judged-predicate-passed": (c) =>
    (c.verdict?.results || []).some((r) => r.status === "PASS" && r.judged !== "model"),

  // Nor on a contract that was already satisfied before anyone was launched.
  //
  // A participant failed to authenticate, exited 1 having done nothing, and the
  // mission reported COMPLETE — verified. Nothing was hidden: `ParticipantDied
  // {clean:false}` is in the ledger. It was simply read by nobody. `clean` folds
  // into `state.crashes`, and `state.crashes` was consulted only by the morning
  // report, so the six guards on this transition never asked whether a single
  // turn had succeeded. The contract then passed because "your existing tests
  // pass" was true at second zero.
  //
  // Deliberately narrower than "no crashes". A crash is survivable, and the
  // headline demo depends on it: kill a participant mid-effect, a successor
  // picks the work up, the mission finishes. So a crash is answered by work that
  // actually landed — and unanswered otherwise.
  //
  // `handovers.length > 0` used to answer a crash on its own. That was `1-c`: a
  // handover is only a turn that *exited cleanly*, so one clean no-op turn
  // laundered a night in which every other turn died. The successor in the kill
  // -9 demo does not answer the crash by existing, it answers it by committing
  // the work the killed participant was mid-way through — which is exactly what
  // `committed` counts, so that path is unaffected.
  //
  // Fails closed when handed something that is not a real fold. A guard that
  // passes because its input is missing is the same defect one level up.
  "crash-answered-by-work": (c) => {
    if (!Array.isArray(c.state?.crashes) || !Array.isArray(c.state?.handovers)) return false;
    if (c.state.crashes.length === 0) return true;
    return (c.state.work?.committed ?? 0) > 0;
  },

  // Nothing above asks whether anything happened at all.
  //
  // Seven guards stood on this transition and a mission with zero effects, zero
  // commits and one no-op turn satisfied every one of them. `crash-answered-by-
  // work` returns true as soon as there are no crashes, and there is no crash
  // when the participant exits 0 — which is what an unwired adapter running
  // nothing does. Separate fact, separate guard: `crash-answered-by-work` says
  // whether a death was answered, this says whether a mission occurred.
  //
  // Reads the fold's `work`, never `clean`. Fails closed on a context that did
  // not come from `fold()`.
  "work-happened": (c) => (c.state?.work?.proposed ?? 0) > 0,

  "repairs-under-cap": (c) => c.state.repairs < (c.state.contract?.maxRepairs ?? 3),
  "distinct-strategy": (c) => declaresDifference(c.strategy, c.state.lastStrategy),
  "budget-headroom": (c) => !c.state.budgetExhausted,

  "participant-dead-or-lease-expired": (c) => !c.state.participantAlive,
  "ambiguity-resolved": (c) => ![...c.state.effects.values()].some((e) => e.status === "STARTED"),
  "unknown-effect-present": (c) => [...c.state.effects.values()].some((e) => e.status === "UNKNOWN"),
  "human-resolution-present": (c) => Boolean(c.resolution?.author && c.resolution?.answer),
  // NAMED FOR WHAT IT CHECKS, because it used to be named for two facts it
  // checks neither of.
  //
  // It was `human-decision-or-budget-exhausted`, and it is `Boolean(c.reason)`:
  // it reads a non-empty string and nothing else. No human decision, no budget.
  // Found 2026-09-18 by an independent read of that day's own evidence — all
  // four ABANDONED ledgers preserved as `evidence-governed-2026-09-18` record
  //
  //     guards: [{"guard":"human-decision-or-budget-exhausted","ok":true}]
  //
  // while every DecisionResolved across all eight of those missions carries
  // `author: "default"` and not one is human-authored, and the reason that
  // satisfied it — "refused by frontier-empty, all-effects-resolved, and no
  // repair headroom" — is a runtime-authored string naming no budget. So the
  // hash-chained ledger, the artifact this company treats as the one thing a
  // model cannot lie in, asserted that a human decided where no human decided.
  //
  // The CHECK is not the defect and is unchanged. `* → ABANDONED` is reached
  // legitimately with neither of those facts true — no repair headroom, a
  // launch cap, futile launches — so a guard that demanded them would refuse
  // correct transitions. What was wrong was the sentence it wrote down. A guard
  // name is not a label, it is the claim the ledger makes on its behalf.
  //
  // Ledger entries already written keep the old name. They are dated records of
  // what this runtime asserted, and rewriting one so it agrees with today is
  // the failure this repository exists to refuse.
  "abandon-reason-given": (c) => Boolean(c.reason),
  "decision-has-default-and-deadline": (c) => Boolean(c.decision?.default && c.decision?.deadline),
  "decision-recorded": (c) => Boolean(c.decision?.author && c.decision?.choice),
  "revert-window-elapsed": (c) => c.revertWindowElapsed === true,
};

// ── The graph ─────────────────────────────────────────────────────────────
// `from: "*"` means the transition is legal from any live state.

export const TRANSITIONS = [
  { from: "DRAFT",            to: "PLANNED",          guards: ["goal-present", "contract-executable", "policy-resolves", "budget-declared"] },
  { from: "PLANNED",          to: "EXECUTING",        guards: ["lease-held", "frontier-non-empty", "handover-acknowledged"] },
  { from: "EXECUTING",        to: "VERIFYING",        guards: ["ambiguity-set-empty"] },
  { from: "VERIFYING",        to: "COMPLETED",        guards: ["verdict-pass", "no-inconclusive", "verifier-not-executor", "frontier-empty", "all-effects-resolved", "non-model-judged-predicate-passed", "crash-answered-by-work", "work-happened"] },
  { from: "VERIFYING",        to: "REPAIRING",        guards: ["verdict-fail", "repairs-under-cap"] },
  { from: "REPAIRING",        to: "EXECUTING",        guards: ["distinct-strategy", "budget-headroom"] },
  { from: "*",                to: "WAITING_DECISION", guards: ["decision-has-default-and-deadline"] },
  { from: "WAITING_DECISION", to: "EXECUTING",        guards: ["decision-recorded"] },
  { from: "*",                to: "RECOVERING",       guards: ["participant-dead-or-lease-expired"] },
  { from: "RECOVERING",       to: "EXECUTING",        guards: ["ambiguity-resolved", "lease-held", "handover-acknowledged"] },
  { from: "RECOVERING",       to: "QUARANTINED",      guards: ["unknown-effect-present"] },
  // ── 2026-09-18. THE SECOND DOOR INTO THE ONLY STATE THAT MAY WAKE A HUMAN ──
  //
  // E3 (spec/decisions/E3.json) says, and has always said: "any UNKNOWN effect
  // quarantines the mission and raises exactly one interrupt, carrying the
  // precise question. This is the ONLY reason a human is woken." Until this
  // line there was exactly one door into QUARANTINED, and only `reconcile()`
  // (src/recover.js) walked through it — for effects that were STARTED when the
  // participant died and that the RECOVERY PROBE then resolved UNKNOWN.
  //
  // An effect resolved UNKNOWN on the ORDINARY path — `via: "inline-probe"`,
  // while the mission was executing — is already UNKNOWN by the time recovery
  // runs, so it is not in `reconcile`'s ambiguity set and no code could ever
  // quarantine on it. The mechanism was correct and not connected: the one
  // defect class this repository is named after.
  //
  // MEASURED 2026-09-18, eight governed missions with a real model, runtime
  // pinned at HEAD (/tmp/n8): seven reached a verdict, ALL SEVEN PASSED, and
  // four were recorded ABANDONED. The single variable separating the three that
  // completed from the four that did not was whether the participant had once
  // run a command the classifier names `shell.run` — which has no probe by
  // design, resolves UNKNOWN by design, and then blocked `all-effects-resolved`
  // and `frontier-empty` forever. 57% of correct, committed, independently
  // verified work was discarded, and `stwin status` said "human input consumed:
  // none" while doing it. Reproduced mechanically with the `script` participant
  // and no model: test/a-mission-the-runtime-cannot-account-for-is-not-a-mission-that-failed.test.js.
  //
  // This does NOT weaken `all-effects-resolved`. That guard is on
  // VERIFYING → COMPLETED and is untouched: a mission with an unaccounted-for
  // effect still cannot complete, and that is correct — an effect nobody can
  // account for is exactly what this runtime exists to refuse. What changes is
  // only WHERE such a mission goes instead of COMPLETED. ABANDONED means "this
  // was thrown away"; QUARANTINED means "a human has to look", it carries the
  // verdict and the precise question, `QUARANTINED → EXECUTING` below is the way
  // back, and it is the state the product's own start screen promises when it
  // says it wakes them "only if it genuinely can't tell what happened".
  //
  // Guarded by `unknown-effect-present` and nothing else, deliberately. Adding
  // `verdict-pass` here would have quarantined only the pleasant case and gone
  // on silently discarding a FAILING mission that also left an irreversible
  // effect nobody can account for — which is the worse of the two situations,
  // not the better one.
  { from: "VERIFYING",        to: "QUARANTINED",      guards: ["unknown-effect-present"] },
  { from: "QUARANTINED",      to: "EXECUTING",        guards: ["human-resolution-present"] },
  { from: "*",                to: "ABANDONED",        guards: ["abandon-reason-given"] },
  { from: "COMPLETED",        to: "ARCHIVED",         guards: ["revert-window-elapsed"] },
];

const TERMINAL = new Set(["ARCHIVED"]);

/**
 * States a mission has finished in. Not the same as TERMINAL: a COMPLETED
 * mission still has one legal move — being archived once its revert window has
 * elapsed — so it is not terminal, but it is no longer *live*.
 *
 * The distinction was written down and not implemented. `from: "*"` is
 * documented above as "legal from any live state", and the lookup matched it
 * against every state including COMPLETED — so a mission that had recorded
 * MissionCompleted{PASS} could be taken COMPLETED → RECOVERING, guarded only by
 * `participant-dead-or-lease-expired`, which after completion is trivially true:
 * the participant being gone is what completing means. From RECOVERING it
 * returned to EXECUTING and carried on spending budget and authorising effects
 * under a ledger that already said the work was done and verified.
 *
 * That is the other half of the defect closed in `cmdComplete`. Stopping the
 * command from asserting its own from-phase did not stop the mission being moved
 * out of COMPLETED by another route.
 */
const SETTLED = new Set(["COMPLETED", "ABANDONED", "ARCHIVED"]);

export function findTransition(from, to) {
  return TRANSITIONS.find((t) =>
    t.to === to && (t.from === from || (t.from === "*" && !SETTLED.has(from))));
}

/**
 * Evaluate a transition without performing it.
 * @returns {{ok: boolean, checked: Array<{guard: string, ok: boolean}>, violations: string[]}}
 */
export function check(from, to, ctx) {
  if (!STATES.includes(to)) return { ok: false, checked: [], violations: [`unknown state ${to}`] };
  if (TERMINAL.has(from)) return { ok: false, checked: [], violations: [`${from} is terminal`] };

  const t = findTransition(from, to);
  if (!t) return { ok: false, checked: [], violations: [`no transition ${from} → ${to}`] };

  const checked = t.guards.map((g) => ({ guard: g, ok: Boolean(G[g](ctx)) }));
  return { ok: checked.every((c) => c.ok), checked, violations: checked.filter((c) => !c.ok).map((c) => c.guard) };
}

/**
 * Perform a transition, recording the guards that authorised it.
 * Throws GuardViolation if the move is illegal — callers must not catch this to
 * continue anyway. An illegal advance is worse than a stopped mission.
 */
/**
 * The caller's own words for why this move is happening, if it had any.
 *
 * Every abandon path in `supervise.js` computes a sentence and hands it in as
 * `ctx({ reason })` — and until this existed, `check()` read the context and the
 * append threw it away. A night could then end for a reason that was known,
 * correct, and unrecorded, which the morning report can only render as silence.
 *
 * It goes here, not at the eight call sites, for the reason the GuardViolation
 * append below already gives: a list of patched callers is this repository's own
 * defect class. Non-strings are dropped rather than serialised — a reason is a
 * sentence for a person, and an object in this field would be a shape nobody
 * reads.
 */
function why(ctx) {
  const r = ctx?.reason;
  return typeof r === "string" && r.trim() ? { reason: r } : {};
}

export function transition(log, from, to, ctx, by = "runtime") {
  const r = check(from, to, ctx);
  if (!r.ok) {
    // Record the refusal before raising it.
    //
    // The claim is that every refusal names the guard that refused it, in the
    // ledger, forever. That was true of `CompletionRejected` and `EffectDenied` and
    // of nothing else here: this function computed the verdict, threw, and died
    // without appending — so the strongest evidence the runtime produces existed
    // only on whichever terminal happened to be attached.
    //
    // It goes here rather than at the call sites because there are twenty of them
    // across bin/ and src/, and a list of patched callers is this repository's own
    // defect class. `check()` is untouched: callers that ask whether a move is
    // legal without attempting it must stay silent, or the ledger fills with
    // refusals nobody requested.
    log.append("GuardViolation", { from, to, guards: r.checked, violations: r.violations, by, ...why(ctx) });
    throw new GuardViolation(from, to, r.violations);
  }
  log.append("MissionPhaseChanged", { from, to, guards: r.checked, by, ...why(ctx) });
  return r;
}
