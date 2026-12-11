/**
 * Edge OS brief fields the React Company OS needs and `workspace` os/brief
 * currently omits (memory, policies, departments, truncation, hired headcount).
 *
 * Pure: already-loaded row arrays in → snapshot fields out. No I/O.
 * Wired into workspace `os` / `brief`.
 *
 * Honesty (THE-COMPANY.md §38 / honest-display.js):
 *   Unknown means Unknown. Unstaffed means Not staffed.
 *   PASS requires a Verdict row. Missing counts are omitted — never default 0.
 */
import { teamFromAgents } from "./os-snapshot.ts";
import { missionVerdictState } from "./verdict-evidence.ts";
import { verdictRowIsIndependentlyVerified } from "./verdict-write.ts";
import { sliceChars } from "./char-length.ts";

export const UNKNOWN = "Unknown";
export const NOT_STAFFED = "Not staffed";
export const UNVERIFIED = "UNVERIFIED";
export const HEADCOUNT_SOURCE = "hiredEmployees";

/** Caps the Edge loader already uses (or will pass). Truncation is vs these. */
export const OS_BRIEF_CAPS = Object.freeze({
  missions: 80,
  agents: 80,
  objectives: 40,
  approvals: 40,
  policies: 60,
  environments: 40,
  verdicts: 80,
});

/** How many precedent / outcome rows `organizationMemory` emits. */
export const MEMORY_PRECEDENT_CAP = 12;
export const MEMORY_OUTCOME_CAP = 6;
/** Org summary + precedent window + outcome window. */
export const MEMORY_ROW_CAP = 1 + MEMORY_PRECEDENT_CAP + MEMORY_OUTCOME_CAP;

/** Numbers, not the frozen literals: a caller may size a read to its rows. */
export type OsBriefCaps = { [K in keyof typeof OS_BRIEF_CAPS]: number };

/** Identity only — names and seats, never headcount. */
export const DEPARTMENT_IDENTITY = Object.freeze([
  { id: "ceo", name: "CEO Office", group: "leadership", suggested_roles: ["Chief of Staff", "Executive Assistant"] },
  { id: "founder-brand", name: "Founder Brand", group: "leadership", suggested_roles: ["Brand Strategist"] },
  { id: "engineering", name: "Engineering", group: "build", suggested_roles: ["Backend Engineer", "Frontend Engineer"] },
  { id: "product", name: "Product", group: "build", suggested_roles: ["Product Manager"] },
  { id: "design", name: "Design", group: "build", suggested_roles: ["UI Designer"] },
  { id: "research", name: "Research", group: "build", suggested_roles: ["Research Scientist"] },
  { id: "security", name: "Security", group: "build", suggested_roles: ["Security Engineer"] },
  { id: "marketing", name: "Marketing", group: "growth", suggested_roles: ["Growth Strategist"] },
  { id: "growth", name: "Growth", group: "growth", suggested_roles: ["Growth Lead"] },
  { id: "content", name: "Content Studio", group: "growth", suggested_roles: ["Technical Writer"] },
  { id: "social", name: "Social Media", group: "growth", suggested_roles: ["Social Media Manager"] },
  { id: "sales", name: "Sales", group: "growth", suggested_roles: ["Account Executive"] },
  { id: "cs", name: "Customer Operations", group: "growth", suggested_roles: ["CS Manager"] },
  { id: "finance", name: "Finance", group: "operations", suggested_roles: ["Finance Lead"] },
  { id: "legal", name: "Legal", group: "operations", suggested_roles: ["Legal Drafts"] },
  { id: "people", name: "People & Recruiting", group: "operations", suggested_roles: ["People Ops"] },
  { id: "analytics", name: "Analytics", group: "operations", suggested_roles: ["Analytics Lead"] },
  { id: "operations", name: "Operations", group: "operations", suggested_roles: ["Ops Manager"] },
]);

const DEPT_GROUP_LABELS: Record<string, string> = {
  leadership: "Leadership",
  build: "Build & Product",
  growth: "Growth & Revenue",
  operations: "Operations & Finance",
};

const POLICY_KIND_DESCRIBE: Record<string, (params: Record<string, unknown>) => string> = {
  ask_before_department: (p) => `Ask before starting work in ${p.department_id || "a department"}`,
  ask_before_repo: (p) => `Ask before starting work on ${p.repo || "a repository"}`,
  cap_attempts: (p) => `Ask after ${p.max_attempts} attempt(s) on a single step`,
  require_target: () => "Refuse to start an objective that states no target",
};

export type Row = Record<string, unknown>;

/**
 * A time window the caller asked for, and what it cost the answer.
 *
 * Two different things can shorten a list, and until 2026-08-30 the response
 * could only report one of them. `missions_truncated` meant "the cap bit" and
 * there was no window to bite — `window_hours` arrived on the wire from
 * `src/lib/os-api.js:72-78` and the handler never read it. Now that it is read,
 * a founder looking at eleven missions has to be able to tell "eleven is all of
 * them" from "eleven is what fits" from "eleven is what happened yesterday".
 */
export type OsBriefWindow = {
  /** Hours requested. `null` = no window; the list is all-time. */
  hours: number | null;
  /** ISO cutoff, or null when unwindowed. */
  since: string | null;
  /** Rows the window removed from the rows that were LOADED. */
  dropped: number;
  /**
   * Whether `dropped` is the whole story. False when the cap truncated first,
   * because then the reader never saw every row and the window's count is a
   * lower bound rather than a measurement.
   */
  exact: boolean;
};

export type OsBriefRows = {
  agents?: Row[] | null;
  missions?: Row[] | null;
  approvals?: Row[] | null;
  verdicts?: Row[] | null;
  policies?: Row[] | null;
  objectives?: Row[] | null;
  environments?: Row[] | null;
  caps?: Partial<OsBriefCaps>;
  /** Probe counts (cap+1 reads). When omitted, hitting the cap is treated as truncated. */
  probes?: Partial<Record<keyof OsBriefCaps, number>>;
  /** Time windows the caller asked for, per collection. */
  windows?: Partial<Record<keyof OsBriefCaps, OsBriefWindow>>;
};

/** Smallest and largest window this plane will honour, in hours. */
export const WINDOW_HOURS_MIN = 1;
export const WINDOW_HOURS_MAX = 8760;

export const WINDOW_HOURS_ERROR =
  `window_hours must be a number of hours between ${WINDOW_HOURS_MIN} and ${WINDOW_HOURS_MAX}`
  + " — omit it entirely for all time";

export type WindowDecision =
  | { ok: true; hours: number | null; since: string | null }
  | { ok: false; error: string };

