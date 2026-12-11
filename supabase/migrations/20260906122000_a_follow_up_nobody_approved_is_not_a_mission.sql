-- 2026-09-06 · A follow-up nobody approved is not a mission.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- WHAT A SUBSCRIPTION IS ALLOWED TO DO, WHICH IS ALMOST NOTHING
-- ═══════════════════════════════════════════════════════════════════════════
--
-- A row here says: "when the Twin records THIS kind of change, ask the founder
-- whether the THIS department should follow up." That is the entire power. A
-- subscription cannot start a mission, cannot create an objective, cannot
-- answer its own question, and cannot widen its own scope.
--
-- The mechanism that guarantees it is not a rule written down somewhere — it
-- is the SHAPE of what gets created. When a delta matches, `advance` inserts
-- ONE `approvals` row and nothing else. No objective exists. `advance` reads
-- objectives with status in (open, planning, executing, blocked) and enqueues
-- from them; with no objective there is nothing for any tick, now or later, to
-- pick up. The founder's answer is what creates the objective, on the NEXT
-- tick, from the answered approval.
--
-- This matters because the obvious alternative is wrong in a way that reads
-- fine: creating the objective as `blocked` and unblocking it on approval.
-- `blocked` is inside OPEN_OBJECTIVE_STATUSES — advance already reads it, and
-- `observeObjectiveAdvance` already decides what to do with objectives it
-- reads. A proposal parked there is a proposal inside the machinery, one
-- predicate change away from being executed. A proposal that exists only as a
-- question is outside it by construction.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- THE THREE THINGS THIS TABLE DOES NOT DUPLICATE
-- ═══════════════════════════════════════════════════════════════════════════
--
--   · NOT A SECOND QUEUE. The proposal lands in `approvals`, the one judgment
--     queue, beside every other thing that needs them. §40.
--   · NOT A SECOND VERIFIER. `done_when` here is a string that goes through
--     the SAME `doneWhenGate` at the wire that `schedule_create` and
--     `start_machine_mission` use, resolving to one of the fifteen named
--     verifiers in `_shared/done-when.ts`. A second table of verifiers is
--     exactly the drift that file exists to prevent.
--   · NOT A SECOND POLICY ENGINE. It expresses no permission. Whether the
--     follow-up may run is decided by the founder answering, then by policy,
--     capability and probe on the machine — unchanged.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- WHY on_delta IS CHECKED AND department_id IS NOT
-- ═══════════════════════════════════════════════════════════════════════════
--
-- `on_delta` is closed to the delta vocabulary because that vocabulary is
-- MEASURED — it is `TWIN_DELTA_KINDS` in `_shared/twin-fold.ts`, written in
-- the same change as this file, and a subscription naming a delta the fold
-- cannot emit would be a row that can never fire and never says so.
--
-- `department_id` is shape-checked only, deliberately, and for the reason
-- `mission_outcomes.workflow_kind` gives for its own missing CHECK: the
-- department ids live in TypeScript (`DEPARTMENT_IDENTITY`, 18 entries) and a
-- second copy here would be two lists that can disagree. The real restriction
-- — that today only `content` has both a brief and a mechanical grader — is
-- enforced where the grader list already lives, at the wire, with a named
-- refusal. That is the same boundary every other rule on this plane uses: RLS
-- is deny-all, the Edge holds the service role, and the filter IS the
-- boundary (`_shared/isolation-assert.ts`).
--
-- ═══════════════════════════════════════════════════════════════════════════
-- HOW "ALREADY PROPOSED" AND "ALREADY ADMITTED" ARE ANSWERED WITHOUT A FOURTH TABLE
-- ═══════════════════════════════════════════════════════════════════════════
--
--   · ALREADY PROPOSED — the approval's `pattern` is derived from the delta
--     that caused it, so it is stable across ticks, and `hasOpenApproval`
--     (_shared/open-approval.ts) answers it with the failure semantics that
--     module was written for: an unreadable answer is UNKNOWN and the tick
--     asks NOTHING rather than duplicating a card the user already has.
--   · ALREADY ADMITTED — when the founder approves and advance creates the
--     objective, it writes that objective's id back onto the approval's
--     existing `objective_id` column. A second tick reading the same answered
--     approval sees a non-null objective_id and does nothing. No new column,
--     no new table, and the link is an audit trail: every follow-up objective
--     can name the question that authorised it.
--
-- STATUS: written, NOT applied. `supabase db push` is the founder's act.

