/**
 * The Brief's headline: what IS known leads, what is not follows with its reason.
 *
 * TRUTH-CHECK 2026-10-12, row 8. A stranger opened /os in a real browser and the
 * first three sentences of the founder's home were "The floor is unknown. 7 need
 * you. Who is on this Mac is unknown." Every word was honest and the screen still
 * read as broken, because the largest type on it led with the one thing the read
 * could not say, while a measured count — seven decisions waiting on them — sat in
 * small type behind it.
 *
 * The rule this module holds:
 *   - a KNOWN fact may open the headline; an unknown one never does;
 *   - known facts keep a fixed priority — who needs them, then the floor, then
 *     who is on this Mac;
 *   - every unknown is said, after the knowns, and is followed by why it is
 *     unknown (facts that share one cause share one reason sentence);
 *   - when nothing is known, the opening is the one thing that is: this read
 *     came back without those facts. No value is invented to fill the slot (§38).
 *
 * Pure and importable by node, the way `brief-overnight.js` is, so the ordering
 * is executed by a test rather than read out of JSX.
 */

/** The title when no headline fact is known. True of every all-unknown read. */
export const INCOMPLETE_TITLE = "This read came back incomplete.";

/** The sentence that closes the sub-line; it was there before this module. */
export const CLOSING_LINE = "Elena is listening.";

/** An unknown that arrives without a cause still says so (DecisionsView's wording). */
export const NO_REASON = "No reason came with it.";

export const QUEUE_NOT_IN_READ = "The decision queue was not in this read.";
export const QUEUE_CUT_EMPTY = "The decision queue read was cut short before any decision was listed.";
export const ROSTER_UNREAD = "Employees could not be read.";
export const NO_STATE_REPORTED = "No employee has reported what they are doing.";

function fact(key, known, text, reason = null) {
  return { key, known: Boolean(known && text), text, reason: known ? null : reason };
}

/**
 * How many need them, from the judgment queue's own items.
 * @param {number|null|undefined} count — `needsYouFromBrief(brief)`; null is an unread queue
 * @param {{ atLeast?: boolean }} [opts] — `judgment.truncated`: the read was cut, the count is a floor
 */
export function needsYouFact(count, { atLeast = false } = {}) {
  if (typeof count !== "number" || !Number.isFinite(count) || count < 0) {
    return fact("needs_you", false, "How many need you is unknown.", QUEUE_NOT_IN_READ);
  }
  if (count === 0) {
    // A cut read that listed nothing is not an empty queue.
    return atLeast
      ? fact("needs_you", false, "How many need you is unknown.", QUEUE_CUT_EMPTY)
      : fact("needs_you", true, "Nothing needs you.");
  }
  const prefix = atLeast ? "At least " : "";
  if (count === 1) return fact("needs_you", true, atLeast ? "At least one needs you." : "One needs you.");
  return fact("needs_you", true, `${prefix}${count} need you.`);
}

/**
 * The floor sentence. `text` is `floorHeadline(...)` from DailyBriefView, given
 * the same inputs; this decides only whether that sentence is a measurement.
 * The branches mirror floorHeadline's: an unread roster and a staffed roster
 * whose cards reported no state are the two unknowns.
 */
export function floorFact({ text, rosterRead, hiredCount, stateReported }) {
  if (!rosterRead) return fact("floor", false, text, ROSTER_UNREAD);
  if (!hiredCount) return fact("floor", true, text);
  if (!stateReported) return fact("floor", false, text, NO_STATE_REPORTED);
  return fact("floor", true, text);
}

/**
 * Who is on this Mac. A zero counted from cards that never reported a state is
 * not a count (audit F122), so that case is unknown, not "Nobody".
 * @param {{ rosterRead: boolean, hiredCount: number, anyReported: boolean, onMac: number }} input
 */
export function macFact({ rosterRead, hiredCount, anyReported, onMac }) {
  const unknownText = "Who is on this machine is unknown.";
  if (!rosterRead) return fact("mac", false, unknownText, ROSTER_UNREAD);
  if (hiredCount > 0 && !anyReported) return fact("mac", false, unknownText, NO_STATE_REPORTED);
  if (typeof onMac !== "number" || !Number.isFinite(onMac) || onMac < 0) {
    return fact("mac", false, unknownText, NO_REASON);
  }
  if (onMac === 1) return fact("mac", true, "One is on this machine.");
  if (onMac === 0) return fact("mac", true, "Nobody is on this machine.");
  return fact("mac", true, `${onMac} are on this machine.`);
}

/**
 * Order the facts: knowns first (in the order given), then each unknown with its
 * reason. Consecutive unknowns that share a reason state it once, after the last.
 *
 * @param {Array<{ key: string, known: boolean, text: string, reason?: string|null }>} facts
 * @param {{ closing?: string|null }} [opts]
 * @returns {{ title: string, sub: string, lead: string|null, known: string[], unknown: string[] }}
 *   `lead` is the key of the fact that opens the headline, null when none is known.
 */
export function composeBriefHeadline(facts, { closing = CLOSING_LINE } = {}) {
  const list = (Array.isArray(facts) ? facts : []).filter((f) => f && typeof f.text === "string" && f.text);
  const known = list.filter((f) => f.known);
  const unknown = list.filter((f) => !f.known);

  const unknownSentences = [];
  unknown.forEach((f, i) => {
    unknownSentences.push(f.text);
    const reason = f.reason || NO_REASON;
    const next = unknown[i + 1];
    if (!next || (next.reason || NO_REASON) !== reason) unknownSentences.push(reason);
  });

  const title = known.length ? known[0].text : INCOMPLETE_TITLE;
  const rest = known.slice(1).map((f) => f.text);
  const sub = [...rest, ...unknownSentences, ...(closing ? [closing] : [])].join(" ");
  return {
    title,
    sub,
    lead: known.length ? known[0].key : null,
    known: known.map((f) => f.text),
    unknown: unknownSentences,
  };
}
