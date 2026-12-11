/**
 * Super Agent observe on Edge — retry once, then escalate. Never achieve.
 *
 * Thin port of the recovery fork in `base44/shared/super-agent.js` /
 * `super-agent-tick.js`. Does not plan, does not staff, does not invent PASS.
 * Completed without a Verdict is UNVERIFIED skip — not auto-close.
 *
 * Wired into workspace `advance` after the Brain record. The Brain still
 * cannot create a mission.
 *
 * 2026-08-21 · U4, the measured defect: `observeObjectiveAdvance` is
 * deliberately unable to achieve — but NOTHING else on this plane could
 * either. grep -rn 'from("objectives")' across supabase/functions showed the
 * only status update was advance's open→"executing". A mission that earned an
 * independent PASS Verdict never closed the objective that spawned it, this
 * function skipped it forever ("completed is the worker report"), and no
 * objective could ever reach a terminal state. `observeObjectiveClose` below
 * is the fix: it may return a terminal close, and ONLY from evidence — a
 * verdicts row written by verify/index.ts for "achieved", or the founder's
 * denied recovery escalation for "failed". Never achieve from the worker's
 * own report; a model's opinion still closes nothing.
 */

import {
  FAILED_MISSION_STATUSES,
  OPEN_MISSION_STATUSES,
  TERMINAL_MISSION_STATUSES,
} from "./mission-status.ts";
import { sliceChars } from "./char-length.ts";
import { type VerdictAttestation, verdictRowIsIndependentlyVerified } from "./verdict-write.ts";

export const ESCALATION_PATTERN = "super agent escalation";
export const RECOVERY_EXHAUSTED = "recovery_exhausted";
export const PARTICIPANT_CANNOT_START = "participant_cannot_start";
export const MISSION_STALLED = "mission_stalled";
/** Not exported (debt D5): nothing outside this module reads it. */
const FOUNDER_STOPPED = "founder_stopped";

/**
 * How long a "running" mission may show no sign of life before the founder is
 * told, in ms.
 *
 * Not a guess. `claim_next_mission` treats a lease older than
 * `p_lease_ttl_seconds` (default 900) as expired and lets ANOTHER worker take
 * the row, so a live fleet reclaims a dropped mission within fifteen minutes
 * and this threshold must sit well above that or it would page them about a
 * handover in progress. Four lease lifetimes of total silence is not a
 * handover — it means no worker is coming back for it.
 */
export const MISSION_STALLED_MS = 60 * 60 * 1000;

/* The status words live in mission-status.ts, once for the whole plane (debt
 * E2). Re-exported so every importer of this module keeps its path —
 * workspace/index.ts reads OPEN_MISSION_STATUSES from here. */
export { FAILED_MISSION_STATUSES, OPEN_MISSION_STATUSES, TERMINAL_MISSION_STATUSES };

/** Vendor-neutral: the worker never started. Retrying the same hole is not a repair. */
export function participantCouldNotStart(summary: unknown): boolean {
  return /without recording any work|monthly spend limit|not logged in/i.test(
    String(summary || ""),
  );
}

/**
 * A mission the FOUNDER stopped. `cancel_mission` writes the only terminal
 * word this plane has for it, `failed` — so without this, advance counted them
 * stop as a failure: the next tick re-enqueued the work as an automatic retry
 * and reserved a run, and a second stop raised "This objective failed 2
 * times". Their stop is a decision, and the observers below hold the work and
 * ask their instead.
 *
 * THE MARKER IS A COLUMN, NOT A SENTENCE (TECH-DEBT E5, 2026-09-30).
 * `cancel_mission` stamps `missions.founder_stopped_at` (migration
 * 20260930150000), a column only that handler writes: the service role
 * writes it after a person's owner gate, and no worker door — `report`'s
 * steps and close, `close_mission` — can set it. Until then this read a regex
 * over the prose summary "Stopped by <their email> — reason", which a worker's
 * own close summary could imitate, and which silently stopped matching the
 * day anyone reworded that sentence.
 *
 * So the column decides whenever the row carries it — set is their stop; null is
 * not, whatever the summary says. The summary is read ONLY for a row that does
 * not carry the column at all: a plane the migration has not reached yet (the
 * read below retries without the column, `isMissingFounderStopColumn`), or a
 * caller that did not select it. Rows written before the column existed are
 * backfilled by the migration from this same sentence, once.
 */
export const FOUNDER_STOP_COLUMN = "founder_stopped_at";

/** The legacy prose marker, and the only writer of it: `cancel_mission`. */
const LEGACY_FOUNDER_STOP = /^Stopped by [^\s@]+@[^\s@]+/;

/** The human-readable summary a founder stop writes. The marker is the column;
 * this sentence is for them, and for the legacy read above. */
export function founderStopSummary(email: string, reason?: string | null): string {
  return sliceChars(`Stopped by ${email}${reason ? ` — ${reason}` : ""}`, 500);
}

export function founderStopped(m: ObserveMission | null | undefined): boolean {
  if (!m || typeof m !== "object") return false;
  const marker = (m as Record<string, unknown>)[FOUNDER_STOP_COLUMN];
  if (marker !== undefined) return marker !== null && String(marker) !== "";
  return LEGACY_FOUNDER_STOP.test(String(m.summary || ""));
}

/**
 * The plane has no `founder_stopped_at` column yet: Edge functions and
 * migrations ship on two different commands (`isMissingVersionColumn` in
 * skills-edge.ts has the whole argument). PostgREST answers `PGRST204` (write)
 * or `42703` (read), and both only when the message names this column —
 * otherwise a DIFFERENT missing column would be retried under the wrong cause.
 */
export function isMissingFounderStopColumn(
  err: { message?: unknown; code?: unknown } | null | undefined,
): boolean {
  if (!err) return false;
  const code = String(err.code || "");
  const msg = String(err.message || "").toLowerCase();
  if (!msg.includes(FOUNDER_STOP_COLUMN)) return false;
  return code === "42703" || code === "PGRST204" || msg.includes("does not exist") || msg.includes("schema cache");
}

/**
 * The card a founder stop raises. NOT under `ESCALATION_PATTERN`: a deny of a
 * super-agent escalation closes the objective "failed" (`observeObjectiveClose`),
 * and "leave it stopped" is not a failure either — a deny here holds the work,
 * and ending the objective stays `cancel_objective`'s job.
 */
export const FOUNDER_STOPPED_PATTERN = "founder stopped this objective's work";

export function escalationPattern(reason: string): string {
  return `${ESCALATION_PATTERN}: ${reason}`;
}

/** One pattern per stalled mission — see inflightDecision. */
export function stalledPattern(missionId: string | null): string {
  return `${escalationPattern(MISSION_STALLED)}:${missionId || "unknown"}`;
}

export type ObserveMission = {
  id?: unknown;
  status?: unknown;
  summary?: unknown;
  /** Set by `cancel_mission` alone: their stop (see `founderStopped`). Absent,
   * not null, on a row read from a plane without the column. */
  founder_stopped_at?: unknown;
  /** Last worker heartbeat. `claim_mission_heartbeat` writes it on every
   * check-in, so it — not created_at — is the mission's pulse. NOT for a
   * local run (see `isLocalRunMission`), which never refreshes it. */
  leased_at?: unknown;
  created_at?: unknown;
  /** `null` — present and null — marks the local run `report` action `start`
   * writes. Absent (`undefined`) means the caller did not say, and the row is
   * judged as a leased mission, exactly as before. */
  kind?: unknown;
  /** A local run's pulse: `created_at` of its newest `mission_steps` row,
   * read by the caller. `null` when it has none. Ignored on any other row. */
  last_step_at?: unknown;
};