/**
 * Read `window_hours` off a request body. Bounded, and LOUD about garbage.
 *
 * ABSENT MEANS ALL TIME, and that is the deliberate default rather than 24h.
 * Defaulting to a day would have silently narrowed every caller that never
 * asked for a window — `morning`'s clock, the CLI, an operator with curl — and
 * a reader that quietly stops returning rows nobody excluded is the same defect
 * as a count that quietly stops being measured. A caller that wants a day says
 * so; the React OS already does, on every poll.
 *
 * GARBAGE IS A 400, NOT A SHRUG. `window_hours: "yesterday"`, `0`, `-5`,
 * `NaN` or `{}` used to be accepted and thrown away, which is indistinguishable
 * on the wire from a window that was honoured. Booleans are refused before any
 * coercion happens, because `Number(true) === 1` sits exactly on
 * `WINDOW_HOURS_MIN` and would turn a type error into a real one-hour window.
 *
 * FRACTIONS ARE HONOURED ABOVE THE FLOOR, AND THE FLOOR IS ONE WHOLE HOUR.
 * This paragraph used to read "Fractions are allowed (0.5h is a real
 * question)", and the second half of that was never true: `WINDOW_HOURS_MIN`
 * is 1 and the check below is `n < WINDOW_HOURS_MIN`, so `0.5` gets the 400 —
 * the exact value the sentence offered as an example. `1.5` and `2.25` are
 * honoured; anything under an hour is not.
 *
 * The bound was kept and the sentence corrected, rather than the other way
 * round, for a reason `rowInWindow` makes concrete. `since` is computed from
 * THIS runtime's clock (`now`), and the rows are then matched against
 * `updated_at` / `created_at` written by Postgres on a different clock — with
 * two further fallbacks to `updated_date` / `created_date`, columns whose
 * granularity nothing in this file controls. That skew is UNMEASURED. At an
 * hour it is noise; at six minutes it would be a large fraction of the window,
 * and the answer would look precise while being decided by clock drift. A
 * sub-hour window is a real question this function cannot answer honestly, so
 * it refuses instead of pretending — a caller who wants the last ten minutes
 * should read the rows' own timestamps.
 *
 * If that skew is ever measured, lowering `WINDOW_HOURS_MIN` is the right
 * change and this paragraph must move with it. Note that
 * `supabase/test/a-window-nobody-asked-for-is-all-time.test.mjs` pins `0.5` as
 * REFUSED today and says so in its own comment; that assertion is to be
 * updated in the same change, never deleted.
 */
export function parseWindowHours(value: unknown, now: number = Date.now()): WindowDecision {
  if (value === undefined || value === null) return { ok: true, hours: null, since: null };
  let n: number;
  if (typeof value === "number") n = value;
  else if (typeof value === "string") n = Number(value.trim());
  else return { ok: false, error: WINDOW_HOURS_ERROR };
  if (!Number.isFinite(n) || n < WINDOW_HOURS_MIN || n > WINDOW_HOURS_MAX) {
    return { ok: false, error: WINDOW_HOURS_ERROR };
  }
  return { ok: true, hours: n, since: new Date(now - n * 3_600_000).toISOString() };
}

/**
 * Does this row fall inside the window? `updated_at` first, then `created_at`.
 *
 * The frozen plane asks the same question the same way — `missionsInWindow`
 * (base44/shared/os-brief.js:894-901) reads `closed_at || updated_date ||
 * created_date` — because the founder's question is "what MOVED yesterday", not
 * "what was created yesterday". A mission opened last week and finished last
 * night is exactly what the user is looking for.
 */
export function rowInWindow(row: Row, sinceIso: string | null): boolean {
  if (!sinceIso) return true;
  const since = Date.parse(sinceIso);
  if (!Number.isFinite(since)) return true;
  for (const key of ["updated_at", "updated_date", "created_at", "created_date"]) {
    const t = Date.parse(String(row[key] ?? ""));
    if (Number.isFinite(t) && t >= since) return true;
  }
  return false;
}

/**
 * Statuses a mission is still open in. A row in one of these is part of what
 * the company is doing NOW, however long ago it last moved.
 */
export const WORK_WINDOW_OPEN_STATUSES = Object.freeze([
  "running",
  "claimed",
  "verifying",
  "awaiting_approval",
]);

/**
 * THE ROSTER THE BRIEF READS: LIVE EMPLOYEES FIRST, THEN ONLY THE ARCHIVED
 * ROWS A LOADED MISSION STILL NAMES.
 *
 * Until 2026-09-28 the agents read was `select * … limit(80)` with no order
 * and no status filter, so archived rows — retired employees, failed hires —
 * took slots in the cap. Measured the same day: 44 retired "Smoke Hire" rows
 * on one workspace. At 80 archived rows a real, live employee could fall off
 * the end of the read, and the Employees view would say nobody was hired.
 *
 * The handler now reads the live rows on their own (`status <> 'archived'`,
 * cap + 1, so truncation is a measurement), and then — by id, bounded by the
 * missions already in hand — the rows those missions name that the live read
 * did not return. A retired employee's mission card keeps their name; a retired
 * employee nobody's mission names costs the brief nothing.
 */
export function missionAgentIdsToResolve(
  missions: Row[] | null | undefined,
  haveIds: Iterable<string>,
): string[] {
  const have = new Set([...haveIds].map(String));
  const out: string[] = [];
  for (const m of missions || []) {
    const id = m?.agent_id ? String(m.agent_id) : "";
    if (!id || have.has(id)) continue;
    have.add(id);
    out.push(id);
  }
  return out;
}

/**
 * Live rows (capped) first, then the named rows the live read did not return.
 * `probe` is the live read's own length — the cap + 1 read — so
 * `agents_truncated` says whether LIVE employees were cut, never whether
 * archived ones were.
 */
export function briefAgentRows(opts: {
  live: Row[] | null | undefined;
  named?: Row[] | null;
  cap?: number;
}): { rows: Row[]; probe: number } {
  const cap = opts.cap ?? OS_BRIEF_CAPS.agents;
  const live = opts.live || [];
  const rows = live.slice(0, cap);
  const seen = new Set(rows.map((r) => String(r?.id)));
  for (const r of opts.named || []) {
    const id = String(r?.id);
    if (!r || seen.has(id)) continue;
    seen.add(id);
    rows.push(r);
  }
  return { rows, probe: live.length };
}

/**
 * Mission ids that an UNANSWERED approval is asking about, in first-seen order.
 * An approval with no mission id (billing, workspace-level) names nothing.
 */
