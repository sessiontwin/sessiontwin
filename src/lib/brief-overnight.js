/**
 * Rows for the Daily Brief's overnight sections, built from Verdict cards.
 *
 * Lifted out of DailyBriefView.jsx so it can be tested directly: node cannot
 * import .jsx, and this is the logic that decides whether the founder is told
 * a mission was graded or that nothing is known about it. That decision is
 * worth a test that calls it rather than one that reads the file as a string.
 */

/* The two lines for the words that are neither a pass nor a failure, copied
 * byte-for-byte (never retyped) from `VERIFIED_LINE_INCONCLUSIVE` /
 * `VERIFIED_LINE_ABANDONED`, `sessiontwin/supabase/functions/_shared/
 * os-brief-edge.ts:696-697`. That module is the edge/server plane and this
 * one is the browser bundle, so the constants are copied rather than
 * imported across that boundary; the separator in both is U+0020 U+00B7
 * U+0020 (space, MIDDLE DOT, space), verified against the source file, not
 * retyped from a description of it. */
const VERIFIED_LINE_INCONCLUSIVE = "INCONCLUSIVE · verifier could not decide";
const VERIFIED_LINE_ABANDONED = "ABANDONED · attempt stopped";
/* `VERIFIED_LINE_WORKER_ATTESTED`, copied byte-for-byte on the same terms
 * (audit v2 F4): a PASS whose verdict step the worker's own credential wrote. */
export const VERIFIED_LINE_WORKER_ATTESTED = "PASS · worker-attested";

/* A restatement of the verdict line in a sentence, not a new claim: each key
 * is a value the verifier itself produced. Anything not listed gets no line
 * rather than a guess.
 *
 * 2026-08-31 DEFECT CLASS: a verdict word that renders as nothing is worse
 * than one that renders wrong, because nobody can see it to complain. Before
 * this, INCONCLUSIVE and ABANDONED had no entry here (or in OVERNIGHT_LABELS
 * below), so `verifiedLine()`'s new, honest strings for them met a whitelist
 * that did not recognise them and the mission card silently dropped out of
 * the Daily Brief — trading a lie for a silence, which this file's own
 * docstring already names as not a fix. Wording matches the precedent in
 * `_shared/employee-chat.ts` (`formatStoredVerdictChat`) so the same mission
 * does not read one way in chat and another in the Brief. */
const VERDICT_SENTENCE = {
  /* "PASS" is reached only from a card the plane marked `verified: true` — a
   * distinct credential or an authenticated head — so it may say independent. */
  PASS: "An independent verifier checked the work and it passed.",
  /* "FAIL" and the INCONCLUSIVE line are the bare word whoever wrote the
   * verdict step: the card carries no attestation for them (audit v2 F4). So
   * neither sentence names an independent verifier — the same words the chat
   * and work-order surfaces already use for the same row. */
  FAIL: "The verifier checked the work and it did not pass.",
  "PASS · failed": "The verifier passed it, but the mission itself ended failed.",
  /* Not "an independent verifier": the verdict step was written with the same
   * credential that did the work, so nothing separate from the worker vouches
   * for it. It is reported, as a PASS, and never filed as verified. */
  [VERIFIED_LINE_WORKER_ATTESTED]: "A pass was reported, and nothing shows that a credential separate from the worker's checked the work.",
  [VERIFIED_LINE_INCONCLUSIVE]: "The verifier could not decide.",
  [VERIFIED_LINE_ABANDONED]: "The attempt stopped and the work was not graded.",
};

const DAY_MS = 24 * 60 * 60 * 1000;

/** True only when the stamp exists AND falls inside the last day. */
export function withinLastDay(iso, now = Date.now()) {
  if (!iso) return false;
  const t = Date.parse(String(iso));
  if (!Number.isFinite(t)) return false;
  const age = now - t;
  return age >= 0 && age <= DAY_MS;
}

/**
 * Which `verified_line` values the Daily Brief may cite, and the word it prints
 * for each. Keys are the exact lines `verifiedLine` (os-brief-edge.ts) emits.
 *
 * "UNVERIFIED · ledger not bound" is here because it is the one outcome a
 * founder most needs to see and the one most easily lost: the work reported
 * passing and nothing binds the report to a chain. It used to reach this list
 * as "FAIL" — a claim about the work rather than about the evidence — and
 * removing that word without giving it another would have deleted the mission
 * from their morning instead of describing it.
 */
