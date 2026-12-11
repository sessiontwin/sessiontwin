-- 2026-08-30 · A skill that never reached disk cannot have fired.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- THE MEASUREMENT THAT CHANGED THIS TASK, BEFORE ANYTHING ELSE
-- ═══════════════════════════════════════════════════════════════════════════
--
-- The brief for this file opened with a measurement:
--
--     grep -rc "skill_fired" sessiontwin/supabase/functions/   →   0
--
-- That number is correct — re-run today, still 0, and 0 in this directory too.
-- It is also measuring the wrong string. Re-measured 2026-08-30 in the same
-- tree:
--
--     grep -rc "SkillsGranted" sessiontwin/supabase/functions/  →   2
--     grep -rc "cloud_claim"   sessiontwin/supabase/functions/  →   3
--
-- A per-claim record of which skills the company handed over ALREADY EXISTS
-- and is already committed (`3f68810`). At claim time `report/index.ts:552-562`
-- inserts a `mission_steps` row whose payload is built by `grantStepPayload`
-- (`_shared/verdict-evidence-write.ts:204`):
--
--     { stwin_type: "SkillsGranted", source: "cloud_claim",
--       skills: [{slug, version}], employee: bool, recorded_by: "cloud_recorded" }
--
-- and `verify` reads it back out of storage (`skillsGrantedFromSteps`, :241)
-- into `verdicts.skills_granted` (20260830093000). So `docs/PLAN-EMPLOYEES.md`
-- §9's cut item 2 — "Revives when a `skill_fired` ledger event exists" — is
-- already revived in substance under a different name, and for EVERY claim,
-- including the abandoned ones that never produce a verdict at all. Anyone
-- planning to build "the carriage store" from scratch is about to build a
-- third copy of a fact this plane records twice.
--
-- That finding is the first half of this file. The second half is the fact
-- neither of those two stores holds, and neither one CAN.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- THREE WORDS THAT ARE NOT SYNONYMS, AND ONLY ONE COLUMN FAMILY FOR THEM
-- ═══════════════════════════════════════════════════════════════════════════
--
-- GRANTED — the skill was selected by the cloud and put in the claim response.
--   OBSERVED, cloud-side, by the party that did the selecting. It cannot be
--   forged from the wire: `report`'s step-write overwrites `payload.source`
--   with "cli" (report/index.ts:749), so `source: "cloud_claim"` is
--   unreachable from a worker. Stored twice already, above. NOT STORED AGAIN
--   HERE as content — this table's row EXISTS because of a grant, and carries
--   the two things the existing stores cannot carry (a foreign key and the
--   version, below), and no third copy of the pair list.
--
-- CARRIED — the skill was written to `<repo>/.claude/skills/<slug>/SKILL.md`,
--   so it was physically present for the model to load. OBSERVED, but on the
--   FOUNDER'S MACHINE, by `materializeSkills` (`morning/lib/knowledge-pack.js`).
--   NOT stored anywhere, in any plane, today.
--
--   GRANTED IS NOT CARRIED, and the gap is not hypothetical — it is five
--   enumerated branches in that one function, each of which returns a granted
--   skill in `refused` rather than `written`:
--
--       bad_slug        the slug failed SKILL_SLUG
--       reserved_slug   RESERVED_SKILL_SLUGS — "employee" would have replaced
--                       who the worker is
--       no_instruction  a name with an empty body: reads as capability, is none
--       escapes_repo    the target resolved outside `.claude/skills`
--       write_failed    the filesystem said no
--
--   And the scar is one migration old in the other direction: 20260827100000's
--   own header records that for an unknown period EVERY live mission resolved
--   `no_employee` and wrote nothing, while the cloud believed it had a
--   transport. A store that infers "carried" from "granted" would have read
--   green through all of it.
--
-- FIRED — the model actually loaded the file and let it change what it did.
--   **NOT OBSERVABLE. BY ANYTHING. HERE.** `materializeSkills` writes the file
--   and Claude Code decides, on its own, from the frontmatter `description:`,
--   whether to load it. Nothing in this architecture sees that decision: not
--   the database, not the Edge, not `morning`, not the verifier.
--
--   SO THERE IS NO COLUMN FOR IT. Not a nullable one, not a "reported" one.
--   This is rule 1 of 20260830120000 run again: the way to stop a fact being
--   fabricated is to give it nowhere to land. To make that hold, this table
--   has NO free-text column, NO jsonb column and NO boolean at all — there is
--   not one bag in the schema where `fired: true` could be parked and later
--   read back as a measurement. `reported_outcome` is an allow-list of exactly
--   two words and neither of them means "the model used it".
--
--   WHO COULD EVER WRITE SUCH A COLUMN HONESTLY, named so the answer is
--   checkable rather than rhetorical: only the model runtime itself, by
--   reporting which skills it loaded — a Claude Code transcript or telemetry
--   surface that this repository does not have, does not read, and cannot
--   fabricate. If that surface ever exists, `fired` is a new column in a new
--   timestamped file, written by whoever owns that reader, where a reviewer
--   sees it. Until then the honest name for the best number available is
--   CARRIED, and this file says CARRIED everywhere it means it.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- WHY THIS TABLE IS NOT THE THIRD COPY
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Four things it holds that `verdicts.skills_granted` and the `cloud_claim`
-- step cannot, checked one at a time rather than asserted:
--
--   1. THE MATERIALIZATION OUTCOME. The whole of `reported_*`. Both existing
--      stores are written cloud-side; the disk is on their machine. Neither can
--      ever hold this, however they are extended.
--
--   2. A FOREIGN KEY. Both existing stores cite a skill by SLUG STRING inside
--      jsonb. `skill_id uuid references public.skills (id) on delete no action`
--      turns "skill_retire never hard-deletes, so a citation stays answerable"
--      from a comment in an Edge handler (`workspace/index.ts:1549-1552`) into
--      a constraint the database enforces — which is the entire reason this
--      territory is separate from the Edge's. Checked before writing: nothing
--      in `supabase/functions/` deletes a `skills` row (`skill_retire` is an
--      UPDATE to status), so this FK refuses nothing that runs today. It
--      refuses the delete somebody adds next year.
--
--      `no action` and not `restrict`, for the reason 20260830120000 gives at
--      length: `restrict` fires immediately and would make a whole workspace
--      undeletable, while `no action` is checked at end of statement, so a
--      `delete from public.workspaces` that cascades this table and `skills`
--      away together still succeeds. Tenant deletion stays total.
--
--   3. THE VERSION AS AN INTEGER, NOT A STRING. `SkillGrantRecord` is
--      `{slug, version: string | null}` — the version arrives stringly-typed
--      and nullable through jsonb. `skill_version integer not null check
--      (>= 1)` cannot hold "3 " or "v3" or nothing at all.
--
--   4. ONE ROW PER (MISSION, SKILL), ENFORCED. A machine_queue mission gets up
--      to 3 leases (20260821170000) and a fleet_queue mission is not capped at
--      all, so the SkillsGranted step is written once PER CLAIM. Counting
--      "missions" off those steps means trusting `count(distinct mission_id)`
--      over an unconstrained jsonb payload. Here the unique index IS the
--      count: a re-claim cannot inflate the ≥5 threshold, because there is no
--      second row for it to inflate.
--
-- And the number this table gives the policy is the BETTER number, not merely
-- another one. "Carried in ≥5 missions" counted over grants counts the five
-- refusal branches above as carriages. Counted over `reported_outcome =
-- 'written'` it counts the missions where the instruction was actually on disk
-- where the model could read it. A skill retired for not moving a PASS rate it
-- was never present for would be the policy grading the transport.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- HOW THE SCHEMA STOPS A SELF-REPORT LANDING UNMARKED
-- ═══════════════════════════════════════════════════════════════════════════
--
-- The `reported_*` block is the only worker-authored data in the table, and it
-- is marked four ways, because a comment alone is not a mechanism:
--
--   · IN THE NAME. Every self-reported column is prefixed `reported_`. A query
--     result, a PostgREST body and a founder's screen all carry the provenance
--     without anyone having to remember it. `granted_at` has no prefix because
--     the cloud wrote it.
--
--   · BY OPERATION. The guard trigger REFUSES an INSERT that carries any
--     `reported_*` value. The carriage row is created empty by the claim path;
--     a report is an UPDATE onto a row that already exists. So a worker can
--     annotate a grant it was given and can never conjure one it was not —
--     which is what bounds the ≥5 count to grants the cloud actually made.
--
--   · BY IMMUTABILITY. The same trigger refuses any UPDATE that changes
--     `id`, `workspace_id`, `mission_id`, `skill_id`, `skill_version` or
--     `granted_at`. The self-report can fill the block beside the cloud's
--     record and can never rewrite it.
--
--   · BY IRREVERSIBILITY. A report may be superseded by a later one — a
--     mission's second lease may materialize what its first refused, and the
--     last word wins for the same reason `skillsGrantedFromSteps` takes the
--     last cloud grant. It may never be set back to NULL. "Refused" cannot be
--     quietly downgraded to "never reported".
--
-- WHAT THIS DOES NOT CLOSE, said plainly. Every Edge caller is `service_role`
-- and the database cannot see which handler holds the connection. A handler
-- that writes `reported_outcome = 'written'` without looking at a disk is
-- lying, and no constraint here can catch it. What the trigger bounds is the
-- SHAPE of the lie: it must be attached to a grant the cloud itself recorded,
-- it cannot invent the carriage, it cannot alter what was granted, and it
-- cannot erase a refusal. That residual is `edge-hand`'s to honour and
-- `plane-test-mender`'s to grade; it is named here rather than papered over.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- THE RETIREMENT QUERY — the whole point of the store
-- ═══════════════════════════════════════════════════════════════════════════
--
-- `docs/PLAN-EMPLOYEES.md` §9, cut item 2: "retire a skill whose trigger
-- matched in ≥5 missions and whose role's first-attempt PASS rate did not
-- move — an enumerable trigger bound to `verdicts.attempt`, not 'when stale'."
--
-- TWO HONEST CORRECTIONS TO THAT WORDING, because writing the query is what
-- exposed them:
--
--   (a) "TRIGGER MATCHED" IS NOT OBSERVABLE AND NEVER WILL BE.
--       `skills.trigger` is prose — its own column comment (20260827100000)
--       says "Prose, not a matcher: the employee reads it." Nothing matches
--       it; a model reads it and decides. The nearest honest substitute is
--       "was carried", which is what this table counts, and the query says
--       `carried_n` rather than borrowing the word "matched".
--
--   (b) "DID NOT MOVE" NEEDS A BASELINE OF COMPARABLE SIZE. The rule as
--       written names ≥5 only on the carried side. Five carried missions
--       against one bare one is not a comparison, and retiring on it would be
--       exactly the guess the item was cut to avoid. The query below requires
--       ≥5 on BOTH arms. That is an addition to their rule, flagged here rather
--       than smuggled in, and it is theirs to accept or drop.
--
-- Runs against this schema today; it returns zero rows, because the table is
-- empty and an empty table retires nothing:
--
--     with graded as (
--       select m.id                                        as mission_id,
--              m.workspace_id,
--              coalesce(a.role_title, a.department_id)     as role,
--              v.passed
--         from public.missions m
--         join public.agents   a on a.id = m.agent_id
--         join public.verdicts v on v.mission_id = m.id and v.attempt = 1
--     ),
--     reached_disk as (
--       select distinct c.skill_id, c.mission_id
--         from public.skill_carries c
--        where c.reported_outcome = 'written'
--     ),
--     arms as (
--       select s.id as skill_id, s.slug, s.workspace_id, g.role,
--              count(*) filter (where d.mission_id is not null)              as carried_n,
--              count(*) filter (where d.mission_id is not null and g.passed) as carried_pass,
--              count(*) filter (where d.mission_id is null)                  as bare_n,
--              count(*) filter (where d.mission_id is null and g.passed)     as bare_pass
--         from public.skills s
--         join graded g on g.workspace_id = s.workspace_id
--         left join reached_disk d on d.skill_id = s.id and d.mission_id = g.mission_id
--        where s.status = 'active'
--        group by s.id, s.slug, s.workspace_id, g.role
--     )
--     select workspace_id, slug, role, carried_n, bare_n,
--            round(carried_pass::numeric / carried_n, 3) as rate_carried,
--            round(bare_pass::numeric    / bare_n,    3) as rate_bare
--       from arms
--      where carried_n >= 5
--        and bare_n    >= 5
--        and carried_pass::numeric / carried_n <= bare_pass::numeric / bare_n
--      order by workspace_id, slug, role;
--
-- IT IS A QUERY AND NOT A VIEW, DELIBERATELY, and the reason is a gap in the
-- gate rather than taste. `scripts/migrations-apply-check.sh` proves tenancy by
-- enumerating `pg_class` where `relkind = 'r'` — ordinary tables only — and its
-- scaffolding runs `grant select on ALL TABLES in schema public to anon,
-- authenticated`, which in Postgres includes views. A view over these tables
-- created without `security_invoker = true` runs with its owner's rights, so it
-- would hand a browser session every workspace's carriage data AND PASS THE
-- GATE SILENTLY, because no view is ever enumerated. That is a finding for
-- `gate-warden` (`scripts/migrations-apply-check.sh`, the `c.relkind = 'r'`
-- predicate in the tenancy block) and not a file this lane edits. Shipping a
-- view into a gate that cannot see it is `.claude/skills/
-- a-check-that-ceased-to-exist` in one line, so this lane ships the query as
-- text and the finding as a sentence.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- STATUS
-- ═══════════════════════════════════════════════════════════════════════════
--
-- WRITTEN, NOT APPLIED. This file reaches the live project only when the
-- founder runs `supabase db push`; until then it has touched nothing.
--
-- NOTHING WRITES THESE ROWS YET. The claim-time insert and the worker's report
-- are `edge-hand`'s (`supabase/functions/`) and `morning`'s; the suite that
-- grades this is `plane-test-mender`'s. Until they exist the table is empty on
-- arrival, and the retirement query correctly retires nothing. An empty table
-- is not telemetry.
--
-- NOT_MEASURED: that any skill improves any PASS rate (the §5 prediction is
-- unrun); index performance; lock behaviour; the workspace-cascade interaction
-- with `on delete no action`, since no gate in this repository deletes a
-- workspace.
--
-- RLS follows 20260813023000_rls_fail_closed.sql exactly: enabled, `anon` and
-- `authenticated` denied with `using (false) with check (false)`. Every real
-- read is `service_role` through the Edge, scoping by `workspace_id` itself.

