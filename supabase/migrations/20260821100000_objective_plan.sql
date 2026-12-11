-- 2026-08-21 · The founder's own plan, stored where the loop can read it.
--
-- The Objectives screen builds `plan` (src/lib/objective-plan.js — up to
-- twelve steps, each done_when gated to a verifier NAME) and os-api sends it,
-- but `create_objective` had no column to put it in and silently discarded
-- it. Every objective became one step carrying the whole statement, so the
-- Super Agent loop could only ever mint ONE cold-start mission per objective
-- (`obj-advance:<id>`) plus retries — a multi-step plan could not produce
-- missions step by step, and "achieved" could never mean "the LAST step was
-- verified" because there were no steps.
--
-- One nullable column, no backfill, nothing destructive:
--
--   · plan jsonb — the validated step array `create_objective` now stores:
--     [{goal, title, done_when?}], at most 12 entries, done_when always a
--     verifier NAME (G-4: free-form command text is refused at the wire,
--     never stored). NULL means what absence has always meant — no founder
--     plan, and the loop runs the whole-objective behavior unchanged.
--
-- Nothing here runs anything. workspace advance reads the plan and enqueues
-- one mission per step (dedupe obj-step:<id>:<index>, retries
-- obj-step-retry:<id>:<index>:<attempt>); the step pointer moves only on a
-- completed mission named by an independent PASS Verdict, and the terminal
-- close (20260821090000_objective_terminal_close.sql) may say 'achieved'
-- only when the LAST step is verified.

alter table public.objectives
  add column if not exists plan jsonb;