/**
 * THE LOCAL RUN: the mission `report` action `start` inserts when their Mac
 * starts work by itself (`sessiontwin run`, `morning run`) — `kind: null`,
 * `source: "cli"`, a lease digest and a `leased_at` stamped once.
 *
 * Its `leased_at` is NOT a pulse. `report`'s `step`/`steps` call
 * `claim_mission_heartbeat` only for machine_queue, fleet and scan, and
 * `claim` refuses kind null, so nothing ever moves it after the start —
 * measured live 2026-09-30: 0 of 37 kind-null cli missions had a `leased_at`
 * later than `created_at`. Judging one by it would report every run longer
 * than MISSION_STALLED_MS silent while it was working (the rejected first
 * repair of this item). What such a run writes on every step is a
 * `mission_steps` row, so that is its pulse (`last_step_at`). Live, the
 * longest gap between two consecutive steps of any local run is 16 minutes,
 * well inside the threshold.
 *
 * Strictly `=== null`: a caller that did not select `kind` hands `undefined`
 * and keeps the leased rule — this never reclassifies a row by omission.
 */
export function isLocalRunMission(m: ObserveMission | null | undefined): boolean {
  return !!m && typeof m === "object" && (m as Record<string, unknown>).kind === null;
}

export type ObserveEscalation = {
  id?: unknown;
  answered?: unknown;
  pattern?: unknown;
};

export type ObserveEnqueue =
  | { action: "enqueue"; reason: "cold_start" }
  | { action: "enqueue"; reason: "retry"; attempt: number };

/** A plan-step enqueue carries the step's own contract — goal/done_when come
 * from the founder's step, never from the objective statement or inheritance. */
export type ObservePlanEnqueue = {
  action: "enqueue";
  reason: "plan_step" | "plan_step_retry";
  /** 0-based index into the stored plan. */
  step_index: number;
  step_count: number;
  attempt: number;
  goal: string;
  title: string;
  done_when: string | null;
};

export type ObserveSkip = { action: "skip"; why: string };

/** The founder approved stopping a mission that went silent. Advance marks
 * that mission failed; the ordinary retry/escalate machinery takes it from
 * there. Nothing here decides the objective's outcome. */
export type ObserveReap = {
  action: "reap";
  mission_id: string;
  reason: typeof MISSION_STALLED;
  why: string;
  summary: string;
};

export type ObserveEscalate = {
  action: "escalate";
  reason: string;
  question: string;
  pattern: string;
  mission_id: string | null;
  /** Absent: nothing here assesses risk, and `approvals.risk` no longer
   * invents "medium" for it (audit F212). */
  risk?: "low" | "medium" | "high";
  kind: "judgment";
  /** mission_stalled only: the last pulse the mission gave (leased_at, else
   * created_at), as an ISO instant. The duration is derived from this at read
   * time — never baked into the text, where it would go stale the next tick. */
  silent_since?: string;
  /** mission_stalled only: when the mission row was created, ISO, or null
   * when that column could not be read. */
  mission_started_at?: string | null;
  /** mission_stalled only: the server clock the question was raised on, ISO. */
  raised_at?: string;
};

export type ObserveResult =
  | ObserveEnqueue
  | ObservePlanEnqueue
  | ObserveSkip
  | ObserveReap
  | ObserveEscalate;

function statusOf(m: ObserveMission): string {
  return String(m?.status || "");
}

function lastFailedMissionId(failed: ObserveMission[]): string | null {
  const row = failed[failed.length - 1];
  return row?.id != null && String(row.id) ? String(row.id) : null;
}

function openEscalationFor(
  openEscalations: ObserveEscalation[] | null | undefined,
  pattern: string,
): ObserveEscalation | undefined {
  return (openEscalations || []).find(
    (a) => !a.answered && String(a.pattern || "") === pattern,
  );
}

/**
 * How many extra attempts the founder has ALREADY granted for this pattern.
 *
 * The escalation says, in words the user reads: "Approve another attempt, or stop
 * it?" Before this counted, approving did nothing at all — `openEscalationFor`
 * ignores answered rows, so the next tick found the same failure count, raised
 * a NEW approval, and asked them again. The user answered a question the manager
 * then threw away, forever. (Denying was always honest: `observeObjectiveClose`
 * closes the objective "failed" on a denial.)
 *
 * The grant is spent by the FAILURE it produces, not by a marker: the retry
 * ceiling below is `1 + grants` failures, so a granted attempt that fails
 * raises the count and the founder is asked again — once per grant, never
 * twice for the same one. That keeps the whole rule a pure function of rows
 * two racing clocks read identically, which is what the dedupe law requires;
 * a "consumed" flag on the mission could not survive `dedupe_key` being nulled
 * when a mission terminates.
 *
 * Anything that is not a deny is a grant. `observeObjectiveClose` already
 * treats only "deny" as the stop word, and the two must not disagree about
 * what the founder said.
 */
function grantedAttempts(
  answeredEscalations: AnsweredEscalation[] | null | undefined,
  pattern: string,
): number {
  return (answeredEscalations || []).filter((a) =>
    String(a.pattern || "") === pattern
    && String(a.answer || "").trim().toLowerCase() !== "deny"
  ).length;
}

/** Every answer the user has given to this pattern, grant or deny. */
function answeredFor(
  answeredEscalations: AnsweredEscalation[] | null | undefined,
  pattern: string,
): number {
  return (answeredEscalations || []).filter((a) => String(a.pattern || "") === pattern).length;
}

/**
 * The newest row is a mission the user stopped: hold the work until the user says.
 * One card per stop; an approve spends as one new attempt (`resume`), a deny
 * leaves it stopped and nothing is asked again for that stop. Null when the
 * newest row is not their stop, so the ordinary retry rules decide.
 */
function founderStopDecision(
  rows: ObserveMission[],
  failed: ObserveMission[],
  pattern: string,
  question: string,
  opts: { openEscalations?: ObserveEscalation[] | null; answeredEscalations?: AnsweredEscalation[] | null },
  resume: () => ObserveResult,
): ObserveResult | null {
  const last = rows[rows.length - 1];
  if (!last || !(FAILED_MISSION_STATUSES as readonly string[]).includes(statusOf(last))) return null;
  if (!founderStopped(last)) return null;
  if (openEscalationFor(opts.openEscalations, pattern)) {
    return { action: "skip", why: "the user stopped its work and has not answered whether to start again" };
  }
  const stops = failed.filter((m) => founderStopped(m)).length;
  if (grantedAttempts(opts.answeredEscalations, pattern) >= stops) return resume();
  if (answeredFor(opts.answeredEscalations, pattern) >= stops) {
    return {
      action: "skip",
      why: "the user stopped its work and chose to leave it stopped — nothing is re-enqueued; cancelling the objective ends it",
    };
  }
  return {
    action: "escalate",
    reason: FOUNDER_STOPPED,
    question,
    pattern,
    mission_id: last?.id != null && String(last.id) ? String(last.id) : null,
    kind: "judgment",
  };
}

