/**
 * employee-template — the ROLE TEMPLATE half of `employee_create`.
 *
 * ═════════════════════════════════════════════════════════════════════════
 * WHAT THIS IS FOR
 * ═════════════════════════════════════════════════════════════════════════
 *
 * `docs/ACCEPTANCE-23.md` criterion 7 — "Create employee: `employee_create`
 * from role template → agents row + skill bundle granted" — was NOT MET with
 * the decider reading *(action not built)*. Every ingredient existed:
 * `skill_create`, `skill_grant`, `hire_agent` and `schedule_create` are all
 * live actions in `workspace/index.ts`. What did not exist was the composition,
 * so hiring an Engineer meant five hand-ordered calls and every founder made
 * their own ordering mistakes.
 *
 * This module is the part of that composition that touches no database: it
 * takes one template, validates every field of it against the SAME validators
 * the five individual actions already use, and returns either a fully-checked
 * PLAN or one refusal naming the field that is wrong.
 *
 * ═════════════════════════════════════════════════════════════════════════
 * WHY EVERY BOUND HERE IS IMPORTED AND NOT RESTATED
 * ═════════════════════════════════════════════════════════════════════════
 *
 * `skills-edge.ts` restates the database's CHECK constraints deliberately, and
 * explains why (a bound the caller can be told about must be checked where the
 * caller is). THIS file does the opposite and imports every one of them,
 * because a THIRD copy of `MAX_SKILL_BODY_CHARS` would be the drift that
 * `test/done-when-drift.test.js` exists to catch, one layer down. Concretely:
 *
 *   · every skill in the template goes through `composeSkill` — so the
 *     reserved slug `employee`, the 8,000-character body cap, the slug
 *     expression and the required trigger are the SAME refusals `skill_create`
 *     emits, with the same codes;
 *   · the schedule goes through `composeScheduleRow` — same timezone, weekday,
 *     hour and goal-length refusals `schedule_create` emits;
 *   · `done_when` is NOT judged here. `doneWhenGate` returns a `Response` and
 *     belongs at the wire; the handler calls it, exactly as `schedule_create`
 *     does at its own line. Reimplementing the vocabulary here would be a
 *     fourth table of verifiers.
 *
 * ═════════════════════════════════════════════════════════════════════════
 * THE ONE BOUND THAT IS NEW, AND WHY IT IS A REFUSAL RATHER THAN A WARNING
 * ═════════════════════════════════════════════════════════════════════════
 *
 * Criterion 7 says "agents row AND skill bundle GRANTED". A grant row is not a
 * granted skill: `shapeClaimSkills` (`_shared/employee-claim.ts`) is what
 * actually hands skills to a worker, and it stops at `MAX_CLAIM_SKILLS = 12`
 * rows and `MAX_CLAIM_SKILL_CHARS = 24_000` characters. A template of twenty
 * skills would write twenty `employee_skills` rows, report success, and hand
 * the worker twelve — a bundle the founder believes is granted and the employee
 * has never seen. So the composed bundle is run THROUGH `shapeClaimSkills`
 * here, before anything is written, and a template whose bundle would be
 * clipped is refused with the number that would have been dropped.
 *
 * That is not a second implementation of the cap. It is the cap's own function,
 * asked the question at create time instead of at claim time.
 *
 * ═════════════════════════════════════════════════════════════════════════
 * WHERE THE TEMPLATE COMES FROM — A DECISION, NOT AN OMISSION
 * ═════════════════════════════════════════════════════════════════════════
 *
 * `docs/PLAN-EMPLOYEES.md` names a `role_templates` table. There is none, and
 * this module does not assume one: the template arrives in the request body.
 * `supabase/migrations/` belongs to another lane, and a factory that reads a
 * table nobody has created is a factory that cannot run at all. The exact table
 * this would need, if the founder later wants templates stored rather than
 * passed, is written out at the bottom of this file so the boundary is a
 * specification and not a shrug.
 *
 * The one convention this module DOES take from that document is §1's:
 * the role's standard of work is a skill whose slug is `<role>-standard`.
 * Nothing else in the template is derived; every other field is stated.
 */

