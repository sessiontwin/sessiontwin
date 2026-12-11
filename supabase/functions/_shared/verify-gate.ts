/**
 * Fail-closed verify gates.
 * Wired into report `close` when the caller claims verified/bound, or sends
 * local_head / done_when. Ordinary worker close (status only) stays a report,
 * not a PASS.
 *
 * Reuses the closed done_when vocabulary in `done-when.ts` (Base44 /
 * morning tables). The integrator owns report/workspace; this module
 * only names the two refusals those paths must apply:
 *
 *   rejectFreeFormDoneWhen — a predicate the machines do not know is never done
 *   rejectUnsignedHead     — a missing or unkeyed ledger head is never bound
 *
 * Fail closed: only a vocabulary name / alias, and only a keyed head with
 * hmac, pass. Absent is not a pass.
 */

import {
  DONE_WHEN_VERIFIER_NAMES,
  resolveDoneWhen,
} from "./done-when.ts";
import { sliceChars } from "./char-length.ts";

export type VerifyReject = {
  ok: false;
  error: string;
  reason: string;
  accepted?: readonly string[];
};

export type DoneWhenAccept = {
  ok: true;
  verifier: string;
  command: string;
};

export type HeadAccept = {
  ok: true;
  head: Record<string, unknown>;
};

const HASH_RE = /^[0-9a-f]{64}$/;
const HMAC_RE = /^[0-9a-f]{32,}$/;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

/**
 * Every character that renders as nothing. `\p{Cf}` (Unicode general category
 * Format) already covers all of U+00AD, U+200B-U+200F, U+2060-U+2064 and
 * U+FEFF — U+200B was reclassified out of Zs into Cf in Unicode 4.0.1 — and
 * they are spelled out beside it anyway, so the two the 2026-08-31 audit
 * actually drove through are visible to a reader of this line rather than
 * hidden inside a property name, and so a narrower `\p{Cf}` in some future
 * engine still cannot let them past.
 */
const INVISIBLE_RE = /[\p{Cf}\u00AD\u200B-\u200F\u2060-\u2064\uFEFF]/gu;

/** The longest word in the closed vocabulary is 12 characters. */
const VERDICT_WORD_MAX = 64;

/**
 * 2026-08-31 · THE WORD, AFTER THE CHARACTERS THAT RENDER AS NOTHING COME OFF.
 *
 * `closeClaimGate`'s `.trim()` (see its own note below, which stands) removes
 * every character JavaScript calls whitespace: space, tab, newline, NBSP,
 * U+2028, U+2029, U+202F, U+3000 and a leading BOM. A wire-check audit on
 * 2026-08-31 measured three families it does NOT remove, each of which made a
 * body carrying a plain-looking `PASS` invisible to a gate that was reading it:
 *
 *     verdict: "\u200BPASS"   U+200B zero-width space  — not whitespace, not trimmed
 *     verdict: "P\u00ADASS"   U+00AD soft hyphen       — not whitespace, not trimmed
 *     verdict: "\uFF30\uFF21\uFF33\uFF33"   fullwidth PASS           — `toUpperCase()` maps fullwidth
 *                                                       to fullwidth and NEVER to ASCII
 *
 * MEASURED, both directions, before the fix. On `closeClaimGate` all three
 * returned `ok:true` — the body was not read as claiming PASS, so the
 * signed-head requirement it should have tripped never ran. On
 * `independentVerdictsFromSteps` (verdict-write.ts) all three were SKIPPED, so
 * a verifier that had actually run was answered 409 "no independent
 * VerificationVerdict in storage": a refusal that misdescribes its own
 * evidence, which is the failure this file family keeps meeting.
 *
 * NFKC folds the fullwidth forms onto ASCII; the explicit strip removes the
 * invisibles NFKC leaves alone (NFKC does not touch U+00AD or U+200B). The two
 * halves are BOTH required and neither is sufficient.
 *
 * ONE FUNCTION, TWO CALLERS, ON PURPOSE. `verdict-write.ts` reads the same word
 * through this same function. Two normalisations for one vocabulary is how one
 * side comes to think a body claims PASS while the other thinks no verifier
 * ran, and that disagreement is exactly the 409 above.
 *
 * It only ever tightens the door it guards: every string that meant PASS before
 * still means PASS, and the set of strings that mean PASS grows only by the
 * ones that already looked like PASS to a human being. Whitespace INSIDE the
 * word is deliberately not collapsed — "P ASS" is not this word — and no new
 * refusal code is introduced.
 */
export function normalizeVerdictWord(raw: unknown): string {
  if (typeof raw !== "string" || !raw) return "";
  // Capped before normalising: NFKC over an unbounded caller-chosen string is
  // work this side did not choose, and no word in the vocabulary is near this.
  const capped = raw.length > VERDICT_WORD_MAX ? sliceChars(raw, VERDICT_WORD_MAX) : raw;
  return capped.normalize("NFKC").replace(INVISIBLE_RE, "").trim().toUpperCase();
}

/**
 * Refuse free-form done_when. Only a name (or alias) from the closed
 * verifier table is accepted. Empty / missing is not a vocabulary hit.
 */