function millisOf(value: unknown): number | null {
  if (value == null || value === "") return null;
  const ms = new Date(String(value)).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/**
 * What to do about a mission that is still "running".
 *
 * The old answer was `skip`, unconditionally and forever. That is right while
 * a worker is working and wrong the moment one is not: if the founder's Mac
 * sleeps, loses its token, or is simply closed mid-mission, the row stays
 * "running", every later tick finds it inflight, and the objective is parked
 * for good. No status ever changes, so no close fires, no escalation fires,
 * and the workspace reports a mission in progress that nothing on earth is
 * progressing. The product's promise is that the user stops watching terminals —
 * which is exactly the state in which nobody notices this.
 *
 * The pulse is `leased_at`, refreshed by `claim_mission_heartbeat` on every
 * worker check-in. `created_at` is the fallback for a mission that was
 * enqueued and never claimed at all — a queue nothing picked up parks the
 * objective just as completely.
 *
 * What it does NOT do is fail the mission. Declaring a silent worker dead and
 * closing the objective would be exactly the auto-verdict the rest of this
 * file exists to refuse: silence is UNKNOWN, and a machine that has not
 * spoken in an hour may still be right. So it asks them, once — and it is
 * pattern-deduped like every other escalation, so an unanswered question is
 * never asked twice.
 *
 * Unknown timestamps mean skip. A mission whose clock cannot be read is not
 * evidence of a stall, and inventing one would page them about a parse bug.
 */
function inflightDecision(
  inflight: ObserveMission,
  opts: {
    nowMs?: number | null;
    stalledAfterMs?: number;
    openEscalations?: ObserveEscalation[] | null;
    answeredEscalations?: AnsweredEscalation[] | null;
  },
): ObserveResult {
  const stillAlive: ObserveSkip = {
    action: "skip",
    why: "active machine_queue mission already exists",
  };
  const nowMs = typeof opts.nowMs === "number" && Number.isFinite(opts.nowMs)
    ? opts.nowMs
    : null;
  if (nowMs == null) return stillAlive;

  /* A local run is judged by its newest step, never by `leased_at` — see
   * `isLocalRunMission`. `created_at` is the fallback for one with no step at
   * all (report writes the seq-1 plan step at start, so that is a start whose
   * first write failed). */
  const local = isLocalRunMission(inflight);
  const pulse = local
    ? millisOf(inflight.last_step_at) ?? millisOf(inflight.created_at)
    : millisOf(inflight.leased_at) ?? millisOf(inflight.created_at);
  if (pulse == null) return stillAlive;

  const limit = typeof opts.stalledAfterMs === "number" && opts.stalledAfterMs > 0
    ? opts.stalledAfterMs
    : MISSION_STALLED_MS;
  const silentMs = nowMs - pulse;
  /* A pulse in the FUTURE is clock skew between the worker's host and this
   * one, not a stall. Negative silence must never page them. */
  if (!(silentMs > limit)) return stillAlive;

  const missionId = inflight.id != null && String(inflight.id) ? String(inflight.id) : null;
  /* Per-MISSION, not per-objective. A stall is a fact about one row, and a
   * shared pattern would let an answer about a mission the user has already dealt
   * with silence the question about the next one. */
  const pattern = stalledPattern(missionId);
  if (openEscalationFor(opts.openEscalations, pattern)) {
    return { action: "skip", why: "open escalation already exists for mission_stalled" };
  }
  const minutes = Math.floor(silentMs / 60000);

  /* The user has already answered about THIS mission. Asking again every tick is
   * the defect this file documents one screen up: a question thrown away and
   * re-asked forever. One stall, one question. */
  const answered = (opts.answeredEscalations || []).filter(
    (a) => String(a.pattern || "") === pattern,
  );
  if (answered.length) {
    const stopped = answered.some(
      (a) => String(a.answer || "").trim().toLowerCase() !== "deny",
    );
    if (!stopped) {
      return {
        action: "skip",
        why: "the founder chose to leave the stalled mission running",
      };
    }
    if (!missionId) {
      return { action: "skip", why: "stalled mission has no id — cannot stop it by name" };
    }
    return {
      action: "reap",
      mission_id: missionId,
      reason: MISSION_STALLED,
      why: `founder approved stopping a mission silent for ${minutes} minutes`,
      /* A local run is known to have written steps (its pulse IS its last
       * step), so "No work was recorded" would be false for it — live
       * 580f2006 wrote 149. It says what is true instead: which machine went
       * quiet, and that the steps stay where the user can read them. */
      summary: local
        ? `Stopped after ${minutes} minutes without a step from the machine that started this run — `
          + "approved by the founder. The steps it recorded before that stay on its timeline; "
          + "nothing verified it."
        : `Stopped after ${minutes} minutes without a check-in from the linked machine — `
          + "approved by the founder. No work was recorded.",
    };
  }
  /* THE TEXT IS ANCHORED TO TIMES, NOT TO A PRESENT-TENSE DURATION.
   *
   * This read "A mission has been running for N minutes" — N measured once,
   * at the tick that raised the question, and then stored in `approvals.question`
   * forever. The card is read hours or days later; measured live, a card
   * raised at 75 minutes was still saying "has been running for 75 minutes"
   * while the Needs You list beside it said 8445. A present-tense sentence
   * with a frozen number is a claim about NOW that stopped being true one tick
   * after it was written.
   *
   * So the minutes are in the past tense, bound to the moment the question was
   * raised, and the instants ride on the item as fields: a reader that wants
   * "how long now" computes it from `silent_since` against its own clock.
   *
   * THE INSTANTS STAY OUT OF THE SENTENCE. `approvals.question` is also the
   * Twin's precedent key (`patternOf`, twin-edge.ts): numbers fold to <n>, but
   * an ISO instant survives as "<n>-<n>-22t08:<n>…" (digits glued to "T"), so
   * a sentence carrying one made every stall approval its own class that could
   * never reach TWIN_MIN_SAMPLE — the "each commit message became its own
   * class" scar, reintroduced by a clock. The sentence below folds to one key
   * whatever the minutes and whenever it is raised. */
  const silentSince = new Date(pulse).toISOString();
  const raisedAt = new Date(nowMs).toISOString();
  const bornMs = millisOf(inflight.created_at);
  return {
    action: "escalate",
    reason: MISSION_STALLED,
    pattern,
    mission_id: missionId,
    kind: "judgment",
    silent_since: silentSince,
    mission_started_at: bornMs == null ? null : new Date(bornMs).toISOString(),
    raised_at: raisedAt,
    /* A local run has no queue and no objective: no other worker can take it
     * (`claim` refuses kind null) and nothing retries it, so the leased
     * sentence's "no other worker" and "the objective then retries" would
     * both be claims about machinery this row does not have. Same rule for
     * the instants as below: minutes only, so it folds to one Twin key. */
    question: local
      ? `A run started on your machine went silent: its last step was ${minutes} minutes before `
        + "this was raised. Nothing here can tell whether it is still working or the machine "
        + "stopped. Approve to mark it failed — it is not retried, and the steps it recorded stay "
        + "on its timeline — or deny to leave it running and be asked nothing further about it."
      : `A mission went silent on your machine: it had not checked in for ${minutes} minutes `
      + "when this was raised, and no other "
      + "worker had picked it up. Nothing here can tell whether it is still working or the "
      + "machine stopped. Approve to stop it — the objective then retries the ordinary way — "
      + "or deny to leave it running and be asked nothing further about it.",
  };
}

/**
 * Decide what advance may do for one open objective's machine_queue history.
 * Never returns "achieve" or "PASS".
 */
export function observeObjectiveAdvance(
  missions: ObserveMission[] | null | undefined,
  opts: {
    openEscalations?: ObserveEscalation[] | null;
    /** Answered escalations for THIS objective — an approved one is an
     * attempt the founder granted, and spending it is the whole point of
     * having asked them. */
    answeredEscalations?: AnsweredEscalation[] | null;
    /** Server clock, ms. Omitted ⇒ staleness is never judged (skip). */
    nowMs?: number | null;
    /** Override for MISSION_STALLED_MS; tests and nothing else. */
    stalledAfterMs?: number;
  } = {},
): ObserveResult {
  const rows = missions || [];
  const inflight = rows.find((m) =>
    (OPEN_MISSION_STATUSES as readonly string[]).includes(statusOf(m)),
  );
  if (inflight) {
    return inflightDecision(inflight, opts);
  }
  if (!rows.length) {
    return { action: "enqueue", reason: "cold_start" };
  }

  const failed = rows.filter((m) =>
    (FAILED_MISSION_STATUSES as readonly string[]).includes(statusOf(m)),
  );
  /* Their stops are not failures. They are held and asked about above the
   * retry rules, and left out of every failure count below; attempt numbers
   * still count every terminal row, so a retry's dedupe key stays unique. */
  const held = founderStopDecision(
    rows,
    failed,
    FOUNDER_STOPPED_PATTERN,
    "You stopped this objective's last mission, so nothing new was started. "
      + "Start another attempt, or leave it stopped? Approving starts one attempt — it does not mark "
      + "anything done; only a Verdict can. To end the objective, cancel it.",
    opts,
    () => ({ action: "enqueue", reason: "retry", attempt: failed.length + 1 }),
  );
  if (held) return held;
  const failures = failed.filter((m) => !founderStopped(m));
  const unstopped = rows.filter((m) => !failed.includes(m) || !founderStopped(m));

  const lastFailed = failures[failures.length - 1];
  if (failures.length >= 1 && participantCouldNotStart(lastFailed?.summary)) {
    const pattern = escalationPattern(PARTICIPANT_CANNOT_START);
    if (openEscalationFor(opts.openEscalations, pattern)) {
      return {
        action: "skip",
        why: "open escalation already exists for participant_cannot_start",
      };
    }
    /* No AUTOMATIC retry here — retrying a worker that never started is not a
     * repair, which is why this escalates on the first failure. A granted
     * attempt is different: the user was told what to fix and said the user fixed it. */
    const startFailures = failures.filter((m) => participantCouldNotStart(m?.summary)).length;
    if (grantedAttempts(opts.answeredEscalations, pattern) >= startFailures) {
      return { action: "enqueue", reason: "retry", attempt: failed.length + 1 };
    }
    return {
      action: "escalate",
      reason: PARTICIPANT_CANNOT_START,
      question:
        "The worker could not start (spend limit, login, or it wrote nothing). "
        + "Fix that, then approve another attempt. Approving does not mark it done — only a Verdict can.",
      pattern,
      mission_id: lastFailedMissionId(failures),
      kind: "judgment",
    };
  }

  if (failures.length >= 2) {
    const pattern = escalationPattern(RECOVERY_EXHAUSTED);
    if (openEscalationFor(opts.openEscalations, pattern)) {
      return {
        action: "skip",
        why: "open escalation already exists for recovery_exhausted",
      };
    }
    /* One automatic retry, plus one attempt per approval the user granted. With no
     * grants this is `failures.length >= 2` escalating exactly as before. */
    if (failures.length <= 1 + grantedAttempts(opts.answeredEscalations, pattern)) {
      return { action: "enqueue", reason: "retry", attempt: failed.length + 1 };
    }
    return {
      action: "escalate",
      reason: RECOVERY_EXHAUSTED,
      question:
        `This objective failed ${failures.length} times. The manager is out of safe retries. `
        + "Approve another attempt, or stop it? Approving does not mark it done — only a Verdict can.",
      pattern,
      mission_id: lastFailedMissionId(failures),
      kind: "judgment",
    };
  }

  if (failures.length === 1 && unstopped.length === 1) {
    return { action: "enqueue", reason: "retry", attempt: failed.length + 1 };
  }

  const last = rows[rows.length - 1];
  const status = statusOf(last) || "unknown";
  if (status === "completed") {
    return {
      action: "skip",
      why: "machine_queue completed is the worker report, not achieved — no Verdict auto-close",
    };
  }
  return {
    action: "skip",
    why: `machine_queue already exists (status=${status})`,
  };
}

export function advanceDedupeKey(
  objectiveId: string,
  decision: ObserveEnqueue | ObservePlanEnqueue,
): string {
  /* Idempotency law (docs/CLOCK-RUNBOOK.md): every key below is a pure
   * function of DB state two racing clocks read identically, so both compute
   * the SAME key and missions_dedupe_uq collapses the race to one mission.
   * Plan keys are per-STEP — `obj-advance` stays the one cold key an
   * unplanned objective can ever mint. */
  if (decision.reason === "plan_step") {
    return `obj-step:${objectiveId}:${decision.step_index}`;
  }
  if (decision.reason === "plan_step_retry") {
    return `obj-step-retry:${objectiveId}:${decision.step_index}:${decision.attempt}`;
  }
  if (decision.reason === "retry") return `obj-retry:${objectiveId}:${decision.attempt}`;
  return `obj-advance:${objectiveId}`;
}

export type InheritMission = {
  done_when?: unknown;
  goal?: unknown;
};

/**
 * Copy the last machine_queue contract onto a retry/cold-start enqueue.
 * Advance used to omit `done_when`, so watch claimed a mission whose verifier
 * was the machine default — not the D1 proof-note the previous attempt ran.
 * Never invent a verifier; skip empty fields.
 */
export function inheritAdvanceFields(
  missions: InheritMission[] | null | undefined,
): { done_when: string | null; goal: string | null } {
  const rows = missions || [];
  let done_when: string | null = null;
  let goal: string | null = null;
  for (let i = rows.length - 1; i >= 0; i--) {
    if (!done_when) {
      const d = String(rows[i]?.done_when || "").trim();
      if (d) done_when = d;
    }
    if (!goal) {
      const g = String(rows[i]?.goal || "").trim();
      if (g) goal = g;
    }
    if (done_when && goal) break;
  }
  return { done_when, goal };
}

/* ————— Founder plan, step by step (2026-08-21) ————————————————————————————
 * The founder may attach up to twelve steps to an objective at
 * create_objective. The Super Agent loop then delegates THEIR steps, in THEM
 * order — one mission per step, the next step only after the previous one is
 * completed AND carries an independent PASS Verdict. It invents no steps:
 * an objective with no stored plan runs the exact pre-plan loop above
 * (obj-advance / obj-retry), byte for byte.
 *
 * There is no plan_step column on missions, deliberately: step attribution
 * is RECONSTRUCTED from what already cannot lie — mission creation order
 * plus verdicts rows. A mission advances the pointer only when it is
 * `completed` and a verdicts row with passed === true names it. Everything
 * since the last verified step belongs to the current step (its retries,
 * its unverified completion, its in-flight attempt).
 */

/** The wire ceiling create_objective enforces; the UI names the same number. */
export const MAX_PLAN_STEPS = 12;

export type PlanStep = { goal: string; title: string; done_when: string | null };

/**
 * Validate `body.plan` at the create_objective wire. Malformed plans are a
 * 4xx with a sentence, never a silent drop; a MISSING plan is fine (ok, plan
 * null). `verifierNames` is the done_when vocabulary — passed in so this
 * module stays import-free and testable as a value.
 */
export function validatePlanInput(
  raw: unknown,
  verifierNames: readonly string[],
): { ok: true; plan: PlanStep[] | null } | { ok: false; error: string } {
  if (raw == null) return { ok: true, plan: null };
  if (!Array.isArray(raw)) {
    return { ok: false, error: "plan must be an array of steps ({goal, done_when?})" };
  }
  if (!raw.length) return { ok: true, plan: null };
  if (raw.length > MAX_PLAN_STEPS) {
    return {
      ok: false,
      error: `a plan may have at most ${MAX_PLAN_STEPS} steps — got ${raw.length}. `
        + "State the rest as a second objective rather than losing them silently.",
    };
  }
  const steps: PlanStep[] = [];
  for (let i = 0; i < raw.length; i++) {
    const row = raw[i];
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      return { ok: false, error: `plan step ${i + 1} must be an object with a goal` };
    }
    const r = row as Record<string, unknown>;
    const goal = sliceChars(String(r.goal ?? "").trim(), 4000);
    if (!goal) {
      return { ok: false, error: `plan step ${i + 1} has no goal — a step with no goal is not a step` };
    }
    const doneWhen = String(r.done_when ?? "").trim();
    if (doneWhen && !verifierNames.includes(doneWhen)) {
      return {
        ok: false,
        error: `plan step ${i + 1} done_when ${JSON.stringify(sliceChars(doneWhen, 200))} `
          + `is not a verifier name. Send one of: ${verifierNames.join(", ")} — or omit it.`,
      };
    }
    const title = sliceChars(String(r.title ?? "").trim(), 120) || sliceChars(goal, 120);
    steps.push({ goal, title, done_when: doneWhen || null });
  }
  return { ok: true, plan: steps };
}

