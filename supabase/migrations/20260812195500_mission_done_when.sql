-- Persist done_when so Morning claim returns a machine-authorised verifier name/command.
alter table public.missions
  add column if not exists done_when text;
