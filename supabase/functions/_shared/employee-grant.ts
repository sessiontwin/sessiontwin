/**
 * WHAT THE COMPANY HANDED THE EMPLOYEE, RECORDED WHERE THE WIRE CANNOT REACH.
 *
 * ── WHY THIS FILE EXISTS ────────────────────────────────────────────────────
 *
 * This is the claim path's employee-binding block, lifted out of
 * `report/index.ts` unchanged, so that a SECOND caller can reach it without a
 * second copy. `verdicts.skills_granted` is filled by
 * `verdict-evidence-write.ts:skillsGrantedFromSteps(input.steps)` from a
 * `mission_steps` row whose `payload.source` is `cloud_claim`, and until
 * 2026-09-03 the CLAIM branch of `report/index.ts` was the only writer of that
 * row. A mission started by `morning run` (`action: "start"`) inserted a
 * missions row with no `agent_id` at all — no employee bound, no grant step,
 * and `skills_granted` null for ever on that path. `morning/lib/knowledge-pack.js`
 * says it in the product's own words: "unbound run — no employee: no role and
 * no skills reached the agent."
 *
 * A COPY WAS THE OBVIOUS FIX AND IS THE ONE THIS PLANE KEEPS PAYING FOR. The
 * scar has a name in this tree: `claimCapFailureEligible` reading
 * `machine_queue` while the claim side had already learned about `scan_queue`
 * (`_shared/claim.ts`), and the `PROTECTED`/regex drift at
 * `stwin/hooks/lib.mjs:2432`. Two writers of one unforgeable row would
 * desynchronise the same way — one of them would learn about a new column, a
 * new budget or a new source string, and the other would keep writing the old
 * shape into the same table under the same name. One implementation, imported.
 *
 * ── THE SECURITY PROPERTY, WHICH IS THE WHOLE POINT ─────────────────────────
 *
 * THE SKILLS ARE READ FROM THE DATABASE BY THE CLOUD. They are never taken
 * from a request body, and there is no parameter here through which a caller
 * could supply one. A caller naming an `agent_id` is naming a row it wants
 * bound; it is NOT supplying a grant. Everything recorded below is selected
 * out of `agents`, `employee_skills → skills` and `repositories` by the
 * service-role client, keyed by a workspace id the Edge resolved from the
 * credential — never by anything on the wire.
 *
 * The step is unforgeable for the same reason it was when only `claim` wrote
 * it: `report`'s `step`/`steps` actions overwrite `payload.source` with `"cli"`
 * after spreading the caller's payload, so `source: "cloud_claim"` is
 * unreachable from the wire, and `skillsGrantedFromSteps` requires that exact
 * source and drops everything else. A worker that posts
 * `stwin_type: "SkillsGranted"` into a note gets a note.
 *
 * ── NOTHING HERE MAY FAIL THE CALLER ────────────────────────────────────────
 *
 * On the claim path the lease is already taken by the time this runs, so a
 * throw would strand a mission under a lease nobody is working. On the start
 * path the missions row already exists and the run is already reserved, so a
 * throw would leave a mission the operator was never told about. Both halves
 * are therefore best-effort: a postgrest error RESOLVES as `{ error }` (so a
 * missing table on an unmigrated deployment is not an exception), and a `try`
 * absorbs anything that does throw. An employee we failed to read is handed
 * back as `null`, which every caller already handles.
 *
 * BEST-EFFORT IS A REPORTED OUTCOME, NOT AN UNOBSERVABLE ONE. Until 2026-09-06
 * the two writes below discarded their `{ error }` unread and leaned on a
 * `try/catch` that CANNOT FIRE for a database failure — measured against this
 * repository's own pinned client (@supabase/postgrest-js 1.19.2):
 * `PostgrestBuilder` sets `shouldThrowOnError = false` and throws only when it
 * is true, and even a fetch rejection is converted into a resolved `{ error }`.
 * So an RLS refusal, a trigger, a new NOT NULL or an unmigrated table vanished
 * with no log, no field and no exception — the exact mechanism that hid the
 * 2026-08-16 chat-echo 23502 for as long as it hid it, and the one that would
 * let `skill_carries` stay empty while `skill-carriage.ts:7` says an empty
 * table "reads as 'no skill ever carried'". `recordEmployeeGrant` now reads
 * both errors and RETURNS what happened; the caller decides whether to say so.
 * Nothing here fails the caller — that part is unchanged and load-bearing.
 *
 * ── null IS NOT [] ──────────────────────────────────────────────────────────
 *
 * `granted: null` means the read did not happen — UNKNOWN. `granted: []` means
 * the cloud measured that nothing travelled. Collapsing those two is the
 * failure the `verdicts.skills_granted` column comment exists to prevent, and
 * the starting values below are chosen for it: `[]` when there is no employee
 * on the mission at all (a fact this side measured), `null` the moment a read
 * that could fail is attempted.
 */
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { logInternalError } from "./client-error.ts";
import { type ClaimAgentRow, type ClaimEmployee, employeeForClaim, workerDiskSkills } from "./employee-claim.ts";
import {
  SKILL_CARRIES_CONFLICT,
  SKILL_CARRIES_TABLE,
  type SkillCarryRow,
  skillCarryRows,
} from "./skill-carriage.ts";
import { isMissingRosterColumn } from "./roster-map.ts";
import { isMissingVersionColumn } from "./skills-edge.ts";
import {
  grantedSkillPairs,
  grantStepPayload,
  grantStepTitle,
  type SkillGrantRecord,
} from "./verdict-evidence-write.ts";

