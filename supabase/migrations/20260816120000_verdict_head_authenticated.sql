-- Verdicts carry what they actually prove.
--
-- `binding` is a ledger-head hash the reporting machine chose. The cloud holds
-- no per-machine head key and does not recompute the mac (see
-- supabase/functions/_shared/verify-gate.ts), so a bound Verdict is structural,
-- not authenticated. Recording that as a column — not a comment — keeps the
-- Brief and the UI from rendering a Verdict as cryptographic proof.
--
-- Default false, and it stays false for every existing row: none of them were
-- authenticated either. Flip to true only when a head key issued at pair time
-- is verified server-side.

alter table public.verdicts
  add column if not exists head_authenticated boolean not null default false;

comment on column public.verdicts.head_authenticated is
  'True only when the cloud recomputed the ledger head mac with a per-machine key. False = machine-attested only (THE-COMPANY.md §21 §38).';