create table if not exists public.skill_carries (
  id uuid primary key default gen_random_uuid(),

  -- Resolved by the Edge from the claim, never read off a request body.
  workspace_id uuid not null references public.workspaces (id) on delete cascade,

  -- Cascades: a carriage whose mission is gone counts toward nothing, which is
  -- the opposite of a founder ruling and the same as mission_steps.
  mission_id uuid not null references public.missions (id) on delete cascade,

  -- THE CITATION, BY KEY. See the header: this is what neither existing store
  -- can hold, and it is what makes "resolvable forever" a constraint.
  skill_id uuid not null references public.skills (id) on delete no action,

  -- The bytes that were in force, as an integer rather than as jsonb prose.
  skill_version integer not null check (skill_version >= 1),

  -- ── WHAT THE CLOUD OBSERVED ──────────────────────────────────────────────
  granted_at timestamptz not null default now(),

  -- ── WHAT THE WORKER REPORTED ─────────────────────────────────────────────
  -- Every column below is a self-report and says so in its own name. The guard
  -- trigger makes this block UPDATE-only, unerasable, and unable to sit beside
  -- an altered grant. There is deliberately no 'fired' among them, and no
  -- untyped column anywhere in this table for one to hide in.
  reported_at timestamptz,

  reported_outcome text
    check (reported_outcome in ('written', 'refused')),

  -- The five branches of materializeSkills, enumerated. A sixth reason added
  -- to that function is REFUSED here rather than silently coerced into one of
  -- these — a loud drift detector, whose cost is that the report is lost until
  -- this list is opened in a new migration. Loud and lost beats quiet and wrong.
  reported_refusal text
    check (reported_refusal in
      ('bad_slug', 'reserved_slug', 'no_instruction', 'escapes_repo', 'write_failed')),

  reported_bytes integer
    check (reported_bytes is null or reported_bytes between 0 and 100000),

  reported_digest text
    check (reported_digest is null or reported_digest ~ '^[0-9a-f]{64}$'),

  -- One carriage per skill per mission. The unique index IS the count the ≥5
  -- threshold reads, so a re-claim (up to 3 leases on machine_queue, uncapped
  -- on fleet_queue) cannot inflate it.
  constraint skill_carries_mission_skill_uidx unique (mission_id, skill_id),

  -- A report is whole or it is absent. A half-filled block would read as a
  -- measurement on every surface that checks one column and not the others.
  constraint skill_carries_report_is_whole check (
    case
      when reported_at is null then
        reported_outcome is null and reported_refusal is null
        and reported_bytes is null and reported_digest is null
      when reported_outcome = 'written' then
        reported_refusal is null
      when reported_outcome = 'refused' then
        reported_refusal is not null
        and reported_bytes is null and reported_digest is null
      -- `else false`, load-bearing exactly as in founder_rulings_one_subject:
      -- a word added to reported_outcome without opening this constraint in
      -- the same migration is REFUSED, never admitted unshaped.
      else false
    end
  )
);

