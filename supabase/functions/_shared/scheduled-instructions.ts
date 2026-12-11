/**
 * Scheduled instructions — "every morning at 9, check the PRs" as a row.
 *
 * Stage 2 of the 2026-08-29 build plan. Until this table existed, nothing in
 * the product could run an employee without the founder at the keyboard:
 * "Cron UI, skill-on-Agent … do not exist" (NOW.md §4) was the measured state,
 * and the only recurring concept anywhere was the Social calendar.
 *
 * So this module deliberately reuses the Social calendar's spine instead of
 * inventing a second one:
 *
 *   · recurrence is weekday/hour/minute + a NAMED timezone, never a cron
 *     string — the DST argument in 20260822140000_social_slot.sql applies
 *     verbatim, and the zone math is imported from social-slot-edge.ts
 *     rather than re-derived;
 *   · a schedule is retired, never deleted — "why did this run on a
 *     Thursday" must stay answerable after the user changes the rhythm;
 *   · the clock re-checks due-ness per row instead of trusting the query
 *     filter, exactly as social_publish_due does.
 *
 * What a schedule is NOT: it is not a mission and it is not permission. Each
 * due tick enqueues one machine mission through the same gates a chat work
 * order passes (reserve_mission_run, registered repo, executor block) — a
 * schedule cannot spend what a founder could not spend by hand.
 */
import {
  isKnownTimeZone,
  localTimeToInstant,
  weekdayInZone,
} from "./social-slot-edge.ts";
import { overCharLimit, underCharLimit } from "./char-length.ts";

/** Due rows handled per tick. A backlog drains over ticks, never in one gulp. */
export const SCHEDULES_DUE_CAP = 10;

export type ScheduleResult =
  | { ok: true; row: Record<string, unknown> }
  | { ok: false; error: string; reason: string };

/**
 * Validate one "create a schedule" submission.
 * `weekday: null` means daily; 0 = Monday … 6 = Sunday otherwise.
 */
export function composeScheduleRow(input: Record<string, unknown> = {}): ScheduleResult {
  const goal = String(input.goal || "").trim();
  /* 8 AND 500 ARE THE DATABASE'S NUMBERS, AND SINCE 2026-09-01 ALSO ITS UNIT.
   *
   * `20260829170000_a_standing_instruction_is_a_row_not_a_founder_at_the_keyboard.sql:30`
   * is `check (char_length(goal) between 8 and 500)`. This function compared
   * `goal.length`, which counts UTF-16 code units, and the two bounds broke in
   * OPPOSITE directions:
   *
   *   · the 500 fails safe — `.length` over-counts, so a goal written in emoji
   *     was refused at 251 characters while being told the limit was 500;
   *   · THE 8 FAILS OPEN. Five astral characters are `.length` 10, so this
   *     function said yes; `char_length` is 5, so the INSERT came back 23514
   *     and the founder got a 500 with a raw Postgres constraint message where
   *     the user should have got `goal_too_short`. That is the same shape as the
   *     `company_maps` gap `report/index.ts` had to translate, one table over
   *     and caused here rather than by a sound-but-incomplete constraint.
   *
   * `char-length.ts` holds the unit; `session-learnings.ts:107-116` is the
   * precedent and is the only lower bound on this plane that never had the bug. */
  if (underCharLimit(goal, 8)) {
    return { ok: false, reason: "goal_too_short", error: "Say what the employee should do — a short ping is not a standing instruction." };
  }
  if (overCharLimit(goal, 500)) {
    return { ok: false, reason: "goal_too_long", error: "Keep the standing instruction under 500 characters." };
  }

  let weekday: number | null = null;
  if (input.weekday !== null && input.weekday !== undefined && input.weekday !== "") {
    weekday = Number(input.weekday);
    if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) {
      return { ok: false, reason: "bad_weekday", error: "Pick a day of the week, or daily." };
    }
  }

  const hour = Number(input.hour);
  const minute = Number(input.minute ?? 0);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23
    || !Number.isInteger(minute) || minute < 0 || minute > 59) {
    return { ok: false, reason: "bad_time", error: "That is not a time of day." };
  }

  const timezone = String(input.timezone || "").trim();
  if (!isKnownTimeZone(timezone)) {
    // Never silently fall back to UTC — a schedule in the wrong zone runs at
    // the wrong hour and looks like it worked.
    return {
      ok: false,
      reason: "unknown_timezone",
      error: `${timezone || "That timezone"} is not a timezone this system knows.`,
    };
  }

  // The verifier NAME only — same rule as fleet_streams.done_when. The worker
  // resolves it against its own table; free-text never reaches a shell.
  const doneWhen = String(input.done_when || "").trim();
  /* Same file, same unit: `check (done_when is null or char_length(done_when)
   * <= 64)` at the migration's :38. Every verifier name in the closed
   * vocabulary is ASCII, so this bound has no astral input it will ever meet in
   * practice — it is converted anyway, because a bound that agrees with the
   * database only for the inputs someone expected is the kind that is
   * discovered by the input nobody expected. */
  if (overCharLimit(doneWhen, 64)) {
    return { ok: false, reason: "done_when_not_a_name", error: "done_when is a verifier name, not a command." };
  }

  return {
    ok: true,
    row: {
      goal,
      weekday,
      hour,
      minute,
      timezone,
      agent_id: input.agent_id ? String(input.agent_id) : null,
      repo: input.repo ? String(input.repo).trim() : null,
      executor: input.executor ? String(input.executor).trim() : null,
      done_when: doneWhen || null,
      active: true,
    },
  };
}

