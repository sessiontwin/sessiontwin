/**
 * Honest display law — THE-COMPANY.md §38 (No Fiction), §14, §13.
 *
 *   Unknown means UNKNOWN.  Unstaffed means NOT STAFFED.
 *   Failed means FAILED.    Unverified means UNVERIFIED.
 *
 * This module is the single gate between a Runtime payload and a number,
 * name, or blurb the founder reads. Nothing here invents a value; every
 * function's job is to REFUSE to render one that has no source.
 *
 * WHY THIS GATE STILL EXISTS NOW THAT THE PRODUCERS ARE FIXED
 *
 * It was written when `base44/shared/os-brief.js` still mapped a mission status
 * straight to a percentage and `base44/shared/customer-ops.js` still named a
 * static role catalogue as though it were staff. Those producers HAVE since
 * been corrected: mission and team cards now carry a `<field>_source` beside
 * every number and omit the number when they cannot name one, `impact` and
 * `recommendation` come through as `null` rather than as filler, and an
 * unstaffed department reports `staffed: false` with an empty team.
 *
 * The gate stays because it is the contract, not the workaround. It is what
 * makes "a number without a named source does not render" a property of the
 * product rather than a habit — and `test/no-fabricated-metrics.test.js` holds
 * both ends of it, scanning `src/**` AND `base44/shared/**` so a fabrication
 * cannot come back at either layer.
 */

/**
 * The FIVE things the product is allowed to say instead of a number.
 *
 * This comment said "four" above five constants until 2026-08-31 — a false
 * count inside the module whose whole job is to stop the product stating
 * numbers it cannot support. Found by a read-only sweep, not by a reader.
 *
 * `NO_DATA` is defined and allowed but currently imported by nothing, so a
 * reader should not expect to meet all five on screen. It is vocabulary, not
 * a usage list, and the difference is stated rather than left to be assumed.
 */
export const UNKNOWN = "Unknown";
export const NOT_MEASURED = "Not measured";
export const NOT_STAFFED = "Not staffed";
export const NO_DATA = "No data";
export const UNASSIGNED = "Unassigned";

/**
 * Literal strings a producer once emitted when it had nothing to say. They are
 * fallbacks, not facts, and must never reach a rendered surface.
 *
 * All three were removed from `shared/os-brief.js` — `impact` and
 * `recommendation` are now `null` when there is nothing to report. The list is
 * kept deliberately: it is what `realText()` screens for, so filler cannot
 * return through a new producer, a cached payload or a fixture.
 *
 * Where each one used to be born:
 *   "Mission"                                 shared/os-brief.js impact fallback
 *   "No action needed"                        shared/os-brief.js recommendation default
 *   "Review summary and merge if applicable"  shared/os-brief.js completed-mission template
 */
export const PLACEHOLDER_TEXT = Object.freeze([
  "Mission",
  "No action needed",
  "Review summary and merge if applicable",
]);

const PLACEHOLDERS = new Set(PLACEHOLDER_TEXT.map((s) => s.toLowerCase()));

/**
 * A blurb the founder may read, or null.
 * @param {...unknown} candidates — tried in order; first real one wins.
 * @returns {string|null}
 */
export function realText(...candidates) {
  for (const candidate of candidates) {
    if (typeof candidate !== "string") continue;
    const s = candidate.trim();
    if (!s) continue;
    if (PLACEHOLDERS.has(s.toLowerCase())) continue;
    return s;
  }
  return null;
}