import {
  composeSkill,
  type SkillFields,
  type SkillRefusal,
} from "./skills-edge.ts";
import {
  MAX_CLAIM_SKILLS,
  MAX_CLAIM_SKILL_CHARS,
  shapeClaimSkills,
} from "./employee-claim.ts";
import { composeScheduleRow } from "./scheduled-instructions.ts";
import { overCharLimit } from "./char-length.ts";

/**
 * `agents.display_name` / `agents.role_title`, in CHARACTERS.
 *
 * THIS ONE HAS NO CHECK CONSTRAINT BEHIND IT, and it is converted anyway. The
 * column is `display_name text not null`
 * (`20260812190000_control_plane.sql:39`) with no `char_length` bound, so
 * unlike `skills-edge.ts` there is no database to disagree with and nothing
 * unsafe was happening. What was happening is the §38 half on its own: the
 * refusal below says "a name of 1–120 characters" and `.length` counts UTF-16
 * code units, so a name of sixty emoji was refused as if it were 120 and told a
 * limit it was inside of. The constant already says `_CHARS`; now it is one.
 *
 * WHAT THIS DOES NOT FIX, named because it is one branch away.
 * `workspace/index.ts:1046` — the plain `hire` action, the other door onto the
 * same column — does `.trim().slice(0, 120)`: it TRUNCATES where this REFUSES,
 * silently, and it slices by code unit, so a name whose 120th unit lands
 * between a surrogate pair is stored with half a character on the end. That is
 * a different defect on a different action with its own callers, and it is
 * reported rather than changed here.
 */
export const MAX_EMPLOYEE_NAME_CHARS = 120;

/** How the role's standard of work is named. docs/PLAN-EMPLOYEES.md §1. */
export function standardSlugForRole(role: string): string {
  return `${role}-standard`;
}

export type TemplateRefusal = {
  ok: false;
  error: string;
  reason: string;
  status: number;
  /** Which field of the template. Omitted when the whole envelope is wrong. */
  at?: string;
};

export type EmployeePlan = {
  role: string;
  display_name: string;
  role_title: string | null;
  department_id: string;
  executor_uri: string | null;
  primary_mission_goal: string | null;
  /** The standard first, then the task skills — the order they are created in. */
  skills: SkillFields[];
  /** `composeScheduleRow`'s row, or null when the template asks for no rhythm. */
  schedule: Record<string, unknown> | null;
  /** Sum of every body in the bundle. Reported, so "granted" is a size. */
  bundle_chars: number;
};

export type EmployeePlanResult = { ok: true; plan: EmployeePlan } | TemplateRefusal;

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * THE CODE IS WRITTEN AT THE CALL SITE, AS A LITERAL, ON PURPOSE.
 *
 * `supabase/test/every-refusal-this-plane-can-emit-is-named-somewhere.test.mjs`
 * enumerates this plane's refusal codes by scanning `supabase/functions/**` for
 * `reason: "…"` and then greps the whole test tree for each one. A helper taking
 * the code as a POSITIONAL argument — `refuse("bad_template", 400, …)` — is
 * invisible to that scan, and a new refusal that the enumerator cannot see is a
 * refusal nothing will ever be forced to cover. That is the enumerator being
 * routed around, which is worse than the debt it would have recorded.
 *
 * So the argument is an object and the code is spelled at every site.
 */
function refuse(r: { reason: string; status: number; error: string; at?: string }): TemplateRefusal {
  return r.at
    ? { ok: false, reason: r.reason, status: r.status, error: r.error, at: r.at }
    : { ok: false, reason: r.reason, status: r.status, error: r.error };
}

/** A `composeSkill` / `composeScheduleRow` refusal, re-labelled with its field. */
function inherit(r: SkillRefusal | { error: string; reason: string }, at: string): TemplateRefusal {
  const status = (r as SkillRefusal).status;
  return {
    ok: false,
    reason: r.reason,
    status: typeof status === "number" ? status : 400,
    error: r.error,
    at,
  };
}

/**
 * Validate one whole role template. Writes nothing, reads nothing, and refuses
 * on the FIRST thing that is wrong, naming it.
 *
 * `overrides` is what the caller typed over the template — a name for this
 * particular hire, most of all. The template supplies the role; the founder
 * supplies the person.
 */