/**
 * Read a STORED objectives.plan back into steps for the loop. Tolerant where
 * the wire validator is strict: rows were validated at create, so anything
 * malformed here is hand-written SQL — and the honest fallback for a plan
 * the loop cannot trust is NO plan (the pre-plan whole-objective loop),
 * not a guessed subset of it. Returns null for absent/empty/malformed.
 */
export function normalizeStoredPlan(raw: unknown): PlanStep[] | null {
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_PLAN_STEPS) return null;
  const steps: PlanStep[] = [];
  for (const row of raw) {
    if (!row || typeof row !== "object" || Array.isArray(row)) return null;
    const r = row as Record<string, unknown>;
    const goal = sliceChars(String(r.goal ?? "").trim(), 4000);
    if (!goal) return null;
    const title = sliceChars(String(r.title ?? "").trim(), 120) || sliceChars(goal, 120);
    const doneWhen = String(r.done_when ?? "").trim();
    steps.push({ goal, title, done_when: doneWhen || null });
  }
  return steps;
}

export type PlanProgress = {
  /** 0-based index of the first step NOT yet verified; plan.length when all are. */
  next_step: number;
  /** Missions attributed to that pending step (retries, unverified completion). */
  step_missions: ObserveMission[];
  /** Ids of the PASS verdicts that advanced the pointer, in step order. */
  pass_verdict_ids: string[];
};

