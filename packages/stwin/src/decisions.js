// Decisions, envelopes, and receipts.
//
// An approval that blocks a mission at 3am costs more than the risk it mitigates.
// The whole point of this file is that a human is asked as rarely as possible,
// and that when they are asked, the mission does not stop and wait for them.
//
// Three mechanisms, in order of preference:
//
//   1. Envelope   — a human pre-authorised a bounded class of effects before
//                   leaving. No question is asked at all.
//   2. Receipt    — the effect is compensable, so it happens now and a
//                   revocation window opens. The morning question becomes
//                   "keep it?" rather than the 3am question "start it?".
//   3. Queue      — a real question, with a declared default and a deadline, so
//                   an unanswered question still resolves rather than hanging.
//
// A queued decision that reaches its deadline applies its default and records
// `default` as the author. Silence is a decision, and it is recorded as one.

import { createHash } from "node:crypto";
import { canonical } from "./log.js";
import { validateBundle } from "./policy.js";

/**
 * Why an envelope's `covers` cannot mean what it says, or `[]`.
 *
 * `covers` is evaluated by the policy matcher, and the matcher evaluates ONE
 * operator per condition in fixed precedence. A policy rule is refused at load
 * when it carries two, or hands a list to `glob`; an envelope's `covers` used to
 * reach the same matcher with no such check. `{"prefix":"git ","contains":" status"}`
 * evaluated `prefix` alone, so an envelope written for `git … status` covered
 * `git push --force origin main` — pre-authorised, ahead of R1 and the human.
 * And `{"glob":["ls *"]}` threw a TypeError at the choke point on every effect.
 * So `covers` goes through the very validator a rule's `when` goes through:
 * one definition of "a condition that means what it says", not two.
 */
