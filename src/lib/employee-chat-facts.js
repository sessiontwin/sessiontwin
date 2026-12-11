/**
 * Stage 1 — a short question to an employee is answered from the ledger,
 * not deflected to a company-level menu.
 *
 * Until 2026-08-29, `shouldQueueClaudeWork` returned `reason: "question"` for
 * any question under 80 characters and NOTHING consumed it: the ladder in
 * EmployeeChatView fell through to `founder_query`, whose fallback names five
 * company topics — none of which is the employee the founder is talking to.
 * "Why did the auth mission fail?" earned "Ask about Judgment, management
 * tick, headcount…". The data to answer was already on the client: the watch
 * loop fetches `mission_detail` (verdict, last_error, steps) every poll, and
 * `snapshot.mission_cards` carries goal / status / last_step / lease.
 *
 * Rules, same law as everywhere else on this plane (§38):
 *   · every answer is derived from a row and cites the mission id;
 *   · worker `completed` is never called PASS — only a Verdict row grades;
 *   · a question the ledger cannot answer returns null and the caller falls
 *     through to `founder_query` — a deflection there is now a last resort,
 *     not the first answer;
 *   · no model anywhere in this file, by design.
 */

const WHY_FAILED = /why|למה|מדוע/i;
const FAILED_WORD = /fail|failed|error|refus|נכשל|שגיאה|סירב/i;
const WORKING_ON = /working on|are you doing|status|going on|progress|מה קורה|סטטוס|מה את|מה אתה|מתקדם/i;
const STEPS = /step|what did you do|what have you done|מה עשית|צעדים/i;
const COST = /cost|how much|עלה|עלות|כמה זה/i;

/**
 * The closed set this module can actually answer. Anything else — from the
 * ladder below or from a caller-supplied route — is not a question here.
 */
export const ANSWERABLE_KINDS = new Set(["why_failed", "steps", "cost", "working_on"]);

/**
 * Which fact is being asked for. Order matters: "why did it fail" also
 * matches WORKING_ON's "it", so failure wins.
 * @returns {"why_failed"|"steps"|"cost"|"working_on"|null}
 */
export function classifyEmployeeQuestion(raw) {
  const q = String(raw || "").trim();
  if (!q) return null;
  if (WHY_FAILED.test(q) && FAILED_WORD.test(q)) return "why_failed";
  if (FAILED_WORD.test(q)) return "why_failed";
  if (STEPS.test(q)) return "steps";
  if (COST.test(q)) return "cost";
  if (WORKING_ON.test(q)) return "working_on";
  return null;
}

function id8(id) {
  return id ? `${String(id).slice(0, 8)}…` : "";
}

function missionCite(missionId) {
  return missionId ? `Mission ${id8(missionId)} · ledger` : "Chat · ledger";
}

/** The card for the employee's linked mission, from the snapshot the OS already holds. */
export function cardForMission(snapshot, missionId) {
  if (!missionId) return null;
  const cards = Array.isArray(snapshot?.mission_cards) ? snapshot.mission_cards : [];
  return cards.find((c) => c && (c.id === missionId || c.mission_id === missionId)) || null;
}

/**
 * Answer from a full `mission_detail` payload (verdict + last_error + steps).
 * Pure; the caller fetches. Returns {text, cite, missionId} or null.
 */
