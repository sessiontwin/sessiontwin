-- 2026-09-29 · Two fills of one fixed hour hold two hours.
--
-- `social_post_create` with `use_next_slot` reads the booked posts, picks the
-- first free declared hour, and inserts — read-then-insert. Two calls arriving
-- together (a double-submit, two tabs, two employees holding
-- `social:fill_slot`) read the same list, pick the same hour, and both insert.
-- `social_slot` is unique on (workspace_id, weekday, hour, minute), which stops
-- two SLOTS at one hour and says nothing about two POSTS, so two posts went out
-- in the same minute under the company's accounts.
--
--   slot_instant  NULL  a post the user timed themselves (every existing row) — the user may
--                       put two posts at one minute on purpose, and nothing
--                       here stops them
--                 set   the declared hour this post was put into by
--                       `use_next_slot`; cleared when the user moves the post
--
-- The partial unique index is the arbiter, the way `missions_dedupe_uq` is for
-- work: one SCHEDULED post per filled instant per workspace. The handler reads
-- the violation by this index's name and takes the next free hour once. A post
-- that went out, failed or was blocked leaves the index, so a published hour
-- never blocks anything.
--
-- Every existing row has slot_instant NULL, so the index builds on any data.

alter table public.social_post
  add column if not exists slot_instant timestamptz;

comment on column public.social_post.slot_instant is
  'The declared hour use_next_slot put this post into; NULL for a time the user picked. Cleared by social_post_reschedule. One scheduled post per filled instant (social_post_slot_instant_uq).';

create unique index if not exists social_post_slot_instant_uq
  on public.social_post (workspace_id, slot_instant)
  where status = 'scheduled' and slot_instant is not null;
