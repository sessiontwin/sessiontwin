/**
 * A company that is stuck on the founder has to SAY so.
 *
 * THE HOLE THIS CLOSES. `advance` already refuses honestly: when it cannot
 * staff an objective it releases the reserved run and pushes
 * `{missing:"staffed employee", why:"advance will not invent a worker", do:"Hire …"}`
 * onto the tick's `blocked` list. That list is returned in the HTTP response —
 * and since 2026-08-21 the caller is `pg_cron`, which reads nothing. The row
 * lands in `net._http_response` and is never looked at again.
 *
 * So an objective nobody can be staffed to is refused every five minutes,
 * forever, in silence. The founder set direction, the company decided it needs
 * them, and the product's answer was to keep that to itself. THE-COMPANY §17 is
 * that exactly one queue carries "things that require the founder"; a decision
 * discarded into an HTTP body is not in it.
 *
 * WHAT DOES NOT GO IN THE QUEUE, and why the list is short. Waking them is
 * expensive and the queue's whole value is that everything in it is real. A
 * block belongs here only when BOTH are true:
 *
 *   1. no later tick can clear it on its own, and
 *   2. clearing it is THEIR action — not an operator's, not a retry's.
 *
 * That rules out `enqueue capacity this tick` (the next tick takes it),
 * `escalation` / `policy escalation` (an insert that failed; the next tick
 * retries), `open objectives` (not a problem), and `terminal close` (a missing
 * migration — an operator deploys it, and asking them to would be asking a
 * question the user cannot answer).
 *
 * It leaves exactly the four where the company genuinely cannot proceed until
 * the user decides something: nobody to do the work, a tool the user has not made
 * available, no repository to work in, and no plan left the user can run.
 */
import { charLength, sliceChars } from "./char-length.ts";

/** One entry from the tick's `blocked` list. */
export type BlockedEntry = {
  objective_id?: string;
  missing: string;
  why: string;
  do: string;
  /** The done_when text advance refused, for the two done_when blocks. */
  done_when?: string | null;
  /** 1-based plan step the refused done_when belongs to, when there is one. */
  step?: number | null;
};

/** Long enough to recognise their own words, short enough for a card. */
const QUOTED_DONE_WHEN_MAX = 160;

/**
 * The card for a done_when advance could not accept. It quotes the bar THE USER
 * wrote — `b.done_when` — and never `b.why`, which is advance's own refusal
 * sentence: quoting it read `done when "plan step 2 done_when is not an
 * accepted verifier"` and never showed them what to fix (audit F59).
 */
function doneWhenQuestion(b: BlockedEntry, inherited: boolean): string {
  const raw = typeof b.done_when === "string" ? b.done_when.trim() : "";
  const quoted = raw
    ? `"${charLength(raw) > QUOTED_DONE_WHEN_MAX ? `${sliceChars(raw, QUOTED_DONE_WHEN_MAX)}…` : raw}"`
    : null;
  if (inherited) {
    return (quoted
      ? `The last mission on this outcome was done when ${quoted}`
      : "The last mission on this outcome carries a done-when")
      + " — which is not something this company knows how to check, so the next mission "
      + "cannot inherit it. Give the outcome a bar it can check, or stop the outcome.";
  }
  const which = Number.isInteger(b.step) && Number(b.step) > 0 ? `Step ${b.step} of this outcome` : "A step of this outcome";
  return (quoted ? `${which} says it is done when ${quoted}` : `${which} has a done-when`)
    + " — which is not something this company knows how to check. Rewrite it, or stop the outcome.";
}

export type BlockedJudgment = {
  objective_id: string;
  question: string;
  kind: "judgment" | "payment";
  /** Absent: a blocked advance is not a risk assessment (audit F212). */
  risk?: "low" | "medium" | "high";
  options: string[];
};

/** Every card these blocks raise carries `pattern` = this + the objective id. */
export const ADVANCE_BLOCKED_PATTERN_PREFIX = "advance blocked: ";

/**
 * The one option on these cards the plane itself carries out: `answer`
 * cancels the objective with the same guarded update `cancel_objective` runs.
 * Every other option names something only the user can do (hire, bind, register,
 * rewrite, pay), so the answer is recorded and the work stays theirs.
 */
export const STOP_THIS_OUTCOME = "stop this outcome";

/**
 * How long an ANSWERED card on one blocked objective keeps the tick from
 * asking again. The dedupe used to look only for an unanswered card, so the
 * next tick after any answer raised an identical one — every five minutes.
 * An answer the user gave today is still their answer; a block that outlives a day
 * gets one reminder a day.
 */
export const BLOCKED_REASK_AFTER_MS = 24 * 60 * 60 * 1000;

/**
 * Blocks that stay stuck until the founder acts, mapped to what the user is
 * actually being asked. The question is phrased as the decision, not as the
 * machine's complaint — the user is choosing, not reading a log line.
 */
