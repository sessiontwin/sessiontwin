/**
 * A COUNT TAKEN FROM A LIST THAT MAY HAVE BEEN CUT IS NOT A TOTAL — §38.
 *
 * THE SIXTH INSTANCE OF ONE DEFECT, AND THE FIRST TIME IT IS FACTORED. Five
 * screens in a row printed `list.length` as a fact about the company:
 * `steps.length` as the run (fixed in `MissionDetailView.jsx`), and then
 * `missionList.length` under the word "missions" on the founder's home glance,
 * `hired.length` under "employees", `cards.length` under "on record", and
 * `open.length` under "still open". Every one of those lists arrives capped, and
 * three of them can arrive windowed as well. A capped list drawn as the whole
 * list is not a rounding error — it is a smaller company than the one the user has,
 * reported to them in their own product, with a number that looks precise.
 *
 * The five screens were five phrasings of one idea, so this is the one place the
 * idea lives. `MissionDetailView.jsx` keeps `stepsTruncated` / `stepsWholeness` /
 * `stepsTruncatedSentence` because those read a key on a mission_detail PAYLOAD
 * (`steps_truncated`), not a `data_limits` COLLECTION key; the vocabulary below
 * is deliberately the same one, generalised.
 *
 * WHERE THIS WOULD LIVE IN A WORLD WITHOUT FENCES: `src/lib/`, beside
 * `honest-display.js`, which is where every other pure presentation derivation
 * in this codebase sits. It is here because `src/components/` is the territory
 * that may be written today and `src/lib/` is not; promoting it is a one-file
 * move plus four import lines, and it belongs to whoever owns `src/lib/`.
 *
 * WHAT THE EDGE ACTUALLY SENDS — `supabase/functions/_shared/os-brief-edge.ts`,
 * `dataLimitsFromLoaded()`, read 2026-08-30, not assumed:
 *
 *     ${key}_cap                 the ceiling the read applied
 *     ${key}_loaded              rows that came back
 *     ${key}_truncated           THE CAP BIT. Measured by a cap+1 probe where a
 *                                probe was passed (missions), else `loaded >= cap`.
 *     ${key}_window_hours        the time filter the caller asked for, or null
 *     ${key}_window_since        ISO cutoff, or null
 *     ${key}_window_truncated    THE WINDOW BIT — a second, independent scissors
 *     ${key}_window_dropped      rows the window removed from the rows LOADED
 *     ${key}_window_exact        whether that drop count is a measurement or a floor
 *     ${key}_truncated_by        EVERY SCISSORS THAT ACTUALLY CUT: ["window"],
 *                                ["cap"], both, or [] for a complete list
 *
 * `${key}_truncated_by` is the authority when it is present, because it is the
 * only field that answers the whole question in one place, and because its own
 * doc comment says `[]` is the honest answer for a complete list and "is not the
 * same sentence as 'we did not check'". The two booleans are read only as the
 * fallback for a payload from a plane that predates it.
 *
 * `=== true` AND NOTHING ELSE, on every one of these keys. A truthiness test is
 * worse than usual on a `*_truncated` field because the plausible non-boolean
 * shapes point in OPPOSITE directions: a plane that ships the number of rows it
 * dropped means `0` = nothing was cut, while a plane that ships the cap it
 * applied means `80` = a cap that may not have bitten. One value, two readings,
 * no way to tell them apart — so a number here is evidence neither for
 * truncation nor against it, and it lands in `"unknown"` where it belongs.
 *
 * SILENCE IS THE RIGHT ANSWER FOR `"unknown"`, and that is a judgement, not an
 * oversight. "We were told this was cut" is a fact about their company and worth
 * interrupting a reader for. "Nobody told us either way" is a fact about the
 * WIRE — `src/lib/dev-client.js:583` sends `data_limits: null` on every local
 * snapshot, measured today — and a banner on every payload from an older plane
 * trains them to ignore the banner that matters. So `"unknown"` renders exactly
 * what it renders now: the rows that came back, with no total claimed anywhere.
 */

/** `data_limits` keys these screens count from. Names are the Edge's, not ours. */
export const MISSIONS = "missions";
export const AGENTS = "agents";
export const OBJECTIVES = "objectives";
export const APPROVALS = "approvals";

