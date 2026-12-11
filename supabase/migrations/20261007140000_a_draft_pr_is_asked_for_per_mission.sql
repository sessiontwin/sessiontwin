-- A DRAFT PULL REQUEST IS ASKED FOR, PER MISSION, BY THEM.
--
-- `morning run --draft-pr` (morning/lib/draft-pr.js) can, after a PASS, push a
-- new branch `morning/<mission>` to the repository's remote and open a DRAFT
-- pull request whose body is the receipt. That is the one thing a verified run
-- otherwise never does — it sends their code somewhere — so it is opt-in, and
-- until this column a mission queued from the cloud had nowhere to carry the
-- opt-in: the worker passes named fields to runMission and none of them was it.
--
-- One boolean on the mission row. NOT NULL DEFAULT FALSE: every row written
-- before today, and every row written by a door that does not ask, is "not
-- asked", and the column type admits nothing but true and false — there is no
-- third value for a worker to interpret as yes. `start_machine_mission` is the
-- only door that writes true, and only for the owner of the workspace the row
-- belongs to (requireOwnerMutation). The claim hands it to the worker as
-- `draft_pr`, and the worker treats only `true` as a yes.
--
-- WHAT THIS DOES NOT DO: it does not open anything. The worker still refuses,
-- with the reason, when the run did not PASS, when the repository has no
-- remote, or when gh is absent or not signed in.
--
-- DEPLOY ORDER: this migration, then the worker (morning) that reads the field,
-- then the functions that write and hand it over, then the site that offers it.
-- A site ahead of the worker would let them ask for something an old worker
-- silently does not do.

alter table public.missions
  add column if not exists draft_pr boolean not null default false;

comment on column public.missions.draft_pr is
  'true only when the workspace owner asked, at start_machine_mission, for a DRAFT pull request after a PASS: the worker pushes a new branch morning/<mission> to the repository''s remote and runs gh pr create --draft with the receipt as the body (morning/lib/draft-pr.js). false — the default, and every row before 2026-10-07 — means nothing is pushed and gh is never run. Asking is not opening: the worker refuses by name when the run did not PASS, there is no remote, or gh is not signed in.';