/**
 * Attribute missions to plan steps. `missions` MUST be in creation order
 * (advance reads created_at ascending). A step is verified — and the pointer
 * moves — only on completed + PASS Verdict; a failed or unverified mission
 * stays attributed to its step, exactly like the single-objective loop's
 * "completed is the worker report".
 */
export function reconstructPlanProgress(
  plan: PlanStep[],
  missions: ObserveMission[] | null | undefined,
  verdicts: ObserveVerdictRow[] | null | undefined,
): PlanProgress {
  const passByMission = new Map<string, string[]>();
  for (const v of verdicts || []) {
    // Strict === true, same as observeObjectiveClose: "true"/1 is not a PASS.
    if (v?.passed !== true) continue;
    const mid = v?.mission_id != null ? String(v.mission_id) : "";
    if (!mid) continue;
    const ids = passByMission.get(mid) || [];
    const vid = v?.id != null ? String(v.id) : "";
    if (vid) ids.push(vid);
    passByMission.set(mid, ids);
  }
  let next = 0;
  let stepMissions: ObserveMission[] = [];
  const passIds: string[] = [];
  for (const m of missions || []) {
    stepMissions.push(m);
    if (next >= plan.length) continue;
    const mid = m?.id != null ? String(m.id) : "";
    if (statusOf(m) === "completed" && mid && passByMission.has(mid)) {
      passIds.push(...(passByMission.get(mid) || []));
      next += 1;
      stepMissions = [];
    }
  }
  return { next_step: next, step_missions: stepMissions, pass_verdict_ids: passIds };
}

/** Per-step escalation pattern — step 1's open escalation must not swallow step 3's. */
function planEscalationPattern(reason: string, stepNo: number, stepCount: number): string {
  return `${escalationPattern(reason)} (step ${stepNo}/${stepCount})`;
}

/**
 * The step-aware half of the observe decision. Same vocabulary
 * (enqueue|skip|escalate), same law (retry once per step, then escalate;
 * never achieve), but the unit is the founder's step: the first pending step
 * enqueues cold, and step N+1 enqueues only after step N is completed AND a
 * PASS Verdict names its mission. `verdicts` must be the caller's fresh read
 * for these missions — a caller whose verdict read errored must not call
 * this (UNKNOWN is not "step done" and not "step pending").
 */
