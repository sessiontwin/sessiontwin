/**
 * The week the founder looks at. Pure — no React, no fetch, no clock of its
 * own (every function takes `now`, so a test is not at the mercy of the hour it
 * runs in). docs/SOCIAL-SUPER-AGENT.md §5.1.
 */
import { httpsPermalink } from "./social-presentation.js";

export const DAY_MS = 86400000;

/** §5.1 — every status the founder may be shown, and what it says. */
export const STATUS_LABEL = Object.freeze({
  scheduled: "Scheduled",
  publishing: "Going out",
  live: "Live",
  failed: "Failed",
  unknown: "Unknown",
  blocked: "Blocked",
});

/**
 * Monday 00:00 of the week containing `iso`, in UTC.
 *
 * Workspace-timezone rendering is §5.1's printed line on the compose sheet; the
 * grid itself is built in UTC so that two founders in different timezones
 * looking at the same workspace see the same cards in the same cells.
 */
export function weekStart(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  const d = new Date(t);
  d.setUTCHours(0, 0, 0, 0);
  const shift = (d.getUTCDay() + 6) % 7; // Monday = 0
  return new Date(d.getTime() - shift * DAY_MS).toISOString();
}

/** `offset` weeks from the week containing `iso`. */
export function shiftWeek(iso, offset) {
  const start = weekStart(iso);
  if (!start) return null;
  return new Date(Date.parse(start) + offset * 7 * DAY_MS).toISOString();
}

/**
 * Seven day-buckets for one week, each with its posts in time order.
 *
 * A post with no `scheduled_at` belongs to no day — §7 keeps it out of the
 * clock, and this keeps it out of the grid. `undated` returns it so the
 * founder can still find and finish it; dropping it silently would lose what
 * the user typed.
 */
export function buildWeek({ posts = [], weekStartIso, now = null } = {}) {
  const start = weekStart(weekStartIso);
  if (!start) return { days: [], undated: [], start: null };
  const startMs = Date.parse(start);
  const nowMs = now ? Date.parse(now) : NaN;

  const days = Array.from({ length: 7 }, (_, i) => {
    const dayStart = startMs + i * DAY_MS;
    return {
      iso: new Date(dayStart).toISOString(),
      index: i,
      isToday: Number.isFinite(nowMs) && nowMs >= dayStart && nowMs < dayStart + DAY_MS,
      posts: [],
    };
  });

  const undated = [];
  for (const p of posts) {
    const t = p?.scheduled_at ? Date.parse(p.scheduled_at) : NaN;
    if (!Number.isFinite(t)) {
      undated.push(p);
      continue;
    }
    const index = Math.floor((t - startMs) / DAY_MS);
    if (index < 0 || index > 6) continue; // another week's card
    days[index].posts.push(p);
  }
  for (const d of days) {
    d.posts.sort((a, b) => Date.parse(a.scheduled_at) - Date.parse(b.scheduled_at));
  }
  return { days, undated, start };
}

/**
 * Move a card to a day while keeping the time of day the founder chose.
 *
 * Dropping a 09:00 post on Thursday must produce Thursday 09:00, not Thursday
 * midnight: the hour was their decision and the drag was about the day.
 */
export function dropOnDay(post, dayIso) {
  const day = Date.parse(dayIso);
  const at = post?.scheduled_at ? Date.parse(post.scheduled_at) : NaN;
  if (!Number.isFinite(day)) return null;
  const base = new Date(day);
  if (Number.isFinite(at)) {
    const from = new Date(at);
    base.setUTCHours(from.getUTCHours(), from.getUTCMinutes(), 0, 0);
  } else {
    base.setUTCHours(9, 0, 0, 0); // §5.2 default slot
  }
  return base.toISOString();
}

/** §5.2 — the sheet opens on the next default slot: tomorrow 09:00. */
export function defaultSlot(now) {
  const t = Date.parse(now);
  if (!Number.isFinite(t)) return null;
  const d = new Date(t + DAY_MS);
  d.setUTCHours(9, 0, 0, 0);
  return d.toISOString();
}

/** `2026-08-25T09:00` for a datetime-local input. */
export function toLocalInput(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  return new Date(t).toISOString().slice(0, 16);
}

/**
 * The one sentence under a card.
 *
 * Live is the only status allowed to sound finished, and it only reads that way
 * when there is a link to open — the same rule the table and the edge enforce,
 * said a third time at the last place before the founder's eyes (§21).
 */
export function postHeadline(post, nowMs = Date.now()) {
  const status = String(post?.status || "");
  if (status === "live") {
    /* "Open the post" only when the card will draw the link: an https address
     * (D4, `httpsPermalink`). Any other stored value is not opened from here,
     * and the card says so beneath this line — it must not be contradicted. */
    if (httpsPermalink(post?.permalink)) return "Live — open the post";
    return post?.permalink ? "Live — the link that came back is not opened from here." : "Sent, but no link came back yet.";
  }
  if (status === "failed") return post?.blocked_reason || "The platform refused this one.";
  if (status === "unknown") return "Sent. No confirmation came back — not counted as live.";
  if (status === "blocked") {
    return post?.blocked_reason === "missing_scheduled_at"
      ? "No time set — this one is not on the calendar yet."
      : (post?.blocked_reason || "Blocked.");
  }
  if (status === "publishing") return "Going out now.";
  /* AN HOUR THAT HAS PASSED IS NOT "NOTHING ELSE TO DO."
   *
   * This returned the same sentence for a post due in an hour and a post due
   * yesterday, because it never looked at `scheduled_at`. The card renders it
   * directly over `timeLabel(post.scheduled_at)`, so 09:00 at 18:00 read
   * "Scheduled · 09:00 · Nothing else to do." — about a post under their own
   * brand that never went out and, with no publisher clock reaching this
   * workspace, never will.
   *
   * The claim made here is only what the row itself can support: this time has
   * passed and the status is still `scheduled`. Whether a clock exists is a
   * deployment fact the browser cannot see, so it is not asserted — the founder
   * is told what is true and left able to ask why. */
  if (status === "scheduled" && isOverdue(post, nowMs)) {
    return "This time has passed and it has not gone out.";
  }
  return "Scheduled. Nothing else to do.";
}

/**
 * Is a scheduled post past its own hour?
 *
 * Deliberately narrow: only `scheduled` can be overdue. `publishing` is in
 * flight, and every terminal status already says what happened. A missing or
 * unparseable `scheduled_at` is NOT overdue — absent is absent, and `blocked`
 * with `missing_scheduled_at` is the row that already says so.
 *
 * @param {{status?: string, scheduled_at?: string}|null|undefined} post
 * @param {number} [nowMs]
 */
export function isOverdue(post, nowMs = Date.now()) {
  if (String(post?.status || "") !== "scheduled") return false;
  const at = Date.parse(String(post?.scheduled_at || ""));
  if (!Number.isFinite(at)) return false;
  return at < nowMs;
}

/**
 * The word on the pill. `STATUS_LABEL` alone cannot answer for a scheduled post,
 * because "Scheduled" is true of both an hour ahead and an hour gone.
 *
 * @param {object|null|undefined} post
 * @param {number} [nowMs]
 */
export function postStatusLabel(post, nowMs = Date.now()) {
  if (isOverdue(post, nowMs)) return "Overdue";
  const status = String(post?.status || "");
  return STATUS_LABEL[status] || status;
}