/** What the company read, and what it is about to record about it. */
export type EmployeeGrant = {
  /** The payload the worker receives, budgeted. `null` when nothing carried. */
  employee: ClaimEmployee | null;
  /** `{slug, version}` pairs that travelled. `null` is UNKNOWN, `[]` is none. */
  granted: SkillGrantRecord[] | null;
  /** The `skill_carries` rows for this mission. Always a list, never null. */
  carries: SkillCarryRow[];
};

/**
 * What the two best-effort writes ACTUALLY did.
 *
 * `null` on either field is the §38 Unknown-shaped case with a name: NOT
 * ATTEMPTED. There was nothing to write — no carriage rows; the grant step is
 * always attempted since audit F249, an unreadable grant included — so
 * `false` would claim a failure that never happened and `true` would claim a
 * row that does not exist. `errors` is empty whenever both writes
 * either succeeded or were never made.
 */
export type GrantRecord = {
  /** The unforgeable `SkillsGranted` step. */
  step: boolean | null;
  /** The `skill_carries` rows. */
  carriage: boolean | null;
  /** One string per failed write: `"<table>: <fixed word>"` — never the
   *  database's sentence, which goes to the function log (audit F116). */
  errors: string[];
};

/** `readEmployeeGrant`'s answer plus what `recordEmployeeGrant` managed to write. */
export type BoundEmployeeGrant = EmployeeGrant & { recorded: GrantRecord };

/**
 * Postgrest resolves its failures, and its sentence names relations, columns
 * and constraints. Both callers of `bindEmployeeGrant` copy `errors` into the
 * body the worker receives (report `start` and `claim`), so the sentence goes
 * to the function log and the caller gets the table and a fixed word:
 * `insert_failed`, `seq_read_failed` or `threw` (audit F116).
 */
function writeFailure(table: string, err: unknown, word: string): string {
  logInternalError(`employee-grant.${table}.${word}`, err);
  return `${table}: ${word}`;
}

/**
 * The read half: who the employee is and what it carries, out of the database.
 *
 * `agentId` falsy — a mission with no employee bound — is the `[]` case: the
 * cloud measured that nothing travelled, and no read that could fail was made.
 */