export function observeObjectivePlanAdvance(
  plan: PlanStep[],
  missions: ObserveMission[] | null | undefined,
  verdicts: ObserveVerdictRow[] | null | undefined,
  opts: {
    openEscalations?: ObserveEscalation[] | null;
    /** Per-STEP grants: the pattern carries the step number, so approving
     * step 2 grants an attempt at step 2 and at nothing else. */
    answeredEscalations?: AnsweredEscalation[] | null;
    /** Server clock, ms. Omitted ⇒ staleness is never judged (skip). */
    nowMs?: number | null;
    /** Override for MISSION_STALLED_MS; tests and nothing else. */
    stalledAfterMs?: number;
  } = {},
): ObserveResult {
  const rows = missions || [];
  const inflight = rows.find((m) =>
    (OPEN_MISSION_STATUSES as readonly string[]).includes(statusOf(m)),
  );
  if (inflight) {
    return inflightDecision(inflight, opts);
  }

  const progress = reconstructPlanProgress(plan, rows, verdicts);
  if (progress.next_step >= plan.length) {
    return {
      action: "skip",
      why: `all ${plan.length} plan steps are verified — the terminal close ends this, advance does not`,
    };
  }

  const step = plan[progress.next_step];
  const stepNo = progress.next_step + 1;
  const enqueue = (
    reason: "plan_step" | "plan_step_retry",
    attempt: number,
  ): ObservePlanEnqueue => ({
    action: "enqueue",
    reason,
    step_index: progress.next_step,
    step_count: plan.length,
    attempt,
    goal: step.goal,
    title: step.title,
    done_when: step.done_when,
  });

  const stepRows = progress.step_missions;
  if (!stepRows.length) return enqueue("plan_step", 1);

  const failed = stepRows.filter((m) =>
    (FAILED_MISSION_STATUSES as readonly string[]).includes(statusOf(m)),
  );
  // Their stop on this step is held and asked about, never counted as a failure.
  const held = founderStopDecision(
    stepRows,
    failed,
    `${FOUNDER_STOPPED_PATTERN} (step ${stepNo}/${plan.length})`,
    `Step ${stepNo} of ${plan.length} (${step.title}): you stopped its mission, so nothing new was started. `
      + "Start another attempt, or leave it stopped? Approving starts one attempt — it does not mark "
      + "anything done; only a Verdict can. To end the objective, cancel it.",
    opts,
    () => enqueue("plan_step_retry", failed.length + 1),
  );
  if (held) return held;
  const failures = failed.filter((m) => !founderStopped(m));
  const unstopped = stepRows.filter((m) => !failed.includes(m) || !founderStopped(m));
  const lastFailed = failures[failures.length - 1];
  if (failures.length >= 1 && participantCouldNotStart(lastFailed?.summary)) {
    const pattern = planEscalationPattern(PARTICIPANT_CANNOT_START, stepNo, plan.length);
    if (openEscalationFor(opts.openEscalations, pattern)) {
      return {
        action: "skip",
        why: "open escalation already exists for participant_cannot_start on this step",
      };
    }
    const startFailures = failures.filter((m) => participantCouldNotStart(m?.summary)).length;
    if (grantedAttempts(opts.answeredEscalations, pattern) >= startFailures) {
      return enqueue("plan_step_retry", failed.length + 1);
    }
    return {
      action: "escalate",
      reason: PARTICIPANT_CANNOT_START,
      question:
        `Step ${stepNo} of ${plan.length} (${step.title}): the worker could not start `
        + "(spend limit, login, or it wrote nothing). "
        + "Fix that, then approve another attempt. Approving does not mark it done — only a Verdict can.",
      pattern,
      mission_id: lastFailedMissionId(failures),
      kind: "judgment",
    };
  }

  if (failures.length >= 2) {
    const pattern = planEscalationPattern(RECOVERY_EXHAUSTED, stepNo, plan.length);
    if (openEscalationFor(opts.openEscalations, pattern)) {
      return {
        action: "skip",
        why: "open escalation already exists for recovery_exhausted on this step",
      };
    }
    if (failures.length <= 1 + grantedAttempts(opts.answeredEscalations, pattern)) {
      return enqueue("plan_step_retry", failed.length + 1);
    }
    return {
      action: "escalate",
      reason: RECOVERY_EXHAUSTED,
      question:
        `Step ${stepNo} of ${plan.length} (${step.title}) failed ${failures.length} times. `
        + "The manager is out of safe retries. Approve another attempt, or stop it? "
        + "Approving does not mark it done — only a Verdict can.",
      pattern,
      mission_id: lastFailedMissionId(failures),
      kind: "judgment",
    };
  }

  if (failures.length === 1 && unstopped.length === 1) {
    return enqueue("plan_step_retry", failed.length + 1);
  }

  const last = stepRows[stepRows.length - 1];
  const status = statusOf(last) || "unknown";
  if (status === "completed") {
    return {
      action: "skip",
      why: `step ${stepNo}/${plan.length} machine_queue completed is the worker report, `
        + "not verified — waiting for a Verdict, no auto-advance to the next step",
    };
  }
  return {
    action: "skip",
    why: `machine_queue already exists for step ${stepNo}/${plan.length} (status=${status})`,
  };
}

/* ————— Lifetime mission cap per objective (2026-09-17) ————————————————————
 * docs/AUDIT.md §4 "Boundaries already enforced" ends: "Missing: lifetime
 * mission cap per objective (founder can refresh forever)." Measured on HEAD
 * 87cecb2 by reading the two decision functions above: every bound they
 * carry is per ATTEMPT — one in flight, one automatic retry, then a question
 * — and every non-deny answer to that question grants one more attempt
 * (`grantedAttempts`). Nothing anywhere counted the missions an objective had
 * ALREADY consumed, so an objective that failed, was granted, failed, was
 * granted, … could go on drawing runs and model spend for as long as the user
 * kept pressing approve, and the tick would never once say how many times
 * that had happened. The count is the fact the user is missing when the user answers.
 *
 * THE NUMBER: MAX_PLAN_STEPS × 2 = 24. Twelve is the wire ceiling on plan
 * steps; two is the loop's own attempt ceiling per step with no grant (the
 * first mission plus the one automatic retry, `failed.length <= 1 + grants`).
 * So 24 is the most missions this loop can enqueue for one objective
 * WITHOUT a founder answer. A cap below it would page their mid-way through a
 * healthy twelve-step plan; a cap above it can only be reached by spending
 * grants — which is exactly the refresh-forever the audit names. At the cap
 * the objective is escalated with the count in the question, and each
 * non-deny answer grants exactly ONE more mission: past the cap, every
 * mission is a ruling. Deny closes the objective `failed` through
 * `observeObjectiveClose`, like every other super-agent escalation.
 *
 * DERIVED, NEVER STORED. The count is the number of machine_queue rows that
 * name the objective, read at the moment of the decision — the same
 * `missions` rows advance already reads for its history — and no column
 * remembers it. plan-limits.ts's header is the scar: a stored `runs_limit`
 * was written once and never re-derived, and a paying customer was refused
 * on a number from before the user paid. A stored mission counter would drift the
 * same way the first time a row was inserted by any path but this one.
 */

export const LIFETIME_MISSION_CAP = "lifetime_mission_cap";

/** Twelve steps × (one attempt + one automatic retry). See the note above. */
export const OBJECTIVE_LIFETIME_MISSION_CAP = MAX_PLAN_STEPS * 2;

/**
 * May the loop enqueue ONE MORE mission for this objective, given how many it
 * has already enqueued? `null` means yes — the caller proceeds to its enqueue.
 * Otherwise the answer is the escalation to raise (or the skip while one is
 * already open), in the same vocabulary as every decision above.
 *
 * `missionCount` is what the caller MEASURED: the number of machine_queue
 * rows naming the objective, from a read whose limit is at least
 * `OBJECTIVE_LIFETIME_MISSION_CAP + answered.length + 1`, so a truncated read
 * can never understate the count below the line that matters.
 */
export function lifetimeMissionCapDecision(
  missionCount: number,
  opts: {
    openEscalations?: ObserveEscalation[] | null;
    answeredEscalations?: AnsweredEscalation[] | null;
    /** The most recent mission's id, for the card — null when unknown. */
    lastMissionId?: string | null;
  } = {},
): ObserveSkip | ObserveEscalate | null {
  const count = Number.isFinite(missionCount) ? Math.max(0, Math.floor(missionCount)) : 0;
  const pattern = escalationPattern(LIFETIME_MISSION_CAP);
  const allowed = OBJECTIVE_LIFETIME_MISSION_CAP + grantedAttempts(opts.answeredEscalations, pattern);
  if (count < allowed) return null;
  if (openEscalationFor(opts.openEscalations, pattern)) {
    return {
      action: "skip",
      why: `open escalation already exists for ${LIFETIME_MISSION_CAP} (${count} missions)`,
    };
  }
  return {
    action: "escalate",
    reason: LIFETIME_MISSION_CAP,
    question:
      `This objective has had ${count} missions, which is its lifetime cap `
      + `(${OBJECTIVE_LIFETIME_MISSION_CAP}${allowed > OBJECTIVE_LIFETIME_MISSION_CAP ? ` plus ${allowed - OBJECTIVE_LIFETIME_MISSION_CAP} you already granted` : ""}). `
      + "Nothing more is started until you rule. Approve exactly one more mission, or stop it? "
      + "Approving does not mark it done — only a Verdict can.",
    pattern,
    mission_id: opts.lastMissionId || null,
    kind: "judgment",
  };
}