export function openApprovalMissionIds(approvals: Row[] | null | undefined): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const a of approvals || []) {
    if (!a || a.answered === true) continue;
    const id = a.mission_id == null ? "" : String(a.mission_id).trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/**
 * The missions the Work window shows for a time window.
 *
 * WHY NOT `rowInWindow` ALONE. The window asks "what moved since X", and a
 * mission that went SILENT is exactly the one that did not move — its
 * `updated_at` is as old as its last check-in. Measured 2026-09-28: Needs You
 * asked them to stop "a mission [that] has been running for 8445 minutes", and
 * the Work window beside it, windowed to the last day, did not contain that
 * mission at all. The user was asked to act on work the screen hid from them.
 *
 * So two kinds of row are pinned inside any window:
 *   · every mission still open (WORK_WINDOW_OPEN_STATUSES) — in flight is in
 *     flight whatever the window says, the same rule `missions_in_flight` uses;
 *   · every mission an unanswered approval names — a question on screen must
 *     be about something on screen.
 * No window (`sinceIso` null) keeps everything, exactly as before.
 */
export function missionsForWorkWindow(
  missions: Row[] | null | undefined,
  sinceIso: string | null,
  approvals?: Row[] | null,
): Row[] {
  const rows = missions || [];
  if (!sinceIso) return rows.slice();
  const pinned = new Set(openApprovalMissionIds(approvals));
  return rows.filter((m) => (
    rowInWindow(m, sinceIso)
    || WORK_WINDOW_OPEN_STATUSES.includes(String(m?.status || ""))
    || (m?.id != null && pinned.has(String(m.id)))
  ));
}

function loaded(rows: OsBriefRows, key: keyof OsBriefRows): Row[] | undefined {
  if (!Object.prototype.hasOwnProperty.call(rows, key)) return undefined;
  const v = rows[key];
  if (!Array.isArray(v)) return undefined;
  return v as Row[];
}

function real(v: unknown): string | null {
  const s = typeof v === "string" ? v.trim() : "";
  return s ? s : null;
}

function pair(value: unknown, source: unknown): [string | null, string | null] {
  const v = real(value);
  const s = real(source);
  return v && s ? [v, s] : [null, null];
}

/**
 * Real hired employees. Executor-derived cards (a mission ran, so a name
 * appeared) are not staff — same gate as src/lib/honest-display.js.
 */
export function hiredEmployees(employees: Row[] | null | undefined, departmentId?: string | null): Row[] {
  return (employees || []).filter((e) => (
    e
    && e.hired === true
    && typeof e.agent_id === "string"
    && e.agent_id.length > 0
    && (departmentId == null || e.department_id === departmentId)
  ));
}

export function memoryProvenance(fields: {
  formed_at?: unknown;
  formed_at_field?: unknown;
  decided_by?: unknown;
  decided_by_field?: unknown;
  source_type?: unknown;
  source_id?: unknown;
  mission_id?: unknown;
} = {}) {
  const [formedAt, formedAtSource] = pair(fields.formed_at, fields.formed_at_field);
  const [decidedBy, decidedBySource] = pair(fields.decided_by, fields.decided_by_field);
  const [sourceId, sourceType] = pair(fields.source_id, fields.source_type);
  return {
    formed_at: formedAt,
    formed_at_source: formedAtSource,
    decided_by: decidedBy,
    decided_by_source: decidedBySource,
    source_type: sourceType,
    source_id: sourceId,
    mission_id: real(fields.mission_id),
  };
}

function missionLoopFailed(mission: Row | null | undefined): boolean {
  const status = String(mission?.status || "").toLowerCase();
  return status === "failed" || status === "cancelled";
}

/**
 * The verdict word a row carries, or null for the rows that carry none.
 *
 * The closed four and nothing else — a word outside them is not interpreted,
 * and UNVERIFIED is not among them because it is derived from a missing row and
 * must never be spellable by a stored one. `_shared/verdict-evidence.ts` holds
 * the same rule for the mission page; this copy exists because that module and
 * this one deliberately share no imports.
 */
function verdictWord(
  verdict: Row | null | undefined,
): "PASS" | "FAIL" | "INCONCLUSIVE" | "ABANDONED" | null {
  const word = typeof verdict?.verdict === "string" ? verdict.verdict.trim().toUpperCase() : "";
  return word === "PASS" || word === "FAIL" || word === "INCONCLUSIVE" || word === "ABANDONED"
    ? word
    : null;
}

/**
 * A BOUND PASS, AND WHETHER IT MAY BE CALLED VERIFIED (audit v2 F4).
 *
 * A PASS whose verdict step the worker's own credential wrote — today's
 * one-token `morning` wire, and also the forgery the audit measured, a step
 * that merely NAMES `independent-verifier` — is still a PASS, and is not
 * `verified`. `worker_attested` carries the difference out the same way
 * `loop_failed` and `unbound` do: `verdict_label` stays PASS, so every reader
 * keyed on the word keeps its meaning, and `verifiedLine` says which PASS it is.
 * Only `verdictRowIsIndependentlyVerified` may make it `verified: true`.
 */
function passGrade(verdict: Row) {
  if (!verdictRowIsIndependentlyVerified(verdict)) {
    return {
      verified: false,
      verdict_label: "PASS",
      verdict_source: "verdict" as const,
      worker_attested: true as const,
    };
  }
  return { verified: true, verdict_label: "PASS", verdict_source: "verdict" as const };
}

/**
 * PASS/FAIL only from a Verdict row. status=completed is the worker's own report.
 * A passing Verdict on a failed/cancelled mission is the isolate's grade of the
 * contract — not walk-away success (§21). `verified` stays false; the line must
 * not be a lone PASS.
 */
export function gradeMission(mission: Row | null | undefined, verdict: Row | null | undefined) {
  const unbound = verdict && (
    verdict.unbound === true
    || verdict.ledger_unbound === true
    || String(verdict.binding || "") === "unbound"
  );
  /* AN UNBOUND VERDICT IS NOT A FAILED MISSION.
   *
   * `decideVerdictRow` writes `passed = independentPassed && !unbound`, so a
   * mission whose LOCAL VERIFIER PASSED, closed with no signed ledger head,
   * lands here as `{ passed: false, unbound: true }`. That row is right. This
   * function read only the first of the two fields — `passed === false` was the
   * branch above the `unbound` it had already computed — and printed FAIL, the
   * same word it prints for work that ran its checks and failed them. The
   * founder was told their mission failed. It did not; the chain behind it did.
   *
   * UNVERIFIED covers both unbound cases on purpose. Past the binding failure
   * the row cannot say which one happened: "verifier said FAIL" and "verifier
   * said PASS and nothing binds it" are the same `passed: false`. FAIL there
   * would be a claim about work nothing can be shown about — the same
   * over-claim as PASS, pointed the other way.
   *
   * `verified: false` and `verdict_source: "verdict"`, not the no-verdict
   * shape below: a verifier DID run and a row exists. This is a measured
   * not-verified, which is a different thing from nobody having looked.
   *
   * `formatMissionReport` (src/lib/employee-work-order.js) has always asked
   * about `unbound` before `passed` and said "could not bind the ledger". Two
   * surfaces read one row; only this one was wrong. */
  if (verdict && unbound) {
    return {
      verified: false,
      verdict_label: UNVERIFIED,
      verdict_source: "verdict" as const,
      unbound: true as const,
    };
  }
  /* AND AN INCONCLUSIVE VERDICT IS NOT A FAILED MISSION EITHER.
   *
   * 2026-08-31: `verdicts` carries the verifier's own word now, and `passed` is
   * `verdict === "PASS"` by construction — so a verifier that honestly reported
   * INCONCLUSIVE, or an attempt that was ABANDONED, reaches the FAIL branch
   * below as `passed:false` and the Brief would print the same word it prints
   * for work that ran its checks and failed them. That is the defect the block
   * above was written for, arriving through the other door. Same answer, and
   * the same shape: not verified, known to be, and a row is the source.
   *
   * Rows written before the column existed carry no word, `verdictWord` is null
   * for them, and their line is byte-for-byte what it was. */
  const word = verdictWord(verdict);
  /* AND THE WORD ITSELF IS CARRIED OUT, BECAUSE THE LABEL CANNOT HOLD IT.
   *
   * 2026-08-31, second pass. `verdict_label` is UNVERIFIED for both of these
   * words and for a mission nobody graded at all — three different facts, one
   * word, deliberately. That collapse is what left `verifiedLine` with nothing
   * to branch on: it saw UNVERIFIED with no `unbound` flag, matched neither
   * PASS nor FAIL, and returned null. Null is not a quieter version of the
   * truth here — `overnightItemsFromMissionCards` (src/lib/brief-overnight.js)
   * keys its whitelist off the exact returned string, so null DELETED the
   * mission from the founder's Daily Brief. A verdict word that renders as
   * nothing is worse than one that renders wrong, because nobody can see it to
   * complain.
   *
   * `verdict_word` is ADDITIVE and downward-only. `verified`, `verdict_label`
   * and `verdict_source` are byte-for-byte what they were on this branch, so
   * every existing reader is untouched; and the field can only ever hold
   * INCONCLUSIVE or ABANDONED, so no reader can mint a PASS out of it. */
  if (verdict && (word === "INCONCLUSIVE" || word === "ABANDONED")) {
    return {
      verified: false,
      verdict_label: UNVERIFIED,
      verdict_source: "verdict" as const,
      verdict_word: word,
    };
  }
  if (verdict && verdict.passed === false) {
    return { verified: false, verdict_label: "FAIL", verdict_source: "verdict" as const };
  }
  if (verdict && verdict.passed === true && !unbound) {
    if (missionLoopFailed(mission)) {
      return {
        verified: false,
        verdict_label: "PASS",
        verdict_source: "verdict" as const,
        loop_failed: true as const,
      };
    }
    return passGrade(verdict);
  }
  /* THE WORD WHERE THERE IS NO FLAG, AND THE SILENCE IT PREVENTS.
   *
   * 2026-08-31, third pass, and this one is about a column that has not been
   * dropped yet. Migration 20260901090000 keeps `passed` for one release and a
   * later migration drops it "once the readers have moved". THIS WAS ONE OF THE
   * READERS THAT HAD NOT MOVED: with the column gone, a row reading
   * `{verdict: "PASS"}` matched neither `passed === false` nor `passed === true`
   * and fell to the no-verdict shape below — `verdict_source: null`, so
   * `verifiedLine` returns null, so `OVERNIGHT_LABELS`
   * (src/lib/brief-overnight.js:64) has no key for it and the card DROPS OUT OF
   * THE DAILY BRIEF. Every passing mission in the company, silently, on the day
   * the column goes. Measured by executing that future, not reasoned about.
   *
   * A GAP-FILL, NOT A PROMOTION, and the guards are what make that true rather
   * than asserted: `passed !== false` on the PASS branch and `passed !== true`
   * on the FAIL branch, so a word may speak only where the flag is ABSENT and
   * can never overturn a recorded one. `verdicts_passed_agrees_with_verdict`
   * holds `(verdict = 'PASS') = passed` in the database today, so neither branch
   * is reachable by any live row and every existing card is byte-for-byte what
   * it was. `missionVerdictState` moved in the same edit and by the same rule,
   * so the two halves of every card still agree.
   *
   * The unbound check above still runs first and still wins, and
   * INCONCLUSIVE/ABANDONED are still handled above this, so nothing here can
   * turn an undecided row into a grade. */
  if (verdict && word === "PASS" && verdict.passed !== false && !unbound) {
    if (missionLoopFailed(mission)) {
      return {
        verified: false,
        verdict_label: "PASS",
        verdict_source: "verdict" as const,
        loop_failed: true as const,
      };
    }
    return passGrade(verdict);
  }
  if (verdict && word === "FAIL" && verdict.passed !== true) {
    return { verified: false, verdict_label: "FAIL", verdict_source: "verdict" as const };
  }
  return {
    verified: null as boolean | null,
    verdict_label: UNVERIFIED,
    verdict_source: null as string | null,
    mission_id: mission?.id ?? null,
  };
}

function latestVerdict(verdicts: Row[], missionId: unknown): Row | null {
  const id = missionId ? String(missionId) : "";
  if (!id) return null;
  const series = verdicts.filter((v) => String(v.mission_id || "") === id);
  if (!series.length) return null;
  series.sort((a, b) => Number(a.attempt || 0) - Number(b.attempt || 0));
  return series[series.length - 1];
}

export function publicPolicy(row: Row) {
  const params = row.params && typeof row.params === "object" && !Array.isArray(row.params)
    ? row.params as Row
    : {};
  const describe = POLICY_KIND_DESCRIBE[String(row.kind || "")];
  return {
    id: row.id,
    kind: row.kind,
    params,
    note: row.note || null,
    status: row.status || "active",
    created_by: row.created_by || null,
    created_date: row.created_date || row.created_at || null,
    retired_at: row.retired_at || null,
    description: describe ? describe(params) : (real(row.note) || real(row.kind) || UNKNOWN),
  };
}

/**
 * Who a Precedent row says answered. Only `answered_by: "human"` is them; the
 * others are machine writers (settle_approval's declared default or the Twin,
 * cancel_objective, a service token through `answer`), and "You answered"
 * over one of those is a decision the user never made.
 */
function precedentAnswerLine(a: Row): string | null {
  if (a.answer == null) return null;
  const said = `"${a.answer}"`;
  if (a.answered_by === "human") return `You answered ${said}.`;
  if (a.answered_by === "policy") return `The declared default applied ${said}.`;
  if (a.answered_by === "twin") return `The Twin answered ${said}.`;
  return `A machine credential answered ${said} (who: UNKNOWN).`;
}

export function organizationMemory(approvals: Row[], objectives: Row[] = []) {
  const answered = approvals.filter((a) => a.answered);
  const human = answered.filter((a) => a.answered_by === "human");
  const memories: Row[] = [];

  if (human.length) {
    const newest = human.reduce((best, a) => {
      const bt = Date.parse(String(best.answered_at || best.created_at || best.created_date || "")) || 0;
      const at = Date.parse(String(a.answered_at || a.created_at || a.created_date || "")) || 0;
      return at > bt ? a : best;
    }, human[0]);
    const formedField = newest.answered_at ? "Approval.answered_at"
      : newest.created_at ? "Approval.created_at"
        : newest.created_date ? "Approval.created_date"
          : null;
    memories.push({
      type: "Organization",
      title: "Your company remembers how it decides",
      description: `${human.length} founder decision${human.length === 1 ? "" : "s"} folded into the Twin.`,
      stat: `${human.length} founder decisions logged`,
      confident: true,
      citations: [{ type: "precedent_fold", count: human.length, source: "approvals" }],
      provenance: memoryProvenance({
        formed_at: newest.answered_at || newest.created_at || newest.created_date || null,
        formed_at_field: formedField,
        decided_by: newest.answered_by_email || null,
        decided_by_field: newest.answered_by_email ? "Approval.answered_by_email" : null,
        source_type: "approval",
        source_id: newest.id || null,
        mission_id: newest.mission_id || null,
      }),
    });
  }

  for (const a of answered.slice(0, MEMORY_PRECEDENT_CAP)) {
    const formedField = a.answered_at ? "Approval.answered_at"
      : a.created_at ? "Approval.created_at"
        : a.created_date ? "Approval.created_date"
          : null;
    memories.push({
      type: "Precedent",
      title: real(a.question) || (a.answered_by === "human" ? "A founder decision" : "A decision"),
      description: precedentAnswerLine(a),
      stat: null,
      confident: false,
      citations: [{ type: "approval", id: a.id }],
      provenance: memoryProvenance({
        formed_at: a.answered_at || a.created_at || a.created_date || null,
        formed_at_field: formedField,
        decided_by: a.answered_by_email || null,
        decided_by_field: a.answered_by_email ? "Approval.answered_by_email" : null,
        source_type: "approval",
        source_id: a.id || null,
        mission_id: a.mission_id || null,
      }),
    });
  }

  const proven = provenObjectives(objectives);
  for (const o of proven.slice(0, MEMORY_OUTCOME_CAP)) {
    const cited = verdictCitations(o);
    const formed = outcomeFormedAt(o);
    const attestation = outcomeAttestation(o);
    const independent = attestation === "distinct_credential";
    const statement = sliceChars(String(o.statement || o.title || "an objective"), 80);
    memories.unshift({
      type: independent ? "Outcome verified" : "Outcome achieved",
      title: independent
        ? `"${statement}" was achieved and independently verified`
        : attestation === "worker_attested"
          ? `"${statement}" was achieved on a worker-attested PASS`
          : `"${statement}" was achieved; who vouched for its PASS was not recorded`,
      description: o.outcome_summary ? String(o.outcome_summary) : null,
      /* Counts the verdict rows this objective cites — not "missions", which
       * this payload does not carry per verdict and must not be inferred. */
      stat: `${cited.length} verdict${cited.length === 1 ? "" : "s"} on file`,
      /* Earned memory only when something other than the worker vouched. */
      confident: independent,
      citations: cited.map((v) => ({ type: "verdict", id: v.id, mission_id: v.mission_id })),
      provenance: memoryProvenance({
        formed_at: formed.at,
        formed_at_field: formed.field,
        decided_by: null,
        source_type: "verdict",
        source_id: cited[0]?.id || null,
        mission_id: cited[0]?.mission_id || null,
      }),
    });
  }

  return memories;
}

type VerdictCitation = { id: string; mission_id: string | null };

/**
 * The verdict ids an achieved objective ACTUALLY carries.
 *
 * The live close path (workspace `advance` → observeObjectiveClose) writes
 * `outcome_evidence` — an OBJECT `{ verdict_ids, approval_id, closed_by,
 * closed_at }` (migration 20260821090000_objective_terminal_close.sql, and
 * workspace/index.ts is its only writer). Until 2026-08-21 this file demanded
 * `o.evidence`, an ARRAY of `{ type: "verdict", id }` rows — a column no
 * migration created and no writer wrote — so the "Outcome verified" branch
 * above could NEVER fire, including for the first objective genuinely achieved
 * live that same day. Now it reads the shape the plane writes.
 *
 * §21: a memory row may only cite a verdict that exists in the payload it
 * derived from. An id out of `verdict_ids` is exactly that; a missing or empty
 * list is NO memory, never a softer claim. `mission_id` stays null — the
 * object shape does not carry one per verdict, and inferring it would be
 * the fiction the law names.
 */
function verdictCitations(o: Row): VerdictCitation[] {
  const oe = o.outcome_evidence;
  if (!oe || typeof oe !== "object" || Array.isArray(oe)) return [];
  const ids = (oe as Row).verdict_ids;
  if (!Array.isArray(ids)) return [];
  return ids
    .map((id) => real(id))
    .filter((id): id is string => id !== null)
    .map((id) => ({ id, mission_id: null }));
}

/**
 * When the outcome memory formed, with the field that says so.
 *
 * `outcome_evidence.closed_at` is the moment the close was written; a bare
 * `objectives.closed_at` column does not exist and is not read. Without the
 * object, `updated_at` is the honest fallback — and no time at all is Unknown
 * (memoryProvenance nulls the pair rather than inventing a clock).
 */
function outcomeFormedAt(o: Row): { at: string | null; field: string | null } {
  const oe = o.outcome_evidence && typeof o.outcome_evidence === "object" && !Array.isArray(o.outcome_evidence)
    ? o.outcome_evidence as Row
    : {};
  const closedAt = real(oe.closed_at);
  if (closedAt) return { at: closedAt, field: "Objective.outcome_evidence.closed_at" };
  const updatedAt = real(o.updated_at);
  if (updatedAt) return { at: updatedAt, field: "Objective.updated_at" };
  return { at: null, field: null };
}

/**
 * Who vouched for the PASS the close that achieved this objective rests on
 * (audit v2 F4): `outcome_evidence.attestation`, which the close writes from
 * the verdict rows it cites (`observeObjectiveClose`). Only
 * "distinct_credential" may be called independently verified. A close written
 * before the field existed carries none — NOT RECORDED, which is neither
 * independent nor known to be worker-attested, and the title says which.
 */
function outcomeAttestation(o: Row): "distinct_credential" | "worker_attested" | null {
  const oe = o.outcome_evidence;
  if (!oe || typeof oe !== "object" || Array.isArray(oe)) return null;
  const word = (oe as Row).attestation;
  return word === "distinct_credential" || word === "worker_attested" ? word : null;
}

function provenObjectives(objectives: Row[]): Row[] {
  return objectives.filter((o) => o.status === "achieved" && verdictCitations(o).length > 0);
}

/** True when organizationMemory sliced the loaded window. */
export function memoryWindowTruncated(approvals: Row[], objectives: Row[] = []): boolean {
  const answered = approvals.filter((a) => a.answered);
  return answered.length > MEMORY_PRECEDENT_CAP
    || provenObjectives(objectives).length > MEMORY_OUTCOME_CAP;
}

/** Flags for a loaded memory collection. Omitted memory must not emit these. */
export function memoryTruncationFlags(opts: {
  memory: Row[];
  approvalsTruncated?: boolean;
  windowTruncated?: boolean;
  /** The objectives read failed: no "Outcome verified" row could be built. */
  objectivesUnread?: boolean;
}) {
  return {
    memory_loaded: opts.memory.length,
    memory_cap: MEMORY_ROW_CAP,
    memory_truncated: Boolean(opts.approvalsTruncated) || Boolean(opts.windowTruncated),
    /* PARTIAL, not truncated and not empty (audit F174). The precedents are
     * all here; the verified outcomes were never read, so `[]` would read as
     * "no earned memory" over an achieved objective nobody looked at. */
    memory_partial: Boolean(opts.objectivesUnread),
  };
}

/**
 * THE DEPARTMENT LIST IS AN IDENTITY. `staffed` IS A MEASUREMENT OF THE ROSTER.
 *
 * `DEPARTMENT_IDENTITY` is a constant in this file — eighteen departments that
 * exist whether or not a single row was ever read. `staffed` is not: it is a
 * fact about the `agents` table, and it can only be stated when that table was
 * actually read.
 *
 * `opts.team` therefore carries THREE states, and `|| []` collapsed two of them:
 *
 *   an array with rows   the roster was read and has people      → measure
 *   `[]`                 the roster was read and is empty        → measure (0)
 *   `undefined`          THE ROSTER READ FAILED                  → Unknown
 *
 * The producer above (`workspace/index.ts:6477`) is careful — `if (!agentsErr)
 * snapRows.agents = agents || [];` omits the key on an error and still answers
 * 200 — and this function threw that care away, building all eighteen
 * departments off an empty fallback roster and then stamping
 * `staffed_source: HEADCOUNT_SOURCE` beside the resulting zero. A named source
 * on a number nobody measured is worse than an unsourced number: it is the
 * shape a reader is taught to trust.
 *
 * On an unread roster every roster-derived field is now `null` and NO source is
 * named — `staffed`, `staffed_count`, `totals.staffed` — and `agents` is
 * omitted entirely rather than sent as `[]`, the same omit-don't-empty-claim
 * rule this module's own header states. `roster_read: false` says it once, in
 * one place, so a screen does not have to infer absence from a missing key.
 *
 * The identity, the group labels and `mission_count` (which is derived from the
 * MISSIONS read, not the roster) all survive, because a failed roster read is
 * no reason to hide the department list from the Hire panel.
 */
export function departmentsFromRows(opts: {
  team?: Row[];
  missions?: Row[];
}) {
  /* An ARRAY is a read. Anything else — undefined, null — is not. */
  const rosterRead = Array.isArray(opts.team);
  const team = rosterRead ? (opts.team as Row[]) : [];
  const missionsLoaded = opts.missions;
  const hired = hiredEmployees(team);

  const departments = DEPARTMENT_IDENTITY.map((meta) => {
    const staff = hiredEmployees(hired, meta.id);
    const staffed = rosterRead ? staff.length > 0 : null;
    const deptMissions = Array.isArray(missionsLoaded)
      ? missionsLoaded.filter((m) => {
        const aid = m.agent_id ? String(m.agent_id) : "";
        if (aid && staff.some((e) => e.agent_id === aid)) return true;
        return m.department_id === meta.id;
      })
      : undefined;

    return {
      id: meta.id,
      name: meta.name,
      group: meta.group,
      suggested_roles: meta.suggested_roles,
      staffed,
      staffed_source: rosterRead ? HEADCOUNT_SOURCE : null,
      /* Omitted, not `[]` — an unread roster has no employees to list and
       * an empty list is a claim that it has none. */
      ...(rosterRead ? { agents: staff } : {}),
      headline: rosterRead ? (staffed ? `${staff.length} hired` : NOT_STAFFED) : null,
      health: null,
      health_source: null,
      ...(Array.isArray(deptMissions) ? {
        mission_ids: deptMissions.map((m) => m.id).filter(Boolean),
        mission_count: deptMissions.length,
        mission_count_source: "missions",
      } : {}),
    };
  });

  const groupIds = [...new Set(DEPARTMENT_IDENTITY.map((d) => d.group))];
  const groups = groupIds.map((id) => {
    const members = departments.filter((d) => d.group === id);
    return {
      id,
      label: DEPT_GROUP_LABELS[id] || id,
      department_ids: members.map((d) => d.id),
      staffed_count: rosterRead ? members.filter((d) => d.staffed).length : null,
      staffed_count_source: rosterRead ? HEADCOUNT_SOURCE : null,
    };
  });

  return {
    departments,
    groups,
    /* The one field that says whether ANY `staffed` on this payload is a
     * measurement. A screen reads this instead of guessing from a null. */
    roster_read: rosterRead,
    totals: {
      departments: departments.length,
      staffed: rosterRead ? departments.filter((d) => d.staffed).length : null,
      staffed_source: rosterRead ? HEADCOUNT_SOURCE : null,
      roster_read: rosterRead,
    },
  };
}

function truncationFlag(loadedCount: number, cap: number, probe?: number): boolean {
  if (typeof probe === "number" && Number.isFinite(probe)) return probe > cap;
  return loadedCount >= cap;
}

/**
 * `${key}_truncated` keeps meaning exactly what every existing reader already
 * takes it to mean: THE CAP BIT. A window is a second, independent scissors, so
 * it gets its own fields and its own name in `${key}_truncated_by` rather than
 * being folded into a boolean that would then answer two questions with one bit
 * — which is how "the count prints; the window does not" became true in the
 * first place (DailyBriefView.jsx:190-195).
 */
export function dataLimitsFromLoaded(opts: {
  loaded: Partial<Record<keyof OsBriefCaps, number>>;
  caps: OsBriefCaps;
  probes?: OsBriefRows["probes"];
  windows?: OsBriefRows["windows"];
}) {
  const limits: Record<string, unknown> = {};
  for (const key of Object.keys(opts.caps) as (keyof OsBriefCaps)[]) {
    if (opts.loaded[key] == null) continue;
    const n = opts.loaded[key] as number;
    const cap = opts.caps[key];
    const capTruncated = truncationFlag(n, cap, opts.probes?.[key]);
    limits[`${key}_cap`] = cap;
    limits[`${key}_loaded`] = n;
    limits[`${key}_truncated`] = capTruncated;

    const w = opts.windows?.[key];
    const windowTruncated = !!(w && w.hours != null && w.dropped > 0);
    if (w) {
      limits[`${key}_window_hours`] = w.hours;
      limits[`${key}_window_since`] = w.since;
      limits[`${key}_window_truncated`] = windowTruncated;
      limits[`${key}_window_dropped`] = w.dropped;
      /* Whether the window's own count is a measurement or a floor. It is a
       * measurement only when the cap did NOT bite, because only then did the
       * reader see every row there was to exclude. */
      limits[`${key}_window_exact`] = w.exact;
    }
    /* One place that names every scissors that actually cut. `[]` is the
     * honest answer for a complete list, and it is not the same sentence as
     * "we did not check". */
    limits[`${key}_truncated_by`] = [
      ...(windowTruncated ? ["window"] : []),
      ...(capTruncated ? ["cap"] : []),
    ];
  }
  return limits;
}

/**
 * The two lines for the words that are neither a pass nor a failure.
 *
 * Named constants and not literals, because they are an INTERFACE. The Daily
 * Brief's whitelist (`OVERNIGHT_LABELS`, src/lib/brief-overnight.js) keys off
 * the exact string this function returns, and a one-character disagreement
 * between the two sides does not degrade the row — it removes it.
 *
 * The wording is bounded by what the row actually says. INCONCLUSIVE is the
 * verifier's own report that it could not decide (`verdict-evidence.ts`:
 * "The row carries the verifier's own INCONCLUSIVE. It could not decide.");
 * ABANDONED is the attempt stopping ("the attempt stopped, the work was not
 * graded"). Neither line carries a number, a percentage, or a confidence word,
 * because nothing measured one — §38.
 */
export const VERIFIED_LINE_INCONCLUSIVE = "INCONCLUSIVE · verifier could not decide";
export const VERIFIED_LINE_ABANDONED = "ABANDONED · attempt stopped";
/**
 * A PASS no credential separate from the worker's vouches for (audit v2 F4).
 * Same compound shape as "PASS · failed": the word, then which PASS it is.
 */
export const VERIFIED_LINE_WORKER_ATTESTED = "PASS · worker-attested";

export function verifiedLine(grade: ReturnType<typeof gradeMission>): string | null {
  if (!grade.verdict_source) return null;
  if ("loop_failed" in grade && grade.loop_failed) return "PASS · failed";
  /* Same compound shape as "PASS · failed", for the same reason: one word
   * cannot carry both halves. Printed rather than left blank, because a blank
   * line here reads exactly like a mission nobody verified — and this one was
   * verified, by a runtime whose chain the cloud could not bind. Trading the
   * FAIL this used to print for a silence would not have been a fix. */
  if ("unbound" in grade && grade.unbound) return `${UNVERIFIED} · ledger not bound`;
  if ("worker_attested" in grade && grade.worker_attested) return VERIFIED_LINE_WORKER_ATTESTED;
  /* THE SILENCE THIS FUNCTION USED TO EMIT, AND WHY IT WAS THE WORST OF THE
   * THREE ANSWERS AVAILABLE.
   *
   * 2026-08-31. A bound, word-carrying INCONCLUSIVE or ABANDONED reached the
   * bottom of this function and returned null: it is not PASS, it is not FAIL,
   * and its `unbound` flag is false because the chain bound perfectly well —
   * the VERIFIER, not the ledger, is what could not decide. Null then met
   * `OVERNIGHT_LABELS` in src/lib/brief-overnight.js, which has no entry for
   * it, and the card was skipped. A mission ran overnight, a verifier honestly
   * reported that it could not measure the result, and the founder's morning
   * brief showed nothing at all — not a warning, not an unknown, nothing. The
   * one case the user most needs to look at is the one case the product hid. That
   * is worse than printing FAIL, which at least appears and can be argued
   * with: a verdict word that renders as nothing is worse than one that
   * renders wrong, because nobody can see it to complain.
   *
   * DOWNWARD-ONLY, like every branch above it. These two lines can be reached
   * only from `gradeMission`'s `verdict_word`, which holds nothing but
   * INCONCLUSIVE or ABANDONED, so no stored word can mint a PASS here — the
   * same rule `decideVerdictRow` and `missionVerdictState` already hold.
   *
   * ABANDONED gets its own line rather than being folded into the INCONCLUSIVE
   * one. `missionVerdictState` folds them because `VERDICT_STATES` has four
   * members and ABANDONED is not one of them; this function has no such enum
   * to satisfy, it prints a sentence, and "the verifier could not decide" is
   * not what happened when the attempt stopped before anything graded it. */
  if ("verdict_word" in grade && grade.verdict_word === "INCONCLUSIVE") {
    return VERIFIED_LINE_INCONCLUSIVE;
  }
  if ("verdict_word" in grade && grade.verdict_word === "ABANDONED") {
    return VERIFIED_LINE_ABANDONED;
  }
  if (grade.verdict_label === "PASS" || grade.verdict_label === "FAIL") return grade.verdict_label;
  return null;
}

/**
 * Sources that are ledger accounting identity — not the worker's self-report.
 * Agent `cost` / `claimed_cost` / `requested_model` never qualify.
 */
export const LEDGER_COST_SOURCE = "ledger";
export const ACCOUNTING_IDENTITY_SOURCE = "accounting_identity";
export const LEDGER_COST_SOURCES = Object.freeze([
  LEDGER_COST_SOURCE,
  ACCOUNTING_IDENTITY_SOURCE,
  "ParticipantLaunchResult",
  "BudgetConsumed",
]);

function asMeasuredUsd(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return value;
}

export function isLedgerCostSource(source: unknown): source is string {
  const s = real(source);
  if (!s) return false;
  if (/agent|claimed|self[-_]?report|requested|derived/i.test(s)) return false;
  return (LEDGER_COST_SOURCES as readonly string[]).includes(s);
}

/**
 * Model named by the in/out accounting identity (stwin observe.js rung 1).
 * Requested / agent-claimed names are not a fallback — they are self-report.
 */
export function attributedModelFromAccounting(modelUsage: unknown, usage: unknown): string | null {
  const table = modelUsage && typeof modelUsage === "object" && !Array.isArray(modelUsage)
    ? modelUsage as Record<string, Row>
    : null;
  if (!table) return null;
  const keys = Object.keys(table);
  if (!keys.length) return null;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const inOf = (k: string) => num(table[k]?.inputTokens) ?? num(table[k]?.input_tokens);
  const outOf = (k: string) => num(table[k]?.outputTokens) ?? num(table[k]?.output_tokens);
  const u = usage && typeof usage === "object" && !Array.isArray(usage) ? usage as Row : null;
  if (!u) return null;
  const ui = num(u.input_tokens) ?? num(u.inputTokens);
  const uo = num(u.output_tokens) ?? num(u.outputTokens);
  if (ui === null || uo === null) return null;
  const exact = keys.filter((k) => inOf(k) === ui && outOf(k) === uo);
  return exact.length === 1 ? exact[0] : null;
}

function nest(row: Row, key: string): Row {
  const v = row[key];
  return v && typeof v === "object" && !Array.isArray(v) ? v as Row : {};
}

/**
 * Cost and model the mission card may assert.
 *
 * THE-COMPANY.md §38: missing is omitted — never `$0` fiction.
 * Headline is ledger accounting identity, never agent self-report.
 */
export function missionCostTruth(mission: Row | null | undefined) {
  const m = mission && typeof mission === "object" ? mission : {};
  const accounting = nest(m, "accounting");
  const ledger = nest(m, "ledger");

  let costUsd: number | null = null;
  let costSource: string | null = null;
  const costCandidates: Array<{ value: unknown; source: unknown }> = [
    { value: m.cost_usd, source: m.cost_source },
    { value: accounting.costUsd ?? accounting.cost_usd ?? accounting.total_cost_usd, source: accounting.cost_source || ACCOUNTING_IDENTITY_SOURCE },
    { value: ledger.costUsd ?? ledger.cost_usd ?? ledger.total_cost_usd, source: ledger.cost_source || LEDGER_COST_SOURCE },
  ];
  for (const c of costCandidates) {
    const usd = asMeasuredUsd(c.value);
    if (usd === null || !isLedgerCostSource(c.source)) continue;
    costUsd = usd;
    costSource = real(c.source);
    break;
  }

  const modelUsage = m.model_usage ?? m.modelUsage ?? accounting.modelUsage ?? accounting.model_usage
    ?? ledger.modelUsage ?? ledger.model_usage;
  const usage = m.usage ?? accounting.usage ?? ledger.usage;
  const identity = attributedModelFromAccounting(modelUsage, usage);

  let model: string | null = null;
  let modelSource: string | null = null;
  if (identity) {
    model = identity;
    modelSource = ACCOUNTING_IDENTITY_SOURCE;
  } else {
    const modelCandidates: Array<{ value: unknown; source: unknown }> = [
      { value: m.attributed_model ?? m.attributedModel, source: m.model_source || ACCOUNTING_IDENTITY_SOURCE },
      { value: accounting.attributed_model ?? accounting.attributedModel ?? accounting.model, source: accounting.model_source || ACCOUNTING_IDENTITY_SOURCE },
      { value: ledger.attributed_model ?? ledger.attributedModel ?? ledger.model, source: ledger.model_source || LEDGER_COST_SOURCE },
      { value: m.model, source: m.model_source },
    ];
    for (const c of modelCandidates) {
      const v = real(c.value);
      if (!v || !isLedgerCostSource(c.source)) continue;
      model = v;
      modelSource = real(c.source);
      break;
    }
  }

  return {
    cost_usd: costUsd,
    cost_source: costUsd !== null ? costSource : null,
    model,
    model_source: model ? modelSource : null,
  };
}

/**
 * Snapshot fields Edge os/brief still hand-builds without.
 * Missing collections are omitted (not empty-claimed). Empty loaded arrays are facts.
 */
export function buildOsBriefSnapshot(rows: OsBriefRows = {}) {
  const caps = { ...OS_BRIEF_CAPS, ...(rows.caps || {}) };
  const agents = loaded(rows, "agents");
  const missions = loaded(rows, "missions");
  const approvals = loaded(rows, "approvals");
  const verdicts = loaded(rows, "verdicts");
  const policies = loaded(rows, "policies");
  const objectives = loaded(rows, "objectives");
  const environments = loaded(rows, "environments");

  const snap: Record<string, unknown> = {};

  const team = agents ? teamFromAgents(agents, missions || []) : undefined;
  if (team) {
    const hired = hiredEmployees(team);
    snap.team = team;
    snap.headcount = hired.length;
    snap.headcount_source = HEADCOUNT_SOURCE;
    snap.hired = hired;
  }

  if (approvals) {
    snap.memory = organizationMemory(approvals, objectives || []);
  }
  if (policies) {
    snap.policies = policies.map(publicPolicy);
  }

  if (team || missions) {
    /* `team`, NOT `team || []`. `team` is undefined precisely when the agents
     * read failed, and the `|| []` that used to stand here handed
     * `departmentsFromRows` an empty roster it could not tell apart from a real
     * one — so all eighteen departments came back `staffed: false` with
     * `staffed_source: 'hiredEmployees'` stamped on the zero. The list still
     * builds (missions and the department identity are unaffected by a roster
     * failure, and the Hire panel needs it); what it no longer does is claim a
     * headcount nobody counted. */
    snap.departments = departmentsFromRows({ team, missions });
  }

  if (missions) {
    /* THE SAME DROPPED-READ HOLE AS `mission_detail`, ON EVERY CARD AT ONCE.
     *
     * `loaded()` returns undefined when the key is absent, and the one
     * production caller — `workspace/index.ts`, `if (!verdictsErr)
     * snapRows.verdicts = ...` — omits it if and ONLY if the verdicts read
     * errored. So `verdicts === undefined` here is not "no rows"; it is "the
     * table was never successfully read", and grading every mission UNVERIFIED
     * off that would tell the founder their whole company went ungraded because
     * one SELECT timed out. Undefined is handed to `missionVerdictState` as
     * `{ ok: false }`, which is UNKNOWN — ignorance of a grade, not a grade.
     *
     * `verified`, `verdict_label`, `verdict_source` and `verified_line` are
     * NOT touched by this: `gradeMission` still receives the same null it
     * always did, so the four older fields stay byte-for-byte what they were,
     * exactly as the comment below has promised since they were added. */
    const verdictsRead = { ok: verdicts !== undefined };
    /* A CUT READ IS NOT A MEASURED ABSENCE (audit F241). The verdicts are read
     * newest first, so a mission with any row in hand has its latest one; a
     * mission with none, when the read was cut, may have rows past the cap —
     * UNKNOWN, never "nothing graded it". */
    const verdictsCut = verdicts !== undefined
      && truncationFlag(verdicts.length, caps.verdicts, rows.probes?.verdicts);
    const grades = missions.map((m) => {
      const verdict = verdicts ? latestVerdict(verdicts, m.id) : null;
      const grade = gradeMission(m, verdict);
      const cost = missionCostTruth(m);
      /* THE LEFT JOIN, SAID OUT LOUD, ON EVERY CARD.
       *
       * `verdict_label` above cannot distinguish "nobody graded this" from "a
       * verifier ran and its chain would not bind" — it spells both UNVERIFIED,
       * deliberately and correctly, because it only has three words. This is
       * the same join with four, and it is ADDITIVE: `verified`,
       * `verdict_label`, `verdict_source` and `verified_line` are byte-for-byte
       * what they were, so every existing reader is untouched.
       *
       * Five words, not four, since 2026-08-30: UNKNOWN when the verdicts read
       * did not happen. See `verdictsRead` above. */
      const state = missionVerdictState(m, verdict, verdictsCut && !verdict ? { ok: false } : verdictsRead);
      return {
        id: m.id,
        goal: m.goal || m.title || null,
        status: m.status || null,
        verified: grade.verified,
        verdict_label: grade.verdict_label,
        verdict_source: grade.verdict_source,
        verified_line: verifiedLine(grade),
        verdict_state: state.state,
        verdict_state_source: state.state_source,
        verdict_state_reason: state.state_reason,
        cost_usd: cost.cost_usd,
        cost_source: cost.cost_source,
        model: cost.model,
        model_source: cost.model_source,
        /* Carried so a card can SAY a mission is working instead of guessing.
         * `missionRunState` needs evidence plus a live lease, and neither
         * reached this layer, so a mission Claude was actively working on could
         * never render as working. `OverviewView` already reads
         * `last_step.title` / `.at` and always found nothing.
         *
         * `?? null`, never `?? 0`: a caller that did not measure evidence must
         * not be reported as having measured none (§38). `mission_id` is here
         * because MissionsView keys and opens rows by it while the raw rows
         * carry only `id`. */
        mission_id: m.id,
        /* WHO OWNS IT (E2, 2026-10-29): the employee the row names. The card
         * never carried it, so the mission page put the executor in the Owner
         * row and could only find them if this was their latest mission. `?? null`:
         * a row with no owner is unowned, not owned by whoever matches. */
        agent_id: m.agent_id ?? null,
        /* The Brief files verified cards under "Handled in the last 24h" and
         * had no timestamp to check it against, so a card graded weeks ago
         * read as last night's work. `?? null` so an unread column stays
         * absent rather than becoming "now". */
        updated_at: m.updated_at ?? null,
        step_count: m.step_count ?? null,
        last_step: m.last_step ?? null,
        lease_holder: m.lease_holder ?? null,
        leased_at: m.leased_at ?? null,
        /* WHICH BRANCH OF THE RUN DERIVATION THIS ROW BELONGS TO.
         *
         * `missionRunState` picks between two rules on one question — does this
         * work need a linked machine? It reads `source: "cli"` and a `cli://`
         * executor to answer, and for machine work the LEASE is the evidence:
         * a stale lease means no machine is on the mission whatever else says
         * otherwise. For cloud work there is no lease to hold, so the ledger
         * alone is enough to say Working.
         *
         * These four fields never reached this card, so every card took the
         * CLOUD branch — and `missionSummary` prefers cards, which makes this
         * what MissionDetailView derives from. A machine mission claimed 20
         * minutes ago against a 15-minute TTL, with seven steps in its ledger
         * from before the worker vanished, read WORKING on the detail screen
         * and "No worker" in the list one click away. Same row, same instant,
         * opposite words — and the lease exists precisely to make the first one
         * impossible.
         *
         * `?? null` throughout, for the reason the two lines above carry it: a
         * field the caller never loaded is absent, and absent is not a claim
         * that this is cloud work. */
        source: m.source ?? null,
        kind: m.kind ?? null,
        repo: m.repo ?? null,
        executor: m.executor ?? null,
        /* Bounded claims: past three leases the claim seam has finished
         * refusing this row, and `missionClaimability` needs the counter to say
         * so instead of printing Ready. `?? null` for the reason the migration
         * gives: the column is `not null default 0`, so absent here means the
         * reader never loaded it — UNKNOWN, which gets its three chances. */
        claim_count: m.claim_count ?? null,
      };
    });
    snap.mission_cards = grades;
  }

  const loadedCounts: Partial<Record<keyof OsBriefCaps, number>> = {};
  if (missions) loadedCounts.missions = missions.length;
  if (agents) loadedCounts.agents = agents.length;
  if (objectives) loadedCounts.objectives = objectives.length;
  if (approvals) loadedCounts.approvals = approvals.length;
  if (policies) loadedCounts.policies = policies.length;
  if (environments) loadedCounts.environments = environments.length;
  if (verdicts) loadedCounts.verdicts = verdicts.length;

  /* WHICH READS HAPPENED, SAID OUT LOUD — not inferred from a missing key.
   *
   * Every `${key}_*` field below describes a collection that WAS read. A screen
   * that wants to know whether a collection was read at all had to infer it
   * from the ABSENCE of `${key}_loaded`, which is indistinguishable from an
   * older plane that never sent the field and from `dev-client.js`'s
   * `data_limits: null`. Three different situations, one shape, so the honest
   * answer ("Unknown") and the comfortable one ("nothing there") were the same
   * branch — and every screen took the comfortable one.
   *
   * `${key}_read` is the positive statement: `true` the read returned rows
   * (possibly zero, which is a fact), `false` the read FAILED and any count
   * taken from that collection is Unknown. A payload that carries none of these
   * keys still means "nobody said", exactly as before. */
  const reads: Record<string, boolean> = {
    missions: missions !== undefined,
    agents: agents !== undefined,
    objectives: objectives !== undefined,
    approvals: approvals !== undefined,
    policies: policies !== undefined,
    environments: environments !== undefined,
    verdicts: verdicts !== undefined,
  };
  const readFlags: Record<string, unknown> = {};
  for (const key of Object.keys(reads)) readFlags[`${key}_read`] = reads[key];

  snap.data_limits = {
    ...readFlags,
    ...(Object.keys(loadedCounts).length
      ? dataLimitsFromLoaded({
        loaded: loadedCounts,
        caps,
        probes: rows.probes,
        windows: rows.windows,
      })
      : {}),
  };

  if (approvals && Array.isArray(snap.memory)) {
    const approvalsTruncated = loadedCounts.approvals != null
      && truncationFlag(loadedCounts.approvals, caps.approvals, rows.probes?.approvals);
    const flags = memoryTruncationFlags({
      memory: snap.memory as Row[],
      approvalsTruncated,
      windowTruncated: memoryWindowTruncated(approvals, objectives || []),
      objectivesUnread: objectives === undefined,
    });
    if (snap.data_limits && typeof snap.data_limits === "object") {
      Object.assign(snap.data_limits as Record<string, unknown>, flags);
    } else {
      snap.data_limits = flags;
    }
  }

  return snap;
}
