/**
 * THE GRANT HALF OF A CARRIAGE — one row per skill the cloud actually sent.
 *
 * `public.skill_carries` (20260830160000) shipped with its own STATUS block
 * saying so: "NOTHING WRITES THESE ROWS YET". It was then applied to the live
 * project, where an hour later it held no rows, no reader and no test — and an
 * empty table is not telemetry. `skill_carries = 0` reads as "no skill ever
 * reached an employee's disk" and means nothing of the sort: it is 0 whether or
 * not skills reach disk, because nothing was ever able to put a row there.
 *
 * This module is the writer's shaper. It is the GRANT half ONLY. The
 * `reported_*` block is the worker's self-report and is written by an UPDATE
 * from somewhere else; the guard trigger refuses an INSERT that carries any of
 * those columns, and this file never names one.
 *
 * ── WHY THIS IS NOT BESIDE `shapeClaimSkills` IN `employee-claim.ts` ────────
 *
 * That is the obvious home and it is the wrong one, for three checkable reasons:
 *
 *   1. `employee-claim.ts` defines the WIRE. `ClaimSkill` is
 *      `{slug, title, trigger, body}` and carries no database key on purpose;
 *      `ClaimSkillRow` does not even accept an `id`. Putting a function that
 *      needs `skills.id` beside it is a standing invitation to widen the type
 *      the worker receives, and a primary key on a customer's disk is a thing
 *      you cannot take back.
 *
 *   2. `shapeClaimSkills` has a SECOND caller with no database rows behind it
 *      at all: `employee-template.ts:314` runs a COMPOSED bundle through it
 *      purely to ask how many the claim budget would drop. Those skills have no
 *      `id` and no `version`, because they were never rows. A carriage shaper
 *      sharing that home would be reachable from a call site that can never
 *      produce a carriage.
 *
 *   3. The precedent is one module per store, and the precedent is the SAME
 *      JOIN one column-family over: `grantedSkillPairs`
 *      (`verdict-evidence-write.ts:176`) maps the carried list against the raw
 *      grant rows for `verdicts.skills_granted`, and it lives with the store it
 *      feeds rather than with the payload it reads.
 *
 * ── WHAT IT AGREES WITH, BY CONSTRUCTION ────────────────────────────────────
 *
 * `carried` is `employee.skills` — the list AFTER `shapeClaimSkills` applied
 * `MAX_CLAIM_SKILLS` / `MAX_CLAIM_SKILL_CHARS`, which is the same list the
 * worker was handed and the same list `skills_dropped` counts the remainder of.
 * The bound-to rows are consulted only for `id` and `version`. So a worker
 * carrying four of six skills gets four rows, not six, and this table cannot
 * disagree with the claim payload without `employee.skills` disagreeing with
 * itself. Recording the bound list instead would credit two skills that were
 * never on the wire — which is the same defect `grantedSkillPairs`'s docstring
 * refuses, and the retirement query would count them as carriages.
 *
 * Pure: values in, values out. No I/O, no clock, no database. The insert is one
 * statement in `report/index.ts`, where it sits next to the lease it must never
 * break.
 */

export type Row = Record<string, unknown>;

/** The store this module shapes for. One name, so a typo is one place. */
export const SKILL_CARRIES_TABLE = "skill_carries";

/**
 * `skill_carries_mission_skill_uidx unique (mission_id, skill_id)`.
 *
 * The conflict target for `ignoreDuplicates`, and it must stay
 * IGNORE-duplicates rather than a real upsert: the guard trigger raises
 * `restrict_violation` on any UPDATE that changes `granted_at`, so a re-claim
 * resolved as DO UPDATE would fail the statement outright — and if it somehow
 * did not, it would erase the worker's report beside it. A mission gets up to
 * 3 machine leases and an uncapped number of fleet leases, so the second claim
 * is ordinary, not exotic.
 */
export const SKILL_CARRIES_CONFLICT = "mission_id,skill_id";

/**
 * Exactly the columns the cloud may INSERT, and no others.
 *
 * `granted_at` is ABSENT deliberately. The column is `not null default now()`,
 * so leaving it out stamps it from the database's clock — the same clock the
 * `SkillsGranted` mission_steps row beside it is stamped by. Sending an
 * Edge-computed timestamp would put two clocks on one event, which is the
 * whole subject of docs/CLOCK-RUNBOOK.md.
 *
 * No `reported_*` key appears here, not even as an explicit null. The guard
 * trigger refuses an INSERT carrying any of them with `insufficient_privilege`,
 * and a null in a row literal is one careless refactor away from a value.
 */
export type SkillCarryRow = {
  workspace_id: string;
  mission_id: string;
  skill_id: string;
  skill_version: number;
};