/**
 * The founder's words for each scissors the Edge can name.
 *
 * An unrecognised name is passed through verbatim rather than dropped: a future
 * scissors this file has never heard of still cut their list, and printing its raw
 * name is worse writing but true, while silently omitting it would turn a cut
 * list back into a whole one.
 */
export const CUT_BY_LABEL = Object.freeze({
  cap: "the row cap",
  window: "the time window",
});

function limitsOf(dataLimits) {
  return dataLimits && typeof dataLimits === "object" ? dataLimits : null;
}

/**
 * Three answers, because there are three: cut, whole, or nobody said.
 *
 * `"truncated"`  something cut this list. No count taken from it is a total.
 * `"whole"`      the plane said nothing cut it. A count of the rows IS a total.
 * `"unknown"`    no boolean and no array came back — an older plane, a hand-built
 *                payload, or `dev-client.js`'s `data_limits: null`. Nothing was
 *                said, so nothing may be claimed: the rows still render, because
 *                they are real rows that really arrived, but their count is not
 *                reported as a total anywhere.
 *
 * @param {object|null|undefined} dataLimits snapshot `data_limits`
 * @param {string} key collection name — `missions`, `agents`, `objectives`, …
 * @returns {"truncated"|"whole"|"unknown"}
 */
export function collectionWholeness(dataLimits, key) {
  const limits = limitsOf(dataLimits);
  if (!limits || typeof key !== "string" || !key) return "unknown";

  /* The array answers the whole question, so it is asked first. */
  const by = limits[`${key}_truncated_by`];
  if (Array.isArray(by)) return by.length > 0 ? "truncated" : "whole";

  const capSaid = limits[`${key}_truncated`];
  const windowSaid = limits[`${key}_window_truncated`];
  if (capSaid === true || windowSaid === true) return "truncated";
  /* `capSaid === false` with no array is a payload from before 2026-08-30, and on
   * that plane a window could not cut: `os-brief-edge.ts` records that
   * `window_hours` "arrived on the wire from src/lib/os-api.js:72-78 and the
   * handler never read it". So the cap was the only scissors, and it said no. */
  if (capSaid === false && windowSaid !== true) return "whole";
  return "unknown";
}

/**
 * Which scissors actually cut — `["window", "cap"]`, a subset, or null.
 *
 * `null` is NOT `[]`. `[]` is the plane saying "nothing cut this list"; `null` is
 * the plane saying nothing at all. Collapsing them is the same move as rendering
 * a failed read as a zero.
 *
 * @param {object|null|undefined} dataLimits
 * @param {string} key
 * @returns {string[]|null}
 */
export function collectionCutBy(dataLimits, key) {
  const limits = limitsOf(dataLimits);
  if (!limits || typeof key !== "string" || !key) return null;

  const by = limits[`${key}_truncated_by`];
  if (Array.isArray(by)) return by.filter((n) => typeof n === "string" && n);

  const state = collectionWholeness(dataLimits, key);
  if (state === "unknown") return null;
  return [
    ...(limits[`${key}_window_truncated`] === true ? ["window"] : []),
    ...(limits[`${key}_truncated`] === true ? ["cap"] : []),
  ];
}

/**
 * The scissors, in the founder's words. `null` when none are named.
 *
 * @param {string[]|null|undefined} cutBy
 * @returns {string|null}
 */