const OVERNIGHT_LABELS = Object.freeze({
  "PASS": "PASS",
  "FAIL": "FAIL",
  "PASS · failed": "PASS",
  /* Reachable only from `verifiedLine()`'s worker-attested branch, which sets
   * `verified: false` — so the card is filed as needing a look, not as
   * handled, by the tier rule below. */
  [VERIFIED_LINE_WORKER_ATTESTED]: "PASS",
  "UNVERIFIED · ledger not bound": "UNVERIFIED",
  /* 2026-08-31: neither PASS nor FAIL, deliberately — a verifier that could
   * not decide, and an attempt that stopped before anything graded it, are
   * not the same claim as either. Downward-only, like every entry above:
   * these two keys can only be reached from `verifiedLine()`'s own
   * INCONCLUSIVE/ABANDONED branches, so no stored word can mint a PASS or
   * FAIL label here. */
  [VERIFIED_LINE_INCONCLUSIVE]: "INCONCLUSIVE",
  [VERIFIED_LINE_ABANDONED]: "ABANDONED",
});

/** Edge `brief` has no `items` spine — cite Verdict cards so Daily Brief is not empty. */
export function overnightItemsFromMissionCards(cards) {
  if (!Array.isArray(cards)) return [];
  const out = [];
  for (const c of cards) {
    const line = typeof c?.verified_line === "string" ? c.verified_line : "";
    if (c?.verdict_source !== "verdict") continue;
    /* The grade words the Brief may cite, and the word each one prints, in ONE
     * table. It was two expressions — a whitelist and a ternary whose final
     * branch said "PASS" — so every line the whitelist admitted that was not
     * literally "FAIL" was labelled PASS. That held while the only third value
     * was "PASS · failed"; the next one added would have been labelled PASS by
     * default, which is the direction that costs the most. A line with no entry
     * here is skipped rather than guessed at. */
    const label = OVERNIGHT_LABELS[line];
    if (!label) continue;
    out.push({
      id: c.id,
      mission_id: c.id,
      /* The employee the mission row names (E2). Without it the Brief's Now row
       * could only match their LATEST mission, so any older one of theirs drew the
       * no-owner portrait — `ownerOfWork` reads this first. null, never a guess. */
      agent_id: c.agent_id ?? null,
      label,
      verified_line: line,
      verified: c.verified,
      verdict_source: "verdict",
      /* "Handled in the last 24h" was a claim about time made over data that
       * carried no time: every verified card in the latest 80 rows landed
       * under that heading however old it was, so the section meant to answer
       * "what happened while I slept" answered with the whole backlog.
       *
       * The window is real now, and it is only claimed when there is a
       * timestamp to claim it from. A verified card with no `updated_at`, or
       * one older than the window, is still reported — under a heading that
       * does not date it. Absent time is not recent time. */
      tier: c.verified === true
        ? (withinLastDay(c.updated_at) ? "handled" : "verified_earlier")
        : "important",
      /* These three were missing, and their absence read as a claim.
       *
       * The card was pushed with no `title`, no `body` and no `evidence_ok`,
       * so the Brief rendered an empty name above the words "Unknown —
       * insufficient evidence." — twenty-one times, identically. Every item
       * that reaches this line was already filtered on `verdict_source ===
       * "verdict"` and a PASS/FAIL verdict line: these are the missions that
       * DO have evidence, graded by a verifier. The screen was
       * reporting the strongest evidence in the product as the weakest.
       *
       * That is the fake-green failure pointing the other way, and it is not
       * the safer direction it looks like: a founder who is told the machine
       * knows nothing about twenty-one missions learns to ignore the list.
       *
       * `evidence_ok` is true here because the filter above already proved it,
       * not because it looks better. `goal` is the mission's own words; when
       * a card genuinely has none the row says so rather than inventing one. */
      title: c.goal || "Untitled mission",
      body: VERDICT_SENTENCE[line] || null,
      evidence_ok: true,
      /* `openBriefHref` (src/pages/OS.runtime.jsx) opens one mission only for
       * `{ section: "mission", mission_id }`; it never read `id`. The old
       * `{ section: "missions", id }` dropped a click on a graded mission onto
       * the Work list, one search away from the verdict the row just named. */
      href: { section: "mission", mission_id: c.id },
    });
  }
  return out;
}