/* ————— Terminal close (2026-08-21 · U4) ——————————————————————————————————
 * Everything above decides what advance may START. Nothing decided what may
 * END, so nothing ever ended. The close decision lives here, next to the
 * observe decision, because the two must never disagree about what counts
 * as evidence: "completed" is the worker's report in both, and only a
 * verdicts row (verify/index.ts) or the founder's explicit deny may close.
 */

/* Worker-terminal machine_queue statuses: TERMINAL_MISSION_STATUSES, from
 * mission-status.ts. "completed" ends the MISSION — it is still the worker's
 * own report and can never end the objective. `inconclusive` ends it too
 * (decided 2026-09-29): finished, not graded PASS, and not a failure. Until
 * then this list stopped at three words and an objective holding an
 * `inconclusive` mission was refused a grade for as long as it existed. */

export type ObserveVerdictRow = {
  id?: unknown;
  mission_id?: unknown;
  passed?: unknown;
  /** `verdicts.attestation` / `head_authenticated` — read only to say WHO
   * vouches for the PASS that closes an objective (audit v2 F4). Absent is
   * worker-attested, never independent. */
  attestation?: unknown;
  head_authenticated?: unknown;
};

export type AnsweredEscalation = {
  id?: unknown;
  pattern?: unknown;
  answer?: unknown;
  /** Who answered — only "human" is the founder (answer/index.ts). */
  answered_by?: unknown;
  answered_at?: unknown;
  created_at?: unknown;
};

export type ObjectiveCloseDecision =
  | { action: "none"; why: string }
  | {
    action: "close";
    to: "achieved";
    verdict_ids: string[];
    approval_id: null;
    why: string;
    /** Who vouches for the PASS this close rests on (`closeAttestation`). */
    attestation: VerdictAttestation;
  }
  | {
    action: "close";
    to: "failed";
    verdict_ids: string[];
    approval_id: string;
    why: string;
  };

/**
 * WHO VOUCHES FOR THE PASS AN OBJECTIVE CLOSES ON (audit v2 2026-10-20, F4).
 *
 * The close itself is unchanged — a PASS Verdict still closes an objective,
 * because the honest flow today is one `morning` token for the work and the
 * verdict, and an objective that could never close would be a refusal of
 * every real run. What changes is what the close may SAY. Until this, the
 * close wrote "Closed on an independent PASS Verdict" over a PASS the worker's
 * own credential wrote, and memory then filed the objective as "achieved and
 * independently verified".
 *
 * `distinct_credential` only when the cited rows prove it, by the one reader
 * rule (`verdictRowIsIndependentlyVerified`):
 *   · no plan — one cited PASS proves it; at least one must be independent.
 *   · a plan  — every step's mission needs an independent PASS among the
 *               cited rows. One self-graded step makes the whole close
 *               worker-attested.
 * A cited id with no row, or a row with no attestation, is worker-attested.
 */
function closeAttestation(
  verdicts: ObserveVerdictRow[] | null | undefined,
  citedIds: string[],
  perStep: boolean,
): VerdictAttestation {
  const cited = new Set(citedIds);
  const rows = (verdicts || []).filter((v) => v?.id != null && cited.has(String(v.id)));
  if (!rows.length) return "worker_attested";
  const independent = (v: ObserveVerdictRow) =>
    verdictRowIsIndependentlyVerified(v as Record<string, unknown>);
  if (!perStep) return rows.some(independent) ? "distinct_credential" : "worker_attested";
  const byMission = new Map<string, boolean>();
  for (const v of rows) {
    const mid = v?.mission_id != null ? String(v.mission_id) : "";
    byMission.set(mid, (byMission.get(mid) || false) || independent(v));
  }
  return [...byMission.values()].every(Boolean) ? "distinct_credential" : "worker_attested";
}

/**
 * The `outcome_evidence` key an "achieved" close records beside its verdict
 * ids, so organization memory can say who vouched without re-reading the
 * verdicts. A "failed" close rests on their deny, not on a PASS: no key.
 */
export function closeAttestationEvidence(
  d: ObjectiveCloseDecision,
): { attestation?: VerdictAttestation } {
  return d.action === "close" && d.to === "achieved" ? { attestation: d.attestation } : {};
}

/** The sentence a worker-attested close carries in place of "independent". */
const WORKER_ATTESTED_CLOSE =
  "worker-attested: nothing shows that a credential separate from the worker's checked it.";

/**
 * Decide whether one objective may reach a terminal state. Evidence only:
 *
 *   achieved — a verdicts row with passed === true, keyed by mission_id to
 *   one of THIS objective's machine_queue missions, and no mission still
 *   running/verifying. The verdict id(s) travel out so the caller records
 *   them on the objective row — the close names its proof.
 *
 *   failed — every mission terminal, no PASS Verdict, and the founder's
 *   LATEST answered super-agent escalation for this objective is "deny",
 *   answered by them (`answered_by === "human"`).
 *   The bounded retry advance already tracks (one retry, then escalate) is
 *   what raised that escalation; the deny is the human saying stop. Auto-
 *   failing without the deny would delete the judgment gate the escalation
 *   exists to provide, so UNKNOWN stays open rather than failing on a guess.
 *
 * `verdicts` must be the caller's fresh read for these missions; a caller
 * whose verdict read errored must not call this at all (UNKNOWN ≠ no PASS).
 */
