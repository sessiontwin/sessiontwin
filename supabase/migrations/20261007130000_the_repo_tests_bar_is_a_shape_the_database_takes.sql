-- THE REPO-TESTS BAR IS A SHAPE THE DATABASE TAKES.
--
-- `missions_done_when_typed_shape` (20260917150000) admits two typed
-- verifiers, and requires a `path` on every one. The strong bar,
-- `{"verifier":"repo-tests"}`, names no path — it carries nothing but its name;
-- the machine reads the repository's own declared test command and guards the
-- test files (`morning/lib/done-when.js` `resolveRepoTestsBar`). Under the old
-- check its insert fails, so `start_machine_mission` would answer 500 to a bar
-- the boundary (`supabase/functions/_shared/done-when.ts`) had just accepted.
--
-- The new check keeps every rule the old one had for path-exists and grep-q,
-- and admits repo-tests ONLY as the exact object {"verifier":"repo-tests"}:
-- any key beside the name is refused here as it is at the boundary, so a row
-- nobody validated cannot carry a command, a path or a pattern on this bar.
-- As before, it does not re-validate path contents — the boundary and the
-- program that runs the bar are the two copies of those rules.
--
-- DEPLOY ORDER: this migration before the functions that accept repo-tests.

alter table public.missions
  drop constraint if exists missions_done_when_typed_shape;

alter table public.missions
  add constraint missions_done_when_typed_shape check (
    done_when_typed is null
    or (
      jsonb_typeof(done_when_typed) = 'object'
      and done_when_typed ? 'verifier'
      and (
        (
          done_when_typed ->> 'verifier' in ('path-exists', 'grep-q')
          and done_when_typed ? 'path'
          and jsonb_typeof(done_when_typed -> 'path') = 'string'
          and (
            done_when_typed ->> 'verifier' <> 'grep-q'
            or (done_when_typed ? 'pattern' and jsonb_typeof(done_when_typed -> 'pattern') = 'string')
          )
        )
        or done_when_typed = '{"verifier": "repo-tests"}'::jsonb
      )
    )
  );

comment on column public.missions.done_when_typed is
  'A parameterised bar the worker can grade: {"verifier":"path-exists","path":"src/login.jsx"}, {"verifier":"grep-q","path":"README.md","pattern":"<literal>"}, or {"verifier":"repo-tests"} (the repository''s own declared tests, with its test files guarded; participant-executed). NULL means the bar is the verifier name in done_when, which is how every mission before 2026-09-17 was written. When this is set, done_when carries the same verifier name so the readers that expect a name keep working. Parameters are validated at the network boundary and again by the program that runs them; this check only refuses a shape nobody could grade.';
