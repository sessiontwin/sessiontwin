-- A DRAFT PULL REQUEST'S OUTCOME IS WHAT THE WORKER REPORTED — AND ONLY ITS SHAPE.
--
-- `missions.draft_pr` (20261007140000) records that the user ASKED, in Employee
-- Chat, for a draft pull request after a PASS. The worker (morning/lib/
-- draft-pr.js) then opens one, or refuses by name: no remote, gh not signed
-- in, the push failed, `gh pr create` failed with the branch left on the
-- remote. Until this column that outcome stayed on their machine, and them
-- mission page could not say whether the pull request the user asked for exists.
--
-- One nullable jsonb, written by exactly one door: report/index.ts `steps`,
-- for one step marked `stwin_type: "DraftPrOutcome"`, from the claim token
-- that holds THIS mission's lease. Browser roles cannot write it at all —
-- `public.missions` denies anon and authenticated outright
-- (20260813023000_rls_fail_closed.sql) — and the mission page reads it only
-- through workspace `mission_detail`, scoped to the reader's own workspace.
--
-- THE CHECK IS THE SHAPE, AND THE SAME SHAPE THE EDGE AND THE WORKER ENFORCE:
--
--   NULL                                       nothing reported (or not asked)
--   {"opened": true,  "url": <PR URL> | null}  opened; the address when gh
--                                              printed an https github.com
--                                              pull request URL, else null
--   {"opened": false, "reason": <word>}        not opened, one closed word
--
-- and nothing else: no other key, no sentence (a sentence can carry a remote's
-- URL or gh's stderr), no URL that is not exactly
-- https://github.com/<owner>/<repo>/pull/<n>. The page renders `url` as a
-- link, so the pattern below is the whole list of links that can reach it.
-- An outcome on a row whose `draft_pr` is not true is refused too: the page
-- shows nothing when the user did not ask, and the database says so first.
--
-- WHAT THIS DOES NOT PROVE: that the pull request exists, or still exists.
-- The url is the worker's report of what `gh pr create` printed — a stated
-- self-report, like every other row a worker writes — bounded in shape, not
-- verified against GitHub.
--
-- DEPLOY ORDER: this migration, then the functions (report stores it,
-- workspace reads it), then the worker (morning) that sends it, then the site
-- that shows it. A worker ahead of the functions has its outcome step written
-- as a plain note and the column stays NULL; a function ahead of this
-- migration refuses the outcome batch (nothing written) and the worker logs it.

alter table public.missions
  add column if not exists draft_pr_outcome jsonb;

alter table public.missions
  drop constraint if exists missions_draft_pr_outcome_shape;

alter table public.missions
  add constraint missions_draft_pr_outcome_shape check (
    draft_pr_outcome is null
    or (
      draft_pr is true
      -- COALESCE, BECAUSE A CHECK THAT EVALUATES TO NULL PASSES. Without it
      -- {"opened": false} (no reason at all) was ACCEPTED: jsonb_typeof of a
      -- missing key is NULL, `NULL = 'string'` is NULL, the AND chain is NULL,
      -- and Postgres treats a NULL check as satisfied. Measured on the
      -- throwaway cluster while this migration was written.
      and coalesce(case
        when jsonb_typeof(draft_pr_outcome) <> 'object' then false
        when draft_pr_outcome -> 'opened' = 'true'::jsonb then
          (draft_pr_outcome - 'opened' - 'url') = '{}'::jsonb
          and draft_pr_outcome ? 'url'
          and (
            draft_pr_outcome -> 'url' = 'null'::jsonb
            or (
              jsonb_typeof(draft_pr_outcome -> 'url') = 'string'
              and (draft_pr_outcome ->> 'url')
                ~ '^https://github\.com/[A-Za-z0-9-]{1,39}/[A-Za-z0-9._-]{1,100}/pull/[1-9][0-9]{0,9}$'
            )
          )
        when draft_pr_outcome -> 'opened' = 'false'::jsonb then
          (draft_pr_outcome - 'opened' - 'reason') = '{}'::jsonb
          and jsonb_typeof(draft_pr_outcome -> 'reason') = 'string'
          and (draft_pr_outcome ->> 'reason') in (
            'not_passed',
            'no_receipt',
            'nothing_to_propose',
            'git_failed',
            'no_remote',
            'ambiguous_remote',
            'gh_missing',
            'gh_failed',
            'gh_not_authenticated',
            'detached_head',
            'on_mission_branch',
            'push_failed',
            'pr_create_failed',
            'error'
          )
        else false
      end, false)
    )
  );

comment on column public.missions.draft_pr_outcome is
  'What the worker reported happened to the draft pull request the user asked for (missions.draft_pr): {"opened":true,"url":"https://github.com/<owner>/<repo>/pull/<n>" or null} or {"opened":false,"reason":<closed word>}. NULL: nothing reported, or not asked. Written only by report/index.ts steps from the claim token holding this mission''s lease; read only through workspace mission_detail. A self-report bounded in shape by missions_draft_pr_outcome_shape — not proof the pull request exists.';
