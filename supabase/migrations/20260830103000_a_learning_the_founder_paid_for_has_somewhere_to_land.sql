-- A learning the founder already paid for has somewhere to land.
--
-- ── THE DEAD HOP, MEASURED 2026-08-30 ───────────────────────────────────────
--
-- `morning/lib/session-learnings.js` runs the extractor on the founder's own
-- machine, through their own `claude`, on their subscription and their tokens. It is
-- careful: three kinds only, at most three items per session
-- (MAX_LEARNINGS_PER_SESSION = 3, session-learnings.js:65), and never the text
-- it read — "at most three `{kind, statement}`" is the entire surface that
-- leaves the machine (run.js:810).
--
-- `morning/lib/run.js:847` posts them through `cloudLearnings`
-- (`morning/lib/cloud.js:1100`) to `report?action=learnings`, and
-- `supabase/functions/report/index.ts:863` answers HTTP 501
-- `action not implemented` — nine actions exist and none of them is this one.
-- cloud.js's own comment says the failure is "logged and dropped". So the
-- tokens are spent, the knowledge is extracted, and it lands nowhere, every
-- run, silently. `ls supabase/migrations/*learning*` returned nothing: there
-- was no table to write to even if the action had existed. The only handler
-- for it lives under `base44/`, the plane we left.
--
-- This file is the table. The handler is `edge-hand`'s
-- (`supabase/functions/report/`), and until it exists this table stays empty —
-- a migration is not a landing, and an empty table is not a closed loop.
--
-- ── WHAT THE LIVE CALLER ACTUALLY SENDS ─────────────────────────────────────
--
-- Read out of `cloudLearnings` and its one call site, not assumed:
--
--   mission_id   required; the handler has nothing without it
--   learnings[]  {kind, statement} and NOTHING else — the map at cloud.js:1108
--                strips every other key the extractor might have set
--   tool         `executor`, e.g. `cli://claude-code` (run.js:849)
--   session_id   `missionId` — the SAME uuid, at the only live call site
--   digest       sha256 hex over the exact text the extractor read
--                (`createHash("sha256")…digest("hex")`, run.js:845)
--   claim_token  auth for the request; never stored
--
-- `session_id` therefore gets NO COLUMN. At the one caller it is byte-identical
-- to `mission_id`, so the column would be a second copy of a value already in
-- the row under a different name — the drift the report handler already refuses
-- when it declines to repeat statements into a ledger step. If a caller ever
-- sends a session id that is not the mission id, that is a new fact and it gets
-- its own migration.
--
-- Also deliberately absent: `owner_email` / `workspace_member_emails` /
-- `acl_epoch`. Those are base44 entity-ACL mirrors that `skills` still carries;
-- on this plane RLS is deny-all and every real read is service_role scoping by
-- `workspace_id` itself. An ACL column no reader consults is a false assurance,
-- and this table is new enough to not inherit one. `updated_at` is absent for a
-- different reason: a learning is an observation of one finished session and is
-- never edited. A row that changes is a different row.
--
-- ── WHY `standing` IS A COLUMN, AND WHY IT HOLDS EXACTLY ONE WORD ───────────
--
-- The module's whole discipline is that a model reading prose has ASSERTED
-- something, not verified it: "This module never emits `evidenced`, and the
-- cloud refuses it if it tries" (session-learnings.js:46). On the co-maintained
-- plane that refusal is real but it is JavaScript — `standing` is FORCED, not
-- defaulted, at `base44/shared/session-learnings.js:159`, with the constant at
-- `:42`.
--
-- Two designs were weighed:
--
--   (a) NO COLUMN. This table can only ever hold asserted rows, so a `standing`
--       column is a constant, and a constant does not belong in every row.
--   (b) THE COLUMN, with a one-word allow-list CHECK.
--
-- (b) is chosen, and the argument is the failure mode, not the tidiness. Under
-- (a) the rule survives only as prose plus a handler: the day someone adds
-- `standing text default 'asserted'` in a later migration without a constraint,
-- or the day a handler starts passing `body.standing` through, session
-- extraction can mint `evidenced` and the word stops meaning anything for every
-- other belief in the store. Under (b) promoting a session learning to
-- evidenced requires dropping a NAMED constraint in a new timestamped file —
-- a visible, reviewable, deliberate act rather than a silent one. This
-- territory exists precisely so a rule survives the Edge check above it being
-- refactored away or raced past; `standing` is that rule.
--
-- It is an ALLOW-LIST of one, not a deny-list. `check (standing <> 'evidenced')`
-- would admit `verified`, `proven`, `confirmed` — one synonym and the guard is
-- gone while still reading like a guard. Exactly one word is admitted, and
-- `not null` closes the third door: neither a NULL nor an omission can slip a
-- row past it (omission takes the default, NULL is refused).
--
-- The cost is stated honestly: one constant text per row. That is the price of
-- the constraint, and the constraint is the point.
--
-- ── EVERY OTHER RULE IS IN THE DATABASE FOR THE SAME REASON ─────────────────
--
--   · `kind` is a closed vocabulary of three. A word outside it is REFUSED, not
--     interpreted — including a differently-cased one. Normalisation belongs in
--     the caller (`.trim().toLowerCase()` at session-learnings.js:504); a
--     database that guesses what `Failure` meant is a database that guesses.
--   · `statement` is 20..600 characters — MAX_STATEMENT_CHARS and
--     MIN_STATEMENT_CHARS, read at `morning/lib/session-learnings.js:68` and
--     `:71`. Below 20 a learning is a fragment; 600 is `Belief.statement`'s own
--     ceiling on the plane this one has to stay readable beside.
--   · `session_digest` must be 64 lowercase hex or nothing. This one is not
--     decoration: TWO different things in that module are called a digest —
--     `digestForRepo()` returns the SESSION TEXT, up to a hundred kilobytes of
--     transcript, while `run.js:845` hashes that text into 64 hex characters.
--     A handler that passes the first where it meant the second would store the
--     transcript this whole design promises never leaves the machine. This
--     regex is the only thing between that mistake and the column.
--
-- ── IDEMPOTENCY: THE CONSTRAINT THAT MAKES THE RETRY SAFE ──────────────────
--
-- `flushPendingCloud` re-posts unlanded cloud work on the next cycle, so this
-- POST is retried by design and a retry must not double-write. The unique index
-- is (mission_id, session_digest, statement): the same three items extracted
-- from the same session text for the same mission collapse to one row on the
-- second attempt, and the handler can treat the conflict as success.
--
-- It is written over `coalesce(session_digest, '')` and not the bare column,
-- because NULLs are DISTINCT in a unique index: with a bare column, a payload
-- that omitted `digest` — and `cloudLearnings` spreads it conditionally, so
-- omission is expressible — would insert an unlimited number of identical rows
-- while the index sat there looking like it was preventing exactly that. A
-- guard that quietly stops being a guard is worse than none. `scheduled_
-- instructions_slot_uidx` (20260829170000) closes the same hole the same way.
--
-- The index is safe from the btree row-size limit BECAUSE of the length CHECK
-- above it: 600 characters is at most 2400 bytes in UTF-8, plus a 64-byte
-- digest and a 16-byte uuid, which stays under the ~2704-byte maximum for every
-- possible row. The constraint is what makes the index total.
--
-- NO READ INDEX IS ADDED. Nothing reads this table yet — the handler does not
-- exist — so there is no measured read pattern, and an index without one is a
-- write cost with no evidence behind it. The unique index leads with
-- `mission_id`, so "the learnings from this mission" is already served.
--
-- RLS follows 20260813023000_rls_fail_closed.sql exactly: enabled, `anon` and
-- `authenticated` denied with `using (false) with check (false)`, all real
-- access through the Edge under service_role. These rows are the company's own
-- knowledge; a browser session must not read one directly.
--
-- STATUS: written, not applied. It reaches the live project only when the
-- founder runs `supabase db push`.