export function observeObjectiveClose(
  missions: ObserveMission[] | null | undefined,
  verdicts: ObserveVerdictRow[] | null | undefined,
  opts: {
    answeredEscalations?: AnsweredEscalation[] | null;
    /** The objective's stored plan (normalizeStoredPlan). With a plan,
     * "achieved" needs EVERY step verified — a PASS on step 1 of 2 keeps
     * the objective open, it does not close it. */
    plan?: PlanStep[] | null;
  } = {},
): ObjectiveCloseDecision {
  const rows = missions || [];
  if (!rows.length) {
    return { action: "none", why: "no machine_queue history — nothing to grade" };
  }
  const inflight = rows.find((m) =>
    (OPEN_MISSION_STATUSES as readonly string[]).includes(statusOf(m)),
  );
  if (inflight) {
    return { action: "none", why: "a machine_queue mission is still in flight" };
  }

  const missionIds = new Set(
    rows.map((m) => (m?.id != null ? String(m.id) : "")).filter(Boolean),
  );
  const passIds: string[] = [];
  for (const v of verdicts || []) {
    // Strict === true: a "true" string or 1 from a loose reader is not a PASS.
    if (v?.passed !== true) continue;
    const mid = v?.mission_id != null ? String(v.mission_id) : "";
    // A verdict for some OTHER objective's mission proves nothing here.
    if (!missionIds.has(mid)) continue;
    const vid = v?.id != null ? String(v.id) : "";
    if (vid) passIds.push(vid);
  }
  const plan = opts.plan && opts.plan.length ? opts.plan : null;
  if (plan) {
    /* Step-aware gate: the SAME reconstruction advance uses, so the two
     * decisions cannot disagree about where the plan stands. "achieved"
     * only when the pointer walked past the LAST step — i.e. every step,
     * in order, has a completed mission named by a PASS Verdict. */
    const progress = reconstructPlanProgress(plan, rows, verdicts);
    if (progress.next_step >= plan.length) {
      const attestation = closeAttestation(verdicts, progress.pass_verdict_ids, true);
      return {
        action: "close",
        to: "achieved",
        verdict_ids: progress.pass_verdict_ids,
        approval_id: null,
        why: attestation === "distinct_credential"
          ? `Closed on independent PASS Verdicts for all ${plan.length} plan steps, `
            + "the last step included."
          : `Closed on PASS Verdicts for all ${plan.length} plan steps, the last step included — `
            + WORKER_ATTESTED_CLOSE,
        attestation,
      };
    }
    // A PASS on an earlier step is progress, not completion. Fall through:
    // the failed path below still applies if the founder denies recovery.
  } else if (passIds.length) {
    const attestation = closeAttestation(verdicts, passIds, false);
    return {
      action: "close",
      to: "achieved",
      verdict_ids: passIds,
      approval_id: null,
      why: attestation === "distinct_credential"
        ? "Closed on an independent PASS Verdict for this objective's mission."
        : `Closed on a PASS Verdict for this objective's mission — ${WORKER_ATTESTED_CLOSE}`,
      attestation,
    };
  }

  const allTerminal = rows.every((m) =>
    (TERMINAL_MISSION_STATUSES as readonly string[]).includes(statusOf(m)),
  );
  if (!allTerminal) {
    // An unrecognized status is UNKNOWN. Grading it either way is a guess.
    return { action: "none", why: "a mission is in an unrecognized status — refuse to grade" };
  }

  const superAgent = (opts.answeredEscalations || []).filter((a) =>
    String(a?.pattern || "").startsWith(ESCALATION_PATTERN),
  );
  if (!superAgent.length) {
    return {
      action: "none",
      why: "no PASS Verdict and no answered recovery escalation — stays open for the founder",
    };
  }
  // Latest answer wins: deny-then-approve means the founder changed their
  // mind and wants another attempt; approve-then-deny means stop.
  superAgent.sort((a, b) => {
    const ta = Date.parse(String(a?.answered_at || a?.created_at || "")) || 0;
    const tb = Date.parse(String(b?.answered_at || b?.created_at || "")) || 0;
    return ta - tb;
  });
  const latest = superAgent[superAgent.length - 1];
  if (String(latest?.answer || "").trim().toLowerCase() !== "deny") {
    return {
      action: "none",
      why: "latest recovery escalation was not denied — the founder has not said stop",
    };
  }
  /* THEIR deny, not a deny (audit F65). A service token answers with
   * `answered_by` null, and the Twin and a policy answer as themselves; the
   * outcome below says "you denied", on a terminal state. The same rule
   * department-subscriptions.ts keeps for follow-ups: only "human" is them. */
  const deniedBy = String(latest?.answered_by ?? "").trim();
  if (deniedBy !== "human") {
    return {
      action: "none",
      why: `the recovery escalation was denied by ${deniedBy || "an unnamed credential"}, `
        + "not the founder — a machine's deny does not end their objective",
    };
  }
  const approvalId = latest?.id != null ? String(latest.id) : "";
  if (!approvalId) {
    return { action: "none", why: "denied escalation has no id — refuse an unevidenced close" };
  }
  return {
    action: "close",
    to: "failed",
    verdict_ids: [],
    approval_id: approvalId,
    why: plan
      ? "Recovery was exhausted and you denied another attempt; "
        + `the ${plan.length}-step plan was never verified through its last step.`
      : "Recovery was exhausted and you denied another attempt; no independent PASS Verdict exists.",
  };
}

/* ───────────────────────────────────────────────────────────────────────────
 * The cold-start bar.
 *
 * Measured on the live plane 2026-08-23: 138 of 172 machine_queue missions had
 * `done_when: null`. Not a bug in any one of them — it is what a cold start IS.
 * `inheritAdvanceFields` reads the bar off the PREVIOUS mission, and an
 * objective's first mission has no previous. So the founder writes an outcome,
 * advance enqueues it, and the mission goes out with nothing to prove. It can
 * be reported complete; it cannot be graded, and an ungraded mission never
 * closes the objective that spawned it.
 *
 * The base44 plane learned this weeks ago (`verifierFromRepository` in
 * base44/shared/super-agent.js). The live plane never did, and the live plane
 * is the one with founders on it.
 *
 * The bar comes from the repository as OBSERVED — language, package manager,
 * whether tests exist — written by the register/observe path into columns that
 * migration 20260822160000 added. Not from the objective's wording, which is a
 * wish, and not from a model's opinion about how this repo is probably tested.
 * No observation, or tests absent, means no bar: null, exactly as before. A
 * guess would be worse than nothing, because a wrong verifier fails work that
 * succeeded.
 * ───────────────────────────────────────────────────────────────────────── */

export type ObserveRepository = {
  id?: unknown;
  full_name?: unknown;
  language?: unknown;
  package_manager?: unknown;
  has_tests?: unknown;
};

export type ColdStartBar = {
  verifier: string;
  repository_id: string | null;
  full_name: string | null;
  /** What was actually seen, for the citation — never a conclusion. */
  observed: string[];
};

/**
 * A verifier this company can be held to, derived from a registered repository.
 *
 * Returns null rather than guessing. `has_tests !== true` is strict on purpose:
 * the column is nullable, and "we have not looked" is not "there are tests".
 */
export function verifierFromRepositoryEdge(
  repositories: ObserveRepository[] | null | undefined,
  vocabulary: readonly string[],
): ColdStartBar | null {
  for (const r of repositories || []) {
    if (!r || r.has_tests !== true) continue;
    const pm = String(r.package_manager || "").toLowerCase();
    const lang = String(r.language || "").toLowerCase();
    const observed: string[] = [];
    let verifier: string | null = null;

    if (pm === "npm") { verifier = "npm-test"; observed.push("npm"); }
    else if (pm === "pnpm") { verifier = "pnpm-test"; observed.push("pnpm"); }
    else if (pm === "yarn") { verifier = "yarn-test"; observed.push("yarn"); }
    else if (pm === "pip" || pm === "poetry") { verifier = "pytest"; observed.push(pm); }
    else if (lang === "rust") { verifier = "cargo-test"; observed.push("rust"); }
    else if (lang === "go") { verifier = "go-test"; observed.push("go"); }

    if (!verifier) continue;
    observed.push("tests present");
    /* The vocabulary is the ceiling. A name outside it makes the done_when gate
     * refuse, and that refusal would arrive far from this line. */
    if (!vocabulary.includes(verifier)) continue;
    return {
      verifier,
      repository_id: r.id != null && String(r.id) ? String(r.id) : null,
      full_name: r.full_name != null && String(r.full_name) ? String(r.full_name) : null,
      observed,
    };
  }
  return null;
}