/**
 * A percentage the founder may see.
 *
 * THE RULE: a value renders only when the payload NAMES where it came from, in
 * `<field>_source` (e.g. "verdict", "precedent:3-of-3"). No source, no number —
 * the founder reads "Not measured".
 *
 * A `<field>_derived: true` flag is NOT a source, and never was. It is what
 * `shared/os-brief.js` used to stamp on missionConfidence() — a lookup table
 * from mission.status to a percentage — and on missionProgress(), another one.
 * A label on an invented number does not make it measured; it makes it a
 * labelled invention, which §38 still calls fabrication.
 *
 * Both tables are gone. The producer now sends `progress_source` and
 * `confidence_source` beside the values and `null` for both when it cannot name
 * a source, and `no-fabricated-metrics.test.js` asserts that contract against
 * the real `buildMissionControl` / `buildTeamView` — including that no
 * `*_derived` key comes back. This function is the reader's half of it.
 *
 * @param {object|null|undefined} card
 * @param {string} field
 * @returns {{ measured: boolean, text: string, value: number|null, source: string|null }}
 */
export function measuredPercent(card, field = "confidence") {
  const value = card?.[field];
  const source = card?.[`${field}_source`];
  const hasValue = typeof value === "number" && Number.isFinite(value);
  const hasSource = typeof source === "string" && source.trim().length > 0;
  if (!hasValue || !hasSource) {
    return { measured: false, text: NOT_MEASURED, value: null, source: null };
  }
  return {
    measured: true,
    text: percentText(value),
    value,
    source: source.trim(),
  };
}

/**
 * A percentage the founder can read without it claiming more than was measured.
 *
 * `Math.round` alone printed "0%" for 0.4 and "100%" for 99.6 — two numbers the
 * source never produced, and the two that are read as absolutes: "0%" means
 * nothing happened and "100%" means it is done. Everything between rounds as
 * before, because at 43.2 the rounding is a rendering choice and nobody reads
 * 43% as a promise.
 *
 * Exact 0 and exact 100 still print as themselves. They are measurements, and
 * refusing to say them would be the opposite fiction.
 */
const PERCENT_FLOOR = 1;
const PERCENT_CEILING = 99;

function percentText(value) {
  /* The boundary and the sentence come from ONE place. Typing "<1%" beside a
   * comparison against 1 is two statements that can drift, and it is also the
   * literal `test/no-fabricated-metrics.test.js` refuses — correctly: a
   * percentage typed into source has no source. These are derived from the
   * comparison that produced them, which is what that rule asks for. */
  if (value > 0 && value < PERCENT_FLOOR) return `<${PERCENT_FLOOR}%`;
  if (value > PERCENT_CEILING && value < 100) return `>${PERCENT_CEILING}%`;
  return `${Math.round(value)}%`;
}

/**
 * A count the reader can trust, or the word for not having one.
 *
 * ABSENT IS NOT ZERO, and `?? 0` says it is. The fields this exists for —
 * `missions_active`, `missions_total` — are produced by the Base44 plane and by
 * nothing in `supabase/functions/_shared`, so on the live plane they are simply
 * not there; every employee card rendered "0 Active / 0 Total", which reads as a
 * measured idleness rather than as a plane that does not answer the question.
 * Worse, the badge beside them used `|| 1`, so an employee with no missions and
 * an employee with one were the same number on screen.
 *
 * @returns {{ measured: boolean, text: string, value: number|null }}
 */
export function measuredCount(card, field) {
  const value = card?.[field];
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return { measured: false, text: NOT_MEASURED, value: null };
  }
  return { measured: true, text: String(Math.trunc(value)), value: Math.trunc(value) };
}

/**
 * A memory row's provenance, as the founder reads it — THE-COMPANY.md §22.
 *
 *   "Memory must retain provenance. Generated text does not automatically
 *    become company truth."
 *
 * The Company Memory screen rendered a title, a quote and a chip. No date, no
 * actor, no id — so every row on it was a sentence the company was asserting
 * about itself with nothing behind it, which is the shape §22 names.
 *
 * `shared/os-brief.js memoryProvenance()` is the other half: it sends a real
 * value or `null` for each of the three, and never a filler. This function is
 * where `null` becomes a WORD. It has to be a word: an empty slot on a row that
 * shows a date for its neighbours reads as "no decider", and "nobody decided
 * this" is a stronger claim than "this row cannot say", not a weaker one.
 *
 * The time is formatted in UTC on purpose. A locale format would render the
 * same instant differently for the founder and for the teammate the user is arguing
 * with about when the company learned something.
 *
 * @param {object|null|undefined} row — one entry of `snapshot.memory`
 * @returns {{ formed: string, decidedBy: string, source: string,
 *             complete: boolean, text: string }}
 */