comment on table public.skill_carries is
  'One row per (mission, skill) recording that a skill was GRANTED into a claim and, separately, whether the worker reported it MATERIALIZED to <repo>/.claude/skills/<slug>/SKILL.md. There is no column for whether the model FIRED it, because nothing in this architecture can observe that decision — Claude Code loads a skill on its own from the frontmatter description, and no database, Edge handler, runtime or verifier here sees it. Carried is the best honest number and this table says carried everywhere it means it. It is not a third copy of verdicts.skills_granted / the cloud_claim mission_steps row: see the migration header for the four facts those cannot hold.';

comment on column public.skill_carries.workspace_id is
  'Resolved by the Edge from the claim, never taken from the request body. A tenant key a client can name is a tenant key a client can cross.';

comment on column public.skill_carries.mission_id is
  'The mission the skill was carried into — the unit the >=5 threshold counts. on delete cascade: a carriage with no mission counts toward nothing, and mission_steps already takes this line for the same reason.';

comment on column public.skill_carries.skill_id is
  'The skill row itself, by foreign key. verdicts.skills_granted and the cloud_claim step both cite a skill by SLUG STRING inside jsonb, which resolves only while somebody remembers not to delete the row; this key makes the database refuse the delete instead. on delete NO ACTION, not restrict, so a delete from public.workspaces that cascades this table and skills away together still succeeds — tenant deletion stays total (the argument is spelled out in 20260830120000).';