const FOUNDER_MUST_ACT: Record<string, {
  kind: "judgment" | "payment";
  question: (o: BlockedEntry) => string;
  options: string[];
}> = {
  "staffed employee": {
    kind: "judgment",
    question: () =>
      "This outcome has nobody on it. Hire an employee for it, or put an existing one in charge — "
      + "the company will not pick a worker it cannot justify.",
    options: ["hire someone", "assign an owner", STOP_THIS_OUTCOME],
  },
  "founder-available executor": {
    kind: "judgment",
    question: (o) =>
      `The employee on this outcome uses a tool this company will not run: ${o.why}`,
    options: ["move them to Claude Code", STOP_THIS_OUTCOME],
  },
  "registered repo": {
    kind: "judgment",
    question: () =>
      "This outcome has no repository to work in. Register one and bind it to the employee, "
      + "or stop the outcome — no work can start until it has somewhere to happen.",
    options: ["register a repository", STOP_THIS_OUTCOME],
  },
  "billing capacity": {
    kind: "payment",
    question: () =>
      "This outcome needs a run and the plan has none left. Nothing was started and nothing was charged.",
    options: ["raise the limit", STOP_THIS_OUTCOME],
  },
};

/* A malformed plan is the founder's own text to fix, and no tick can fix it
 * for them — but the two done_when blocks name different repairs, so they share
 * one entry only in the sense that both route to them. */
const DONE_WHEN_MISSING = new Set(["plan step done_when", "inherited done_when"]);

/**
 * The judgments this tick's blocks earn — at most one per objective, so a
 * single objective that is blocked twice in one tick does not ask their twice.
 *
 * Entries with no `objective_id` are dropped: a judgment that cannot say what
 * it is about is not actionable, and the queue is for actionable things.
 */
export function judgmentsFromBlocked(blocked: BlockedEntry[] | null | undefined): BlockedJudgment[] {
  const out: BlockedJudgment[] = [];
  const seen = new Set<string>();
  for (const b of blocked || []) {
    const objectiveId = b?.objective_id ? String(b.objective_id) : "";
    if (!objectiveId || seen.has(objectiveId)) continue;
    const missing = String(b?.missing || "");

    if (DONE_WHEN_MISSING.has(missing)) {
      seen.add(objectiveId);
      const inherited = missing === "inherited done_when";
      out.push({
        objective_id: objectiveId,
        question: doneWhenQuestion(b, inherited),
        kind: "judgment",
        // There is no plan to fix when the bar was inherited from a mission.
        options: inherited ? ["set a bar it can check", STOP_THIS_OUTCOME] : ["fix the plan", STOP_THIS_OUTCOME],
      });
      continue;
    }

    /* BILLING IS NOT A PER-OBJECTIVE JUDGMENT, and it is not always a fact.
     *
     * The advance handler raises the billing question itself, once, at
     * workspace level with `objective_id: null` — and its comment gives both
     * reasons: "running out of runs is a fact about the company and not about
     * the objective that happened to discover it. (Attaching it to the
     * objective would also let judgment.ts's terminal-objective filter hide it
     * the moment that objective ends.)" This function was producing one MORE
     * payment question per blocked objective, each attached to an objective, so
     * N objectives blocked by one billing fact asked their N + 1 times in exactly
     * the shape that comment forbids.
     *
     * Worse, it asked at all on an RPC ERROR. The handler is careful there —
     * `if (!reserveErr && !billingAsked)`, because "an RPC error is UNKNOWN —
     * the limit may be nowhere near" — and this function keys only on `missing`,
     * so it never saw `reserveErr` and defeated that guard one layer up. A
     * statement timeout put "the plan has none left. Nothing was started and
     * nothing was charged." in their queue: a billing fact nobody established.
     *
     * The block itself still travels to whoever called advance, error text and
     * all, and FOUNDER_MUST_ACT keeps its entry so the string stays legible. */
    if (missing === "billing capacity") continue;

    const rule = FOUNDER_MUST_ACT[missing];
    if (!rule) continue;
    seen.add(objectiveId);
    out.push({
      objective_id: objectiveId,
      question: rule.question(b),
      kind: rule.kind,
      options: rule.options,
    });
  }
  return out;
}

/**
 * The dedupe identity. A clock firing every five minutes must ask ONCE, so the
 * open question is the key — the same shape the Social reconnect path uses
 * (`workspace/index.ts`, "deduped on the open question so a network that fails
 * every five minutes asks their once rather than filling the queue it exists to
 * keep short").
 *
 * Keyed on the objective as well as the text: two objectives blocked for the
 * same reason are two different decisions, and collapsing them would hide one.
 */
export function blockedApprovalPattern(j: BlockedJudgment): string {
  return `${ADVANCE_BLOCKED_PATTERN_PREFIX}${j.objective_id}`;
}