create table if not exists public.department_subscriptions (
  id uuid primary key default gen_random_uuid(),

  workspace_id uuid not null references public.workspaces (id) on delete cascade,

  -- The delta kind that fires this. Closed to TWIN_DELTA_KINDS — see header.
  on_delta text not null
    check (on_delta in (
      'product_changed',
      'verdict_landed',
      'objective_closed',
      'approval_answered',
      'employee_hired',
      'map_refreshed'
    )),

  -- Which department is asked to follow up. Shape only; see header.
  department_id text not null
    check (char_length(department_id) between 1 and 40 and department_id !~ '[\n\r]'),

  status text not null default 'active'
    check (status in ('active', 'retired')),

  -- What the founder is asked, and what the follow-up would be. Templates, not
  -- prose the model wrote: `advance` substitutes only measured facts from the
  -- delta into them. Nothing generated ever reaches these columns.
  title_template text not null
    check (char_length(title_template) between 1 and 200 and title_template !~ '[\n\r]'),
  goal_template text not null
    check (char_length(goal_template) between 1 and 4000),

  -- Goes through the same doneWhenGate as every other mission start. Nullable
  -- because a subscription may legitimately leave it to the objective, and a
  -- mission with no done_when is refused later by machinery that already
  -- exists rather than by a second copy of it here.
  done_when text
    check (done_when is null or char_length(done_when) between 1 and 400),

  created_at timestamptz not null default now(),
  retired_at timestamptz,

  -- One active subscription per (delta, department). Partial, so a retired row
  -- stays for the audit and does not block a new one.
  constraint department_subscriptions_retired_shape
    check ((status = 'retired') = (retired_at is not null))
);

create unique index if not exists department_subscriptions_active_uq
  on public.department_subscriptions (workspace_id, on_delta, department_id)
  where status = 'active';

create index if not exists department_subscriptions_workspace_idx
  on public.department_subscriptions (workspace_id, created_at desc);

alter table public.department_subscriptions enable row level security;

drop policy if exists department_subscriptions_anon_deny on public.department_subscriptions;
drop policy if exists department_subscriptions_authenticated_deny on public.department_subscriptions;
create policy department_subscriptions_anon_deny on public.department_subscriptions
  for all to anon using (false) with check (false);
create policy department_subscriptions_authenticated_deny on public.department_subscriptions
  for all to authenticated using (false) with check (false);

comment on table public.department_subscriptions is
  'When the Twin records a change of kind `on_delta`, ASK the founder whether `department_id` should follow up. That is the whole power: a match inserts one row in `approvals` — the one judgment queue — and creates no objective and no mission, so there is nothing any tick can pick up until the user answers. Creating the objective as `blocked` instead would have parked the proposal inside advance''s own reading set (blocked is in OPEN_OBJECTIVE_STATUSES), one predicate away from executing; a proposal that exists only as a question is outside the machinery by construction. Seeded with nothing: the founder creates rows through the owner-only `department_subscription_create` action.';

comment on column public.department_subscriptions.on_delta is
  'Closed to TWIN_DELTA_KINDS (_shared/twin-fold.ts). Checked here because that vocabulary is measured rather than invented — a subscription naming a delta the fold cannot emit would never fire and would never say why.';

