/**
 * How often a mission asked, and who answered — criterion 18, shown per mission.
 *
 * THE RULE IS THE CRITERION-18 DECIDER'S, applied to one mission. Three lines
 * of `scripts/criterion-18-interventions.mjs` (the root decider; this package
 * does not import it, so it can test standalone) define it:
 *
 *   :74  a non-array is not measured — nothing is known, and that is not zero
 *   :84  an answered question is `answered === true`, never a truthy value
 *   :95  only rows that name a mission count; an objective-scoped row is not
 *        attributed to any mission
 *
 * So `answered` here is exactly `tally(rows).perMission.get(missionId) || 0`
 * for a read that happened. `test/a-mission-shows-how-often-it-asked.test.js`
 * carries the decider's own vectors and holds that equality.
 *
 * WHAT IT IS CALLED, AND WHAT IT IS NOT. A row can be closed by three
 * answerers (`answered_by in ('human','twin','policy')`), so the total is
 * "questions answered", split by answerer — not "human interventions", which
 * the total does not support. A row that names no answerer, or one outside the
 * schema's three, is Unknown and is never folded into "a person". It is a
 * count: not a rate (there is no denominator), not a score, and not hours.
 *
 * THREE STATES, NEVER TWO (THE-COMPANY.md §38). The plane says whether the
 * read happened (`approvals_loaded`), and whether it was cut
 * (`approvals_truncated`). A read that failed, or a payload that does not say
 * it read the table at all, is Not measured — never 0 and never an empty list.
 * A cut read, or one that does not say whether it was cut, is "at least" —
 * and then every count after the total is said to be "of those read", never
 * printed bare as if it were the whole mission. `cut` keeps the two apart:
 * true when the plane said it cut the read, null when it did not say.
 *
 * WHAT AN EMPTY READ SUPPORTS. The rows are the questions that reached the
 * plane. A worker-side decision whose mirror post failed never becomes a row,
 * so an empty read says no question REACHED the office — not that none was
 * raised.
 */
import { NOT_MEASURED, UNKNOWN } from "./honest-display.js";

const ANSWERERS = ["human", "twin", "policy"];

/**
 * @param {object|null|undefined} detail  the `mission_detail` payload
 * @param {string} missionId               the mission the page is about
 * @returns {{
 *   measured: boolean,
 *   answered: number|null,
 *   open: number|null,
 *   by: { human: number, twin: number, policy: number, unknown: number }|null,
 *   atLeast: boolean,
 *   cut: true|false|null,
 * }}
 */
export function missionQuestions(detail, missionId) {
  const rows = detail?.approvals;
  if (!detail || detail.approvals_loaded !== true || !Array.isArray(rows) || !missionId) {
    return { measured: false, answered: null, open: null, by: null, atLeast: false, cut: null };
  }
  const mine = rows.filter((a) => a && a.mission_id && String(a.mission_id) === String(missionId));
  const by = { human: 0, twin: 0, policy: 0, unknown: 0 };
  let answered = 0;
  let open = 0;
  for (const a of mine) {
    if (a.answered !== true) {
      open += 1;
      continue;
    }
    answered += 1;
    by[ANSWERERS.includes(a.answered_by) ? a.answered_by : "unknown"] += 1;
  }
  const flag = detail.approvals_truncated;
  return {
    measured: true, answered, open, by,
    atLeast: flag !== false,
    cut: flag === true ? true : flag === false ? false : null,
  };
}

/** The sentence the mission page prints beside "Questions answered". */
export function questionsAnsweredText(q) {
  if (!q || !q.measured) return NOT_MEASURED;
  const parts = [];
  if (q.answered > 0) {
    parts.push(`${q.by.human} by a person`, `${q.by.twin} by the Twin`, `${q.by.policy} by policy`);
    if (q.by.unknown > 0) parts.push(`${q.by.unknown} by ${UNKNOWN}`);
  }
  if (q.open > 0) parts.push(`${q.open} still open`);

  if (q.atLeast) {
    const why = q.cut === true
      ? "older questions were not read"
      : "the plane did not say whether every question was read";
    const head = `at least ${q.answered} (${why})`;
    return parts.length ? `${head} — of those read: ${parts.join(" · ")}` : head;
  }
  if (q.answered === 0) {
    return q.open > 0 ? `0 · ${q.open} still open` : "0 — no question from this mission reached the office";
  }
  return `${q.answered} — ${parts.join(" · ")}`;
}