export function composeEmployeeTemplate(
  template: unknown,
  overrides: Record<string, unknown> = {},
): EmployeePlanResult {
  if (!template || typeof template !== "object" || Array.isArray(template)) {
    return refuse({
      reason: "bad_template",
      status: 400,
      error:
        "employee_create needs a role template — an object with a role, a standard of work, and the skills the role carries.",
    });
  }
  const t = template as Record<string, unknown>;

  /* ── the role ────────────────────────────────────────────────────────────
   * It is not decorative: it becomes the slug of the standard-of-work skill,
   * so a role that is not slug-shaped produces a skill that cannot be created.
   * The shape itself is judged by `composeSkill` below, which owns that
   * expression — this only insists the field is there at all. */
  const role = str(t.role);
  if (!role) {
    return refuse({
      reason: "bad_template",
      status: 400,
      error:
        "A role template needs a role — it names the standard of work every employee hired from this template carries.",
      at: "template.role",
    });
  }

  /* ── who this hire is ────────────────────────────────────────────────────
   * The name comes from the caller first and the template second: a template
   * is a role, and two Engineers are not the same person. */
  const displayName = str(overrides.display_name) || str(t.display_name);
  if (!displayName || overCharLimit(displayName, MAX_EMPLOYEE_NAME_CHARS)) {
    return refuse({
      reason: "bad_template",
      status: 400,
      error:
        `An employee needs a name of 1–${MAX_EMPLOYEE_NAME_CHARS} characters. `
        + "The template gives the role; you give the person.",
      at: "display_name",
    });
  }

  const roleTitleRaw = str(overrides.role_title) || str(t.role_title);
  if (overCharLimit(roleTitleRaw, MAX_EMPLOYEE_NAME_CHARS)) {
    return refuse({
      reason: "bad_template",
      status: 400,
      error: `role_title is at most ${MAX_EMPLOYEE_NAME_CHARS} characters.`,
      at: "role_title",
    });
  }

  const departmentId = str(overrides.department_id) || str(t.department_id) || "engineering";

  /* ── the standard of work ────────────────────────────────────────────────
   * REQUIRED, and this is the whole point of the template. An employee with
   * task skills and no standard is a worker told what to do and never told
   * what good looks like — docs/PLAN-EMPLOYEES.md §2 is entirely about that
   * gap. Its slug is derived, never supplied: a template that could name its
   * own standard slug could name `employee`, and the identity file on the
   * customer's machine would be overwritten by a document about code review. */
  const standardInput = t.standard;
  if (!standardInput || typeof standardInput !== "object" || Array.isArray(standardInput)) {
    return refuse({
      reason: "bad_template",
      status: 400,
      error:
        "A role template needs a standard of work — what good looks like for this role. Without it the employee is "
        + "told what to do and never told what done means.",
      at: "template.standard",
    });
  }
  const s = standardInput as Record<string, unknown>;
  const standard = composeSkill({
    slug: standardSlugForRole(role),
    title: s.title,
    trigger: s.trigger,
    body: s.body,
  });
  if (!standard.ok) return inherit(standard, "template.standard");

  /* ── the task skills ─────────────────────────────────────────────────────
   * May be empty: a role whose whole method IS its standard is a legitimate
   * template, and inventing a second skill to fill the array would be the
   * factory writing instructions nobody authored. */
  const taskInput = t.skills === undefined || t.skills === null ? [] : t.skills;
  if (!Array.isArray(taskInput)) {
    return refuse({
      reason: "bad_template",
      status: 400,
      error:
        "template.skills must be a list of skills (it may be empty — a role whose method is entirely its standard "
        + "is a real template).",
      at: "template.skills",
    });
  }

  const skills: SkillFields[] = [standard.row];
  const seen = new Set<string>([standard.row.slug]);
  for (let i = 0; i < taskInput.length; i++) {
    const entry = taskInput[i];
    const at = `template.skills[${i}]`;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      return refuse({
        reason: "bad_template",
        status: 400,
        error: "Each skill in a template is an object with slug, title, trigger and body.",
        at,
      });
    }
    const e = entry as Record<string, unknown>;
    const composed = composeSkill({
      slug: e.slug,
      title: e.title,
      trigger: e.trigger,
      body: e.body,
    });
    /* The reserved slug `employee` is refused HERE, at create, by the same
     * function `skill_create` calls — and it is refused AGAIN on the customer's
     * machine by `RESERVED_SKILL_SLUGS` in morning's knowledge-pack. Two layers
     * on purpose: this one can be shipped a fix, that one runs on a machine the
     * company does not own. Neither is redundant. */
    if (!composed.ok) return inherit(composed, at);
    /* A template that names one slug twice would have the second create
     * silently EDIT the first — `skill_create` upserts on (workspace_id, slug)
     * — and then the grant would collide on its own unique index. The founder
     * would be told a bundle of five landed when four did. */
    if (seen.has(composed.row.slug)) {
      return refuse({
        reason: "bad_template",
        status: 400,
        error:
          `"${composed.row.slug}" appears twice in this template. Each skill in a bundle is one instruction; `
          + "the second would overwrite the first.",
        at,
      });
    }
    seen.add(composed.row.slug);
    skills.push(composed.row);
  }

  /* ── the bundle has to FIT IN A CLAIM ────────────────────────────────────
   * Asked of `shapeClaimSkills` itself, which is the function that will
   * actually decide at claim time. See the header: a grant row the transport
   * drops is not a granted skill, and criterion 7 says granted. */
  const bundleChars = skills.reduce((n, sk) => n + sk.body.length, 0);
  const { dropped } = shapeClaimSkills(skills.map((sk) => ({ ...sk, status: "active" })));
  if (dropped > 0) {
    return refuse({
      reason: "bad_template",
      status: 400,
      error:
        `This template grants ${skills.length} skills totalling ${bundleChars} characters, and a claim carries at `
        + `most ${MAX_CLAIM_SKILLS} skills and ${MAX_CLAIM_SKILL_CHARS} characters — ${dropped} of them would never `
        + "reach the employee. Split the role into two employees, or shorten the instructions.",
      at: "template.skills",
    });
  }

  /* ── the rhythm ──────────────────────────────────────────────────────────
   * Optional. `done_when` inside it is left alone: `doneWhenGate` is the wire
   * gate and the handler runs it, the same way `schedule_create` does. */
  let schedule: Record<string, unknown> | null = null;
  if (t.schedule !== undefined && t.schedule !== null) {
    if (typeof t.schedule !== "object" || Array.isArray(t.schedule)) {
      return refuse({
        reason: "bad_template",
        status: 400,
        error: "template.schedule is an object, or absent.",
        at: "template.schedule",
      });
    }
    const composedSchedule = composeScheduleRow(t.schedule as Record<string, unknown>);
    if (!composedSchedule.ok) return inherit(composedSchedule, "template.schedule");
    schedule = composedSchedule.row;
  }

  return {
    ok: true,
    plan: {
      role,
      display_name: displayName,
      role_title: roleTitleRaw || null,
      department_id: departmentId,
      executor_uri: str(overrides.executor_uri) || str(t.executor_uri) || null,
      primary_mission_goal: str(overrides.primary_mission_goal) || str(t.primary_mission_goal) || null,
      skills,
      schedule,
      bundle_chars: bundleChars,
    },
  };
}

