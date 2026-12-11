/**
 * The Twin: how you decide, folded out of the answers you actually gave.
 *
 * There is no stored model and no trained weights. Precedent is recomputed from
 * the `Approval` history every time it is consulted, which buys three things
 * that a stored score cannot:
 *
 *   - it can be audited. Every automatic answer cites the specific questions it
 *     learned from, verbatim, so "the Twin decided this" is checkable rather
 *     than believed.
 *   - it cannot drift from the evidence. A counter can be wrong; a fold cannot
 *     disagree with the rows it folds.
 *   - deleting an answer un-teaches it. Correcting the Twin is deleting a row,
 *     not retraining anything.
 *
 * The product this belongs to exists because nobody notices the difference
 * between a mechanism and a connected mechanism. An unauditable confidence
 * score would have been exactly that failure, wearing the product's own logo.
 *
 * First-class SPA copy (2026-08-30, base44 cutover step 2). `departments.js`
 * imports only `TERMINAL` from here, and this module imports nothing of its
 * own, so it is a verbatim, self-contained copy. The `base44/shared/twin.js`
 * copy still exists and is still the one every other current importer
 * (base44/shared/super-agent.js, base44/functions/*) reads — this file is not
 * yet referenced by them. Keep the two in sync until every importer is
 * repointed here and the base44 copy can be removed.
 */

/**
 * Reduce a question to the shape the Twin learns against, so that "delete 183
 * files" and "delete 12 files" are one precedent rather than two strangers.
 *
 * Deliberately blunt: numbers, quoted strings, paths and hashes are the parts
 * that vary between two instances of the same decision. Anything cleverer here
 * would make the pattern harder to show a human, and a precedent you cannot
 * read is one you cannot overrule.
 *
 * THIS IS A KEY, NOT A SENTENCE. It is lowercased so that "Delete 5 files?" and
 * "delete 5 files?" fold into one precedent rather than two, and the parts that
 * vary are replaced by the angle-bracket tokens below — which are matcher
 * syntax and were never English. Both properties are load-bearing for the fold
 * and both are wrong on a screen. Use `patternLabel()` for anything a founder
 * reads; the note there records what showing this key instead actually did.
 *
 * @param {string} question
 * @returns {string}
 */
