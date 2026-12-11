-- 2026-08-30 · A skill carries a version, so an upsert can bump it.
--
-- `skills` (20260827100000_skills.sql) is unique on (workspace_id, slug), and
-- that key is right: an employee carries `engineer-standard`, never
-- `engineer-standard-v3`. What it left the table unable to say is that the
-- instruction BODY ever changed. Edit a skill in place today and every mission
-- before the edit and every mission after it cite the same row — so a Verdict
-- written yesterday silently points at bytes it never saw.
--
-- One additive column, no backfill, nothing destructive:
--
--   · version integer not null default 1 — every row that exists when this
--     applies is version 1. That is not a guess. Before this column there was
--     exactly one body per (workspace, slug) and no mechanism that could have
--     replaced it and recorded the replacement, so "1" is the whole history.
--     `not null default 1` on a constant default does not rewrite the table
--     (PG11+), and `if not exists` makes a re-apply a no-op.
--
-- The upsert half is NOT here — `skill_create` lives in
-- functions/workspace/index.ts and is edge-hand's file. This migration only
-- gives it somewhere to write. Until that handler exists, every row is 1 and
-- says so honestly.
--
-- Read together with verdicts.skills_granted (20260830093000): a verdict
-- records `{slug, version}` at claim time, and that pair stays resolvable only
-- while this column AND the row survive. That is the reason `skill_retire`
-- sets status='retired' (the column already exists) and must never hard-delete
-- — a deleted skill turns every verdict that cited it into an unreadable
-- claim, which is the same failure as having no evidence at all.
--
-- RLS untouched: `skills` is already deny-all for anon and authenticated
-- (20260827100000, following 20260813023000_rls_fail_closed.sql), and all real
-- access is service_role through the Edge. A column added to a table inherits
-- that table's policies; nothing here widens reach.

alter table public.skills
  add column if not exists version integer not null default 1;

comment on column public.skills.version is
  'Bumped by the skill_create upsert when the instruction bytes change; 1 for every row that predates this column, because there was no way to have changed a body and said so. A verdict cites {slug, version} (verdicts.skills_granted), so the pair must stay resolvable forever: retire a skill, never delete it.';