export async function readEmployeeGrant(
  sr: SupabaseClient,
  opts: {
    workspaceId: string;
    missionId: string;
    agentId: string | null | undefined;
    repo?: string | null;
  },
): Promise<EmployeeGrant> {
  let employee: ClaimEmployee | null = null;
  let granted: SkillGrantRecord[] | null = [];
  let carries: SkillCarryRow[] = [];
  try {
    if (opts.agentId) {
      granted = null;
      /* TENANCY ON THE READ ITSELF, not only at the caller. `agents.workspace_id`
       * is `not null` (20260812190000), so this filter can never drop a
       * well-formed row; what it can do is refuse to shape an employee out of
       * ANOTHER company's agents row if a `missions.agent_id` ever pointed at
       * one. The claim path reached here through a workspace-scoped RPC and the
       * start path validates before calling, so this is a third belt — the same
       * shape 20260901140000 ("a grant cannot hand one company's skill to
       * another's employee") put in the database. */
      /* `roster_slug` (migration 20261021120000) is asked for FIRST and
       * dropped on retry only when the plane answers that THAT column is
       * missing — the `version` rule below, for the same reason: a plane whose
       * migration is not pushed must still hand the worker its employee, and
       * the claim then says `roster_slug: null` rather than losing them. Any
       * other failure is still a failed read and goes to the catch. */
      const agentRead = (cols: string) => sr
        .from("agents")
        .select(cols)
        .eq("id", opts.agentId)
        .eq("workspace_id", opts.workspaceId)
        .maybeSingle() as unknown as PromiseLike<{
          data: ClaimAgentRow | null;
          error: { code?: string; message?: string } | null;
        }>;
      let { data: agentRow, error: agentErr } = await agentRead(
        "id, display_name, role_title, department_id, roster_slug",
      );
      if (agentErr && isMissingRosterColumn(agentErr)) {
        ({ data: agentRow, error: agentErr } = await agentRead("id, display_name, role_title, department_id"));
      }
      /* A failed read is NOT "no such employee". Dropped, it shaped no
       * employee while the skills read below still answered — a grant recorded
       * as measured for an employee nobody could read. Thrown into the catch,
       * whose arm is the honest one: employee null, granted null (UNKNOWN). */
      if (agentErr) throw agentErr;
      /* `version` rides along with the grant, because a verdict cites
       * `{slug, version}` and the pair is what stays resolvable after a
       * retirement (20260830090000). It is asked for FIRST and dropped on
       * retry rather than omitted, so a plane that has the column records the
       * pair and a plane that does not still hands the worker every skill it
       * was granted — the skills the employee carries may never depend on
       * whether our evidence schema is current. */
      /* NAME THE KEY. employee_skills reaches skills through TWO foreign keys
       * since 20260901140000 (the single-column skill_id one and the composite
       * tenancy one), and PostgREST refuses a bare `skills (...)` embed with
       * 300 PGRST201 — which made this read fail on the hosted plane for a
       * month while every suite was green. The composite constraint is the one
       * a migration named itself, so its name cannot come out differently on
       * another database. Pinned by
       * supabase/test/an-embed-with-two-foreign-keys-names-the-one-it-means.test.mjs,
       * which reads these literals — keep them literal, not a constant. */
      let skillRows: Array<Record<string, unknown>> | null = null;
      let skillsRead = false;
      {
        /* `id` is on BOTH arms, unlike `version`: it is the primary key of a
         * table that has always had one, so it is not a column a deployment
         * can be missing, and `skill_carries.skill_id` is the citation-by-key
         * that the two jsonb stores cannot hold. It never reaches the worker —
         * `shapeClaimSkills` copies four named fields and `id` is not one. */
        const withVersion = await sr
          .from("employee_skills")
          .select("skills!employee_skills_skill_in_same_workspace (id, slug, title, trigger, body, status, version)")
          .eq("agent_id", opts.agentId)
          .eq("workspace_id", opts.workspaceId);
        if (!withVersion.error) {
          skillRows = withVersion.data;
          skillsRead = true;
        } else if (isMissingVersionColumn(withVersion.error)) {
          const plain = await sr
            .from("employee_skills")
            .select("skills!employee_skills_skill_in_same_workspace (id, slug, title, trigger, body, status)")
            .eq("agent_id", opts.agentId)
            .eq("workspace_id", opts.workspaceId);
          if (!plain.error) {
            skillRows = plain.data;
            skillsRead = true;
          }
        }
      }
      let understanding = null;
      if (opts.repo) {
        /* Enrichment, decided rather than dropped: an unreadable row leaves
         * `understanding` null, which `employeeForClaim` renders as NO
         * `code_context` key at all — absent, never an empty stack — and the
         * employee and its grant still travel. */
        const { data: repoRow, error: repoErr } = await sr
          .from("repositories")
          .select("understanding")
          .eq("workspace_id", opts.workspaceId)
          .eq("full_name", opts.repo)
          .eq("status", "active")
          .maybeSingle();
        understanding = repoErr ? null : (repoRow?.understanding ?? null);
      }
      /* PostgREST types an embed as an array even when the foreign key makes it
       * one row, and returns a bare object at runtime. Flatten so both shapes
       * arrive as a flat list of skills. */
      const flatSkills = (skillRows || []).flatMap((row) => row?.skills ?? []);
      employee = employeeForClaim(agentRow, flatSkills, { understanding });
      /* An unread grant is not an empty one (audit F38): `skills: []` alone is
       * what a revocation looks like on the wire, and morning removed every
       * skill it had written last run on it. Said, so the worker keeps them. */
      if (employee && !skillsRead) employee.skills_unknown = true;
      /* What the worker will actually HOLD on disk — `employee.skills` after
       * the claim cap, and then after the worker's own task-skill budget
       * (`workerDiskSkills`). The wire still carries every skill that fit the
       * claim; the record cites only the ones morning writes, because a
       * verdict must cite what the worker was holding rather than what we
       * handed it (audit F35: 89 granted across the 18 templates, 40 on disk,
       * and all 89 recorded). Still null when the read never succeeded. */
      const onDisk = workerDiskSkills(employee?.skills).carried;
      granted = skillsRead ? grantedSkillPairs(onDisk, flatSkills) : null;
      /* Same input, same budgets, same order, so the rows agree with what
       * reached disk rather than with what was bound or sent. A skill either
       * budget dropped gets no carriage. */
      carries = skillsRead
        ? skillCarryRows(onDisk, flatSkills, {
          workspace_id: opts.workspaceId,
          mission_id: opts.missionId,
        })
        : [];
    }
  } catch {
    employee = null;
    granted = null;
    carries = [];
  }
  return { employee, granted, carries };
}

