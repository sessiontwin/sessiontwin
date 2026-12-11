/**
 * Fixed hours — turning "every Tuesday and Thursday at 09:00" into instants.
 *
 * docs/SOCIAL-SUPER-AGENT.md §3 · §4. Pure, and deliberately so: the only hard
 * part here is timezones, and a timezone bug that can only be reproduced in
 * March or October is a bug that ships.
 *
 * THE RULE THAT KEEPS THIS OUT OF §13's BAN: a slot carries no words. It is a
 * time. `nextSlot` answers "when is the next free 09:00" and nothing else —
 * the founder writes every post, and a slot with no post waiting simply passes
 * unused rather than generating something to fill itself.
 */

/** Minutes that `timeZone` is offset from UTC at `instant` — DST included. */
export function zoneOffsetMinutes(instant: Date, timeZone: string): number {
  // Intl is the only thing in either runtime that knows a zone's real rules.
  // Formatting the instant IN the zone and reading it back AS UTC gives the
  // offset, and it is correct across a DST boundary because the boundary is
  // exactly what the formatter applies.
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const parts: Record<string, string> = {};
  for (const p of fmt.formatToParts(instant)) {
    if (p.type !== "literal") parts[p.type] = p.value;
  }
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour) === 24 ? 0 : Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  return Math.round((asUtc - instant.getTime()) / 60000);
}

/** Is this a zone this runtime actually knows? Never guess a fallback. */
export function isKnownTimeZone(timeZone: unknown): boolean {
  const tz = String(timeZone || "").trim();
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * The instant at which local `hour:minute` occurs on the UTC day of `dayUtc`,
 * in `timeZone`.
 *
 * Two passes: guess with the offset at midnight, then re-read the offset AT the
 * guess and correct. One pass is wrong on exactly the days a DST change falls
 * between midnight and the slot — which is the day the founder would notice.
 */
export function localTimeToInstant(
  dayUtc: Date,
  hour: number,
  minute: number,
  timeZone: string,
): Date {
  const naive = Date.UTC(
    dayUtc.getUTCFullYear(),
    dayUtc.getUTCMonth(),
    dayUtc.getUTCDate(),
    hour,
    minute,
    0,
    0,
  );
  const firstGuess = new Date(naive - zoneOffsetMinutes(new Date(naive), timeZone) * 60000);
  const corrected = new Date(naive - zoneOffsetMinutes(firstGuess, timeZone) * 60000);
  return corrected;
}

/** 0 = Monday … 6 = Sunday, read in the slot's own zone. */
export function weekdayInZone(instant: Date, timeZone: string): number {
  const name = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short" }).format(instant);
  const order = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  return Math.max(0, order.indexOf(name));
}

/**
 * The next instant at or after `after` that one of these slots names, and
 * WHICH slot named it. Null when no active slot names one.
 *
 * Searches 14 days rather than computing arithmetic on weekdays: two weeks
 * covers every weekly pattern, and a loop over real days cannot be wrong about
 * a month boundary or a leap year the way modular arithmetic can.
 *
 * @param taken instants already claimed by scheduled posts — a slot that is
 *   filled moves to the next one instead of stacking two posts on one hour
 *
 * (Until 2026-09-29 a `nextSlotTime` wrapper returned `.at` alone. The product
 * had stopped calling it; only tests did, one of them comparing it with this
 * function. Removed as debt D2 — callers read `nextSlot(...)?.at`.)
 *
 * The slot is the founder's standing instruction, so a post a machine fills
 * into it is attributed to whoever created it (audit F46, CTO decision
 * 2026-09-29). When two slots name one instant, the one a person created is
 * the one cited — a slot with no creator on record is nobody's instruction.
 */
export function nextSlot(
  slots: Record<string, unknown>[],
  after: string,
  taken: Iterable<string> = [],
): { at: string; slot: Record<string, unknown> } | null {
  const from = Date.parse(after);
  if (!Number.isFinite(from)) return null;
  const active = (slots || []).filter((s) => s.active !== false && isKnownTimeZone(s.timezone));
  if (!active.length) return null;
  const busy = new Set([...taken].map((t) => {
    const parsed = Date.parse(String(t));
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : String(t);
  }));

  let best: { time: number; slot: Record<string, unknown> } | null = null;
  for (let dayOffset = 0; dayOffset <= 14; dayOffset++) {
    const day = new Date(from + dayOffset * 86400000);
    for (const slot of active) {
      const tz = String(slot.timezone);
      const at = localTimeToInstant(day, Number(slot.hour), Number(slot.minute || 0), tz);
      if (at.getTime() <= from) continue;
      if (weekdayInZone(at, tz) !== Number(slot.weekday)) continue;
      if (busy.has(at.toISOString())) continue;
      const time = at.getTime();
      if (!best || time < best.time || (time === best.time && !best.slot.created_by && slot.created_by)) {
        best = { time, slot };
      }
    }
  }
  if (!best) return null;
  return { at: new Date(best.time).toISOString(), slot: best.slot };
}

export type SlotResult =
  | { ok: true; row: Record<string, unknown> }
  | { ok: false; error: string; reason: string };

/** Validate one "add a fixed hour" submission. */
export function composeSlot(input: Record<string, unknown> = {}): SlotResult {
  const weekday = Number(input.weekday);
  if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) {
    return { ok: false, reason: "bad_weekday", error: "Pick a day of the week." };
  }
  const hour = Number(input.hour);
  const minute = Number(input.minute ?? 0);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23
    || !Number.isInteger(minute) || minute < 0 || minute > 59) {
    return { ok: false, reason: "bad_time", error: "That is not a time of day." };
  }
  const timezone = String(input.timezone || "").trim();
  if (!isKnownTimeZone(timezone)) {
    // Never silently fall back to UTC: a slot in the wrong zone publishes at
    // the wrong hour and looks like it worked.
    return {
      ok: false,
      reason: "unknown_timezone",
      error: `${timezone || "That timezone"} is not a timezone this system knows.`,
    };
  }
  const networks = Array.isArray(input.networks) ? input.networks.map(String) : [];
  return { ok: true, row: { weekday, hour, minute, timezone, networks, active: true } };
}

/** `Tue 09:00 Asia/Jerusalem` — what the founder reads back. */
export function slotLabel(slot: Record<string, unknown>): string {
  const names = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const h = String(slot.hour).padStart(2, "0");
  const m = String(slot.minute || 0).padStart(2, "0");
  return `${names[Number(slot.weekday)] || "?"} ${h}:${m} ${slot.timezone}`;
}