/* ═══════════════════════════════════════════════════════════════════════════
 * WHAT HAPPENS WHEN THE FOURTH CALL FAILS
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * READ THIS BEFORE BELIEVING THE WORD "TRANSACTION" ANYWHERE NEAR THIS ACTION.
 *
 * There is no transaction. The Edge talks to Postgres through PostgREST, and
 * every `.insert()` is its own transaction — five calls are five commits with
 * no envelope around them. A real all-or-nothing `employee_create` is one
 * `security definer` plpgsql function called through `sr.rpc(...)`, exactly the
 * way `reserve_mission_run` and `claim_mission_first` already are, and that
 * function lives in `supabase/migrations/`, which is another lane's territory.
 * The signature it would need is written at the bottom of this file.
 *
 * So this plane guarantees something WEAKER, and the weaker thing is stated
 * rather than dressed up:
 *
 *   ┌─────────────────────────────────────────────────────────────────────┐
 *   │ NO FAILURE PATH LEAVES AN EMPLOYEE THAT ANY READER ON THIS PLANE     │
 *   │ COUNTS AS HIRED. Some rows may survive. None of them is an employee. │
 *   └─────────────────────────────────────────────────────────────────────┘
 *
 * Two mechanisms, and the first is the one that matters:
 *
 * 1. THE AGENT IS BORN NOT-LIVE, AND ONE SINGLE-ROW UPDATE IS THE COMMIT.
 *    `employee_create` inserts the agent as `status: "archived"`,
 *    `hire_phase: "provisioning"` and flips it to `active`/`ready` as the LAST
 *    write, after the skills, the grants and the schedule have all landed.
 *    Every liveness reader on this plane keys on `status !== "archived"` —
 *    `teamFromAgents` (os-snapshot.ts:19), `activeHireableAgents`
 *    (os-snapshot.ts:99), the free-plan cap in `hire_agent`, the chat gate
 *    (employee-chat.ts:49), the social lead gate (social-lead-edge.ts:79) —
 *    so an interrupted create leaves a row that all five already refuse. This
 *    costs no migration and no new vocabulary: it reuses the word the plane
 *    already has for "this is not one of your employees".
 *
 * 2. WHAT IS LEFT OVER IS NEUTRALISED, NOT DELETED. `compensationPlan` below
 *    deactivates the schedule THIS CALL created and marks the agent `failed`;
 *    the skills it created are left active and reported (audit F3 — retiring
 *    them made the prescribed retry refuse its own slug). It never deletes, for two reasons that agree:
 *    `supabase/test/g0-leftovers.test.mjs:38` asserts `workspace/index.ts`
 *    contains no `.delete()` at all, and the reason it asserts that is the same
 *    reason a verdict written last Tuesday must stay able to say which
 *    instructions were in force. A failed hire is a fact, and facts are retired
 *    here, never removed.
 *
 * THREE THINGS THIS DOES NOT GIVE YOU, said plainly:
 *
 *   · A skill the template REUSED (one that already existed in the workspace)
 *     is never touched by compensation. It was the company's before this call
 *     and stays the company's — retiring it would let a failed hire disable an
 *     instruction other employees are carrying.
 *   · An `employee_skills` grant row cannot be removed. It is left pointing at
 *     an archived employee, and no reader hands work to an archived agent. The row is inert and it is REPORTED as left in place,
 *     never silently.
 *   · If the compensating pass ITSELF fails — the same database that just
 *     refused a write refusing another — the handler answers
 *     `employee_create_rollback_incomplete` with the row ids, and never `ok`.
 *     A green response over a half-written employee is the one outcome
 *     criterion 7 is worse off for.
 */

