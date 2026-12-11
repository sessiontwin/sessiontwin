/**
 * THE MISSION STATUS WORDS — one definition each, for this whole plane.
 *
 * Until 2026-09-29 "is this mission finished?" had three answers on the Edge:
 *
 *   verify/index.ts              CLOSED = completed, failed, refused, inconclusive
 *   report/index.ts              the same four, written inline five times
 *   super-agent-observe-edge.ts  TERMINAL = completed, failed, refused
 *
 * The observer's copy was the one that stopped one word short. Migration
 * 20260901130000 added `inconclusive` to `close_mission`, and every other site
 * learned it; the observer did not, so an objective holding an `inconclusive`
 * mission answered "a mission is in an unrecognized status — refuse to grade"
 * for as long as that mission existed. `OPEN_`/`FAILED_MISSION_STATUSES` were
 * also declared twice, word for word, in super-agent-observe-edge.ts and
 * company-brain-edge.ts.
 *
 * The rule, decided 2026-09-29: an `inconclusive` close is TERMINAL,
 * everywhere. A finished mission is finished; it is just not graded PASS.
 * It is NOT a failure — it is not in FAILED_MISSION_STATUSES, so it never
 * counts toward a retry or a recovery escalation.
 *
 * CLOSE_MISSION_STATUSES is exactly the allow-list inside
 * `public.close_mission` (migration
 * 20260901130000_a_mission_nothing_measured_is_not_a_failed_mission.sql). That
 * function is the only gate on which words a closed mission may carry, so a
 * fifth word is a migration first and a line here second.
 * `supabase/test/one-definition-of-a-finished-mission.test.mjs` parses the
 * migration and fails if the two ever disagree.
 *
 * THIS MODULE IMPORTS NOTHING. It is a leaf, like mission-kinds.ts, so any
 * status-aware module can import it without creating a cycle.
 */

/** Work still in flight: leased and running, or closed and awaiting its verifier. */
export const OPEN_MISSION_STATUSES = Object.freeze(["running", "verifying"]);

/** The closes that count as a failure for retry and escalation. Not `inconclusive`. */
export const FAILED_MISSION_STATUSES = Object.freeze(["failed", "refused"]);

/** The four words `public.close_mission` accepts, lowercase, and nothing else. */
export const CLOSE_MISSION_STATUSES = Object.freeze([
  "completed",
  "failed",
  "refused",
  "inconclusive",
]);

/** A finished mission. Identical to the close vocabulary: a mission is
 * finished exactly when it was closed through `close_mission`. */
export const TERMINAL_MISSION_STATUSES = CLOSE_MISSION_STATUSES;

/** Exact, case-sensitive: `INCONCLUSIVE` is a verdict word, not a status. */
export function isTerminalMissionStatus(status: unknown): boolean {
  return (TERMINAL_MISSION_STATUSES as readonly string[]).includes(String(status ?? ""));
}
