-- A risk nobody assessed is not "medium" (audit F212).
--
-- `approvals.risk` was `not null default 'medium'`, and every escalation
-- producer that assesses nothing (stalled / blocked / lifetime-cap cards,
-- policy holds, create_approval without a risk) was stored as a medium risk.
-- Needs You then printed "Risk · Medium" on every card: a judgement nobody
-- made. From here an insert that names no risk stores NULL, which the card
-- reads as "—". Existing rows keep what they hold; the check constraint
-- (low | medium | high) is unchanged and admits NULL.
alter table public.approvals
  alter column risk drop default;
alter table public.approvals
  alter column risk drop not null;