create table if not exists public.session_learnings (
  id uuid primary key default gen_random_uuid(),

  -- Resolved by the Edge from the mission, never read off the request: the
  -- payload carries no workspace at all (cloud.js:1100), and a tenant key a
  -- client can name is a tenant key a client can cross.
  workspace_id uuid not null references public.workspaces (id) on delete cascade,

  -- The citation, and it is not optional. "Why does the company believe this"
  -- has to stay answerable, and the mission is the only answer this row has —
  -- the session text is never stored anywhere. Cascade for the same reason: a
  -- learning whose mission is gone is an assertion with no provenance, which is
  -- worth less than nothing beside verified rows.
  mission_id uuid not null references public.missions (id) on delete cascade,

  kind text not null
    check (kind in ('failure', 'learning', 'assumption')),

  statement text not null
    check (char_length(statement) between 20 and 600),

  -- Forced to one word. See the header: the allow-list is the rule, not a note
  -- about the rule. Named so that relaxing it must be a visible new migration.
  standing text not null default 'asserted'
    constraint session_learnings_standing_is_asserted check (standing = 'asserted'),

  -- The one field taken from the caller. NULL is UNKNOWN — which agent ran was
  -- not reported — and is never to be read as "no tool". Empty string refused:
  -- a blank is a fake value wearing a real one's clothes.
  tool text
    check (tool is null or char_length(tool) between 1 and 60),

  -- sha256 hex of the exact text the extractor read. NOT the text.
  session_digest text
    check (session_digest is null or session_digest ~ '^[0-9a-f]{64}$'),

  created_at timestamptz not null default now()
);

