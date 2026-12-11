-- A registered repository becomes a defined company.
--
-- Until now `register_repo` inserted a workspace id, a full name, a default
-- branch and a status, and nothing else. `observeRepository` existed only under
-- base44/, so on the plane a founder actually uses, "connect your company
-- repository" produced a routing string. The onboarding page read
-- `repository.language`, `.framework` and `.package_manager` back and found them
-- permanently undefined, and its button said "Register + observe".
--
-- Everything downstream starts here: the Super Agent understanding the business,
-- an employee's code context, a plan grounded in the real stack. A company that
-- is a name cannot be understood by anything.
--
-- Every column is nullable on purpose. Observation is best-effort — a private
-- repository without a token, a rate limit or a network failure must never fail
-- a registration the founder asked for — and a null here means "not observed",
-- which is a fact. A default would be a guess about someone else's repository.

alter table public.repositories
  add column if not exists language          text,
  add column if not exists framework         text,
  add column if not exists package_manager   text,
  add column if not exists has_tests         boolean,
  add column if not exists visibility        text,
  add column if not exists observed_at       timestamptz,
  -- The lines an employee's code context is built from, and the provenance of
  -- the observation. jsonb rather than columns because it is evidence, read
  -- whole, never queried by field.
  add column if not exists understanding     jsonb;

comment on column public.repositories.observed_at is
  'When the repository was last read from its host. NULL means never observed — registered by name only, which is what a private repository without a token gets.';