export function memoryProvenanceLine(row) {
  const p = row?.provenance || {};
  const real = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);

  const at = real(p.formed_at);
  const parsed = at ? new Date(at) : null;
  const formed = parsed && !Number.isNaN(parsed.getTime())
    ? `${parsed.toISOString().replace("T", " ").slice(0, 16)} UTC`
    : UNKNOWN;

  const decidedBy = real(p.decided_by) || UNKNOWN;

  const id = real(p.source_id);
  const type = real(p.source_type);
  const source = id && type ? `${type} ${id}` : UNKNOWN;

  return {
    formed,
    decidedBy,
    source,
    complete: formed !== UNKNOWN && decidedBy !== UNKNOWN && source !== UNKNOWN,
    text: `Formed ${formed} · decided by ${decidedBy} · from ${source}`,
  };
}

/** Customer Operations in the department registry (shared/departments.js). */
export const CUSTOMER_OPS_DEPARTMENT_ID = "cs";

/**
 * Real hired employees in a department.
 * A team card counts only when it carries `hired: true` + `agent_id` —
 * shared/hire-agent.js mergeAgentsIntoTeam stamps those onto Agent ROWS.
 * Executor-derived cards (a mission ran, so a name appeared) are not staff.
 *
 * `employees || []` used to guard this, and only against `null`/`undefined`.
 * A 200 with an unexpected shape — `team: {}` instead of `team: []`, the
 * exact malformed-but-successful response §38's audit calls out — is a
 * truthy non-array, so `(employees || [])` evaluated to that object and
 * `.filter` on it threw `TypeError: … .filter is not a function`. That is
 * not a "Not staffed" screen; it is a crashed one, which tells the founder
 * strictly less than the honest answer would have. `staffing()` and
 * `caseAssignee()` both call this function for their own hired-employee
 * lookup, so the same malformed payload took all three down together.
 * `Array.isArray` is the same guard `staffing()`'s own `catalogue` already
 * uses two lines below this — this brings the parameter beside it up to the
 * same standard.
 *
 * @param {object[]} employees — snapshot.team
 * @param {string} departmentId
 */
export function hiredEmployees(employees, departmentId) {
  return (Array.isArray(employees) ? employees : []).filter((e) => (
    e
    && e.hired === true
    && typeof e.agent_id === "string"
    && e.agent_id.length > 0
    && (departmentId == null || e.department_id === departmentId)
  ));
}

function normalizeRole(value) {
  return String(value || "").trim().toLowerCase();
}

/**
 * Split a role catalogue into who is actually staffed and what is open.
 *
 * `CUSTOMER_OPS_ROLES` in shared/customer-ops.js is a CONSTANT — seven job
 * titles that exist whether or not a single employee was ever hired. The
 * producer no longer passes it off as headcount (an unstaffed workspace now
 * reports `team: []`, `staffed: false`, `headcount: 0` and sends the catalogue
 * separately as `role_catalogue`), and this function keeps the two apart at the
 * point of display: a role is staffed only when a hired Agent row claims it.
 *
 * @param {object[]} roles — department.team (the catalogue)
 * @param {object[]} employees — snapshot.team
 * @param {string} departmentId
 * @returns {{ staffed: object[], openRoles: object[], anyStaffed: boolean, headcount: number }}
 */
