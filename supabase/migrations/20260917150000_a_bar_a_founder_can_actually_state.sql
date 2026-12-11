-- A BAR A FOUNDER CAN ACTUALLY STATE.
--
-- `missions.done_when` is a verifier NAME from a closed vocabulary of fourteen
-- whole-suite commands: npm-test, pytest, cargo-test and so on. That is the
-- right shape for "run the tests", and it is the ONLY shape, which means a
-- founder asking for a login page has had exactly two honest options: name a
-- suite that has nothing to do with the work, or send no bar at all and let
-- the mission close on the worker's own word.
--
-- `morning` grew parameterised verifiers on 2026-09-17 — `path-exists` and
-- `grep-q`, run by a node program in a clean checkout of HEAD, never a shell —
-- so the machine could grade "the file src/login.jsx exists". The cloud could
-- not SAY it: there was nowhere to put the parameters. This column is that
-- somewhere.
--
-- WHY A SEPARATE COLUMN, and not JSON in `done_when`. Every reader of
-- `done_when` today — the claim response, the fleet parent check, the schedule
-- template, the plan step gate — expects a short name and would have to be
-- taught to recognise JSON. A new nullable column adds a shape instead of
-- changing one, and a row with `done_when_typed` carries the verifier's name
-- in `done_when` as well, so those readers keep reading what they always read.
--
-- WHAT THE CHECK DOES AND DOES NOT DO. It refuses anything that is not an
-- object naming a known verifier: the database will not hold a bar nobody can
-- grade. It does NOT validate the parameters — the path cap, the `..` refusal,
-- the newline rule — because those are validated at the network boundary
-- (`_shared/done-when.ts validateTypedDoneWhen`) and AGAIN by the program that
-- runs them (`morning/lib/typed-verifier.js`), and a third copy in SQL would
-- be a third place to drift. The database's job here is the shape.
--
-- WHAT THIS FILE DOES NOT DO. It does not execute anything, it does not widen
-- the string vocabulary, and it does not change any existing row: every
-- mission written before today keeps `done_when_typed` NULL, which means "this
-- mission's bar is the name in done_when, as it always was".

alter table public.missions
  add column if not exists done_when_typed jsonb;

alter table public.missions
  drop constraint if exists missions_done_when_typed_shape;

alter table public.missions
  add constraint missions_done_when_typed_shape check (
    done_when_typed is null
    or (
      jsonb_typeof(done_when_typed) = 'object'
      and done_when_typed ? 'verifier'
      and done_when_typed ->> 'verifier' in ('path-exists', 'grep-q')
      -- Every typed verifier names a path; grep-q also names a pattern. Keys
      -- beyond these are refused at the boundary, and a row that arrived with
      -- one would be a row nobody validated.
      and done_when_typed ? 'path'
      and jsonb_typeof(done_when_typed -> 'path') = 'string'
      and (
        done_when_typed ->> 'verifier' <> 'grep-q'
        or (done_when_typed ? 'pattern' and jsonb_typeof(done_when_typed -> 'pattern') = 'string')
      )
    )
  );

comment on column public.missions.done_when_typed is
  'A parameterised bar the worker can grade: {"verifier":"path-exists","path":"src/login.jsx"} or {"verifier":"grep-q","path":"README.md","pattern":"<literal>"}. NULL means the bar is the verifier name in done_when, which is how every mission before 2026-09-17 was written. When this is set, done_when carries the same verifier name so the readers that expect a name keep working. Parameters are validated at the network boundary and again by the program that runs them; this check only refuses a shape nobody could grade.';
