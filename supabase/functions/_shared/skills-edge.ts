/**
 * skills — the INLET of the quality mechanism.
 *
 * THE PIPE HAD NO INLET, measured 2026-08-30. Everything downstream of a skill
 * row already existed and had existed for three days:
 *
 *   · `20260827100000_skills.sql` creates `skills` + `employee_skills`,
 *     RLS deny-all, service-role only;
 *   · `report/index.ts` joins `employee_skills → skills` into the claim;
 *   · `_shared/employee-claim.ts` shapes and bounds it (MAX_CLAIM_SKILLS = 12,
 *     MAX_CLAIM_SKILL_CHARS = 24_000);
 *   · morning's `materializeSkills` writes `<repo>/.claude/skills/<slug>/SKILL.md`
 *     so Claude Code discovers it like any other skill.
 *
 * And nothing anywhere could create a row in either table. Four working layers
 * moved an empty list, and every one of them reported success doing it. This
 * module and the three `skill_*` actions in `workspace/index.ts` are the inlet.
 *
 * WHY VALIDATION LIVES HERE AND NOT IN THE HANDLER — the same reason
 * `social-slot-edge.ts` and `scheduled-instructions.ts` do it: the refusals are
 * the interesting part, and a refusal that can only be reached by standing up
 * Postgres and an Edge runtime is a refusal nothing grades. Everything in this
 * file is a pure function over plain objects.
 *
 * THE BOUNDS ARE THE DATABASE'S BOUNDS, REPEATED ON PURPOSE. Every limit below
 * is the CHECK constraint from the migration, restated. That duplication is the
 * point: without it an 8001-character body reaches Postgres and comes back as
 * `new row for relation "skills" violates check constraint "skills_body_check"`,
 * which is a 500-shaped constraint violation leaking a table name, not an
 * answer a caller can act on. A bound the caller can be told about must be
 * checked where the caller is.
 */

import { charLength, overCharLimit } from "./char-length.ts";

/** Exactly `skills.slug`'s CHECK: 1..48 chars, lowercase, no leading/trailing dash. */
export const SKILL_SLUG_RE = /^[a-z0-9]([a-z0-9-]{0,46}[a-z0-9])?$/;

/**
 * Exactly the CHECKs in `20260827100000_skills.sql`.
 *
 * AND IN THE SAME UNIT, WHICH IT WAS NOT UNTIL 2026-09-01. The migration says
 * `char_length(body) between 1 and 8000`; this file compared `body.length`,
 * which is UTF-16 code units. For astral input the two disagree by a factor of
 * two, always in the direction of this file refusing a row the database would
 * have accepted — so nothing invalid was ever stored, and a founder writing a
 * skill body with emoji in it was refused at as few as 4001 characters and told
 * in the same sentence that the limit was 8000. See `char-length.ts` for the
 * rule and for the lower bound, where the same mistake is not safe at all.
 *
 * The slug is deliberately NOT converted: `SKILL_SLUG_RE` is anchored and
 * admits only `[a-z0-9-]`, every one of which is one code unit and one
 * character, so a length in either unit is the same number and the regex is
 * already the tighter gate.
 */
export const MAX_SKILL_TITLE_CHARS = 120;
export const MAX_SKILL_TRIGGER_CHARS = 400;
export const MAX_SKILL_BODY_CHARS = 8_000;

/**
 * `employee` IS RESERVED, AND THIS IS THE SECOND PLACE THAT SAYS SO.
 *
 * morning's `materializeEmployee` writes `.claude/skills/employee/SKILL.md`
 * from the claim's identity — who the worker is, their name and role. A granted
 * skill carrying the slug `employee` would be written to that same path by
 * `materializeSkills` and would SILENTLY REPLACE the worker's identity with
 * whatever the skill body said. Not corrupt it visibly: replace it, with a
 * well-formed file, in a mission that reports success.
 *
 * `morning/lib/knowledge-pack.js` already refuses it (`RESERVED_SKILL_SLUGS`,
 * reason `reserved_slug`, same word deliberately). That layer runs on the
 * CUSTOMER'S machine — a machine the company neither owns nor upgrades. A
 * defense that exists only on the far side of the wire is a defense the company
 * cannot ship a fix to. So the row is refused here as well, at creation, where
 * the founder is still at the keyboard and can be told why.
 */
