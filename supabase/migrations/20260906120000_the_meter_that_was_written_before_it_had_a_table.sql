-- 2026-09-06 · The meter that was written before it had a table.
--
-- `_shared/model-lane-meter.ts` has been the recorder for the one LLM call
-- site this plane has since 2026-09-04. It builds a row, inserts it into
-- `model_lane_calls`, and handles 42P01 as a NAMED non-fatal state
-- (`meter_relation_missing`) so an unmigrated plane keeps answering. That
-- handling was correct and it was also the whole story: **the table it writes
-- has never existed in this repository**. Measured 2026-09-06 —
-- `grep -l model_lane_calls supabase/migrations/*.sql` returned nothing while
-- three call sites in `workspace/index.ts` awaited `recordModelLaneCall`.
--
-- So every lane call on the live plane has reported `metered: false,
-- meter_status: "meter_relation_missing"`, and the founder's question — "should
-- we move to cheaper models" — has had no number behind it for two days while
-- the code that would have produced one ran on every request.
--
-- ── THE COLUMN LIST IS TRANSCRIBED FROM THE WRITER, NOT DESIGNED ────────────
--
-- `modelLaneCallRow()` (model-lane-meter.ts:235) is a PURE function returning
-- exactly twelve keys. This table is those twelve keys and nothing else. A
-- thirteenth column here would be a column nothing writes; a missing one would
-- make every insert fail with 42703, which `isMissingModelLaneCallsRelation`
-- does NOT match — the meter would report `meter_write_failed` for ever and
-- the failure would look like a network problem rather than a schema one.
--
-- ── WHAT IS DELIBERATELY ABSENT ────────────────────────────────────────────
--
-- There is NO `cost_usd`, and that is the same decision `mission_outcomes` and
-- `verdicts.attempt_cost` already made, for the same reason: the Anthropic
-- response carries no price, this repository holds no price table, and tokens
-- multiplied by a list price nobody looked up is exactly the fiction §38 names.
-- The founder divides by a price the user reads off the invoice. This table gives
-- them the numerator and refuses to invent the denominator.
--
-- `input_tokens` / `output_tokens` are NULLABLE and NULL means NOT_MEASURED.
-- The writer already refuses to substitute 0 (model-lane-meter.ts:30-45): a
-- timed-out call costs tokens nobody can count, and a 0 there would be a
-- measurement saying the call was free. The CHECKs below permit NULL and
-- refuse negatives; they do not permit a 0 to mean "unknown", because nothing
-- in SQL can express that — the honesty lives in the writer and is restated
-- in the column comments so a reader of the schema alone cannot misread it.
--
-- ── THE TWO CLOSED VOCABULARIES ARE CHECKED HERE ───────────────────────────
--
-- `lane_use` and `outcome` are closed lists in TypeScript (`MODEL_LANE_USES`,
-- `MODEL_LANE_OUTCOMES`) and the writer already refuses a row outside them by
-- returning null. The CHECKs are the second, independent lock — the same
-- two-layer shape `mission-kinds.ts` describes for mission kinds. `decision`
-- is nullable BECAUSE null is one of its four documented states ("the lane
-- produced no text to decide on"), not because it is optional.
--
-- STATUS: written, NOT applied. It reaches the live project only when the
-- founder runs `supabase db push`. Until the user does, the meter keeps reporting
-- `meter_relation_missing` and nothing else changes.

create table if not exists public.model_lane_calls (
  id uuid primary key default gen_random_uuid(),

  -- Resolved by the Edge from the session, never read off a request body.
  workspace_id uuid not null references public.workspaces (id) on delete cascade,

  -- Which of the three uses this call was. Closed here as well as in
  -- MODEL_LANE_USES: routing fires on a chat message the regex ladder missed,
  -- naming once per company-map render, language on a compose. One aggregate
  -- over all three cannot tell the founder which to worry about.
  lane_use text not null
    check (lane_use in ('language', 'naming', 'routing')),

  -- How the attempt ended. Every one of these except `unconfigured` may have
  -- cost money — see MODEL_LANE_OUTCOMES_THAT_SPENT. A counter that only
  -- counted `ok` would undercount spend, and a number that undercounts spend
  -- is worse than no number.
  outcome text not null
    check (outcome in ('unconfigured', 'timed_out', 'transport_failed', 'http_error', 'empty_text', 'ok')),

  -- What the DECIDER did with the text, which is a different question from
  -- whether the call worked. NULL is a real state: the lane produced no text.
  decision text
    check (decision is null or decision in ('accepted', 'declined', 'invalid')),

  -- Our env var vs what the API says it actually ran. Kept apart on purpose:
  -- os-brief-edge.ts:812 draws the same line for the mission ledger — a
  -- requested name is self-report, not a measurement.
  model_requested text
    check (model_requested is null or char_length(model_requested) between 1 and 80),
  model_served text
    check (model_served is null or char_length(model_served) between 1 and 80),

  max_tokens integer check (max_tokens is null or max_tokens >= 0),
  http_status integer check (http_status is null or http_status >= 0),

  -- Read off `usage` in the response body. NULL, never 0, when absent.
  input_tokens integer check (input_tokens is null or input_tokens >= 0),
  output_tokens integer check (output_tokens is null or output_tokens >= 0),

  stop_reason text
    check (stop_reason is null or char_length(stop_reason) between 1 and 40),
  wall_ms integer check (wall_ms is null or wall_ms >= 0),

  created_at timestamptz not null default now()
);

create index if not exists model_lane_calls_workspace_idx
  on public.model_lane_calls (workspace_id, created_at desc);

create index if not exists model_lane_calls_use_idx
  on public.model_lane_calls (workspace_id, lane_use, created_at desc);

alter table public.model_lane_calls enable row level security;

drop policy if exists model_lane_calls_anon_deny on public.model_lane_calls;
drop policy if exists model_lane_calls_authenticated_deny on public.model_lane_calls;
create policy model_lane_calls_anon_deny on public.model_lane_calls
  for all to anon using (false) with check (false);
create policy model_lane_calls_authenticated_deny on public.model_lane_calls
  for all to authenticated using (false) with check (false);

comment on table public.model_lane_calls is
  'One row per attempt on the model lane — the ONE place this plane calls an LLM (_shared/model-lane.ts:216). Written by _shared/model-lane-meter.ts and by nothing else. Its twelve columns are transcribed from modelLaneCallRow(), not designed: a column that writer does not produce would be a column nothing fills, and a column it produces that is missing here fails every insert with 42703, which the writer''s relation-missing branch does not match. Every attempt gets a row, including timed_out and http_error, because those cost the same tokens as one that worked. There is deliberately NO cost_usd column: the response carries no price and tokens x a list price nobody looked up is the fiction §38 forbids.';

comment on column public.model_lane_calls.outcome is
  'unconfigured | timed_out | transport_failed | http_error | empty_text | ok — MODEL_LANE_OUTCOMES. Only `unconfigured` provably spent nothing (the lane refused before fetch); every other word may have cost money, which is why all six are recorded rather than just the successes.';

comment on column public.model_lane_calls.decision is
  'accepted | declined | invalid | NULL. `invalid` per use per model is the number this whole table was built for: a cheaper model that raises the invalid rate is not cheaper. NULL means the lane produced no text to decide on — it is a state, not a missing value.';

comment on column public.model_lane_calls.model_served is
  'The `model` field of the RESPONSE — what the API says it actually ran. Deliberately separate from model_requested, which is our own env var and is self-report. NULL when the response did not carry one.';

comment on column public.model_lane_calls.input_tokens is
  'Read off `usage` in the response body. NULL means NOT_MEASURED and is the correct value for a timeout — a 0 here would be a measurement saying the call was free. The writer refuses to substitute 0 (model-lane-meter.ts:30-45); SQL cannot express that distinction, so it is stated here.';