function isRow(v: unknown): v is Row {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

/**
 * The uuid shape, checked here rather than at the database.
 *
 * Not defensive dressing: these rows go up in ONE multi-row INSERT, and
 * Postgres fails the whole statement on the first `22P02`. One malformed id
 * would therefore take every good carriage in the same claim down with it. A
 * row this side cannot state as a citation is dropped alone.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function uuid(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  return UUID_RE.test(s) ? s : null;
}

/**
 * The truncation `shapeClaimSkills` applies to a slug (`text(row?.slug, 48)`),
 * as a number rather than as a literal repeated at each site.
 */
export const CARRIAGE_SLUG_CHARS = 48;

/**
 * The join key, truncated EXACTLY as `shapeClaimSkills` truncates it
 * (`text(row?.slug, 48)`). A slug that arrives at 60 characters is 48 in
 * `employee.skills` and must be 48 here, or the carried entry matches no grant
 * row and the skill silently records no carriage.
 *
 * EXPORTED SINCE 2026-08-31, and that is the point rather than a convenience.
 * The RECEIVING half (`skill-report.ts`, and the handler that reads
 * `skill_carries` back to turn a reported slug into a `skill_id`) has to
 * truncate identically or a long slug matches nothing on the way back either —
 * the same defect this function was written to prevent, one direction over. A
 * second hand-written `slice(0, 48)` beside a first is the shape every
 * hand-copy scar in this plane has: `claimCapFailureEligible` reading
 * `machine_queue` while the claim side had learned about `scan_queue`. One
 * implementation, imported, so there is nothing to desynchronise.
 */
export function carriageSlug(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (!s) return null;
  return s.length > CARRIAGE_SLUG_CHARS ? s.slice(0, CARRIAGE_SLUG_CHARS) : s;
}

/**
 * `skills.version` as an INTEGER or nothing — never a default.
 *
 * PostgREST returns an `integer` column as a JS number; a string of digits is
 * accepted so a driver change cannot silently empty this table. Everything
 * else — `"3 "`, `"v3"`, `null`, absent — is REFUSED rather than coerced,
 * which is the entire reason `skill_version` is an integer column and not the
 * nullable string the two existing stores carry.
 *
 * The consequence is deliberate and is the important half: on a deployment
 * without the `skills.version` column, the claim's fallback select returns no
 * version and this returns null, so NO CARRIAGE ROW IS WRITTEN AT ALL. A
 * missing row reads as UNKNOWN; a row recorded against a fabricated version 1
 * would read as a measurement. `publicSkillRow` (`skills-edge.ts:311`) already
 * takes this exact line for this exact column — "a response that answered
 * version: 1 on a deployment that tracks no versions would be inventing a
 * revision number".
 */
function skillVersion(v: unknown): number | null {
  const n = typeof v === "number"
    ? v
    : (typeof v === "string" && /^\d+$/.test(v) ? Number(v) : NaN);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1) return null;
  return n;
}

/**
 * The rows to INSERT for one claim, in the order the skills travelled.
 *
 * `carried` is `employee.skills` — what was actually sent. `grantRows` is the
 * flattened `employee_skills → skills` read, consulted ONLY for `id` and
 * `version`. `keys` are resolved by the Edge from the credential and the
 * claimed mission; `workspace_id` is never read off a request body, which is
 * the rule the column's own comment states and `session_learnings` already
 * documents.
 *
 * Returns `[]` — never a partial row — when the tenancy or the mission cannot
 * be stated. A carriage that cannot name its workspace is not a carriage.
 *
 * The output is already bounded: `carried` is the post-budget list, so it holds
 * at most `MAX_CLAIM_SKILLS` (12) entries. No second cap is invented here,
 * because an unreachable bound is a bound nobody can test.
 */
export function skillCarryRows(
  carried: ReadonlyArray<unknown> | null | undefined,
  grantRows: ReadonlyArray<unknown> | null | undefined,
  keys: { workspace_id?: unknown; mission_id?: unknown } | null | undefined,
): SkillCarryRow[] {
  const workspace_id = uuid(keys?.workspace_id);
  const mission_id = uuid(keys?.mission_id);
  if (!workspace_id || !mission_id) return [];

  /* slug → the citation. First usable row wins, the same way `grantedSkillPairs`
   * takes the first version it finds for a slug. */
  const bySlug = new Map<string, { id: string; version: number }>();
  for (const row of Array.isArray(grantRows) ? grantRows : []) {
    if (!isRow(row)) continue;
    const slug = carriageSlug(row.slug);
    if (!slug || bySlug.has(slug)) continue;
    const id = uuid(row.id);
    const version = skillVersion(row.version);
    if (!id || version === null) continue;
    bySlug.set(slug, { id, version });
  }

  const out: SkillCarryRow[] = [];
  /* Deduped by skill_id, not by slug: (mission_id, skill_id) is what the unique
   * index arbitrates, and two rows for one skill in one statement would be one
   * row and one silent no-op rather than the honest single row. */
  const seen = new Set<string>();
  for (const entry of Array.isArray(carried) ? carried : []) {
    if (!isRow(entry)) continue;
    const slug = carriageSlug(entry.slug);
    if (!slug) continue;
    const grant = bySlug.get(slug);
    if (!grant || seen.has(grant.id)) continue;
    seen.add(grant.id);
    out.push({
      workspace_id,
      mission_id,
      skill_id: grant.id,
      skill_version: grant.version,
    });
  }
  return out;
}