export function cutByPhrase(cutBy) {
  const names = (Array.isArray(cutBy) ? cutBy : [])
    .map((n) => CUT_BY_LABEL[n] || n)
    .filter(Boolean);
  if (!names.length) return null;
  if (names.length === 1) return names[0];
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * What the founder reads where a cut list is counted.
 *
 * THE SAME SHAPE AS `stepsTruncatedSentence`, ON PURPOSE — it reports both facts
 * separately and never subtracts one from the other, because the plane sends no
 * total to subtract from. How many rows arrived is a measurement. How many exist
 * is not on the wire, and is therefore Unknown, and the count that IS on screen
 * is named as a floor in the same breath.
 *
 * `source` IS A SEPARATE PARAMETER FROM `noun`, AND THE FIRST DRAFT PROVED WHY.
 * It said "the plane sent 2 objectives" on a page whose number was `open.length`
 * — the plane had sent three and two of them were open. Three of the four counts
 * this module serves are a FILTER of the collection that was cut, not the
 * collection itself: `hired` filters agents, `open` filters objectives, and every
 * Super Agent card is derived from an objective row. So the sentence names the
 * READ that was cut (`source`) and the thing this screen COUNTED (`noun`)
 * separately, and never claims the plane sent the filtered number. Writing a
 * sentence that renders the wrong provenance would have been the same defect one
 * level down.
 *
 * `unknownWord` is a PARAMETER rather than an import of `UNKNOWN`, for the same
 * reason it is one on the mission page: the vocabulary has exactly one home in
 * `src/lib/honest-display.js`, and this stays a pure function of its arguments so
 * it can be read and evaluated without pulling that module's imports in. Every
 * caller passes `UNKNOWN`.
 *
 * @param {object} args
 * @param {number|null|undefined} args.shown what this screen counted
 * @param {string} args.noun singular of what was counted — "mission", "manager"
 * @param {string} args.nounPlural plural — "missions", "managers"
 * @param {string} args.source the collection READ that was cut — "roster", "objectives"
 * @param {string} [args.note] why that read governs this count, when it is not obvious
 * @param {string} args.question the total that is not on the wire, as a phrase
 * @param {string[]|null|undefined} args.cutBy scissors that cut
 * @param {string} args.unknownWord the honest-display word for an unmeasured value
 * @returns {string}
 */
export function truncatedCountSentence({
  shown,
  noun,
  nounPlural,
  source,
  note,
  question,
  cutBy,
  unknownWord,
}) {
  const n = Number.isFinite(shown) ? shown : null;
  const counted = n === null
    ? `the ${nounPlural} below`
    : `${n} ${n === 1 ? noun : nounPlural}`;
  const scissors = cutByPhrase(cutBy);
  const by = scissors ? ` by ${scissors}` : "";
  const why = note ? `, and ${note}` : "";
  return `Truncated — read ${counted} as a floor and never as a total.`
    + ` The ${source} read was cut${by}${why}.`
    + ` ${question} is ${unknownWord}.`;
}

/**
 * Everything one screen needs about one counted collection, in one object.
 *
 * `total` is the only field entitled to be read as a claim about the company, and
 * it is the count ONLY when something on the wire said the list was whole. On a
 * cut list, and on a list nobody described, it is `unknownWord`.
 *
 * @param {object} args
 * @param {object|null|undefined} args.dataLimits snapshot `data_limits`
 * @param {string} args.key collection name
 * @param {number|null|undefined} args.shown what this screen is counting
 * @param {string} args.noun singular of what was counted
 * @param {string} args.nounPlural plural of what was counted
 * @param {string} args.source the collection read that was cut
 * @param {string} [args.note] why that read governs this count
 * @param {string} args.question the phrase naming the total that is not on the wire
 * @param {string} args.unknownWord honest-display's UNKNOWN
 * @returns {{ wholeness: "truncated"|"whole"|"unknown", cut: boolean, whole: boolean,
 *             shown: number|null, total: number|string, totalMeasured: boolean,
 *             cutBy: string[]|null, cutByText: string|null, sentence: string|null }}
 */
export function countSurface({
  dataLimits,
  key,
  shown,
  noun,
  nounPlural,
  source,
  note,
  question,
  unknownWord,
}) {
  const wholeness = collectionWholeness(dataLimits, key);
  const cut = wholeness === "truncated";
  const whole = wholeness === "whole";
  const n = Number.isFinite(shown) ? shown : null;
  const cutBy = cut ? collectionCutBy(dataLimits, key) : null;
  return {
    wholeness,
    cut,
    whole,
    shown: n,
    total: whole && n !== null ? n : unknownWord,
    totalMeasured: whole && n !== null,
    cutBy,
    cutByText: cutByPhrase(cutBy),
    sentence: cut
      ? truncatedCountSentence({
        shown: n, noun, nounPlural, source, note, question, cutBy, unknownWord,
      })
      : null,
  };
}