comment on table public.session_learnings is
  'Typed learnings extracted from a finished session on the founder''s own machine, by their own model, at their own token cost. At most three per session. Everything here is ASSERTED — a model read prose and concluded something; no verdict, no test, no row backs it. Written by the report Edge under service_role; never read directly by a browser.';

comment on column public.session_learnings.workspace_id is
  'Resolved by the Edge from the mission, never taken from the request — the caller''s payload (morning/lib/cloud.js:1100) carries no workspace. A tenant key a client can name is a tenant key a client can cross.';

comment on column public.session_learnings.mission_id is
  'The citation, and it is required. The session text is never stored, so the mission is the only answer to "why does the company believe this". Cascades: an assertion whose provenance was deleted is worse than no row at all.';

comment on column public.session_learnings.kind is
  'Closed vocabulary of exactly three (SESSION_LEARNING_KINDS, morning/lib/session-learnings.js:55). A word outside it is REFUSED, not interpreted — including a differently-cased one. Lowercasing is the caller''s job (:504); a database that guesses what "Failure" meant is a database that guesses.';

comment on column public.session_learnings.statement is
  '20..600 characters — MIN_STATEMENT_CHARS and MAX_STATEMENT_CHARS at morning/lib/session-learnings.js:71 and :68. Under 20 a learning is a fragment, not a claim; 600 is Belief.statement''s own ceiling. This CHECK is also what keeps the unique index below the btree row-size limit for every possible row.';

comment on column public.session_learnings.standing is
  'Exactly one word, forever: asserted. A model reading a transcript has asserted, not verified — evidence in this system means a verifier or the ledger wrote a row. base44/shared/session-learnings.js:159 forces this in JavaScript; here it is an ALLOW-LIST CHECK, because a deny-list on "evidenced" would let "verified" or "proven" through and still read like a guard. Promoting a session learning to evidenced must drop a named constraint in a new migration, where a reviewer can see it.';

comment on column public.session_learnings.tool is
  'Which agent ran, e.g. cli://claude-code — the one field taken from the caller (morning/lib/run.js:849). NULL means it was not reported: UNKNOWN, never "no tool". Empty string is refused because a blank is a fake value wearing a real one''s clothes.';

comment on column public.session_learnings.session_digest is
  'sha256 hex of the exact text the extractor read (morning/lib/run.js:845) — so a row can name WHICH session produced it without the session being stored. The regex is load-bearing: digestForRepo() in the same module returns the session TEXT, up to ~100KB of transcript, and this CHECK is the only thing standing between that confusion and a column full of transcripts. NULL means the caller sent none.';

-- morning retries this POST from flushPendingCloud, so a retry must not
-- double-write. coalesce, not the bare column: NULLs are distinct in a unique
-- index, so a payload without a digest would insert unbounded duplicates while
-- the index looked like it was preventing them.
create unique index if not exists session_learnings_retry_uidx
  on public.session_learnings (
    mission_id,
    (coalesce(session_digest, '')),
    statement
  );

alter table public.session_learnings enable row level security;

drop policy if exists session_learnings_anon_deny on public.session_learnings;
drop policy if exists session_learnings_authenticated_deny on public.session_learnings;
create policy session_learnings_anon_deny on public.session_learnings
  for all to anon using (false) with check (false);
create policy session_learnings_authenticated_deny on public.session_learnings
  for all to authenticated using (false) with check (false);
