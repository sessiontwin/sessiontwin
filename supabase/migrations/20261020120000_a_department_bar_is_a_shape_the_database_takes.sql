-- A DEPARTMENT BAR IS A SHAPE THE DATABASE TAKES.
--
-- Audit v2 (2026-10-20), F10: every `dept-*` done_when runs a grader file that
-- exists only in sessiontwin's own `test/`, so on a customer's repository no
-- non-engineering employee had a bar that could PASS. The plane now accepts a
-- typed bar for that work (`_shared/done-when.ts`, verifier `department`):
--
--   {"verifier":"department","department":"finance","path":"docs/finance/FINANCE-MODEL.md"}
--
-- graded on the worker by morning's copy of `src/lib/department-grade.js`
-- inside the customer's own checkout. `missions_done_when_typed_shape`
-- (20261007130000) admits path-exists, grep-q and repo-tests only, so without
-- this the gate would accept the bar and the INSERT would refuse it.
--
-- WHAT THE CHECK DOES AND DOES NOT DO — the same division as before: it
-- refuses a shape nobody could grade (no path, no department, or either not a
-- string). It does NOT hold the list of departments or the path rules; those
-- are validated at the network boundary and again by the program that runs
-- them, and a third copy here would be a third place to drift.
--
-- Every existing row satisfies this constraint as it satisfied the last one:
-- the three earlier shapes are restated unchanged.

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
        or (
          done_when_typed ->> 'verifier' = 'department'
          and done_when_typed ? 'department'
          and jsonb_typeof(done_when_typed -> 'department') = 'string'
          and done_when_typed ? 'path'
          and jsonb_typeof(done_when_typed -> 'path') = 'string'
        )
      )
    )
  );

comment on column public.missions.done_when_typed is
  'A parameterised bar the worker can grade: {"verifier":"path-exists","path":"src/login.jsx"}, {"verifier":"grep-q","path":"README.md","pattern":"<literal>"}, {"verifier":"repo-tests"} (the repository''s own declared tests, with its test files guarded; participant-executed), or {"verifier":"department","department":"<id>","path":"<document>"} (the document meets that department''s rules and every number cites a path:line of the repository). NULL means the bar is the verifier name in done_when, which is how every mission before 2026-09-17 was written. When this is set, done_when carries the same verifier name so the readers that expect a name keep working. Parameters are validated at the network boundary and again by the program that runs them; this check only refuses a shape nobody could grade.';