export function staffing(roles, employees, departmentId = CUSTOMER_OPS_DEPARTMENT_ID) {
  const hired = hiredEmployees(employees, departmentId);
  const catalogue = Array.isArray(roles) ? roles : [];
  const claimed = new Set();

  const staffed = hired.map((employee) => {
    const wanted = normalizeRole(employee.customer_ops_role || employee.role_id);
    const title = normalizeRole(employee.role);
    const match = catalogue.find((r) => (
      (wanted && normalizeRole(r.id) === wanted)
      || (title && (normalizeRole(r.name) === title || normalizeRole(r.role) === title))
    )) || null;
    if (match) claimed.add(match.id);
    return { employee, role: match };
  });

  return {
    staffed,
    openRoles: catalogue.filter((r) => !claimed.has(r.id)),
    anyStaffed: staffed.length > 0,
    headcount: staffed.length,
  };
}

/**
 * Who owns a case.
 *
 * `assigned_role` is a routing bucket — "Support Manager" routes a case, it
 * does not answer one — and rendering a bucket beside a customer name
 * manufactures headcount. shared/customer-ops.js caseCard() no longer fills
 * `assigned_name` from the catalogue (it is `null` with nobody hired); this
 * function resolves the bucket to a real hired person, or says UNASSIGNED.
 *
 * @param {object} caseCard
 * @param {object[]} employees — snapshot.team
 * @param {string} departmentId
 * @returns {{ assigned: boolean, name: string, routedTo: string|null }}
 */
export function caseAssignee(caseCard, employees, departmentId = CUSTOMER_OPS_DEPARTMENT_ID) {
  const routedTo = realText(caseCard?.assigned_title, caseCard?.assigned_name);
  const wanted = normalizeRole(caseCard?.assigned_role);
  const title = normalizeRole(caseCard?.assigned_name);

  for (const employee of hiredEmployees(employees, departmentId)) {
    const claims = normalizeRole(employee.customer_ops_role || employee.role_id);
    const role = normalizeRole(employee.role);
    if ((wanted && claims === wanted) || (title && role === title)) {
      return { assigned: true, name: employee.name, routedTo, employee };
    }
  }
  return { assigned: false, name: UNASSIGNED, routedTo };
}

/**
 * Plan / usage the founder may see — or nothing at all.
 *
 * Before the billing API answers there is no plan, no limit and no bar.
 * `{ plan: "free", used: 0, limit: 3 }` as an initial state tells the founder
 * a fact about their account that nobody has checked yet.
 *
 * @param {object|null|undefined} billing — the `billing` action response
 * @returns {null|{ plan: string, unlimited: boolean, used: number|null,
 *   limit: number|null, remaining: number|null, barWidth: string|null,
 *   priceLabel: string|null, summary: string }}
 */
export function usageDisplay(billing) {
  const usage = billing?.usage;
  const plan = usage?.plan || billing?.plan;
  if (!usage || (plan !== "free" && plan !== "pro")) return null;

  const unlimited = plan === "pro";
  const used = Number.isFinite(usage.used) ? usage.used : null;
  const limit = Number.isFinite(usage.limit) ? usage.limit : null;
  const remaining = Number.isFinite(usage.remaining) ? usage.remaining : null;
  const priceLabel = typeof billing?.price_label === "string" && billing.price_label.trim()
    ? billing.price_label.trim()
    : null;

  let summary;
  if (used == null) summary = `${plan} · ${UNKNOWN}`;
  else if (unlimited) summary = `${used} started runs · unlimited`;
  else if (limit == null) summary = `${used} started runs · limit ${UNKNOWN}`;
  else summary = `${used} / ${limit} started runs`;

  const fullWidth = "100%"; // CSS length for a full bar, not a measurement
  const barWidth = unlimited
    ? fullWidth
    : (used != null && limit != null && limit > 0
      ? `${Math.min(100, Math.round((used / limit) * 100))}%`
      : null);

  return { plan, unlimited, used, limit, remaining, barWidth, priceLabel, summary };
}