export function rejectFreeFormDoneWhen(
  doneWhen: unknown,
): DoneWhenAccept | VerifyReject {
  const resolved = resolveDoneWhen(doneWhen);
  if (resolved.ok && resolved.source === "vocabulary" && resolved.verifier && resolved.command) {
    return { ok: true, verifier: resolved.verifier, command: resolved.command };
  }
  if (resolved.ok) {
    return {
      ok: false,
      error: "done_when is required and must name a closed verifier — got none",
      reason: "absent",
      accepted: DONE_WHEN_VERIFIER_NAMES,
    };
  }
  return {
    ok: false,
    error: resolved.error,
    reason: "free_form",
    accepted: resolved.accepted,
  };
}

/**
 * Refuse an unsigned or missing ledger head when a bound close is required.
 *
 * Signed means the stwin.ledger.head.v1 shape plus keyed + head_hmac.
 * This does not verify the hmac (the reporting machine holds the key);
 * it refuses the unsigned / missing cases that used to mint "verified".
 */
export function rejectUnsignedHead(
  head: unknown,
): HeadAccept | VerifyReject {
  const rec = asRecord(head);
  if (!rec) {
    return {
      ok: false,
      error: "local ledger head required — this close cites no chain",
      reason: "missing",
    };
  }

  const keyed = rec.keyed === true;
  const hmac = typeof rec.head_hmac === "string" ? rec.head_hmac.trim() : "";
  if (!keyed || !hmac) {
    return {
      ok: false,
      error: "local ledger head is unsigned — keyed head_hmac is required",
      reason: "unsigned",
    };
  }

  if (typeof rec.hash !== "string" || !HASH_RE.test(rec.hash)) {
    return {
      ok: false,
      error: "local_head.hash is not a 64-character ledger chain hash",
      reason: "invalid",
    };
  }
  if (!Number.isInteger(rec.seq) || Number(rec.seq) < 1) {
    return {
      ok: false,
      error: "local_head.seq is not a ledger sequence number (1-based)",
      reason: "invalid",
    };
  }
  if (!Number.isInteger(rec.chain_length) || Number(rec.chain_length) < 1) {
    return {
      ok: false,
      error: "local_head.chain_length is not a count of chained events",
      reason: "invalid",
    };
  }
  if (rec.seq !== rec.chain_length) {
    return {
      ok: false,
      error: `local_head.seq ${rec.seq} and local_head.chain_length ${rec.chain_length}`
        + " describe different chains — a stwin ledger is 1-based and contiguous",
      reason: "invalid",
    };
  }
  if (rec.chain_ok !== true) {
    return {
      ok: false,
      error: rec.chain_ok === false
        ? `local_head.chain_ok is false (${rec.chain_reason || "no reason given"})`
        : "local_head.chain_ok is not true — the reporting runtime did not verify the chain it cites",
      reason: "invalid",
    };
  }
  if (!HMAC_RE.test(hmac)) {
    return {
      ok: false,
      error: "local_head.head_hmac is not a hex keyed-head HMAC",
      reason: "unsigned",
    };
  }

  return { ok: true, head: rec };
}

export type CloseClaimBody = {
  verified?: unknown;
  verdict?: unknown;
  bound?: unknown;
  local_head?: unknown;
  done_when?: unknown;
};

/**
 * Gate for report close. A worker may close with status only.
 * Claiming verified / PASS / bound, or citing a head / done_when, fails closed.
 *
 * ONE WORD, AND THE WHITESPACE AROUND IT (2026-08-31). The comparison below was
 * `String(body.verdict || "").toUpperCase()`, with no trim: a body carrying
 * `verdict: " PASS "` did not match, so it was not read as a claim of
 * verification and the signed-head requirement it should have tripped never
 * ran. `.trim()` is the whole fix and it only ever tightens — nothing an honest
 * client sends changes meaning, and no new refusal code is introduced, because
 * the refusal it now reaches is the head refusal that was always meant for it.
 *
 * The other three words of the closed vocabulary are deliberately NOT claims:
 * FAIL, INCONCLUSIVE and ABANDONED assert nothing was verified, so requiring a
 * bound chain of them would refuse a worker for reporting honestly. Only PASS
 * has to be paid for.
 *
 * WHITESPACE WAS NOT THE WHOLE FIX (2026-08-31, later the same day). The
 * paragraph above stands as written and its `.trim()` still does what it says.
 * It is not sufficient: `trim()` knows only the characters JavaScript calls
 * whitespace, and a wire-check audit drove `"\u200BPASS"`, `"P\u00ADASS"` and
 * fullwidth `"ＰＡＳＳ"` straight past it — measured, all three
 * `ok:true`, all three therefore never asked for a signed head.
 * `normalizeVerdictWord` is now the one reader of this word on this plane and on
 * the writer's (`verdict-write.ts`), so the two cannot disagree about whether a
 * body said PASS. It only tightens, for the same reason the trim did.
 */
export function closeClaimGate(body: CloseClaimBody = {}): { ok: true } | VerifyReject {
  /* `String(body.verdict || "")` is kept in front of the normaliser, unchanged:
   * it is what makes a non-string `verdict` — `["PASS"]` coerces to `"PASS"` —
   * still count as a claim. Dropping it would LOOSEN this gate, which is the
   * one direction this line is not allowed to move. */
  const claimsVerified = body.verified === true
    || normalizeVerdictWord(String(body.verdict || "")) === "PASS"
    || body.bound === true;
  if (claimsVerified || body.local_head != null) {
    const head = rejectUnsignedHead(body.local_head);
    if (!head.ok) return head;
  }
  if (body.done_when != null && String(body.done_when).trim() !== "") {
    const dw = rejectFreeFormDoneWhen(body.done_when);
    if (!dw.ok) return dw;
  }
  return { ok: true };
}