export const RESERVED_SKILL_SLUGS = Object.freeze(["employee"]);

/** One page of skills. A cap, never a count — the caller is told when it bit. */
export const SKILLS_LIST_CAP = 50;

/** The grants read beside that page — also a cap, and also said when it bit. */
export const SKILL_GRANTS_READ_CAP = 500;

export type SkillRefusal = {
  ok: false;
  error: string;
  reason: string;
  status: number;
};

export type SkillFields = {
  slug: string;
  title: string;
  trigger: string;
  body: string;
};

export type SkillComposeResult = { ok: true; row: SkillFields } | SkillRefusal;

/**
 * Text, or nothing. Deliberately NOT `String(value)`: coercing an object here
 * stores `"[object Object]"` as a company instruction and every check below
 * passes it — a guard that stops being a guard on the input it was least
 * expecting. A non-string is empty, and empty is refused by name.
 */
function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Validate one `skill_create` submission against the database's own bounds.
 *
 * Order matters and is deliberate: shape before reservation, so `Employee`
 * (which the CHECK rejects for its capital) is refused as malformed rather than
 * as reserved, and `employee` is refused as reserved rather than written.
 */
export function composeSkill(input: Record<string, unknown> = {}): SkillComposeResult {
  const slug = str(input.slug);
  if (!slug) {
    return {
      ok: false,
      status: 400,
      reason: "bad_slug",
      error: "A skill needs a name — lowercase letters, numbers and dashes.",
    };
  }
  if (!SKILL_SLUG_RE.test(slug)) {
    /* The same expression the CHECK holds, and the same one
     * `morning/lib/knowledge-pack.js` holds — because on that side the slug
     * becomes a DIRECTORY NAME. A slug that reached disk unchecked would be a
     * path, not a name. */
    return {
      ok: false,
      status: 400,
      reason: "bad_slug",
      error:
        `"${slug}" is not a usable skill name. Use 1–48 lowercase letters, numbers `
        + "or dashes, starting and ending with a letter or number.",
    };
  }
  /* REFUSAL 1 — the reserved slug. See RESERVED_SKILL_SLUGS above for what it
   * prevents: a skill named `employee` overwrites WHO THE WORKER IS on the
   * customer's machine, in a mission that then reports success. */
  if ((RESERVED_SKILL_SLUGS as readonly string[]).includes(slug.toLowerCase())) {
    return {
      ok: false,
      status: 409,
      reason: "reserved_slug",
      error:
        `"${slug}" is reserved. That name holds the employee's own identity — `
        + "who they are and what their role is — and a skill using it would replace "
        + "it. Pick another name.",
    };
  }

  const title = str(input.title);
  if (!title || overCharLimit(title, MAX_SKILL_TITLE_CHARS)) {
    return {
      ok: false,
      status: 400,
      reason: "bad_title",
      error: `A skill needs a title of 1–${MAX_SKILL_TITLE_CHARS} characters.`,
    };
  }

  const trigger = str(input.trigger);
  if (!trigger || overCharLimit(trigger, MAX_SKILL_TRIGGER_CHARS)) {
    /* When this applies. Prose the employee reads, not a matcher — and it is
     * required, because a skill nobody knows when to reach for is not carried,
     * it is merely present. */
    return {
      ok: false,
      status: 400,
      reason: "bad_trigger",
      error:
        `A skill needs a trigger of 1–${MAX_SKILL_TRIGGER_CHARS} characters — `
        + "when should the employee reach for this?",
    };
  }

  const body = str(input.body);
  if (!body) {
    /* morning refuses an empty body under this exact word for the same reason:
     * "a skill with a name and no instruction reads as capability and is none." */
    return {
      ok: false,
      status: 400,
      reason: "no_instruction",
      error: "A skill needs an instruction. A name with no body is not a skill.",
    };
  }
  /* REFUSAL 3 — the body cap, at the edge rather than only at the CHECK.
   * 8001 characters is refused HERE, by name, with the number in the message.
   * Without this the caller's answer is a Postgres constraint violation naming
   * `skills_body_check`, which tells a founder nothing and tells an attacker
   * the schema. The number is MAX_SKILL_BODY_CHARS, which is the CHECK's own.
   *
   * AND THE COUNT IN THE MESSAGE IS A COUNT OF CHARACTERS, which `body.length`
   * was not. For 4001 emoji that sentence used to read "That instruction is
   * 8002 characters; the limit is 8000" about a body of 4001 characters that
   * the database would have taken — a number stated to a customer that was
   * twice the truth, attached to a refusal that should not have fired.
   * `charLength` is only reached once `overCharLimit` has already decided, so
   * the walk happens only on the refusal path. */
  if (overCharLimit(body, MAX_SKILL_BODY_CHARS)) {
    return {
      ok: false,
      status: 400,
      reason: "body_too_long",
      error:
        `That instruction is ${charLength(body)} characters; the limit is `
        + `${MAX_SKILL_BODY_CHARS}. Split it into two skills or cut it down.`,
    };
  }

  return { ok: true, row: { slug, title, trigger, body } };
}