export function coversProblems(covers) {
  if (!covers || typeof covers !== "object" || Array.isArray(covers)) return ["`covers` is not a condition object"];
  // `{}` is a valid policy `when` (a catch-all rule) but never a valid envelope:
  // the matcher is vacuously true on it, so it covers every effect, IRREVERSIBLE
  // included. `stwin preauth` refuses to mint one; an envelope already in a
  // ledger reached `coveredBy` as `live` and pre-authorised everything.
  if (Object.keys(covers).length === 0) return ["`covers` names no condition, so it would cover every effect"];
  return validateBundle({ rules: [{ id: "envelope", decision: "ALLOW", when: covers }] })
    .map((m) => m.replace(/^rule 0 \(envelope\), `when\./, "`covers.").replace(/^rule 0 \(envelope\): /, ""));
}

/**
 * Whether an envelope can still cover anything, and if not, why:
 * `"revoked" | "expired" | "exhausted" | "invalid" | "live"`.
 *
 * This is the one place the answer is computed. `coveredBy` enforces through
 * it, and the two surfaces that SHOW an envelope — `stwin preauth list` and the
 * brief's PRE-AUTHORISED block — read it too. They used to re-derive it from
 * `revoked` and `expiresAt` alone, so an envelope at `uses >= maxUses` was shown
 * to the founder as `live` and offered to the agent as "needs no approval"
 * while `coveredBy` refused it on every effect.
 *
 * The order is the order the checks always ran in: a revoked envelope is
 * reported revoked even when it has also expired or been used up.
 */
export function envelopeState(envelope, now = Date.now()) {
  if (envelope.revoked) return "revoked";
  if (envelope.expiresAt) {
    // `NaN < now` is false: an envelope whose expiry cannot be read used to
    // pre-authorise effects forever. Unreadable expiry fails closed — the
    // sibling maxUses check was hardened at the mint site for the same class.
    const t = new Date(envelope.expiresAt).getTime();
    if (!Number.isFinite(t) || t < now) return "expired";
  }
  // `maxUses: null` (what an unreadable `--max-uses` once serialised to) makes
  // `uses >= null` true even at zero uses, so it is exhausted and never live —
  // the fail-closed answer `coveredBy` has always given, kept exactly.
  if (envelope.maxUses !== undefined && (envelope.uses || 0) >= envelope.maxUses) return "exhausted";
  // A `covers` the policy validator refuses covers nothing: the matcher would
  // obey only part of it (see `coversProblems`). Reported here, not only in
  // `coveredBy`, so `preauth list` and the brief do not show it as live.
  // `stwin preauth` refuses to mint one; this also catches an older ledger's.
  if (envelope.covers !== undefined && coversProblems(envelope.covers).length) return "invalid";
  return "live";
}

/**
 * The `uses/limit` text shown beside an envelope. `?? "∞"` used to print an
 * unreadable limit (`maxUses: null`, which `envelopeState` reads as exhausted)
 * as `0/∞ used` next to `used up`. Only an absent limit is unbounded; a limit
 * that is present but not a number is named unreadable.
 */
export function envelopeUses(envelope) {
  const m = envelope.maxUses;
  const cap = m === undefined ? "∞" : Number.isFinite(m) ? String(m) : "unreadable";
  return `${envelope.uses || 0}/${cap} used`;
}

/** Envelopes reuse the policy matcher, so "what does this cover" has exactly
 *  one implementation and cannot drift between the two systems. */
export function coveredBy(envelope, effect, now = Date.now(), matcher) {
  if (envelopeState(envelope, now) !== "live") return false;
  // Fail closed: a matcher that throws on an envelope (a `covers` missing from
  // a hand-written ledger, say) is an envelope that covers nothing — not an
  // uncaught TypeError at the choke point after EffectProposed was appended.
  try { return matcher(effect, envelope.covers) === true; } catch { return false; }
}

export function envelopeId(covers, expiresAt) {
  return "env_" + createHash("sha256").update(canonical({ covers, expiresAt })).digest("hex").slice(0, 8);
}

export function decisionId(effectId, question) {
  return "dec_" + createHash("sha256").update(`${effectId}|${question}`).digest("hex").slice(0, 8);
}

/**
 * Queue a question. A decision without a default and a deadline is refused —
 * that is the thing that turns into a mission hanging until morning.
 */
export function queue(log, { effectId, question, options, byDefault, deadlineMs, reason }) {
  if (!byDefault) throw new Error("a queued decision must declare a default");
  if (!deadlineMs) throw new Error("a queued decision must declare a deadline");
  const id = decisionId(effectId, question);
  const deadline = new Date(Date.now() + deadlineMs).toISOString();
  log.append("DecisionQueued", {
    id, effectId, question,
    options: options || ["approve", "deny"],
    byDefault, deadline, reason,
  });
  return { id, deadline, byDefault };
}

export function resolve(log, id, { choice, author, rationale }) {
  log.append("DecisionResolved", { id, choice, author, rationale: rationale || null });
}

/** Decisions still open, soonest deadline first. */
export function pending(state) {
  return [...state.decisions_pending.values()].sort((a, b) => a.deadline.localeCompare(b.deadline));
}

/**
 * Apply the declared default to every decision whose deadline has passed.
 * @returns {Array} the decisions that were auto-resolved
 */
export function applyDefaults(log, state, now = Date.now(), rationale = null) {
  // An unreadable deadline is due NOW, not never: `NaN <= now` is false, so a
  // decision carrying `"deadline": "tomorrow-ish"` used to be skipped here,
  // returned NaN from nextDeadlineMs, and left supervise neither waiting nor
  // settling — "silence is a decision" silently stopped existing.
  const readable = (d) => Number.isFinite(new Date(d.deadline).getTime());
  const due = pending(state).filter((d) => !readable(d) || new Date(d.deadline).getTime() <= now);
  for (const d of due) {
    log.append("DecisionResolved", {
      id: d.id, choice: d.byDefault, author: "default",
      // A caller settling BEFORE the deadline must say so: "no answer by X"
      // would be false, and a ledger that misstates why a decision went the way
      // it did is worse than one that stays silent.
      rationale: rationale || (readable(d)
        ? `no answer by ${d.deadline}; the declared default applied`
        : `deadline "${d.deadline}" is unreadable; the declared default applied immediately`),
    });
  }
  return due;
}

/** Milliseconds until the next decision needs an answer, or null if none.
 *  A decision whose deadline cannot be read is due now — 0, never NaN. */
export function nextDeadlineMs(state, now = Date.now()) {
  const p = pending(state);
  if (!p.length) return null;
  let min = Infinity;
  for (const d of p) {
    const t = new Date(d.deadline).getTime();
    min = Math.min(min, Number.isFinite(t) ? Math.max(0, t - now) : 0);
  }
  return min;
}

/**
 * Open a revocation window for a compensable effect that was allowed to
 * proceed. The receipt carries how to undo it, so the morning review is a real
 * choice rather than an apology.
 */
export function receipt(log, effect, windowMs) {
  const until = new Date(Date.now() + windowMs).toISOString();
  log.append("ReceiptIssued", {
    effectId: effect.id, kind: effect.kind, target: effect.target,
    compensate: effect.compensate || null,
    revocableUntil: until,
  });
  return { revocableUntil: until };
}
