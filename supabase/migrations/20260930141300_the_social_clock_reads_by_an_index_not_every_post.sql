-- THE SOCIAL CLOCK READS BY AN INDEX, NOT EVERY POST (TECH-DEBT M8).
--
-- `sessiontwin_social_publish_clock()` (20260929121500) fans out to every
-- company with work, and to find them it reads, across the whole plane:
--
--     select p.workspace_id, min(p.scheduled_at) as first_due
--       from public.social_post p
--      where ((p.status = 'scheduled' and p.scheduled_at <= now())
--             or p.status = 'publishing')
--        and p.workspace_id is distinct from own_ws
--      group by p.workspace_id
--
-- The indexes it had are both LED BY `workspace_id` (`social_post_due_idx`,
-- `social_post_workspace_idx`), which a read that names no company cannot
-- seek on, and nothing was scoped to `publishing`. So every tick was a
-- sequential scan of every post ever made — and posts that went out ('live',
-- 'failed', 'unknown', 'blocked') are the set that only grows.
--
-- The predicate is the two statuses the clock reads, so the index holds only
-- open work and stays small however many posts have gone out. Both arms of the
-- clock's OR imply `status in ('scheduled', 'publishing')`, so the planner may
-- use it for the whole read. `scheduled_at` is the column the `scheduled` arm
-- ranges over.
--
-- `db-matrices/social-clock.sql` (`social_clock_serving_index`) plans the
-- clock's read, taken from the live function definition, over 5,000 posts that
-- went out and three that did not: before this file the plan was
-- `Seq Scan on social_post`, after it is an index scan on this one. Timing is
-- NOT_MEASURED — that is a structural claim about which plan is available.
--
-- The TS half of M8 (`nullsFirst: false` on the admit-refused read in
-- `functions/workspace/index.ts`) is NOT in this file and not done here.

create index if not exists social_post_clock_open_idx
  on public.social_post (scheduled_at)
  where status in ('scheduled', 'publishing');