/**
 * The next instant at or after `afterIso` that this schedule names.
 * Searches nine real days (covers daily and any weekly pattern past a DST
 * boundary); loops over days rather than doing weekday arithmetic, for the
 * same reason social-slot-edge.ts `nextSlot` does.
 */
export function nextDueAtIso(row: Record<string, unknown>, afterIso: string): string | null {
  const from = Date.parse(String(afterIso || ""));
  if (!Number.isFinite(from)) return null;
  const tz = String(row.timezone || "");
  if (!isKnownTimeZone(tz)) return null;
  const hour = Number(row.hour);
  const minute = Number(row.minute || 0);
  const weekday = row.weekday === null || row.weekday === undefined ? null : Number(row.weekday);

  for (let dayOffset = 0; dayOffset <= 9; dayOffset++) {
    const day = new Date(from + dayOffset * 86400000);
    const at = localTimeToInstant(day, hour, minute, tz);
    if (at.getTime() <= from) continue;
    if (weekday !== null && weekdayInZone(at, tz) !== weekday) continue;
    return at.toISOString();
  }
  return null;
}

/** The row decides, not the query filter — same discipline as isDue for posts. */
export function isScheduleDue(row: Record<string, unknown>, nowIso: string): boolean {
  if (row.active === false) return false;
  const due = Date.parse(String(row.next_due_at || ""));
  const now = Date.parse(String(nowIso || ""));
  return Number.isFinite(due) && Number.isFinite(now) && due <= now;
}

/**
 * One mission per schedule per due instant. The partial unique index on
 * missions.dedupe_key makes a re-delivered tick a no-op instead of a twin.
 */
export function scheduleDedupeKey(scheduleId: unknown, dueIso: unknown): string {
  return `schedule:${String(scheduleId)}:${String(dueIso)}`;
}

/** `daily 09:00 Asia/Jerusalem` / `Tue 09:00 UTC` — what the founder reads back. */
export function scheduleLabel(row: Record<string, unknown>): string {
  const names = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const h = String(row.hour).padStart(2, "0");
  const m = String(row.minute || 0).padStart(2, "0");
  const when = row.weekday === null || row.weekday === undefined
    ? "daily"
    : names[Number(row.weekday)] || "?";
  return `${when} ${h}:${m} ${row.timezone}`;
}