comment on column public.skill_carries.skill_version is
  'skills.version at claim time (20260830090000), as an integer. The existing stores carry it as a nullable string through jsonb, so "3 ", "v3" and absent all survive there; they cannot survive here. Without it a carriage recorded against version 3 silently reads as version 4 after the next upsert.';

comment on column public.skill_carries.granted_at is
  'When the cloud put this skill in the claim. THE ONLY UNPREFIXED TIMESTAMP IN THE TABLE, because it is the only one the cloud observed itself. Immutable: the guard trigger refuses any UPDATE that changes it.';

comment on column public.skill_carries.reported_at is
  'When the WORKER reported what it did with the file. A SELF-REPORT, as the reported_ prefix on every column in this block says. NULL means no report arrived — UNKNOWN — which is a different fact from a report saying the write was refused, and no reader may collapse them. Settable only by UPDATE onto a row the cloud already created, and never settable back to NULL.';

comment on column public.skill_carries.reported_outcome is
  'written | refused — what materializeSkills (morning/lib/knowledge-pack.js) did with this skill. Exactly two words, and neither means "the model used it": FIRING IS NOT OBSERVABLE HERE and has no column, in this table or any other. Only reported_outcome = ''written'' should be counted as a carriage by the retirement policy, because a refused skill was never on disk for the model to read.';