export type CompensationOp = {
  table: "scheduled_instructions" | "agents" | "skills";
  id: string;
  patch: Record<string, unknown>;
  why: string;
};

export type LeftInPlace = {
  table: string;
  ids: string[];
  why: string;
};

export type Compensation = {
  /** Applied in order. Reverse of the order the rows were written. */
  ops: CompensationOp[];
  /** Rows nothing in this handler can remove. Reported to the caller. */
  left_in_place: LeftInPlace[];
};

export type WrittenRows = {
  /** Skills this call INSERTED. Never the ones it found and reused. */
  createdSkillIds?: string[];
  agentId?: string | null;
  grantIds?: string[];
  scheduleId?: string | null;
};

/**
 * What to undo, given what was written. Pure: it decides, the handler executes,
 * and a plain-object test can watch it decide without a database.
 */
export function compensationPlan(written: WrittenRows, nowIso: string): Compensation {
  const ops: CompensationOp[] = [];
  const left: LeftInPlace[] = [];

  if (written.scheduleId) {
    ops.push({
      table: "scheduled_instructions",
      id: String(written.scheduleId),
      patch: { active: false, updated_at: nowIso },
      why: "a standing instruction for an employee that was never hired would enqueue work every morning",
    });
  }

  if (written.agentId) {
    ops.push({
      table: "agents",
      id: String(written.agentId),
      /* It was inserted archived, so this changes one field. Both are set
       * anyway: this op has to be correct on its own, not only as a follow-up
       * to an insert it cannot see. */
      patch: { status: "archived", hire_phase: "failed", updated_at: nowIso },
      why: "the hire did not complete, and `failed` is the word this plane already has for that",
    });
  }

  /* SKILLS THIS CALL CREATED ARE LEFT ACTIVE (audit F3). They used to be
   * retired here, and the retry this rollback prescribes ("call
   * employee_create again") then met its own `skill_retired` 409 — as did
   * every later hire from the same template. A created skill's only grant is
   * to the employee archived above, so it is inert; the retry reuses it. */
  if ((written.createdSkillIds || []).length) {
    left.push({
      table: "skills",
      ids: (written.createdSkillIds || []).map(String),
      why:
        "written by this call and left active: its only grant is to the archived employee above, so it is inert, "
        + "and the next employee_create reuses it instead of refusing a retired slug.",
    });
  }

  if ((written.grantIds || []).length) {
    left.push({
      table: "employee_skills",
      ids: (written.grantIds || []).map(String),
      why:
        "nothing in this handler deletes a row (supabase/test/g0-leftovers.test.mjs). These grants are inert: "
        + "they point at an archived employee.",
    });
  }

  return { ops, left_in_place: left };
}