comment on column public.department_subscriptions.department_id is
  'Shape-checked only. The 18 department ids live in TypeScript (DEPARTMENT_IDENTITY) and a second list here would be two lists that can disagree — the same argument mission_outcomes.workflow_kind makes. That only `content` has a brief and a mechanical grader today is enforced at the wire, where the grader list already lives.';

comment on column public.department_subscriptions.goal_template is
  'A TEMPLATE the founder wrote, into which advance substitutes measured facts from the delta (mission id, repo, verdict id) and nothing else. No model output reaches this column or the goal built from it; the follow-up''s goal is as human-authored as the subscription is.';

-- ═══════════════════════════════════════════════════════════════════════════
-- `approvals.proposal` — WHAT THIS QUESTION WOULD CAUSE, BESIDE THE QUESTION
-- ═══════════════════════════════════════════════════════════════════════════
--
-- A proposal has to survive from the tick that raises it to the tick that
-- admits it, and the two are separated by however long the founder takes to
-- answer. Three places it could live, and two of them are wrong:
--
--   · Re-derived at admit time from the pattern. The pattern carries the
--     subject id and nothing else, so the goal would have to be rebuilt from
--     the delta, which would have to be rebuilt from the verdict row — a
--     second implementation of `diffTwin` living in the admit path, free to
--     drift from the first. That is the two-copies defect `mission-kinds.ts`
--     exists to end.
--   · Squeezed into `question`. That column is what the user READS. Packing a goal,
--     a done_when and a subscription id into a sentence meant for a human is
--     how a question becomes unreadable and a machine-readable field becomes
--     unparseable, in one move.
--   · HERE. One nullable jsonb column carrying the decision's payload,
--     written by whoever raises the question and read by whoever acts on the
--     answer.
--
-- AND IT IS NOT ONLY PLUMBING. It is what lets the card show them the exact
-- goal a yes would start, rather than a description of one. "Approve to create
-- an objective for content" is a promise; "Approve to run: <the goal text>" is
-- the thing itself. A founder who cannot see what the user is authorising is
-- approving a category, not an action.
--
-- NULLABLE, and null on every approval that exists today: escalations,
-- billing, policy holds and the two Social callers all raise questions that
-- cause nothing on their own. A reader must treat null as "this question
-- carries no prepared action", never as an empty one.
--
-- CAPPED at 8 KB. It holds a goal (≤4000 chars by the objectives CHECK it will
-- be copied into), a title, a verifier name and a delta of ids — a payload
-- that outgrows this is a payload that started carrying content instead of
-- naming it.
--
-- NOT EXECUTABLE. Nothing in it is a command, a path or a shell string. The
-- goal is prose for a worker; the `done_when` is a NAME that
-- `doneWhenGate` re-resolves against the fifteen-verifier vocabulary at admit
-- time rather than trusting what is stored here. Hand-edited SQL in this
-- column is refused by that gate, loudly, exactly as a hand-edited
-- `objectives.plan` already is (`normalizeStoredPlan`).

alter table public.approvals
  add column if not exists proposal jsonb;

alter table public.approvals
  drop constraint if exists approvals_proposal_bounded;
alter table public.approvals
  add constraint approvals_proposal_bounded
  check (proposal is null or octet_length(proposal::text) <= 8192);

comment on column public.approvals.proposal is
  'What a YES would cause, prepared by whoever raised the question and read by whoever acts on the answer. NULL on every approval raised before 2026-09-06 and on every escalation, billing or policy question since — those cause nothing on their own, and NULL means "this question carries no prepared action", never an empty one. Today the only writer is the department-subscription path in advance, whose payload is {kind, subscription_id, department_id, on_delta, title, goal, done_when, delta}. It exists so the card can show them the exact goal a yes would start rather than a description of one, and so the admit path does not have to re-derive that goal from the pattern — a second implementation of diffTwin living in the admit path, free to drift from the first. Nothing here is executed: done_when is a NAME re-resolved by doneWhenGate at admit time, never trusted as stored.';