export function patternOf(question) {
  // `|| ""` and not `String(question)`: a missing question used to fold to the
  // literal "null" / "undefined", which is a matchable key. `||` and not `??`,
  // because `false` and `0` are no more a question than `null` is — `??` left
  // them folding to "false" / "0" and the planes still disagreed.
  // See the empty-pattern refusal in precedent(), and twin-edge.ts, which this
  // must agree with exactly: a plane switch must not change a precedent key.
  return String(question || "")
    .toLowerCase()
    .replace(/\b[0-9a-f]{7,}\b/g, "<hash>")
    .replace(/\b\d+(\.\d+)?\b/g, "<n>")
    .replace(/"[^"]*"|'[^']*'/g, "<str>")
    .replace(/\S*\/\S*/g, "<path>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

/**
 * Every token `patternOf` can write into a key. Internal by construction: a
 * founder never typed one, and none of them means anything outside the matcher.
 *
 * Exported so the guard can be exhaustive over the vocabulary rather than over
 * the one token somebody happened to notice — a new token added to `patternOf`
 * must be added here, and the test that reads this list then holds it to the
 * same rule.
 */
export const PATTERN_TOKENS = Object.freeze(["<hash>", "<n>", "<str>", "<path>"]);

/**
 * The same generalisation, written for a human.
 *
 * WHAT WENT WRONG. `buildOrganizationMemory` titled every forming precedent with
 * the raw `patternOf` key, so the Company Memory screen read:
 *
 *     Pattern emerging: renew eu waiver and approve production deploy v2.<n>? (~$40k arr)
 *
 * Two separate defects in one string. `<n>` is matcher syntax that escaped onto
 * a founder-facing surface — and it is not even the number it replaced: the
 * `\b` in `patternOf` bites at the dot, so "v2.4" loses the "4" and keeps the
 * "v2". And "EU" and "ARR" came back as "eu" and "arr", because a key that must
 * fold case had been handed to a reader who needs it.
 *
 * So this is a second function rather than a change to the first. `patternOf`
 * stays exactly as it is — the fold depends on both properties — and this one
 * runs the same generalisation over the ORIGINAL question with the case intact
 * and the tokens replaced by the English they stood for. A version is named as
 * a version, so "v2.4" reads as "some version" instead of losing a digit.
 *
 * The output is a real sentence about a real class of question, and it contains
 * no member of PATTERN_TOKENS by construction — the substitutions introduce
 * words, and the last step strips any token that arrived inside the question
 * itself (a founder CAN type "<n>"; it must not come back out looking native).
 *
 * @param {string} question the question as it was actually asked
 * @returns {string}
 */
export function patternLabel(question) {
  const generalised = String(question ?? "")
    .replace(/\b[0-9a-f]{7,}\b/gi, "some commit")
    .replace(/\bv\d+(\.\d+)+\b/gi, "some version")
    .replace(/\b\d+(\.\d+){2,}\b/g, "some version")
    // Money reads as money. The negative lookahead keeps "$40k ARR" whole —
    // matching "$40" there and leaving a stray "k" behind is how a generaliser
    // turns a real amount into nonsense.
    .replace(/[$€£]\s?\d[\d,]*(\.\d+)?(?![\w])/g, "some amount")
    .replace(/\b\d+(\.\d+)?\b/g, "some number")
    .replace(/"[^"]*"|'[^']*'/g, "some quoted value")
    .replace(/\S*\/\S*/g, "some path");

  // Belt and braces, and the reason is not paranoia: the ONLY guarantee worth
  // testing is "no token reaches the founder", and a guarantee that depends on
  // the substitutions above being exhaustive is a guarantee about regexes.
  //
  // It runs BEFORE the truncation, not after: slicing a token in half leaves
  // "<pat" behind, which no exact-match strip would ever find again.
  return PATTERN_TOKENS
    .reduce((s, token) => s.split(token).join("something"), generalised)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

/**
 * What the Twin knows about one question, and how sure it is allowed to be.
 *
 * @param {string} question
 * @param {object[]} history  answered Approval records
 * @param {{minSample?: number}} [opts]
 * @returns {{pattern: string, answer: string|null, agreed: number, opposed: number,
 *            confident: boolean, examples: string[], reason: string}}
 */
/**
 * Load answered approvals scoped to a mission's workspace.
 * Precedent must not bleed across workspaces that share an owner email.
 *
 * @param {object} sr service-role Base44 client
 * @param {object} mission must carry workspace_id and owner_email
 * @returns {Promise<object[]>}
 */
export async function loadWorkspaceApprovalHistory(sr, mission) {
  if (!mission?.id) return [];

  let missionIds;
  if (mission.workspace_id) {
    const missions = await sr.entities.Mission.filter(
      { workspace_id: mission.workspace_id }, "-created_date", 500,
    );
    missionIds = new Set(missions.map((m) => m.id));
  } else {
    missionIds = new Set([mission.id]);
  }

  const history = await sr.entities.Approval.filter(
    { answered: true, owner_email: mission.owner_email }, "-answered_at", 500,
  );
  return history.filter((a) => missionIds.has(a.mission_id));
}

export function precedent(question, history, { minSample = 3 } = {}) {
  const pattern = patternOf(question);

  /* A QUESTION THAT IS NOT THERE IS NOT A PRECEDENT.
   *
   * `patternOf` folds a missing / empty question to "", and nothing downstream
   * filtered it: `precedent` matched rows on `patternOf(a.question) === pattern`,
   * so every stored approval whose question was absent collapsed into ONE
   * bucket. Three of those answered the same way and the Twin would answer
   * alone — citing "you decided this 3 times" about nothing at all. Rows with a
   * missing question are reachable (super-agent.js, functions/answer/entry.js).
   *
   * Empty means UNKNOWN, and unknown is never a precedent (§38). This is the
   * refusal, stated before any history is read so it cannot be reached around. */
  if (!pattern) {
    return { pattern, answer: null, agreed: 0, opposed: 0, confident: false, examples: [], reason: "no question to match" };
  }

  // Only answers a human gave. Folding the Twin's own answers back in would let
  // one early decision compound into certainty it never earned.
  const prior = history.filter(
    (a) => a.answered && a.answered_by === "human" && patternOf(a.question) === pattern,
  );

  if (prior.length === 0) {
    return { pattern, answer: null, agreed: 0, opposed: 0, confident: false, examples: [], reason: "no precedent" };
  }

  const tally = new Map();
  for (const a of prior) tally.set(a.answer, (tally.get(a.answer) || 0) + 1);
  const [answer, agreed] = [...tally.entries()].sort((x, y) => y[1] - x[1])[0];
  const opposed = prior.length - agreed;

  // Unanimity is required, not a majority. A pattern you have answered both
  // ways is precisely the pattern that still needs you — averaging over it
  // would replace your judgement with the more frequent half of it.
  const confident = agreed >= minSample && opposed === 0;

  return {
    pattern,
    answer,
    agreed,
    opposed,
    confident,
    examples: prior.slice(-3).map((a) => a.question),
    reason: confident
      ? `you answered "${answer}" the last ${agreed} times this came up, and never otherwise`
      : opposed > 0
        ? `you have answered this both ways (${agreed} vs ${opposed}) — still yours to decide`
        : `only ${agreed} of ${minSample} prior answers — not enough yet`,
  };
}

/**
 * Terminal statuses. A mission in one of these is finished, whatever anyone
 * asks of it afterwards.
 *
 * 2026-08-31 REGRESSION: `report/index.ts` began closing an undecided mission
 * as `status: "inconclusive"`, a fourth status this list did not carry.
 * Measured before this line: `isOpen({status: "inconclusive"})` returned
 * `true`, so the advance path treated a closed, ungraded mission as still
 * advanceable — the exact failure mode `isOpen`'s own docstring above warns
 * about, reached by a status word one wave newer than the one that motivated
 * it. `inconclusive` is finished — nothing left to run — even though nothing
 * graded it as a success or a failure.
 */
export const TERMINAL = ["completed", "refused", "failed", "inconclusive"];

/**
 * May this mission still be advanced?
 *
 * Written down because it was not, and the omission was invisible: the
 * scheduler only ever selects `running` and `verifying`, so the cron path was
 * accidentally correct and nothing else was. An explicit
 * `advance({mission_id})` on a finished mission cheerfully ran the worker
 * again — one completed mission was ticked three more times and grew from 16
 * steps to 32, each round a fresh model call appending redundant "Verified"
 * rows to a record that had already closed.
 *
 * The ledger stayed cryptographically intact throughout, which is the point
 * worth noticing: an append-only log does not protect you from appending
 * nonsense, only from altering it afterwards.
 *
 * @param {{status?: string}} mission
 */
export function isOpen(mission) {
  return Boolean(mission) && !TERMINAL.includes(mission.status);
}

/**
 * Chat/hire create the Mission row as `running` before the Contract exists.
 * A tick in that window must not refuse the mission — refuse is terminal and
 * would strand a half-created start forever.
 *
 * After the grace window, permanent refuse remains correct: a mission that
 * never got a contract can never be judged.
 */
export const CONTRACT_FREEZE_GRACE_MS = 90_000;

/**
 * @param {{ created_date?: string, updated_date?: string }} mission
 * @param {number} [now]
 * @returns {{ action: "skip"|"refuse", reason: string }}
 */
export function missingContractDecision(mission, now = Date.now()) {
  const created = Date.parse(mission?.created_date || mission?.updated_date || 0) || 0;
  if (created && (now - created) < CONTRACT_FREEZE_GRACE_MS) {
    return { action: "skip", reason: "contract not frozen yet" };
  }
  return { action: "refuse", reason: "no contract" };
}

/** When an Approval was decided, as a sortable number. 0 when the row cannot say. */
function answeredTime(approval) {
  return Date.parse(approval?.answered_at || approval?.created_date || "") || 0;
}

/**
 * The one row a precedent's provenance is taken from: the most recent decision
 * in the group.
 *
 * Most recent, and not the first, for a reason a founder would give: a
 * precedent is a live thing. "Last decided three days ago, by them" is the fact
 * that tells you whether it still holds; "first decided in March" tells you
 * when a habit started and nothing about whether it survived.
 *
 * Ties and undated rows fall back to input order, so the answer is stable
 * rather than whatever the sort happened to do.
 */
function provenanceRow(list) {
  let best = list[0] ?? null;
  for (const a of list) if (answeredTime(a) > answeredTime(best)) best = a;
  return best;
}

/**
 * Everything the Twin has learned, for display. Sorted by how often it saves
 * you an interruption, because that is the number the product is judged on.
 *
 * PROVENANCE (THE-COMPANY.md §22). Each entry carries `source`: the fields the
 * deciding Approval row actually held, and `null` for every field it did not.
 * Nothing here fills a gap.
 *
 * `decided_by` is the sharpest case. An answered Approval names `answered_by:
 * "human"` but historically named no human — so the answerer's address is read
 * from `answered_by_email`, which `functions/answer` now writes, and is `null`
 * on every row answered before it did. It is deliberately NOT `owner_email`:
 * that is the mission's owner, denormalised for row-level rules, and a
 * teammate answering in a shared workspace is exactly the case where the two
 * differ. Rendering the owner as the decider would put a plausible name in the
 * place where §38 requires UNKNOWN.
 *
 * @param {object[]} history answered Approval records
 */
export function twinProfile(history) {
  const byPattern = new Map();
  for (const a of history) {
    if (!a.answered || a.answered_by !== "human") continue;
    const p = patternOf(a.question);
    if (!byPattern.has(p)) byPattern.set(p, []);
    byPattern.get(p).push(a);
  }

  return [...byPattern.entries()]
    .map(([pattern, list]) => {
      const first = precedent(list[0].question, list);
      const row = provenanceRow(list);
      return {
        pattern,
        // Founder-facing, and built from the question as it was ASKED — the key
        // above is a matcher, and it reads like one.
        label: patternLabel(row?.question),
        answer: first.answer,
        agreed: first.agreed,
        opposed: first.opposed,
        confident: first.confident,
        examples: first.examples,
        source: {
          formed_at: row?.answered_at || row?.created_date || null,
          formed_at_field: row?.answered_at
            ? "Approval.answered_at"
            : (row?.created_date ? "Approval.created_date" : null),
          decided_by: row?.answered_by_email || null,
          decided_by_field: row?.answered_by_email ? "Approval.answered_by_email" : null,
          approval_id: row?.id || null,
          mission_id: row?.mission_id || null,
        },
      };
    })
    .sort((a, b) => b.agreed - a.agreed);
}

/**
 * Round-robin missions across workspaces so a busy tenant cannot starve others
 * within one advance tick's MAX_PER_TICK budget.
 * Preserves relative order within each workspace.
 *
 * @param {object[]} missions
 * @param {number} max
 */
export function diversifyByWorkspace(missions = [], max = 4) {
  const limit = Math.max(0, Number(max) || 0);
  if (!missions.length || limit === 0) return [];
  const byWs = new Map();
  for (const m of missions) {
    const k = m?.workspace_id || "_none";
    if (!byWs.has(k)) byWs.set(k, []);
    byWs.get(k).push(m);
  }
  const out = [];
  let round = 0;
  while (out.length < limit) {
    let added = false;
    for (const list of byWs.values()) {
      if (round < list.length) {
        out.push(list[round]);
        added = true;
        if (out.length >= limit) break;
      }
    }
    if (!added) break;
    round += 1;
  }
  return out;
}