comment on column public.skill_carries.reported_refusal is
  'Which of materializeSkills'' five refusal branches fired: bad_slug | reserved_slug | no_instruction | escapes_repo | write_failed. This enumeration is the proof that GRANTED is not CARRIED — five reachable ways a granted skill reaches nobody. Required when reported_outcome is refused and forbidden otherwise. A sixth reason added to that function is REFUSED here rather than coerced, so the drift is loud.';

comment on column public.skill_carries.reported_bytes is
  'wc -c of the SKILL.md the worker says it wrote, 0..100000 (skills.body is capped at 8000 chars, so a plausible file is far under). A SELF-REPORT THAT NOTHING CHECKS — it is here because docs/PLAN-EMPLOYEES.md §6 measures materialized bytes per mission by hand today and this makes it a query, not because anyone verified it. NULL is UNKNOWN, never 0.';

comment on column public.skill_carries.reported_digest is
  'sha256 hex of the SKILL.md content as the worker wrote it. Unlike reported_bytes this one is EVIDENCE rather than a claim, on the same recipe verdicts.pack_digest uses: the founder can recompute it from their own tree with shasum -a 256 and does not have to take the writer''s word. An edit to that file after the fact becomes detectable instead of invisible. No path column accompanies it: the path is derivable as .claude/skills/<slug>/SKILL.md, and materializeSkills returns an ABSOLUTE one, which would leak the layout of their machine (the rule founder_rulings.subject_path already states).';

