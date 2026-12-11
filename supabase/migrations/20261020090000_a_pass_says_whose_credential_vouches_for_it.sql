-- A PASS says whose credential vouches for it (audit v2 2026-10-20, F4).
--
-- `verify` records a verdict a worker-side step reported. Until now every
-- surface counted a PASS as independently verified, including one whose
-- verify step was written with the worker's own claim token and merely NAMED
-- `independent-verifier` — `verify` computed that the credential was the
-- worker's and reported it beside `enforced: false`, and nothing read it.
--
-- `attestation` stores that answer on the row, decided by `decideVerdictRow`
-- (`_shared/verdict-write.ts`, `verdictAttestation`) from the step the verdict
-- was read from:
--   distinct_credential — that step's credential wrote none of the work;
--   worker_attested     — the same credential, or it could not be told.
-- Readers call a PASS verified only when this says distinct_credential or
-- `head_authenticated` is true (`verdictRowIsIndependentlyVerified`).
--
-- ADDITIVE ONLY. Nullable, no default, no backfill: every existing row keeps
-- NULL, which every reader treats as worker-attested — nothing about those
-- rows proves separation, and NULL must never read as separation. Nothing is
-- dropped and no existing column changes.

alter table public.verdicts
  add column if not exists attestation text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.verdicts'::regclass
      and conname = 'verdicts_attestation_is_one_of_two'
  ) then
    alter table public.verdicts
      add constraint verdicts_attestation_is_one_of_two
      check (attestation is null or attestation in ('distinct_credential', 'worker_attested'));
  end if;
end $$;

comment on column public.verdicts.attestation is
  'Who vouches for this verdict: distinct_credential (the verdict step''s credential wrote none of the work) or worker_attested (the same credential, or unknown). NULL = written before this column; read as worker_attested. A PASS is "verified" only with distinct_credential or head_authenticated = true (audit v2 F4).';
