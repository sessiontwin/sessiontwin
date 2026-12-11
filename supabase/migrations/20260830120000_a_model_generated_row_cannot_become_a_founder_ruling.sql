-- 2026-08-30 · A model-generated row cannot become a founder ruling.
--
-- ── WHY THIS TABLE EXISTS ───────────────────────────────────────────────────
--
-- Two things this company needs turn out to be one thing.
--
--   · The asset a competitor cannot backfill is not the code. It is the
--     founder's accumulated judgement, and judgement is only an asset once it
--     is a mechanism.
--   · Non-code work has no verifier at all. `docs/PLAN-EMPLOYEES.md` §4a walks
--     four candidate graders for a written document and rejects every one:
--     link checks grade syntax, a template diff grades shape, and a model
--     grading itself is not a candidate. That role ships UNVERIFIED.
--
-- The device that answers both already runs. `validateNarrative`
-- (`morning/lib/brief-narrative.js:138`) checks a generated sentence back
-- against signed facts — every digit in the prose must appear in the facts —
-- and a reply that fails is refused whole, never repaired (the comment above
-- it, :131-137, says why: "a summary that had to be corrected is a summary
-- that was willing to be wrong"). The worker cannot game it because the facts
-- do not come from the worker.
--
-- Point that same device at a corpus of work THE USER has accepted and non-code
-- becomes checkable. §8: "Once three of their accepted documents exist for a
-- role, a mechanical diff of a new artifact against them … is exactly
-- validateNarrative's device." Today that corpus is 0% built, because there
-- is nowhere to put it. This file is the somewhere.
--
-- ── THE ONE RULE, AND THE FIVE THINGS THAT ENFORCE IT ───────────────────────
--
-- `session_learnings` (20260830103000) is `standing = 'asserted'`, an
-- allow-list of one, because a model that read prose and concluded something
-- has ASSERTED it, not verified it. A ruling is the other thing: a human
-- decided. If a model-generated row could ever become a founder ruling, the
-- corpus would be a model grading its own work with extra steps, and every
-- comparison drawn against it would be worthless.
--
-- So the boundary is in the database, not in a handler:
--
--   1. THERE IS NO COLUMN TO COPY A BELIEF INTO. A ruling CITES its subject by
--      id; it never carries the subject's words. "Promote this asserted
--      statement into the ruled corpus" has nowhere to land — doing it would
--      need a new column in a new timestamped file, where a reviewer sees it.
--      (`reason` is the one free-text field and it is bounded and theirs; the
--      residual is named on that column, not hidden.)
--
--   2. THE TWO STANDINGS ARE DISJOINT ALLOW-LISTS OF ONE.
--      `session_learnings_standing_is_asserted` admits only 'asserted';
--      `founder_rulings_standing_is_ruled` admits only 'ruled'. No row in
--      either table can hold the other's word, so
--      `insert into founder_rulings select … from session_learnings` cannot
--      carry a standing across. Crossing means dropping a NAMED constraint in
--      a new migration — a visible, reviewable act, never a silent one. This
--      is the same argument that put `standing` on `session_learnings`, run in
--      the mirror.
--
--   3. `ruled_by` IS A HUMAN ACCOUNT, NOT NULL. It references `auth.users` —
--      a table no migration in this repository ever inserts into, whose
--      self-serve signup is off in `supabase/config.toml` (`enable_signup =
--      false`, in both `[auth]` and `[auth.email]`), so accounts come only
--      from the invite path (20260814010000). The `stsa_` service token every
--      worker, every clock and every Edge caller carries resolves to no
--      `auth.users` row at all. A machine has no id to put here.
--
--   4. A TRIGGER REQUIRES THAT ACCOUNT TO BELONG TO THE RULING'S WORKSPACE,
--      checked against `workspaces.owner_email` / `member_emails`. So the
--      column cannot be satisfied with any uuid that happens to exist: it must
--      be a human who is in this company. `security definer` with a pinned
--      empty `search_path`, and `service_role` does not own the table, so the
--      Edge cannot `alter table … disable trigger` its way past it.
--
--   5. A RULING IS NOT EDITABLE. The same trigger refuses every UPDATE. A row
--      written by a machine cannot be turned into a ruling by a later update,
--      and a real ruling cannot be quietly rewritten into one that endorses
--      different work. Changing their mind is a NEW ROW; the latest ruling for a
--      subject wins.
--
-- WHAT THIS DOES NOT CLOSE, said plainly. The Edge runs under `service_role`
-- and the database cannot see where a handler got a uuid. A handler that takes
-- `ruled_by` from the verified JWT is correct; one that takes it from the
-- request body is a forgery surface. Rule 4 bounds even that: the uuid must
-- still be a member of the same workspace, so the worst available forgery is
-- one colleague attributed to another inside one company — never a model
-- minting a ruling, and never another company's founder. That last mile is
-- `edge-hand`'s to write and a test of `plane-test-mender`'s to grade.
--
-- ── THE DELTA, AND WHY IT HOLDS NO CONTENT ─────────────────────────────────
--
-- The difference between what the employee produced and what the user shipped is
-- the most valuable thing here: it is the training signal and the future diff
-- target. It is also the most dangerous column in the schema, because the same
-- architecture promises their transcripts and drafts never leave their machine,
-- and a column that CAN hold a document will eventually hold one. The scar is
-- one migration old: `session_learnings.session_digest` needs a 64-hex CHECK
-- precisely because two different things in one module are called a digest and
-- one of them is up to ~100KB of session TEXT (20260830103000).
--
-- Their own answer is already on record. §8's fourth question — "May their edits
-- and Verdict overrides be stored as a labeled corpus?" — carries the default
-- "yes, MACHINE-LOCAL FIRST, nothing leaves without a second yes."
--
-- So the cloud row is the INDEX into the corpus, never the corpus:
--
--   MAY go in `delta`, and nothing else may:
--     after_digest    sha256 hex of the bytes the user shipped, 64 lowercase hex
--     lines_added     JSON number
--     lines_removed   JSON number
--     chars_before    JSON number
--     chars_after     JSON number
--
--   MAY NOT go in it, and cannot: the document, a unified diff, an excerpt,
--   a prompt, a model reply, a transcript, or any other key at all.
--
-- Enforced three ways at once, because one of them alone is a guard with a
-- synonym-shaped hole: the key set is CLOSED by subtraction (an unknown key
-- leaves a non-empty object and the row is refused), every permitted key is
-- either a 64-hex digest or a JSON number, and the whole object is capped at
-- 512 characters of text. There is no string-valued key except the digest, so
-- prose has no typed home in this column.
--
-- The BEFORE side is not stored twice: it is the subject itself
-- (`subject_digest` for a document, or the cited row). That is the same rule
-- that kept `session_id` off `session_learnings` — a second copy of a value
-- already in the row is drift waiting to happen.
--
-- The actual bytes live on their machine, joined to this row by the two digests,
-- and the mechanical comparison runs there. If that ever changes it needs them
-- second yes and a new migration, and both will be visible.
--
-- ── PROVENANCE WITHOUT COPIES ──────────────────────────────────────────────
--
-- "Which mission, which employee, which skills were in force" is answerable
-- from a ruling WITHOUT a single new copy of an existing value, because the
-- columns already exist on other tables:
--
--   -- the mission behind any ruling
--   select coalesce(
--            r.subject_mission_id,
--            (select v.mission_id from public.verdicts v          where v.id = r.subject_verdict_id),
--            (select l.mission_id from public.session_learnings l where l.id = r.subject_learning_id),
--            r.mission_id)
--     from public.founder_rulings r where r.id = $1;
--
--   -- the employee, and the pack and skills in force on that mission
--   select m.agent_id, v.pack_digest, v.skills_granted
--     from public.missions m
--     left join public.verdicts v on v.mission_id = m.id
--    where m.id = $1
--    order by v.attempt desc limit 1;
--
-- That is why there is no `agent_id`, no `pack_digest` and no `skills_in_force`
-- column below. `missions.agent_id` already names the employee;
-- `verdicts.pack_digest` and `verdicts.skills_granted` (20260830093000) exist
-- for exactly this and are re-derivable by anyone with the tree. Copying them
-- here would create two answers to one question, and the second one would rot.
-- `verdicts.skills_granted` is also why `skill_retire` must stay a status flip:
-- a ruling is readable only while every row it reaches still resolves.
--
-- ── THE PACK GATE, AS A QUERY ──────────────────────────────────────────────
--
-- §8: "a belief enters a pack only when a `verdicts` row or a founder ruling
-- cites it. An entry with no cited mission and ruling is deleted.
-- Agent-generated learnings never enter a pack unruled."
--
-- The cited-mission half is already structural: `session_learnings.mission_id`
-- is NOT NULL, so no learning can exist without one. The ruling half is this
-- table, and the gate is a query rather than edge-side discipline:
--
--   -- beliefs that may enter a pack (latest ruling for the belief wins)
--   select l.*
--     from public.session_learnings l
--    where exists (
--            select 1 from public.founder_rulings r
--             where r.subject_learning_id = l.id
--               and r.ruling in ('accepted', 'edited')
--               and r.created_at = (select max(r2.created_at)
--                                     from public.founder_rulings r2
--                                    where r2.subject_learning_id = l.id));
--
--   -- beliefs to delete: asserted, never ruled on
--   select l.id
--     from public.session_learnings l
--    where not exists (select 1 from public.founder_rulings r
--                       where r.subject_learning_id = l.id);
--
-- HONEST GAP, because §8 has two halves and only one is expressible here: NO
-- COLUMN IN `public.verdicts` NAMES A `session_learnings` ROW. Its columns are
-- id, workspace_id, mission_id, attempt, passed, unbound, binding,
-- ledger_unbound, created_at (20260814030000), head_authenticated
-- (20260816120000) and the five evidence columns (20260830093000) — none of
-- them a citation of a belief. Joining a verdict to a learning through their
-- shared mission would be a COINCIDENCE OF MISSION, not a citation, and
-- writing that query would be inventing the gate rather than expressing it.
-- The verdict half needs its own migration and its own decision. It is not
-- smuggled in here.
--
-- ── WHAT NULL MEANS, EVERYWHERE BELOW ──────────────────────────────────────
--
-- UNKNOWN. Never a plausible value, never zero, never "nothing changed". A
-- ruling with `delta` NULL is a ruling whose difference was not captured, and
-- that is a different fact from an empty diff. `verdicts`' five nullable
-- evidence columns took the same line for the same reason.
--
-- ── DELETION: WHY THESE FOREIGN KEYS ARE `no action` ───────────────────────
--
-- `session_learnings` cascades on its mission, because an assertion with no
-- provenance is worth less than nothing. A ruling is the opposite: a human
-- decided, and their decision does not stop being the asset when a row it points
-- at is removed — it stops being RESOLVABLE, which is worse. So the subject
-- keys refuse the delete instead of following it.
--
-- `no action` and not `restrict`, deliberately: `restrict` fires immediately
-- and would make a whole workspace undeletable, while `no action` is checked
-- at the end of the statement, so a `delete from public.workspaces` that
-- cascades this table and its subjects away together still succeeds. Tenant
-- deletion stays total; a bare `delete from public.missions` under a live
-- ruling is refused. That interaction is NOT_MEASURED — no gate in this
-- repository deletes a workspace — and it is named here as a suite for
-- `plane-test-mender` rather than claimed.
--
-- Deleting a ruling is NOT blocked by the trigger, and that is a choice, not an
-- oversight: a blocked delete would break the workspace cascade above, and
-- tenant deletion is a promise this schema keeps ahead of its own corpus.
--
-- ── STATUS ─────────────────────────────────────────────────────────────────
--
-- WRITTEN, NOT APPLIED. This file reaches the live project only when the
-- founder runs `supabase db push`; until then it has touched nothing. Nothing
-- writes these rows yet — the handler is `edge-hand`'s
-- (`supabase/functions/`) — so the table is empty on arrival, and an empty
-- table is not a corpus. NOT_MEASURED: that any ruling improves any output,
-- index performance, lock behaviour, and the workspace-cascade interaction
-- above.
--
-- RLS follows 20260813023000_rls_fail_closed.sql exactly: enabled, `anon` and
-- `authenticated` denied with `using (false) with check (false)`. These rows
-- are the most valuable thing the company owns; a browser session must not
-- reach one directly, and every real read is service_role through the Edge,
-- scoped by `workspace_id` itself.

create table if not exists public.founder_rulings (
  id uuid primary key default gen_random_uuid(),

  -- Resolved by the Edge from the session, never read off the request body.
  workspace_id uuid not null references public.workspaces (id) on delete cascade,

  -- WHO RULED. The only author column in the table, and it is a human account.
  -- See the header, rule 3: there is deliberately no column that can name an
  -- agent as the author of a ruling.
  ruled_by uuid not null references auth.users (id) on delete no action,

  -- ── WHAT WAS RULED ON ────────────────────────────────────────────────────
  -- Exactly one subject per ruling, typed, and resolvable by foreign key
  -- rather than by a bare (table, id) pair — a subject that cannot be resolved
  -- later is not evidence.
  subject_kind text not null
    check (subject_kind in ('mission', 'verdict', 'learning', 'skill', 'document')),

  subject_mission_id  uuid references public.missions (id)          on delete no action,
  subject_verdict_id  uuid references public.verdicts (id)          on delete no action,
  subject_learning_id uuid references public.session_learnings (id) on delete no action,
  subject_skill_id    uuid references public.skills (id)            on delete no action,
  -- The skill's version AT THE MOMENT THE USER RULED. Without it a ruling on
  -- version 3 silently reads as a ruling on version 4 after the next upsert —
  -- the exact defect 20260830090000 exists to end.
  subject_skill_version integer
    check (subject_skill_version is null or subject_skill_version >= 1),
  -- A document has no row, so it is named by path AND pinned by content hash.
  -- Repo-relative only: an absolute path leaks the layout of their machine and
  -- resolves nowhere else.
  subject_path text
    check (subject_path is null or (
      char_length(subject_path) between 1 and 400
      and subject_path !~ '^[/~]'
      and subject_path !~ '[\n\r]'
    )),
  subject_digest text
    check (subject_digest is null or subject_digest ~ '^[0-9a-f]{64}$'),

  -- ── THE RULING ───────────────────────────────────────────────────────────
  -- A closed vocabulary of four, CHECKed here and not in a handler.
  ruling text not null
    check (ruling in ('accepted', 'edited', 'overridden', 'rejected')),

  -- Forced to one word, forever. The mirror of session_learnings.standing, and
  -- disjoint from it by construction. See the header, rule 2.
  standing text not null default 'ruled'
    constraint founder_rulings_standing_is_ruled check (standing = 'ruled'),

  -- ── THE DELTA ────────────────────────────────────────────────────────────
  -- Digests and counts. No content, ever — see the header. Three enforcements,
  -- because a closed key set alone would still admit a 100KB digest string and
  -- a type check alone would still admit an unknown key.
  --
  -- `jsonb_exists(...)` rather than the `?` operator on purpose: `?` is a bind
  -- placeholder in several drivers, and a constraint that fails to parse in
  -- the tool that applies it is a constraint that never existed.
  delta jsonb
    constraint founder_rulings_delta_holds_no_content check (
      delta is null or (
        jsonb_typeof(delta) = 'object'
        and (delta - 'after_digest' - 'lines_added' - 'lines_removed'
                   - 'chars_before' - 'chars_after') = '{}'::jsonb
        and (not jsonb_exists(delta, 'after_digest')
             or delta ->> 'after_digest' ~ '^[0-9a-f]{64}$')
        and (not jsonb_exists(delta, 'lines_added')
             or jsonb_typeof(delta -> 'lines_added') = 'number')
        and (not jsonb_exists(delta, 'lines_removed')
             or jsonb_typeof(delta -> 'lines_removed') = 'number')
        and (not jsonb_exists(delta, 'chars_before')
             or jsonb_typeof(delta -> 'chars_before') = 'number')
        and (not jsonb_exists(delta, 'chars_after')
             or jsonb_typeof(delta -> 'chars_after') = 'number')
        and char_length(delta::text) <= 512
      )
    ),

  -- Their sentence, in their words. §8 asks for exactly one per ranked artifact.
  reason text
    check (reason is null or char_length(reason) between 12 and 600),

  -- Provenance for the two subject kinds that do not resolve to a mission by
  -- themselves. NULL is UNKNOWN — the work came from no recorded mission.
  mission_id uuid references public.missions (id) on delete no action,

  created_at timestamptz not null default now(),

  -- Exactly one subject, and the columns the other kinds must leave empty.
  -- `else false` is load-bearing: if `subject_kind` ever gains a word without
  -- this constraint being opened in the same migration, rows of the new kind
  -- are REFUSED rather than admitted with no subject at all.
  constraint founder_rulings_one_subject check (
    case subject_kind
      when 'mission' then
        subject_mission_id is not null
        and subject_verdict_id is null and subject_learning_id is null
        and subject_skill_id is null and subject_skill_version is null
        and subject_path is null and subject_digest is null
        and mission_id is null
      when 'verdict' then
        subject_verdict_id is not null
        and subject_mission_id is null and subject_learning_id is null
        and subject_skill_id is null and subject_skill_version is null
        and subject_path is null and subject_digest is null
        and mission_id is null
      when 'learning' then
        subject_learning_id is not null
        and subject_mission_id is null and subject_verdict_id is null
        and subject_skill_id is null and subject_skill_version is null
        and subject_path is null and subject_digest is null
        and mission_id is null
      when 'skill' then
        subject_skill_id is not null and subject_skill_version is not null
        and subject_mission_id is null and subject_verdict_id is null
        and subject_learning_id is null
        and subject_path is null and subject_digest is null
      when 'document' then
        subject_path is not null and subject_digest is not null
        and subject_mission_id is null and subject_verdict_id is null
        and subject_learning_id is null and subject_skill_id is null
        and subject_skill_version is null
      else false
    end
  ),

  -- A delta is what 'edited' MEANS. It is not required, because a difference
  -- nobody captured is UNKNOWN and NULL is how this schema says so — but it
  -- may never ride along with 'accepted' (which asserts nothing changed),
  -- 'rejected' (nothing shipped) or 'overridden' (a verdict reversed, not a
  -- draft rewritten).
  constraint founder_rulings_delta_belongs_to_an_edit
    check (delta is null or ruling = 'edited'),

  -- 'overridden' means the user reversed a machine's judgement, and the only rows
  -- that carry a machine's judgement are verdicts. Rejecting a model's belief
  -- is 'rejected'; the vocabulary already covers it.
  constraint founder_rulings_override_is_a_verdict
    check (ruling <> 'overridden' or subject_kind = 'verdict'),

  -- When the user and the machine disagree, the sentence IS the signal — the delta
  -- is empty by definition and the citation records only that the user said no. A
  -- reasonless override teaches nothing. The cost is named: a UI that does not
  -- ask will write junk here, and no CHECK can make a sentence true.
  constraint founder_rulings_disagreement_carries_a_reason
    check (ruling not in ('overridden', 'rejected') or reason is not null)
);

comment on table public.founder_rulings is
  'The founder''s accepted work, as rows: what the user ruled on, what the user ruled, and the shape of what the user changed. This is the corpus a non-code artifact is later diffed against (docs/PLAN-EMPLOYEES.md §8), which is why every row must be a human act — a model-generated row can never become one (see the migration header, five enforcements). Written by the Edge under service_role on a human''s own session; never read directly by a browser.';

comment on column public.founder_rulings.workspace_id is
  'Resolved by the Edge from the authenticated session, never taken from the request body. A tenant key a client can name is a tenant key a client can cross.';

comment on column public.founder_rulings.ruled_by is
  'The human account that ruled. NOT NULL and referencing auth.users, which no migration here inserts into and whose self-serve signup is off in config.toml — so the stsa_ service token every worker and clock carries cannot satisfy it. A trigger additionally requires this account to own or belong to workspace_id, so a stranger''s uuid is refused too. There is deliberately no column that can name an agent as the author of a ruling.';

comment on column public.founder_rulings.subject_kind is
  'What was ruled on: mission | verdict | learning | skill | document. Closed vocabulary, CHECKed here and paired with founder_rulings_one_subject, whose `else false` branch refuses any word added to this list without opening that constraint in the same migration.';

comment on column public.founder_rulings.subject_mission_id is
  'The mission itself was ruled on — used when a mission has no verdict row at all, which is how UNVERIFIED is expressed (20260830093000: absence, never a row saying so). on delete no action: a ruling whose subject cannot be resolved is not evidence, so the delete is refused rather than followed.';

comment on column public.founder_rulings.subject_verdict_id is
  'The verdict the user ruled on — the "every Verdict the user overrides" half of §8. Resolving it also reaches verdicts.pack_digest and verdicts.skills_granted, which is how a ruling answers "which skills were in force" without copying them.';

comment on column public.founder_rulings.subject_learning_id is
  'The session_learnings row the user ruled on. THIS is the pack gate: a belief enters a pack only when a ruling of accepted or edited cites it, and a belief with no ruling is deleted (§8) — expressible as the query in the header, not as edge-side discipline. The belief''s words are never copied here; only its id.';

comment on column public.founder_rulings.subject_skill_id is
  'The skill body the user ruled on — the <role>-standard whose text §8 says their ranking becomes. on delete no action for the same reason skill_retire is a status flip: a deleted skill turns every ruling that cited it into an unreadable claim.';

comment on column public.founder_rulings.subject_skill_version is
  'skills.version at the moment the user ruled (20260830090000). Required with subject_skill_id, because without it a ruling on version 3 silently reads as a ruling on version 4 after the next upsert — a ruling pointing at bytes it never saw.';

comment on column public.founder_rulings.subject_path is
  'Repo-relative path of the document ruled on. Absolute and ~-rooted paths are refused: they leak the layout of their machine and resolve nowhere else. A path alone rots, so subject_digest is required with it.';

comment on column public.founder_rulings.subject_digest is
  'sha256 hex of the exact bytes the user ruled on — the BEFORE side of any edit, stored once here rather than twice inside delta. It is what lets the corpus on their machine be joined to this row byte-exactly, and what makes a later edit of that file detectable instead of invisible. Not the bytes.';

comment on column public.founder_rulings.ruling is
  'accepted (shipped as produced) | edited (the user changed it first) | overridden (the user reversed a machine verdict) | rejected (not shipped). Four words, CHECKed in the database so the vocabulary survives an Edge check being refactored away. A word outside it is REFUSED, not interpreted.';

comment on column public.founder_rulings.standing is
  'Exactly one word, forever: ruled. The mirror of session_learnings.standing = asserted, and disjoint from it: neither table''s CHECK admits the other''s word, so no row can be moved across without dropping a NAMED constraint in a new migration where a reviewer can see it. An allow-list of one, not a deny-list — a deny-list on "asserted" would admit "claimed" or "believed" and still read like a guard.';

comment on column public.founder_rulings.delta is
  'The difference between what the employee produced and what the user shipped — as DIGESTS AND COUNTS ONLY: {after_digest, lines_added, lines_removed, chars_before, chars_after}. It may not hold the document, a diff, an excerpt, a prompt, a model reply or a transcript, and it cannot: the key set is closed by subtraction, the only string-valued key must match ^[0-9a-f]{64}$, and the whole object is capped at 512 characters. The bytes stay on their machine and are joined to this row by subject_digest and after_digest — §8''s own default is "machine-local first, nothing leaves without a second yes". NULL on an edited row means the difference was not captured (UNKNOWN), never that nothing changed.';

comment on column public.founder_rulings.reason is
  'Their one sentence saying why (§8: "one sentence each saying why"), 12..600 characters. Required for overridden and rejected, where the sentence IS the whole signal. THE RESIDUAL, named where a reader will use it: this is the only free-text column in the table, so it is the only place a handler could park a model''s prose. No pack builder may read it as a belief — a belief is a session_learnings row, cited by id.';

comment on column public.founder_rulings.mission_id is
  'The mission the ruled-on work came from, for the two subject kinds (skill, document) that do not resolve to a mission by themselves. NULL is UNKNOWN — the work came from no recorded mission. The other three kinds must leave it NULL: their subject already names the mission, and a second copy of a value already reachable is drift, the same rule that kept session_id off session_learnings.';

-- ONE INDEX, matching verdicts_workspace_idx: every real read on this plane is
-- service_role scoping by workspace_id itself, because RLS denies the browser
-- roles outright. The index the pack gate would want — on subject_learning_id —
-- is NOT added: no handler reads this table yet, so there is no measured read
-- pattern, and an index without one is a write cost with no evidence behind it.
create index if not exists founder_rulings_workspace_idx
  on public.founder_rulings (workspace_id, created_at desc);

-- No unique index, deliberately. Rulings are an append-only journal of human
-- acts: the user may accept a draft in March and reject its descendant in April, and
-- collapsing those onto one subject would erase the second decision. The latest
-- ruling for a subject wins, which is also why a double-click is harmless — the
-- latest of two identical rulings is the same answer.

-- ── THE GUARD ──────────────────────────────────────────────────────────────
-- Two rules the CHECKs above cannot express, because both need another table or
-- the previous row: `ruled_by` must be a human in THIS workspace, and a ruling
-- may not be rewritten.
--
-- security definer so it can read auth.users regardless of the caller's grants,
-- with search_path pinned empty and every name schema-qualified — the rule
-- scripts/migrations-apply-check.sh enforces on every security definer function
-- in public, and the reason sessiontwin_advance_clock is written the same way.
create or replace function public.founder_rulings_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    raise exception
      'a founder ruling records a human act and is not editable — record a new ruling instead; the latest ruling for a subject wins'
      using errcode = 'restrict_violation';
  end if;

  -- A uuid that exists is not enough. It must be a human account that owns or
  -- belongs to the company this ruling is filed under, so a handler cannot
  -- attribute a ruling to a stranger or to another company's founder.
  if not exists (
    select 1
      from auth.users u
      join public.workspaces w on w.id = new.workspace_id
     where u.id = new.ruled_by
       and u.email is not null
       and (
         lower(u.email) = lower(w.owner_email)
         -- `as mem(email)`, not a bare alias: `unnest(x) m` leaves `m` readable
         -- as either the row or its one column, and a guard whose meaning
         -- depends on that resolution is a guard nobody can check by reading.
         or exists (
              select 1
                from unnest(w.member_emails) as mem(email)
               where lower(mem.email) = lower(u.email)
            )
       )
  ) then
    raise exception
      'founder_rulings.ruled_by must be a human account that owns or belongs to workspace % — a service token has no auth.users row and cannot rule',
      new.workspace_id
      using errcode = 'insufficient_privilege';
  end if;

  return new;
end;
$$;

-- Trigger functions are executed without an EXECUTE privilege check, so this
-- revoke costs the guard nothing and removes a direct call surface.
revoke all on function public.founder_rulings_guard() from public;

drop trigger if exists founder_rulings_guard_trg on public.founder_rulings;
create trigger founder_rulings_guard_trg
  before insert or update on public.founder_rulings
  for each row execute function public.founder_rulings_guard();

alter table public.founder_rulings enable row level security;

drop policy if exists founder_rulings_anon_deny on public.founder_rulings;
drop policy if exists founder_rulings_authenticated_deny on public.founder_rulings;
create policy founder_rulings_anon_deny on public.founder_rulings
  for all to anon using (false) with check (false);
create policy founder_rulings_authenticated_deny on public.founder_rulings
  for all to authenticated using (false) with check (false);