type RowLike = Record<string, unknown> | null | undefined;

/**
 * REFUSAL 2 — the tenant boundary on `skill_grant`.
 *
 * A grant binds two rows that live in different tables, and both of them carry
 * a `workspace_id`. Binding a skill from company A to an employee of company B
 * would put company A's instructions into company B's worker on its next claim
 * — the whole point of the transport, aimed the wrong way.
 *
 * The handler already loads both rows with `.eq("workspace_id", workspaceId)`,
 * so a foreign row is invisible there and answers 404. THIS IS THE SECOND
 * ASSERTION OF THE SAME INVARIANT, and it is not decoration:
 *
 *   · it is what still refuses if either `.eq()` is ever lost in a refactor —
 *     which is precisely how a tenant boundary is usually lost, silently, by
 *     someone simplifying a query;
 *   · it is reachable from a unit test with two plain objects, so the boundary
 *     is graded without a database. The 404 path is not.
 *
 * `workspace_id` is compared as a string on both sides because PostgREST hands
 * uuids back as strings and a caller may hand one in as anything.
 */
export function guardSkillGrantTenancy(input: {
  workspaceId: unknown;
  skill: RowLike;
  agent: RowLike;
}): { ok: true } | SkillRefusal {
  const ws = String(input.workspaceId ?? "").trim();
  if (!ws) {
    /* Fail closed. An empty workspace id must never mean "any workspace" —
     * that is the `selectTenant` rule in `_shared/isolation-assert.ts`. */
    return {
      ok: false,
      status: 400,
      reason: "missing_workspace_id",
      error: "workspace_id required",
    };
  }
  const skillWs = String(input.skill?.workspace_id ?? "").trim();
  const agentWs = String(input.agent?.workspace_id ?? "").trim();
  if (skillWs !== ws || agentWs !== ws) {
    return {
      ok: false,
      status: 403,
      reason: "cross_workspace",
      error: "skill and employee must both belong to this workspace",
    };
  }
  return { ok: true };
}

/**
 * `skills.version` MAY NOT EXIST ON THE DEPLOYMENT THIS CODE IS RUNNING ON.
 *
 * CORRECTED 2026-08-30, and the correction is the point. This comment used to
 * say the column "is not in `20260827100000_skills.sql`", which was true of the
 * SCHEMA IN THIS REPOSITORY for three days and stopped being true the moment
 * `20260830090000_a_skill_upsert_bumps_a_version.sql` landed
 * (`add column if not exists version integer not null default 1`). Against the
 * migrations at HEAD the 42703 / PGRST204 retry below is unreachable: the local
 * rig applies every migration to a real cluster and the column is always there.
 *
 * THE RETRY STAYS, AND NOT OUT OF CAUTION. Functions and migrations ship on two
 * different commands — `supabase functions deploy` and `supabase db push` — so
 * "the schema in the repository" and "the schema this handler is talking to"
 * are separate facts. The live plane was deployed 2026-08-22; this migration is
 * dated 2026-08-30 and applying it is the founder's action, not this lane's.
 * Between a function deploy and a `db push` — a window that has existed on
 * every release, and is exactly the window that produced this whole task — a
 * handler that assumed the column would fail every `skill_create` outright.
 * Deleting the retry buys nothing and costs the company a dead inlet on the
 * plane customers are actually using. It comes out when the two deploys are one
 * step, or never.
 *
 * The same reasoning, and the same predicate shape, now guards the five
 * evidence columns: `isMissingEvidenceColumn` in
 * `_shared/verdict-evidence-write.ts`.
 *
 * PostgREST answers an unknown column from the schema cache (`PGRST204`);
 * Postgres itself answers `42703`. Both are matched, and both only when the
 * message actually names `version` — otherwise a DIFFERENT missing column would
 * be silently retried and reported under the wrong cause.
 */