-- ONE INDEX, matching the shape of verdicts_workspace_idx: every real read is
-- service_role scoping by workspace_id itself, and the retirement query groups
-- by skill within a workspace. That is a declared read pattern — the query is
-- in this header — and not a speculative one. Nothing further is added: the
-- unique constraint above already indexes (mission_id, skill_id).
create index if not exists skill_carries_workspace_skill_idx
  on public.skill_carries (workspace_id, skill_id);

-- ── THE GUARD ──────────────────────────────────────────────────────────────
-- Three rules the CHECKs cannot express, because each needs the previous row
-- or the operation: a self-report may not be INSERTed, the cloud's record of
-- what it handed over may not be edited, and a report may not be erased.
--
-- NOT security definer, deliberately, and that is the more conservative
-- choice: this function reads no other table and needs no privilege the caller
-- lacks, so it takes none. (`founder_rulings_guard` is security definer only
-- because it must read auth.users.) search_path is pinned empty anyway; every
-- name it touches is a plpgsql builtin or an operator in pg_catalog, which is
-- always searched. service_role does not own this table, so the Edge cannot
-- `alter table ... disable trigger` its way past it.
create or replace function public.skill_carries_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.reported_at is not null
       or new.reported_outcome is not null
       or new.reported_refusal is not null
       or new.reported_bytes is not null
       or new.reported_digest is not null then
      raise exception
        'a materialization report may not be INSERTed into skill_carries — the row is created empty by the cloud at claim time and the report is an UPDATE onto it, so a worker can annotate a grant it was given and never conjure one it was not'
        using errcode = 'insufficient_privilege';
    end if;
    return new;
  end if;

  -- What the cloud observed is not editable by the party being measured.
  if new.id is distinct from old.id
     or new.workspace_id is distinct from old.workspace_id
     or new.mission_id is distinct from old.mission_id
     or new.skill_id is distinct from old.skill_id
     or new.skill_version is distinct from old.skill_version
     or new.granted_at is distinct from old.granted_at then
    raise exception
      'skill_carries records what the company handed over; only the reported_ columns may be updated, and never the grant beside them'
      using errcode = 'restrict_violation';
  end if;

  -- A later claim may supersede an earlier report — the last word wins, the
  -- same rule skillsGrantedFromSteps applies to the cloud grant. Nothing may
  -- turn a report back into silence.
  if old.reported_at is not null and new.reported_at is null then
    raise exception
      'a materialization report may be superseded by a later one but never erased — "refused" does not become "never reported"'
      using errcode = 'restrict_violation';
  end if;

  return new;
end;
$$;

-- Trigger functions are executed without an EXECUTE privilege check, so this
-- costs the guard nothing and removes a direct call surface.
revoke all on function public.skill_carries_guard() from public;

drop trigger if exists skill_carries_guard_trg on public.skill_carries;
create trigger skill_carries_guard_trg
  before insert or update on public.skill_carries
  for each row execute function public.skill_carries_guard();

alter table public.skill_carries enable row level security;

drop policy if exists skill_carries_anon_deny on public.skill_carries;
drop policy if exists skill_carries_authenticated_deny on public.skill_carries;
create policy skill_carries_anon_deny on public.skill_carries
  for all to anon using (false) with check (false);
create policy skill_carries_authenticated_deny on public.skill_carries
  for all to authenticated using (false) with check (false);