/* ═══════════════════════════════════════════════════════════════════════════
 * THE BOUNDARY: WHAT A `role_templates` TABLE WOULD HAVE TO BE
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * This file stops here on purpose. `supabase/migrations/` is `migration-hand`'s
 * territory and no migration is written by this lane. If the founder wants
 * templates STORED rather than passed in each call, this is the shape that
 * would make `employee_create` take `template_id` instead of `template`, and
 * nothing above would change except where `composeEmployeeTemplate`'s first
 * argument is read from:
 *
 *   create table public.role_templates (
 *     id            uuid primary key default gen_random_uuid(),
 *     -- NULL means a template this product ships to every company. A tenant
 *     -- template is scoped; a stock one is readable by all and writable by
 *     -- none, which the Edge enforces by refusing a write where this is null.
 *     workspace_id  uuid references public.workspaces (id) on delete cascade,
 *     schema        text not null default 'sessiontwin.role_template.v1'
 *                     check (schema = 'sessiontwin.role_template.v1'),
 *     role          text not null
 *                     check (role ~ '^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$'),
 *     -- 39 not 48, because the standard's slug is `<role>-standard` and
 *     -- `skills.slug` stops at 48. A role that fits here always produces a
 *     -- slug that fits there; the alternative is a template that validates
 *     -- and then cannot create its own standard skill.
 *     title         text not null check (char_length(title) between 1 and 120),
 *     -- The whole template document: standard, skills[], schedule. Bounded by
 *     -- the transport, not by taste: MAX_CLAIM_SKILL_CHARS is 24000.
 *     template      jsonb not null check (
 *                     jsonb_typeof(template) = 'object'
 *                     and char_length(template::text) <= 32000),
 *     status        text not null default 'active'
 *                     check (status in ('active','retired')),
 *     created_at    timestamptz not null default now(),
 *     updated_at    timestamptz not null default now(),
 *     unique (workspace_id, role)
 *   );
 *
 * plus RLS enabled and deny-all for `anon` and `authenticated`, per
 * 20260813023000_rls_fail_closed.sql.
 *
 * AND THE OTHER HALF, WHICH IS THE ONE THAT ACTUALLY MATTERS. The compensating
 * path above exists because there is no transaction. A migration could remove
 * the need for it entirely:
 *
 *   create function public.create_employee_from_template(
 *     p_workspace_id uuid,
 *     p_agent        jsonb,   -- display_name, role_title, department_id, …
 *     p_skills       jsonb,   -- [{slug,title,trigger,body}, …] already validated
 *     p_schedule     jsonb    -- or null
 *   ) returns jsonb
 *   language plpgsql security definer set search_path = public
 *
 * One function body, one transaction, and the five writes either all land or
 * none do — with the validation staying at the Edge where the caller can be
 * told which field is wrong. That is a migration-lane change and the honest
 * upgrade path for this action. Until it exists, the guarantee is the one
 * stated above and not the one the word "transaction" implies.
 */