export function isMissingVersionColumn(
  err: { message?: string; code?: string } | null | undefined,
): boolean {
  if (!err) return false;
  const code = String(err.code || "");
  const msg = String(err.message || "").toLowerCase();
  if (!/\bversion\b/.test(msg)) return false;
  return (
    code === "42703"
    || code === "PGRST204"
    || msg.includes("does not exist")
    || msg.includes("schema cache")
  );
}

/**
 * The version this write should carry. A new slug starts at 1; re-creating an
 * existing slug bumps it.
 *
 * A row read back from a deployment WITHOUT the column has no `version`, so
 * this answers 1 — a number that never reaches the database, because that write
 * is the one `isMissingVersionColumn` sends down the retry path.
 */
export function nextSkillVersion(existing: RowLike): number {
  const v = Number(existing?.version);
  return Number.isFinite(v) && v >= 1 ? Math.floor(v) + 1 : 1;
}

/**
 * Whether a save would change nothing the employee carries.
 *
 * `skills.version` is documented by its migration
 * (`20260830090000_a_skill_upsert_bumps_a_version.sql`) as "Bumped by the
 * skill_create upsert when the instruction bytes change". `nextSkillVersion`
 * bumps unconditionally and must keep doing so (it is pinned as body-blind), so
 * the "when the bytes change" half of that promise lives here: an identical
 * re-save must not mint a version over identical bytes, or ACCEPTANCE-23
 * criterion 22's L3 ("the skill's version rose after the ruling") would pass
 * with nothing behind it.
 *
 * True ONLY for an existing row whose status is exactly `active` and whose
 * title, trigger and body — each `String(x ?? "").trim()` — equal the composed
 * row's. No row, a retired row (re-creating it is a revival, a real write),
 * any other status, or any field differing: false, and the caller writes.
 */
export function skillBytesUnchanged(existing: RowLike, row: RowLike): boolean {
  if (!existing || !row) return false;
  if (String(existing.status ?? "") !== "active") return false;
  const same = (k: string) =>
    String(existing[k] ?? "").trim() === String(row[k] ?? "").trim();
  return same("title") && same("trigger") && same("body");
}

/**
 * What a skill row looks like to the browser.
 *
 * `version` is OMITTED rather than defaulted when the column is not applied:
 * absent is not empty, and a response that answered `version: 1` on a
 * deployment that tracks no versions would be inventing a revision number.
 * `version_tracked` says which of the two happened.
 */
export function publicSkillRow(row: RowLike): Record<string, unknown> {
  const r = row || {};
  const tracked = r.version != null && Number.isFinite(Number(r.version));
  return {
    id: r.id ?? null,
    slug: r.slug ?? null,
    title: r.title ?? null,
    trigger: r.trigger ?? null,
    body: r.body ?? null,
    status: r.status ?? null,
    ...(tracked ? { version: Math.floor(Number(r.version)) } : {}),
    version_tracked: tracked,
    created_at: r.created_at ?? null,
    updated_at: r.updated_at ?? null,
    retired_at: r.retired_at ?? null,
  };
}

/** `Refuse a PR that has no tests · active` — what the founder reads back. */
export function skillLabel(row: RowLike): string {
  const r = row || {};
  const title = String(r.title ?? r.slug ?? "skill");
  const status = String(r.status ?? "active");
  return `${title} · ${status}`;
}