export function answerFromMissionDetail(kind, detail, { name = "This employee" } = {}) {
  const mission = detail?.mission;
  if (!mission?.id) return null;
  const goal = String(mission.goal || mission.title || "the work").slice(0, 120);
  const missionId = mission.id;
  const verdict = detail.verdict || null;
  const steps = Array.isArray(detail.steps) ? detail.steps : [];
  const last = steps.length ? steps[steps.length - 1] : null;
  const status = String(mission.status || "").toLowerCase();

  if (kind === "why_failed") {
    /* 2026-08-31 DEFECT CLASS (fourth instance, same day): this branch read
     * `verdict.passed === false` / `=== true` only, and never
     * `verdict.verdict`. `passed` is `verdict.verdict === "PASS"` by
     * construction, so a bound row the verifier honestly reported
     * INCONCLUSIVE, or an attempt that was ABANDONED, both arrive with
     * `passed: false` and fell into the same "did not pass its Verdict"
     * sentence as a genuine measured FAIL — the wrapper sentence contradicted
     * the reason text it was quoting inside the same answer. Read
     * `verdict.verdict`, trimmed and uppercased, before falling back to the
     * boolean — same idiom as `verdictWord` in employee-work-order.js and
     * `_shared/os-brief-edge.ts`. Downward-only: a genuine FAIL and a
     * wordless legacy row (no `verdict` column yet) are unchanged below. */
    const verdictWord = typeof verdict?.verdict === "string" ? verdict.verdict.trim().toUpperCase() : "";
    if (verdict && verdictWord === "INCONCLUSIVE") {
      const why = String(verdict.summary || "").trim();
      // 2026-08-31 REGRESSION: the ternary supplied a full stop only on the
      // empty branch, so a present `why` ran straight into the next sentence
      // with no terminator — "checks did not run The verifier could not
      // decide." Not a fiction, just the one place today's clause reads as
      // broken English; the period belongs on both branches.
      return {
        text: `“${goal}”'s Verdict is INCONCLUSIVE${why ? `: ${why}.` : "."} The verifier could not decide.`,
        cite: missionCite(missionId),
        missionId,
      };
    }
    if (verdict && verdictWord === "ABANDONED") {
      return {
        text: `“${goal}”'s Verdict is ABANDONED. The attempt stopped and the work was not graded.`,
        cite: missionCite(missionId),
        missionId,
      };
    }
    if (verdict && verdict.passed === false) {
      const why = String(verdict.summary || "").trim();
      return {
        text: `“${goal}” did not pass its Verdict${why ? `: ${why}` : "."} That is the independent grade, not the worker's report.`,
        cite: missionCite(missionId),
        missionId,
      };
    }
    if (status === "failed" || status === "refused") {
      const err = String(mission.last_error || "").trim();
      return {
        text: `“${goal}” stopped as ${status}${err ? `: ${err}` : "."} No Verdict row graded it.`,
        cite: missionCite(missionId),
        missionId,
      };
    }
    if (verdict && verdict.passed === true) {
      return {
        text: `“${goal}” did not fail — its Verdict passed. Brief has the same row.`,
        cite: missionCite(missionId),
        missionId,
      };
    }
    return {
      text: `“${goal}” has not failed on the record: status is ${status || "unknown"} and no Verdict row exists yet.`,
      cite: missionCite(missionId),
      missionId,
    };
  }

  if (kind === "working_on") {
    const held = Boolean(mission.lease_holder);
    const stepLine = last?.title ? ` Last step: ${String(last.title).slice(0, 140)}.` : "";
    if (status === "running" && held) {
      return {
        text: `${name} is on “${goal}” — a machine holds the lease.${stepLine}`,
        cite: missionCite(missionId),
        missionId,
      };
    }
    if (status === "running") {
      return {
        text: `“${goal}” is queued — nothing has claimed it yet.${stepLine}`,
        cite: missionCite(missionId),
        missionId,
      };
    }
    return {
      text: `“${goal}” is ${status || "in an unknown state"}.${stepLine}`,
      cite: missionCite(missionId),
      missionId,
    };
  }

  if (kind === "steps") {
    if (!steps.length) {
      return {
        text: `No steps are on the ledger for “${goal}” yet.`,
        cite: missionCite(missionId),
        missionId,
      };
    }
    const tail = steps.slice(-3).map((s) => String(s.title || s.kind || "").slice(0, 80)).filter(Boolean);
    return {
      text: `Last ${tail.length === 1 ? "step" : `${tail.length} steps`} on “${goal}”: ${tail.join(" → ")}.`,
      cite: missionCite(missionId),
      missionId,
    };
  }

  return null;
}

/**
 * Answer from a mission card alone (no detail fetch) — cost lives here,
 * and anything else the card can honestly carry.
 */
export function answerFromCard(kind, card) {
  if (!card?.id && !card?.mission_id) return null;
  const missionId = card.mission_id || card.id;
  const goal = String(card.goal || "the work").slice(0, 120);
  if (kind === "cost") {
    if (card.cost_usd == null) {
      return {
        text: `Cost for “${goal}” is Unknown — the meter did not load a figure.`,
        cite: missionCite(missionId),
        missionId,
      };
    }
    const src = card.cost_source ? ` (${card.cost_source})` : "";
    return {
      text: `“${goal}” cost $${Number(card.cost_usd).toFixed(2)}${src}.`,
      cite: missionCite(missionId),
      missionId,
    };
  }
  return null;
}

/**
 * The one entry point the chat rung calls.
 * `fetchDetail` is injected (async () => detail|null) so this stays pure in tests.
 * Returns {text, cite, missionId} or null → caller falls through to founder_query.
 */
export async function answerEmployeeQuestion({ question, ctx, snapshot, fetchDetail, kind: forced }) {
  /* Stage 6 (2026-09-04): the caller may supply the kind instead of letting
   * the ladder above find it — that is how a routed question is answered when
   * the regexes miss the phrasing. The route is NOT trusted on arrival: a
   * word outside this module's own closed set answers nothing, exactly as an
   * unmatched question does. Nothing else changes; with no `kind` this is the
   * byte-for-byte behaviour it had, and no model reaches this file either way. */
  const kind = forced ? (ANSWERABLE_KINDS.has(forced) ? forced : null) : classifyEmployeeQuestion(question);
  if (!kind) return null;
  const name = ctx?.name || "This employee";
  const missionId = ctx?.missionId || null;

  if (!missionId) {
    // An honest nothing beats a company-menu deflection.
    return {
      text: `${name} has no mission linked in this window — there is nothing on the ledger to ${kind === "cost" ? "meter" : "report"}.`,
      cite: "Chat · ledger",
      missionId: null,
    };
  }

  const card = cardForMission(snapshot, missionId);
  if (kind === "cost") {
    const fromCard = answerFromCard(kind, card || { id: missionId });
    if (fromCard) return fromCard;
  }

  if (typeof fetchDetail === "function") {
    const detail = await fetchDetail();
    if (detail && !detail.error) {
      const answer = answerFromMissionDetail(kind, detail, { name });
      if (answer) return answer;
    }
  }

  // Detail unreachable — say what the card can support, never invent.
  if (card) {
    const goal = String(card.goal || "the work").slice(0, 120);
    const stepLine = card.last_step?.title ? ` Last step: ${String(card.last_step.title).slice(0, 140)}.` : "";
    return {
      text: `“${goal}” is ${String(card.status || "unknown")} on the record.${stepLine} Mission detail did not load, so that is all the ledger supports right now.`,
      cite: missionCite(missionId),
      missionId,
    };
  }
  return {
    text: `Mission ${id8(missionId)} did not load — the ledger could not be read just now, and guessing is not an answer.`,
    cite: missionCite(missionId),
    missionId,
  };
}
