-- 2026-09-24 · A plan the Mac proposes waits for them.
--
-- An objective with no founder-written plan became ONE mission whose goal was
-- "Advance objective: <statement>" — the objective wearing a plan's shape.
-- morning/lib/objective-plan.js already decomposes an objective into 2–12
-- steps through their own `claude` (their subscription, their Mac) and validates them
-- against the same rules as `validatePlanInput`; nothing called it.
--
-- Founder's rulings 2026-09-23/24: Claude on the company's Mac plans, and the
-- plan is APPROVED by the founder before any of it runs. So a proposal is not a
-- plan. It is stored beside the plan, raised as one approval in Needs You, and
-- becomes `plan` only when the user approves — `answer` does that, never the worker.
-- Declined, it stays on record and the objective advances as it did before.
--
--   proposed_plan     the worker's validated steps, same shape as `plan`
--   plan_proposed_at  when it arrived
--   plan_decision     'approved' | 'declined' — theirs, written by `answer`
--   plan_decided_at   when

alter table public.objectives
  add column if not exists proposed_plan jsonb,
  add column if not exists plan_proposed_at timestamptz,
  add column if not exists plan_decision text,
  add column if not exists plan_decided_at timestamptz;

alter table public.objectives
  drop constraint if exists objectives_plan_decision_check;
alter table public.objectives
  add constraint objectives_plan_decision_check
  check (plan_decision is null or plan_decision in ('approved', 'declined'));

comment on column public.objectives.proposed_plan is
  'Steps proposed by the company''s own worker (morning objective-plan.js), same shape as plan. Not executed: becomes plan only when the founder approves the plan_proposal approval (answer/index.ts).';
comment on column public.objectives.plan_decision is
  'The founder''s answer to the plan proposal: approved | declined. Written only by answer/index.ts.';
