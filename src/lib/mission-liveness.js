/**
 * When a mission detail view should keep looking, and when it must stop.
 *
 * `MissionDetailView` and `EmployeeDetailView` fetched once on mount and never
 * again, so the page a founder opens to watch Claude work was frozen from the
 * moment it rendered. The evidence was arriving — `morning` syncs ledger events
 * into `mission_steps` roughly every 12s — but nothing in the browser asked for
 * it a second time.
 *
 * Two rules, and both matter:
 *
 *   POLL WHILE UNSETTLED. A mission that could still move is worth asking about.
 *   `UNSETTLED` is the deliberate opposite of a terminal list: an unrecognised
 *   status counts as unsettled, because a status this build has never heard of
 *   is UNKNOWN, and the safe reading of unknown is "might still be moving" —
 *   the failure mode is one extra request, not a page that silently stopped
 *   updating (§38).
 *
 *   STOP THE MOMENT IT SETTLES. A completed mission polled forever is a battery
 *   leak and a lie about what the app is doing. `shouldPollMission` returning
 *   false is what the caller's effect keys on to clear its interval.
 *
 * The cadence is the one already proven in EmployeeChatView, not a new number.
 */

/**
 * Terminal, as the server writes them. Anything else may still move.
 *
 * 2026-08-31 SWEEP (same regression class as machine-claim.js / twin.js):
 * `report/index.ts` began closing an undecided mission as `status:
 * "inconclusive"`, a fourth terminal status this list did not carry. Without
 * it, `shouldPollMission` read an inconclusive mission as still unsettled —
 * the detail view a founder left open would poll a finished mission forever,
 * exactly the "battery leak and a lie about what the app is doing" this
 * module's own docstring warns against.
 */
export const SETTLED_MISSION_STATUSES = Object.freeze([
  "completed",
  "failed",
  "refused",
  "inconclusive",
  "cancelled",
  "abandoned",
]);

const SETTLED = new Set(SETTLED_MISSION_STATUSES);

/** Same 5s tick EmployeeChatView already uses; one cadence, not two. */
export const MISSION_POLL_MS = 5000;

/**
 * @param {{status?: unknown} | null | undefined} mission
 * @returns {boolean} true while the mission could still produce evidence.
 */
export function shouldPollMission(mission) {
  if (!mission) return false;
  const status = String(mission.status || "").trim().toLowerCase();
  // An absent status is not a finished mission. Ask again.
  if (!status) return true;
  return !SETTLED.has(status);
}

/**
 * Has anything actually changed since the last render?
 *
 * Used to avoid re-rendering a long timeline every 5s when nothing moved.
 * Compares the two things that advance during a run — how many steps exist and
 * how far the ledger has got — plus status, which is what ends the poll.
 * Returns true when it cannot tell, because "I do not know" must not be
 * rendered as "nothing happened".
 */
export function missionDetailChanged(prev, next) {
  if (!prev || !next) return true;
  const seqOf = (d) => {
    const steps = Array.isArray(d?.steps) ? d.steps : null;
    if (!steps || !steps.length) return null;
    return Number(steps[steps.length - 1]?.seq ?? NaN);
  };
  const countOf = (d) => (Array.isArray(d?.steps) ? d.steps.length : null);
  if (String(prev.mission?.status || "") !== String(next.mission?.status || "")) return true;
  if (countOf(prev) !== countOf(next)) return true;
  const a = seqOf(prev);
  const b = seqOf(next);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return true;
  if (a !== b) return true;
  if (Boolean(prev.verdict) !== Boolean(next.verdict)) return true;
  // The page prints "Questions answered …" from these rows; a question the user
  // answered while nothing else moved must still reach the screen.
  return questionsOf(prev) !== questionsOf(next);
}

/** One string per state of the mission's questions; null-safe for older payloads. */
function questionsOf(d) {
  const rows = Array.isArray(d?.approvals) ? d.approvals : null;
  const head = `${d?.approvals_loaded === true}|${d?.approvals_truncated ?? ""}`;
  if (!rows) return `${head}|none`;
  return `${head}|${rows.map((r) => `${r?.id}:${r?.answered === true}:${r?.answered_by ?? ""}`).join(",")}`;
}