/**
 * The write half: the unforgeable `SkillsGranted` step, and the carriage rows.
 *
 * `hasEmployee` is passed rather than derived from `granted`, because an empty
 * list has two very different causes and the row has to say which: an employee
 * holding no active grants, or a mission with no employee on it at all. Both
 * are "carried nothing"; only one is a hiring question.
 */
export async function recordEmployeeGrant(
  sr: SupabaseClient,
  opts: {
    workspaceId: string;
    missionId: string;
    hasEmployee: boolean;
    granted: SkillGrantRecord[] | null;
    carries: SkillCarryRow[];
    /** `missions.claim_count` as this claim left it — stamped on the step. */
    claimCount?: number | null;
  },
): Promise<GrantRecord> {
  const { granted, carries } = opts;
  const errors: string[] = [];
  let step: boolean | null = null;
  let carriage: boolean | null = null;
  /* Written where a worker cannot reach it — see this file's header for why
   * `cloud_claim` is unreachable from the wire. Best-effort: a record of what
   * we sent must never be the reason the caller fails.
   *
   * WRITTEN EVEN WHEN THE GRANT IS UNKNOWN (audit F249). `granted: null` used
   * to write nothing, and on a re-claimed mission that left the PREVIOUS
   * claim's step as the newest one — so verify cited claim 1's skills as what
   * claim 2 carried, stamped "recorded by the company", while claim 2's worker
   * had been handed none. The step with no `skills` key is the boundary that
   * reads back as UNKNOWN. */
  {
    step = false;
    try {
      /* The seq the caller's own steps have already taken. Read rather than
       * assumed: on the start path the "CLI run started" plan step is already
       * at seq 1 by the time this runs, and a second row claiming seq 1 would
       * be a duplicate of a number the timeline orders by. */
      const { data: lastStep, error: seqErr } = await sr
        .from("mission_steps")
        .select("seq")
        .eq("mission_id", opts.missionId)
        .eq("workspace_id", opts.workspaceId)
        .order("seq", { ascending: false })
        .limit(1)
        .maybeSingle();
      /* A failed seq read is not "no steps yet": dropped, it wrote this row at
       * seq 1 over the plan step already sitting there. No write, and the
       * failure is reported like any other. */
      if (seqErr) {
        errors.push(writeFailure("mission_steps", seqErr, "seq_read_failed"));
      } else {
        const { error } = await sr.from("mission_steps").insert({
          mission_id: opts.missionId,
          workspace_id: opts.workspaceId,
          seq: Number(lastStep?.seq || 0) + 1,
          kind: "note",
          title: grantStepTitle(granted, { employee: opts.hasEmployee }),
          detail: granted
            ? "Recorded by the company at claim time — what the employee "
              + "was carrying when the work started, not the worker's account of it."
            : "Recorded by the company at claim time — the employee's grant could "
              + "not be read, so what this claim carried is UNKNOWN.",
          payload: grantStepPayload(granted, { employee: opts.hasEmployee, claimCount: opts.claimCount }),
        });
        /* READ, not discarded. This is the arm that actually fires: postgrest
         * resolves an RLS refusal, a duplicate `seq` and a missing column here,
         * and the `catch` below sees none of them. */
        if (error) errors.push(writeFailure("mission_steps", error, "insert_failed"));
        else step = true;
      }
    } catch (e) {
      /* Kept for what it really covers: a client that throws before the
       * request is built. The seq read's refusal is answered above, by name,
       * and no row is written after it. */
      errors.push(writeFailure("mission_steps", e, "threw"));
    }
  }

  /* THE CARRIAGE ROWS. The third place this grant is recorded, and the only one
   * that can ever answer whether the skill reached the employee's DISK: the
   * `reported_*` block is filled later by an UPDATE from the machine that wrote
   * the file, and this INSERT is what makes that UPDATE possible at all.
   * Without it `skill_carries` stays empty for ever and reads as "no skill was
   * ever carried", which is a measurement of nothing — the table was applied to
   * production on 2026-08-30 with no writer and reported exactly that.
   *
   * `ignoreDuplicates`, never a real upsert. A mission gets up to 3 machine
   * leases, so a second claim re-grants the same skills, and
   * `skill_carries_mission_skill_uidx` is what keeps the >=5 threshold from
   * counting one mission twice. DO NOTHING leaves the first row — and any
   * report already attached to it — untouched; DO UPDATE would move
   * `granted_at`, which the guard trigger refuses outright. */
  if (carries.length) {
    carriage = false;
    try {
      const { error } = await sr.from(SKILL_CARRIES_TABLE).upsert(carries, {
        onConflict: SKILL_CARRIES_CONFLICT,
        ignoreDuplicates: true,
      });
      /* The table was applied to production on 2026-08-30 with no writer and
       * reported "no skill was ever carried" for it. A write that fails here
       * reproduces that reading exactly, so it may not be silent. */
      if (error) errors.push(writeFailure(SKILL_CARRIES_TABLE, error, "insert_failed"));
      else {
        /* DO NOTHING IS NOT "LANDED" (audit F250). On a re-claim the row an
         * earlier claim wrote stands, and `skill_version` is immutable (the
         * guard trigger). When it holds a DIFFERENT version than this claim
         * carried, nothing of this claim's carriage was written — said, with
         * both versions, instead of `true`. Same version: the standing row is
         * this claim's evidence too. A per-claim row needs a migration. */
        const { data: standing, error: readErr } = await sr.from(SKILL_CARRIES_TABLE)
          .select("skill_id, skill_version")
          .eq("workspace_id", opts.workspaceId)
          .eq("mission_id", opts.missionId)
          .in("skill_id", carries.map((c) => c.skill_id));
        if (readErr) {
          errors.push(`${SKILL_CARRIES_TABLE}: written, but could not be read back to confirm which claim's version it holds`);
        } else {
          const sent = new Map(carries.map((c) => [String(c.skill_id), Number(c.skill_version)]));
          const stale = (standing || []).filter((row: Record<string, unknown>) =>
            sent.has(String(row.skill_id)) && Number(row.skill_version) !== sent.get(String(row.skill_id)));
          for (const row of stale) {
            errors.push(
              `${SKILL_CARRIES_TABLE}: skill ${row.skill_id} is already recorded at version ${row.skill_version} `
                + `by an earlier claim of this mission; this claim carried version ${sent.get(String(row.skill_id))} `
                + "and the row is not rewritten",
            );
          }
          carriage = stale.length === 0;
        }
      }
    } catch (e) {
      errors.push(writeFailure(SKILL_CARRIES_TABLE, e, "threw"));
    }
  }
  return { step, carriage, errors };
}

/**
 * Read, then record. The whole block as the claim path always ran it, and the
 * only entry point a new caller should need.
 *
 * `recorded` rides along so a caller can SAY what happened. Both existing
 * callers destructure (`{ employee }`) or read named fields off the result, so
 * the extra field costs them nothing and neither of them is obliged to use it.
 */
export async function bindEmployeeGrant(
  sr: SupabaseClient,
  opts: {
    workspaceId: string;
    missionId: string;
    agentId: string | null | undefined;
    repo?: string | null;
    /** `missions.claim_count` as this claim left it. See `recordEmployeeGrant`. */
    claimCount?: number | null;
  },
): Promise<BoundEmployeeGrant> {
  const read = await readEmployeeGrant(sr, opts);
  const recorded = await recordEmployeeGrant(sr, {
    workspaceId: opts.workspaceId,
    missionId: opts.missionId,
    hasEmployee: Boolean(opts.agentId),
    granted: read.granted,
    carries: read.carries,
    claimCount: opts.claimCount,
  });
  return { ...read, recorded };
}
