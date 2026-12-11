-- A CUSTOMER CASE IS ONE COMPANY'S, AND ITS REPLY LEAVES ONCE — ASKED OF A
-- REAL DATABASE.
--
-- Run by a-customer-case-is-one-companys-on-a-real-cluster.test.mjs against the
-- cluster scripts/migrations-apply-check.sh hands over with ST_KEEP_CLUSTER, so
-- EVERY migration on disk is applied before a line of this runs — the one that
-- creates the three tables (20261012130000) and any later one that touches
-- what it made. That is the whole point of running
-- here rather than reading migration text: a scan of `.sql` files let a real
-- drop of the exactly-once index through twice (BACKLOG #136, #144) — once
-- behind a quoted `"a;b"` that a `split(";")` cut in two, once behind a
-- `U&"case\005fdrafts…"` name nobody decoded. The catalog has no such blind
-- spot: whatever spelling removed the index, `pg_index` no longer holds it.
--
-- Two halves. THE CATALOG (0-3b): row security, the six deny-all policies and
-- nothing else, the owner, the exactly-once unique indexes with their
-- predicates, every named constraint with its exact definition, and every
-- column with its type and its NOT NULL (on PostgreSQL 16 a NOT NULL is
-- `pg_attribute.attnotnull`, not a pg_constraint row, so block 3 alone did not
-- see a `drop not null`). THE BEHAVIOUR (4-12): each refusal is asked for by
-- SQLSTATE inside a DO block that RAISES if the statement succeeds, and each
-- vocabulary word is shown accepted as well as each stranger refused, so a
-- check that refused everything would fail here too.
--
-- WHAT IT DOES NOT HOLD. A later trigger, rule or column default that rewrites
-- a row on its way in is caught only where a behaviour block below happens to
-- exercise it; nothing here enumerates triggers, rules or defaults. Grants to
-- roles other than anon and authenticated are not asked. And a later change
-- that edits this file along with the schema is a change to the check itself.
--
-- Every block raises `matrix(cc_<name>): ok - ...` ONLY on its success path;
-- the caller requires each name. Fixture ids use the cc prefix so they collide
-- with nothing the gate script or another matrix inserts. The helpers live in
-- pg_temp: they leave nothing in `public` behind.

set client_min_messages = notice;

-- ═══════════════════════════════════════════════════════════════════════════
-- Helpers
-- ═══════════════════════════════════════════════════════════════════════════

-- The statement must fail with exactly `want`. Success is a raise; any other
-- SQLSTATE is a raise that names what came back instead.
create function pg_temp.must_refuse(label text, want text, stmt text) returns void
language plpgsql as $f$
declare
  got text;
  msg text;
begin
  begin
    execute stmt;
  exception when others then
    get stacked diagnostics got = returned_sqlstate, msg = message_text;
    if got <> want then
      raise exception 'matrix(%): refused with % (%), not the % this refusal is: %', label, got, msg, want, stmt;
    end if;
    return;
  end;
  raise exception 'matrix(%): ACCEPTED, where % was required: %', label, want, stmt;
end $f$;

-- The statement must succeed. It is then undone (a sentinel rolls back the
-- subtransaction), so one accepted word leaves no row for the next to trip on.
create function pg_temp.must_accept(label text, stmt text) returns void
language plpgsql as $f$
declare
  got text;
  msg text;
begin
  begin
    execute stmt;
    raise exception using errcode = 'P0099', message = 'undo';
  exception
    when sqlstate 'P0099' then return;
    when others then
      get stacked diagnostics got = returned_sqlstate, msg = message_text;
      raise exception 'matrix(%): REFUSED with % (%), where it must be accepted: %', label, got, msg, stmt;
  end;
end $f$;

-- ═══════════════════════════════════════════════════════════════════════════
-- 0. Row security on, an owner that is no browser role
-- ═══════════════════════════════════════════════════════════════════════════

do $$
declare
  t text;
  rls boolean;
  owner_name text;
begin
  foreach t in array array['customer_cases', 'case_drafts', 'case_messages'] loop
    select c.relrowsecurity, r.rolname into rls, owner_name
    from pg_class c
    join pg_namespace s on s.oid = c.relnamespace
    join pg_roles r on r.oid = c.relowner
    where s.nspname = 'public' and c.relname = t and c.relkind = 'r';
    if not found then
      raise exception 'matrix(cc_rls_and_owner): public.% is not a table on this cluster', t;
    end if;
    if rls is distinct from true then
      raise exception 'matrix(cc_rls_and_owner): row level security is OFF on public.%', t;
    end if;
    -- A table's owner bypasses its own (unforced) row security, so a browser
    -- role that owns one reads and writes every company's rows.
    if owner_name in ('anon', 'authenticated') then
      raise exception 'matrix(cc_rls_and_owner): public.% is owned by %, a browser role, which bypasses its row security', t, owner_name;
    end if;
    if pg_has_role('anon', (select relowner from pg_class where oid = ('public.' || t)::regclass), 'MEMBER')
       or pg_has_role('authenticated', (select relowner from pg_class where oid = ('public.' || t)::regclass), 'MEMBER') then
      raise exception 'matrix(cc_rls_and_owner): a browser role is a member of the owner of public.% (%)', t, owner_name;
    end if;
  end loop;
  raise notice 'matrix(cc_rls_and_owner): ok - row security is on for all three, and no browser role owns or is a member of an owner of one';
end $$;

-- ═══════════════════════════════════════════════════════════════════════════
-- 1. The policies: exactly the six deny-all ones, and nothing else
-- ═══════════════════════════════════════════════════════════════════════════

do $$
declare
  n int;
  extra text;
  missing text;
begin
  with want(tablename, policyname, role_name) as (
    values ('customer_cases', 'customer_cases_anon_deny', 'anon'),
           ('customer_cases', 'customer_cases_authenticated_deny', 'authenticated'),
           ('case_drafts', 'case_drafts_anon_deny', 'anon'),
           ('case_drafts', 'case_drafts_authenticated_deny', 'authenticated'),
           ('case_messages', 'case_messages_anon_deny', 'anon'),
           ('case_messages', 'case_messages_authenticated_deny', 'authenticated')
  ),
  have as (
    select p.tablename::text, p.policyname::text, p.permissive, p.roles::text[] as roles,
           p.cmd, p.qual, p.with_check
    from pg_policies p
    where p.schemaname = 'public'
      and p.tablename in ('customer_cases', 'case_drafts', 'case_messages')
  )
  select
    (select count(*) from have),
    (select string_agg(format('%s.%s %s roles=%s cmd=%s qual=%s check=%s',
                              h.tablename, h.policyname, h.permissive, h.roles, h.cmd, h.qual, h.with_check), '; ')
       from have h
      where not exists (
        select 1 from want w
         where w.tablename = h.tablename and w.policyname = h.policyname
           and h.roles = array[w.role_name] and h.permissive = 'PERMISSIVE' and h.cmd = 'ALL'
           and h.qual = 'false' and h.with_check = 'false')),
    (select string_agg(w.tablename || '.' || w.policyname, '; ')
       from want w
      where not exists (select 1 from have h where h.tablename = w.tablename and h.policyname = w.policyname))
  into n, extra, missing;
  if extra is not null then
    raise exception 'matrix(cc_policies): a policy on a case table is not one of the six deny-all ones: %', extra;
  end if;
  if missing is not null then
    raise exception 'matrix(cc_policies): a deny-all policy is missing: %', missing;
  end if;
  if n <> 6 then
    raise exception 'matrix(cc_policies): % policies on the case tables, exactly 6 required', n;
  end if;
  raise notice 'matrix(cc_policies): ok - exactly six policies, each FOR ALL to one browser role, using (false) with check (false)';
end $$;

-- ═══════════════════════════════════════════════════════════════════════════
-- 2. The exactly-once indexes, with their predicates
-- ═══════════════════════════════════════════════════════════════════════════

do $$
declare
  r record;
  def text;
  ok boolean;
begin
  for r in
    select * from (values
      ('case_messages_one_outbound_per_draft',
       'CREATE UNIQUE INDEX case_messages_one_outbound_per_draft ON public.case_messages USING btree (draft_id) WHERE (direction = ''outbound''::text)'),
      ('case_drafts_one_live_per_case',
       'CREATE UNIQUE INDEX case_drafts_one_live_per_case ON public.case_drafts USING btree (case_id) WHERE (status = ANY (ARRAY[''awaiting_approval''::text, ''sending''::text]))'),
      ('customer_cases_workspace_external_uidx',
       'CREATE UNIQUE INDEX customer_cases_workspace_external_uidx ON public.customer_cases USING btree (workspace_id, external_id) WHERE (external_id IS NOT NULL)')
    ) as w(name, want)
  loop
    select pg_get_indexdef(i.indexrelid), (i.indisunique and i.indisvalid and i.indisready and i.indislive)
      into def, ok
    from pg_index i
    join pg_class c on c.oid = i.indexrelid
    join pg_namespace s on s.oid = c.relnamespace
    where s.nspname = 'public' and c.relname = r.name;
    if not found then
      raise exception 'matrix(cc_unique_indexes): % does not exist on this cluster', r.name;
    end if;
    if def is distinct from r.want then
      raise exception 'matrix(cc_unique_indexes): % is not the index it must be: % (want %)', r.name, def, r.want;
    end if;
    if not ok then
      raise exception 'matrix(cc_unique_indexes): % exists but is not a valid, live unique index', r.name;
    end if;
  end loop;
  raise notice 'matrix(cc_unique_indexes): ok - one outbound per draft, one live draft per case and one case per external id, each a valid unique index with its predicate';
end $$;

-- ═══════════════════════════════════════════════════════════════════════════
-- 3. Every named constraint, with its exact definition
-- ═══════════════════════════════════════════════════════════════════════════

do $$
declare
  bad text;
  n int;
begin
  with want(tbl, conname, def) as (
    values
      ('customer_cases', 'customer_cases_pkey', 'PRIMARY KEY (id)'),
      ('customer_cases', 'customer_cases_workspace_id_fkey', 'FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE'),
      ('customer_cases', 'customer_cases_channel_check', 'CHECK ((channel = ANY (ARRAY[''email''::text, ''form''::text, ''internal''::text])))'),
      ('customer_cases', 'customer_cases_external_id_length', 'CHECK (((external_id IS NULL) OR ((char_length(external_id) >= 1) AND (char_length(external_id) <= 300))))'),
      ('customer_cases', 'customer_cases_customer_email_check', 'CHECK ((((char_length(customer_email) >= 3) AND (char_length(customer_email) <= 320)) AND (POSITION((''@''::text) IN (customer_email)) > 1)))'),
      ('customer_cases', 'customer_cases_customer_name_length', 'CHECK (((customer_name IS NULL) OR (char_length(customer_name) <= 200)))'),
      ('customer_cases', 'customer_cases_subject_length', 'CHECK (((char_length(subject) >= 1) AND (char_length(subject) <= 300)))'),
      ('customer_cases', 'customer_cases_status_check', 'CHECK ((status = ANY (ARRAY[''open''::text, ''closed''::text])))'),
      ('customer_cases', 'customer_cases_verdict_check', 'CHECK ((verdict = ANY (ARRAY[''PASS''::text, ''FAIL''::text, ''UNVERIFIED''::text])))'),
      ('customer_cases', 'customer_cases_verdict_reason_length', 'CHECK (((verdict_reason IS NULL) OR (char_length(verdict_reason) <= 500)))'),
      ('customer_cases', 'customer_cases_close_note_length', 'CHECK (((close_note IS NULL) OR (char_length(close_note) <= 2000)))'),
      ('customer_cases', 'customer_cases_closed_by_email_length', 'CHECK (((closed_by_email IS NULL) OR (char_length(closed_by_email) <= 320)))'),
      ('customer_cases', 'customer_cases_closed_iff_verdict', 'CHECK (((status = ''closed''::text) = (verdict IS NOT NULL)))'),
      ('customer_cases', 'customer_cases_closed_iff_closed_at', 'CHECK (((status = ''closed''::text) = (closed_at IS NOT NULL)))'),
      ('customer_cases', 'customer_cases_id_workspace_key', 'UNIQUE (id, workspace_id)'),
      ('case_drafts', 'case_drafts_pkey', 'PRIMARY KEY (id)'),
      ('case_drafts', 'case_drafts_workspace_id_fkey', 'FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE'),
      ('case_drafts', 'case_drafts_draft_source_check', 'CHECK ((draft_source = ANY (ARRAY[''template''::text, ''founder''::text])))'),
      ('case_drafts', 'case_drafts_body_length', 'CHECK (((char_length(body) >= 1) AND (char_length(body) <= 700)))'),
      ('case_drafts', 'case_drafts_body_sha256_check', 'CHECK ((body_sha256 ~ ''^[0-9a-f]{64}$''::text))'),
      ('case_drafts', 'case_drafts_check_verdict_check', 'CHECK ((check_verdict = ANY (ARRAY[''PASS''::text, ''FAIL''::text, ''UNVERIFIED''::text])))'),
      ('case_drafts', 'case_drafts_check_findings_size', 'CHECK ((octet_length((check_findings)::text) <= 65536))'),
      ('case_drafts', 'case_drafts_external_id_length', 'CHECK (((external_id IS NULL) OR (char_length(external_id) <= 300)))'),
      ('case_drafts', 'case_drafts_send_error_length', 'CHECK (((send_error IS NULL) OR (char_length(send_error) <= 500)))'),
      ('case_drafts', 'case_drafts_status_check', 'CHECK ((status = ANY (ARRAY[''refused''::text, ''awaiting_approval''::text, ''denied''::text, ''sending''::text, ''sent''::text, ''send_failed''::text])))'),
      ('case_drafts', 'case_drafts_case_in_same_workspace', 'FOREIGN KEY (case_id, workspace_id) REFERENCES customer_cases(id, workspace_id) ON DELETE CASCADE'),
      ('case_drafts', 'case_drafts_agent_in_same_workspace', 'FOREIGN KEY (drafted_by_agent_id, workspace_id) REFERENCES agents(id, workspace_id) ON DELETE SET NULL (drafted_by_agent_id)'),
      ('case_drafts', 'case_drafts_approval_in_same_workspace', 'FOREIGN KEY (approval_id, workspace_id) REFERENCES approvals(id, workspace_id) ON DELETE SET NULL (approval_id)'),
      ('case_drafts', 'case_drafts_template_names_its_agent', 'CHECK (((draft_source <> ''template''::text) OR (drafted_by_agent_id IS NOT NULL)))'),
      ('case_drafts', 'case_drafts_refused_iff_check_failed', 'CHECK (((check_verdict = ''PASS''::text) = (status <> ''refused''::text)))'),
      ('case_drafts', 'case_drafts_id_workspace_key', 'UNIQUE (id, workspace_id)'),
      ('case_drafts', 'case_drafts_id_case_workspace_key', 'UNIQUE (id, case_id, workspace_id)'),
      ('case_messages', 'case_messages_pkey', 'PRIMARY KEY (id)'),
      ('case_messages', 'case_messages_workspace_id_fkey', 'FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE'),
      ('case_messages', 'case_messages_direction_check', 'CHECK ((direction = ANY (ARRAY[''inbound''::text, ''outbound''::text])))'),
      ('case_messages', 'case_messages_author_length', 'CHECK (((char_length(author) >= 1) AND (char_length(author) <= 320)))'),
      ('case_messages', 'case_messages_body_length', 'CHECK (((char_length(body) >= 1) AND (char_length(body) <= 8000)))'),
      ('case_messages', 'case_messages_external_id_length', 'CHECK (((external_id IS NULL) OR (char_length(external_id) <= 300)))'),
      ('case_messages', 'case_messages_case_in_same_workspace', 'FOREIGN KEY (case_id, workspace_id) REFERENCES customer_cases(id, workspace_id) ON DELETE CASCADE'),
      ('case_messages', 'case_messages_draft_on_same_case_and_workspace', 'FOREIGN KEY (draft_id, case_id, workspace_id) REFERENCES case_drafts(id, case_id, workspace_id)'),
      ('case_messages', 'case_messages_outbound_iff_draft', 'CHECK (((direction = ''outbound''::text) = (draft_id IS NOT NULL)))'),
      ('agents', 'agents_id_workspace_uidx', 'UNIQUE (id, workspace_id)'),
      ('approvals', 'approvals_id_workspace_uidx', 'UNIQUE (id, workspace_id)')
  )
  select string_agg(format('%s.%s: %s', w.tbl, w.conname,
                           coalesce(pg_get_constraintdef(c.oid) || case when c.convalidated then '' else ' NOT VALID' end, 'MISSING')), E'\n  ')
    into bad
  from want w
  left join pg_constraint c
    on c.conrelid = to_regclass('public.' || w.tbl) and c.conname = w.conname
  where c.oid is null
     or pg_get_constraintdef(c.oid) is distinct from w.def
     or not c.convalidated;
  if bad is not null then
    raise exception E'matrix(cc_constraints): a named constraint is missing, NOT VALID, or not the one it must be:\n  %', bad;
  end if;
  -- And no constraint on the three tables that this list does not name: a
  -- second, looser twin under a new name is a change someone made, not a
  -- detail.
  select count(*) into n
  from pg_constraint c
  where c.conrelid in ('public.customer_cases'::regclass, 'public.case_drafts'::regclass, 'public.case_messages'::regclass)
    and c.contype <> 'n';
  if n <> 41 then
    raise exception 'matrix(cc_constraints): % constraints on the three case tables, 41 named here', n;
  end if;
  raise notice 'matrix(cc_constraints): ok - all 43 named constraints exist, validated, each with its exact definition, and the case tables carry no other';
end $$;

-- ═══════════════════════════════════════════════════════════════════════════
-- 3b. Every column, its type, and whether it is NOT NULL
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Block 3 counts `contype <> 'n'`, and on PostgreSQL 16 a NOT NULL is not a
-- pg_constraint row at all: it is `pg_attribute.attnotnull`. So a later
-- `alter column workspace_id drop not null` passed every block above, and
-- because the composite keys are MATCH SIMPLE a NULL workspace_id skips both
-- the case key and the company key: a draft naming company B's case and
-- belonging to no company was ACCEPTED (verifier, 2026-10-12). A NULL status
-- passes the status CHECK and the refused-iff CHECK the same way (a CHECK
-- that yields NULL is a pass). The NOT NULL is what holds those rows, so the
-- catalog is asked for it column by column, and for the exact column set.

do $$
declare
  bad text;
begin
  with want(tbl, col, typ, nn) as (
    values
      ('customer_cases', 'id', 'uuid', true),
      ('customer_cases', 'workspace_id', 'uuid', true),
      ('customer_cases', 'channel', 'text', true),
      ('customer_cases', 'external_id', 'text', false),
      ('customer_cases', 'customer_email', 'text', true),
      ('customer_cases', 'customer_name', 'text', false),
      ('customer_cases', 'subject', 'text', true),
      ('customer_cases', 'status', 'text', true),
      ('customer_cases', 'verdict', 'text', false),
      ('customer_cases', 'verdict_reason', 'text', false),
      ('customer_cases', 'close_note', 'text', false),
      ('customer_cases', 'closed_by_email', 'text', false),
      ('customer_cases', 'closed_at', 'timestamp with time zone', false),
      ('customer_cases', 'created_at', 'timestamp with time zone', true),
      ('customer_cases', 'updated_at', 'timestamp with time zone', true),
      ('case_drafts', 'id', 'uuid', true),
      ('case_drafts', 'workspace_id', 'uuid', true),
      ('case_drafts', 'case_id', 'uuid', true),
      ('case_drafts', 'drafted_by_agent_id', 'uuid', false),
      ('case_drafts', 'draft_source', 'text', true),
      ('case_drafts', 'body', 'text', true),
      ('case_drafts', 'body_sha256', 'text', true),
      ('case_drafts', 'check_verdict', 'text', true),
      ('case_drafts', 'check_findings', 'jsonb', true),
      ('case_drafts', 'status', 'text', true),
      ('case_drafts', 'approval_id', 'uuid', false),
      ('case_drafts', 'external_id', 'text', false),
      ('case_drafts', 'sent_at', 'timestamp with time zone', false),
      ('case_drafts', 'send_error', 'text', false),
      ('case_drafts', 'created_at', 'timestamp with time zone', true),
      ('case_drafts', 'updated_at', 'timestamp with time zone', true),
      ('case_messages', 'id', 'uuid', true),
      ('case_messages', 'workspace_id', 'uuid', true),
      ('case_messages', 'case_id', 'uuid', true),
      ('case_messages', 'direction', 'text', true),
      ('case_messages', 'author', 'text', true),
      ('case_messages', 'body', 'text', true),
      ('case_messages', 'external_id', 'text', false),
      ('case_messages', 'draft_id', 'uuid', false),
      ('case_messages', 'created_at', 'timestamp with time zone', true)
  ),
  have as (
    select c.relname::text as tbl, a.attname::text as col,
           format_type(a.atttypid, a.atttypmod) as typ, a.attnotnull as nn
    from pg_attribute a
    join pg_class c on c.oid = a.attrelid
    join pg_namespace s on s.oid = c.relnamespace
    where s.nspname = 'public'
      and c.relname in ('customer_cases', 'case_drafts', 'case_messages')
      and a.attnum > 0 and not a.attisdropped
  )
  select string_agg(format('%s.%s: want %s, have %s',
                           coalesce(w.tbl, h.tbl), coalesce(w.col, h.col),
                           coalesce(w.typ || case when w.nn then ' not null' else ' nullable' end, 'NO SUCH COLUMN'),
                           coalesce(h.typ || case when h.nn then ' not null' else ' nullable' end, 'MISSING')),
                    E'\n  ' order by coalesce(w.tbl, h.tbl), coalesce(w.col, h.col))
    into bad
  from want w
  full join have h on h.tbl = w.tbl and h.col = w.col
  where w.col is null or h.col is null or h.typ <> w.typ or h.nn <> w.nn;
  if bad is not null then
    raise exception E'matrix(cc_not_null): a column of a case table is missing, extra, retyped, or not NULL-able the way it must be:\n  %', bad;
  end if;
  raise notice 'matrix(cc_not_null): ok - all 40 columns of the three case tables exist with their type, and every NOT NULL among them (workspace_id, case_id, status, check_verdict, direction and the rest) is still NOT NULL';
end $$;

-- ═══════════════════════════════════════════════════════════════════════════
-- Fixtures: two companies, A (a1) and B (b1). A has cases c1, c2, c3; B has bc1.
-- ═══════════════════════════════════════════════════════════════════════════

insert into public.workspaces (id, name, owner_email) values
  ('cc000000-0000-0000-0000-0000000000a1', 'matrix-cases-a', 'cca@example.com'),
  ('cc000000-0000-0000-0000-0000000000b1', 'matrix-cases-b', 'ccb@example.com');
insert into public.agents (id, workspace_id, display_name) values
  ('cc000000-0000-0000-0000-0000000000a2', 'cc000000-0000-0000-0000-0000000000a1', 'Support A'),
  ('cc000000-0000-0000-0000-0000000000b2', 'cc000000-0000-0000-0000-0000000000b1', 'Support B');
insert into public.approvals (id, workspace_id, question, kind, risk) values
  ('cc000000-0000-0000-0000-0000000000a3', 'cc000000-0000-0000-0000-0000000000a1', 'send?', 'judgment', 'high'),
  ('cc000000-0000-0000-0000-0000000000b3', 'cc000000-0000-0000-0000-0000000000b1', 'send?', 'judgment', 'high');
insert into public.customer_cases (id, workspace_id, channel, external_id, customer_email, subject) values
  ('cc000000-0000-0000-0000-0000000000c1', 'cc000000-0000-0000-0000-0000000000a1', 'email', 'ext-1', 'x@customer.example', 'c1'),
  ('cc000000-0000-0000-0000-0000000000c2', 'cc000000-0000-0000-0000-0000000000a1', 'form', null, 'y@customer.example', 'c2'),
  ('cc000000-0000-0000-0000-0000000000c3', 'cc000000-0000-0000-0000-0000000000a1', 'internal', null, 'z@customer.example', 'c3'),
  ('cc000000-0000-0000-0000-000000000bc1', 'cc000000-0000-0000-0000-0000000000b1', 'email', 'ext-1', 'w@customer.example', 'bc1');
insert into public.case_messages (workspace_id, case_id, direction, author, body) values
  ('cc000000-0000-0000-0000-0000000000a1', 'cc000000-0000-0000-0000-0000000000c1', 'inbound', 'x@customer.example', 'help'),
  ('cc000000-0000-0000-0000-0000000000b1', 'cc000000-0000-0000-0000-000000000bc1', 'inbound', 'w@customer.example', 'help');
-- d1: c1's sent reply, drafted from the template by A's agent, approved by A's approval.
-- d3: c3's sent reply, with no outbound row. bd1: B's sent reply on bc1;
-- bd2: a reply B declined on bc1, with no outbound row.
insert into public.case_drafts (id, workspace_id, case_id, drafted_by_agent_id, draft_source, body, body_sha256, check_verdict, status, approval_id, sent_at) values
  ('cc000000-0000-0000-0000-0000000000d1', 'cc000000-0000-0000-0000-0000000000a1', 'cc000000-0000-0000-0000-0000000000c1',
   'cc000000-0000-0000-0000-0000000000a2', 'template', 'Thanks, we read it.', repeat('a', 64), 'PASS', 'sent', 'cc000000-0000-0000-0000-0000000000a3', now()),
  ('cc000000-0000-0000-0000-0000000000d3', 'cc000000-0000-0000-0000-0000000000a1', 'cc000000-0000-0000-0000-0000000000c3',
   null, 'founder', 'Thanks.', repeat('b', 64), 'PASS', 'sent', null, now()),
  ('cc000000-0000-0000-0000-000000000bd1', 'cc000000-0000-0000-0000-0000000000b1', 'cc000000-0000-0000-0000-000000000bc1',
   'cc000000-0000-0000-0000-0000000000b2', 'template', 'Thanks.', repeat('c', 64), 'PASS', 'sent', 'cc000000-0000-0000-0000-0000000000b3', now()),
  ('cc000000-0000-0000-0000-000000000bd2', 'cc000000-0000-0000-0000-0000000000b1', 'cc000000-0000-0000-0000-000000000bc1',
   null, 'founder', 'Not this one.', repeat('9', 64), 'PASS', 'denied', null, null);
insert into public.case_messages (workspace_id, case_id, direction, author, body, draft_id) values
  ('cc000000-0000-0000-0000-0000000000a1', 'cc000000-0000-0000-0000-0000000000c1', 'outbound', 'support', 'Thanks, we read it.', 'cc000000-0000-0000-0000-0000000000d1'),
  ('cc000000-0000-0000-0000-0000000000b1', 'cc000000-0000-0000-0000-000000000bc1', 'outbound', 'support', 'Thanks.', 'cc000000-0000-0000-0000-000000000bd1');

-- ═══════════════════════════════════════════════════════════════════════════
-- 4. One send per draft: a second outbound row for d1 is 23505
-- ═══════════════════════════════════════════════════════════════════════════

do $$
begin
  perform pg_temp.must_refuse('cc_one_outbound_per_draft', '23505', $s$
    insert into public.case_messages (workspace_id, case_id, direction, author, body, draft_id)
    values ('cc000000-0000-0000-0000-0000000000a1', 'cc000000-0000-0000-0000-0000000000c1', 'outbound', 'support', 'Thanks, we read it.', 'cc000000-0000-0000-0000-0000000000d1')
  $s$);
  -- Control: an inbound message on the same case is not a send, and is taken.
  perform pg_temp.must_accept('cc_one_outbound_per_draft', $s$
    insert into public.case_messages (workspace_id, case_id, direction, author, body)
    values ('cc000000-0000-0000-0000-0000000000a1', 'cc000000-0000-0000-0000-0000000000c1', 'inbound', 'x@customer.example', 'and again')
  $s$);
  raise notice 'matrix(cc_one_outbound_per_draft): ok - a second outbound row for one draft is 23505; another inbound row is taken';
end $$;

-- ═══════════════════════════════════════════════════════════════════════════
-- 5. One live draft per case: a second awaiting/sending draft on c2 is 23505
-- ═══════════════════════════════════════════════════════════════════════════

insert into public.case_drafts (id, workspace_id, case_id, draft_source, body, body_sha256, check_verdict, status) values
  ('cc000000-0000-0000-0000-0000000000d2', 'cc000000-0000-0000-0000-0000000000a1', 'cc000000-0000-0000-0000-0000000000c2',
   'founder', 'Looking now.', repeat('d', 64), 'PASS', 'awaiting_approval');

do $$
begin
  perform pg_temp.must_refuse('cc_one_live_draft_per_case', '23505', $s$
    insert into public.case_drafts (workspace_id, case_id, draft_source, body, body_sha256, check_verdict, status)
    values ('cc000000-0000-0000-0000-0000000000a1', 'cc000000-0000-0000-0000-0000000000c2', 'founder', 'Second.', repeat('e', 64), 'PASS', 'awaiting_approval')
  $s$);
  perform pg_temp.must_refuse('cc_one_live_draft_per_case', '23505', $s$
    insert into public.case_drafts (workspace_id, case_id, draft_source, body, body_sha256, check_verdict, status)
    values ('cc000000-0000-0000-0000-0000000000a1', 'cc000000-0000-0000-0000-0000000000c2', 'founder', 'Second.', repeat('e', 64), 'PASS', 'sending')
  $s$);
  -- Control: a draft that is not live (denied, refused) sits beside the live one.
  perform pg_temp.must_accept('cc_one_live_draft_per_case', $s$
    insert into public.case_drafts (workspace_id, case_id, draft_source, body, body_sha256, check_verdict, status)
    values ('cc000000-0000-0000-0000-0000000000a1', 'cc000000-0000-0000-0000-0000000000c2', 'founder', 'Old.', repeat('e', 64), 'PASS', 'denied')
  $s$);
  perform pg_temp.must_accept('cc_one_live_draft_per_case', $s$
    insert into public.case_drafts (workspace_id, case_id, draft_source, body, body_sha256, check_verdict, status)
    values ('cc000000-0000-0000-0000-0000000000a1', 'cc000000-0000-0000-0000-0000000000c2', 'founder', 'Old.', repeat('e', 64), 'FAIL', 'refused')
  $s$);
  -- And moving the live draft on is what frees the case: sending is still live.
  perform pg_temp.must_refuse('cc_one_live_draft_per_case', '23505', $s$
    with moved as (
      update public.case_drafts set status = 'sending'
       where id = 'cc000000-0000-0000-0000-0000000000d2' returning 1)
    insert into public.case_drafts (workspace_id, case_id, draft_source, body, body_sha256, check_verdict, status)
    select 'cc000000-0000-0000-0000-0000000000a1', 'cc000000-0000-0000-0000-0000000000c2', 'founder', 'Second.', repeat('e', 64), 'PASS', 'awaiting_approval'
      from moved
  $s$);
  raise notice 'matrix(cc_one_live_draft_per_case): ok - a second awaiting_approval or sending draft on one case is 23505; denied and refused drafts sit beside it';
end $$;

-- ═══════════════════════════════════════════════════════════════════════════
-- 6. Closed if and only if: verdict and closed_at with the status, never alone
-- ═══════════════════════════════════════════════════════════════════════════

do $$
begin
  perform pg_temp.must_refuse('cc_closed_iff', '23514', $s$
    update public.customer_cases set verdict = 'PASS' where id = 'cc000000-0000-0000-0000-0000000000c2'
  $s$);
  perform pg_temp.must_refuse('cc_closed_iff', '23514', $s$
    update public.customer_cases set closed_at = now() where id = 'cc000000-0000-0000-0000-0000000000c2'
  $s$);
  perform pg_temp.must_refuse('cc_closed_iff', '23514', $s$
    update public.customer_cases set status = 'closed', verdict = 'FAIL' where id = 'cc000000-0000-0000-0000-0000000000c2'
  $s$);
  perform pg_temp.must_refuse('cc_closed_iff', '23514', $s$
    update public.customer_cases set status = 'closed', closed_at = now() where id = 'cc000000-0000-0000-0000-0000000000c2'
  $s$);
  perform pg_temp.must_accept('cc_closed_iff', $s$
    update public.customer_cases set status = 'closed', verdict = 'FAIL', closed_at = now() where id = 'cc000000-0000-0000-0000-0000000000c2'
  $s$);
  raise notice 'matrix(cc_closed_iff): ok - an open case with a verdict or a close time is 23514, a closed case without either is 23514, and a closed case with both is taken';
end $$;

-- ═══════════════════════════════════════════════════════════════════════════
-- 7. The vocabulary: every word taken, every stranger 23514
-- ═══════════════════════════════════════════════════════════════════════════

do $$
declare
  v text;
  ins_case constant text := $s$
    insert into public.customer_cases (workspace_id, channel, customer_email, subject, status, verdict, closed_at)
    values ('cc000000-0000-0000-0000-0000000000a1', %L, 'v@customer.example', 'vocab', %L, %L, %s)
  $s$;
  ins_draft constant text := $s$
    insert into public.case_drafts (workspace_id, case_id, draft_source, body, body_sha256, check_verdict, status)
    values ('cc000000-0000-0000-0000-0000000000a1', 'cc000000-0000-0000-0000-0000000000c3', 'founder', 'vocab', repeat('f', 64), %L, %L)
  $s$;
begin
  -- customer_cases.channel
  foreach v in array array['email', 'form', 'internal'] loop
    perform pg_temp.must_accept('cc_vocabulary', format(ins_case, v, 'open', null, 'null'));
  end loop;
  foreach v in array array['sms', 'Email', 'chat', ''] loop
    perform pg_temp.must_refuse('cc_vocabulary', '23514', format(ins_case, v, 'open', null, 'null'));
  end loop;
  -- customer_cases.status
  perform pg_temp.must_accept('cc_vocabulary', format(ins_case, 'email', 'open', null, 'null'));
  perform pg_temp.must_accept('cc_vocabulary', format(ins_case, 'email', 'closed', 'PASS', 'now()'));
  foreach v in array array['resolved', 'pending', 'Open', 'CLOSED', ''] loop
    perform pg_temp.must_refuse('cc_vocabulary', '23514', format(ins_case, 'email', v, null, 'null'));
  end loop;
  -- customer_cases.verdict, on a closed case
  foreach v in array array['PASS', 'FAIL', 'UNVERIFIED'] loop
    perform pg_temp.must_accept('cc_vocabulary', format(ins_case, 'email', 'closed', v, 'now()'));
  end loop;
  foreach v in array array['ABANDONED', 'INCONCLUSIVE', 'pass', 'UNKNOWN', ''] loop
    perform pg_temp.must_refuse('cc_vocabulary', '23514', format(ins_case, 'email', 'closed', v, 'now()'));
  end loop;
  -- case_drafts.status: PASS for every status but refused, which only a non-PASS holds
  foreach v in array array['awaiting_approval', 'denied', 'sending', 'sent', 'send_failed'] loop
    perform pg_temp.must_accept('cc_vocabulary', format(ins_draft, 'PASS', v));
  end loop;
  perform pg_temp.must_accept('cc_vocabulary', format(ins_draft, 'FAIL', 'refused'));
  foreach v in array array['withdrawn', 'approved', 'failed', 'refused_by_check', 'send_unknown', 'Sent', ''] loop
    perform pg_temp.must_refuse('cc_vocabulary', '23514', format(ins_draft, 'PASS', v));
  end loop;
  -- case_drafts.check_verdict
  perform pg_temp.must_accept('cc_vocabulary', format(ins_draft, 'PASS', 'denied'));
  perform pg_temp.must_accept('cc_vocabulary', format(ins_draft, 'FAIL', 'refused'));
  perform pg_temp.must_accept('cc_vocabulary', format(ins_draft, 'UNVERIFIED', 'refused'));
  foreach v in array array['pass', 'INCONCLUSIVE', 'OK', ''] loop
    perform pg_temp.must_refuse('cc_vocabulary', '23514', format(ins_draft, v, 'refused'));
  end loop;
  -- refused if and only if the check did not PASS
  perform pg_temp.must_refuse('cc_vocabulary', '23514', format(ins_draft, 'PASS', 'refused'));
  foreach v in array array['awaiting_approval', 'denied', 'sending', 'sent', 'send_failed'] loop
    perform pg_temp.must_refuse('cc_vocabulary', '23514', format(ins_draft, 'FAIL', v));
    perform pg_temp.must_refuse('cc_vocabulary', '23514', format(ins_draft, 'UNVERIFIED', v));
  end loop;
  raise notice 'matrix(cc_vocabulary): ok - every channel, status, verdict, draft status and check verdict the handler writes is taken; every other word is 23514; refused iff the check did not PASS';
end $$;

-- ═══════════════════════════════════════════════════════════════════════════
-- 8. One company: a draft or message naming another company's row is 23503
-- ═══════════════════════════════════════════════════════════════════════════

do $$
declare
  ins constant text := $s$
    insert into public.case_drafts (workspace_id, case_id, drafted_by_agent_id, draft_source, body, body_sha256, check_verdict, status, approval_id)
    values ('cc000000-0000-0000-0000-0000000000a1', %L, %L, 'template', 'cross', repeat('0', 64), 'PASS', 'denied', %L)
  $s$;
  c1 constant text := 'cc000000-0000-0000-0000-0000000000c1';
  ag_a constant text := 'cc000000-0000-0000-0000-0000000000a2';
  ap_a constant text := 'cc000000-0000-0000-0000-0000000000a3';
begin
  -- Control: A's own case, agent and approval.
  perform pg_temp.must_accept('cc_one_company', format(ins, c1, ag_a, ap_a));
  -- B's case, B's agent, B's approval: each alone is 23503.
  perform pg_temp.must_refuse('cc_one_company', '23503', format(ins, 'cc000000-0000-0000-0000-000000000bc1', ag_a, ap_a));
  perform pg_temp.must_refuse('cc_one_company', '23503', format(ins, c1, 'cc000000-0000-0000-0000-0000000000b2', ap_a));
  perform pg_temp.must_refuse('cc_one_company', '23503', format(ins, c1, ag_a, 'cc000000-0000-0000-0000-0000000000b3'));
  -- A message on A's case c1 naming B's draft (bd2: no outbound row yet, so
  -- only the key can refuse it), and B's message naming A's case.
  perform pg_temp.must_refuse('cc_one_company', '23503', $s$
    insert into public.case_messages (workspace_id, case_id, direction, author, body, draft_id)
    values ('cc000000-0000-0000-0000-0000000000a1', 'cc000000-0000-0000-0000-0000000000c1', 'outbound', 'support', 'x', 'cc000000-0000-0000-0000-000000000bd2')
  $s$);
  perform pg_temp.must_refuse('cc_one_company', '23503', $s$
    insert into public.case_messages (workspace_id, case_id, direction, author, body)
    values ('cc000000-0000-0000-0000-0000000000b1', 'cc000000-0000-0000-0000-0000000000c1', 'inbound', 'w@customer.example', 'x')
  $s$);
  -- A message on case c1 naming c3's draft, inside one company.
  perform pg_temp.must_refuse('cc_one_company', '23503', $s$
    insert into public.case_messages (workspace_id, case_id, direction, author, body, draft_id)
    values ('cc000000-0000-0000-0000-0000000000a1', 'cc000000-0000-0000-0000-0000000000c1', 'outbound', 'support', 'x', 'cc000000-0000-0000-0000-0000000000d3')
  $s$);
  raise notice 'matrix(cc_one_company): ok - a draft naming another company''s case, agent or approval is 23503; a message on c1 naming c3''s draft, or B''s draft, is 23503';
end $$;

-- ═══════════════════════════════════════════════════════════════════════════
-- 8b. No company is no row: a NULL tenancy key or a NULL state word is 23502
-- ═══════════════════════════════════════════════════════════════════════════
--
-- The MATCH SIMPLE keys in block 8 refuse another company's case only while
-- workspace_id is there to compare; with it NULL they check nothing. So the
-- exact row the verifier got in — company B's case, no company — is asked
-- for here, and must be 23502 and not 23503: the refusal has to come from the
-- NOT NULL, because nothing else would.

do $$
declare
  bc1 constant text := 'cc000000-0000-0000-0000-000000000bc1';
  c1 constant text := 'cc000000-0000-0000-0000-0000000000c1';
  a constant text := 'cc000000-0000-0000-0000-0000000000a1';
  ins_draft constant text := $s$
    insert into public.case_drafts (workspace_id, case_id, draft_source, body, body_sha256, check_verdict, status)
    values (%L, %L, 'founder', 'x', repeat('0', 64), %L, %L)
  $s$;
  ins_msg constant text := $s$
    insert into public.case_messages (workspace_id, case_id, direction, author, body)
    values (%L, %L, %L, 'x@customer.example', 'x')
  $s$;
begin
  -- The verifier's row: a draft with no company, naming company B's case.
  perform pg_temp.must_refuse('cc_no_company_no_row', '23502', format(ins_draft, null, bc1, 'PASS', 'awaiting_approval'));
  perform pg_temp.must_refuse('cc_no_company_no_row', '23502', format(ins_draft, null, c1, 'PASS', 'denied'));
  perform pg_temp.must_refuse('cc_no_company_no_row', '23502', format(ins_msg, null, bc1, 'inbound'));
  perform pg_temp.must_refuse('cc_no_company_no_row', '23502', $s$
    insert into public.customer_cases (workspace_id, channel, customer_email, subject)
    values (null, 'email', 'n@customer.example', 'no company')
  $s$);
  -- No case.
  perform pg_temp.must_refuse('cc_no_company_no_row', '23502', format(ins_draft, a, null, 'PASS', 'denied'));
  perform pg_temp.must_refuse('cc_no_company_no_row', '23502', format(ins_msg, a, null, 'inbound'));
  -- A NULL state word: each CHECK on it would yield NULL, which is a pass.
  perform pg_temp.must_refuse('cc_no_company_no_row', '23502', format(ins_draft, a, c1, 'PASS', null));
  perform pg_temp.must_refuse('cc_no_company_no_row', '23502', format(ins_draft, a, c1, null, 'refused'));
  perform pg_temp.must_refuse('cc_no_company_no_row', '23502', format(ins_msg, a, c1, null));
  perform pg_temp.must_refuse('cc_no_company_no_row', '23502', $s$
    insert into public.customer_cases (workspace_id, channel, customer_email, subject, status)
    values ('cc000000-0000-0000-0000-0000000000a1', 'email', 'n@customer.example', 'no status', null)
  $s$);
  -- And moving an existing row out of its company is refused the same way.
  perform pg_temp.must_refuse('cc_no_company_no_row', '23502', $s$
    update public.case_drafts set workspace_id = null where id = 'cc000000-0000-0000-0000-0000000000d1'
  $s$);
  -- Control: the same draft with its company present is taken.
  perform pg_temp.must_accept('cc_no_company_no_row', format(ins_draft, a, c1, 'PASS', 'denied'));
  raise notice 'matrix(cc_no_company_no_row): ok - a case, draft or message with no workspace_id (incl. a draft naming B''s case), no case_id, or a NULL status, check_verdict or direction is 23502';
end $$;

-- ═══════════════════════════════════════════════════════════════════════════
-- 9. A send record outlives no draft: deleting sent d1 while its outbound row
--    exists is 23503; a template draft keeps its author (23514)
-- ═══════════════════════════════════════════════════════════════════════════

do $$
begin
  perform pg_temp.must_refuse('cc_send_record_kept', '23503', $s$
    delete from public.case_drafts where id = 'cc000000-0000-0000-0000-0000000000d1'
  $s$);
  -- Control: d3 was sent too but no outbound row names it, so nothing holds it.
  perform pg_temp.must_accept('cc_send_record_kept', $s$
    delete from public.case_drafts where id = 'cc000000-0000-0000-0000-0000000000d3'
  $s$);
  perform pg_temp.must_refuse('cc_send_record_kept', '23514', $s$
    delete from public.agents where id = 'cc000000-0000-0000-0000-0000000000a2'
  $s$);
  raise notice 'matrix(cc_send_record_kept): ok - deleting a sent draft under its outbound row is 23503; deleting the agent of a template draft is 23514';
end $$;

-- ═══════════════════════════════════════════════════════════════════════════
-- 10. One external id opens one case per company (intake reads 23505 as known)
-- ═══════════════════════════════════════════════════════════════════════════

do $$
begin
  perform pg_temp.must_refuse('cc_external_id_once', '23505', $s$
    insert into public.customer_cases (workspace_id, channel, external_id, customer_email, subject)
    values ('cc000000-0000-0000-0000-0000000000a1', 'email', 'ext-1', 'x@customer.example', 'again')
  $s$);
  -- B already holds ext-1 (fixture), and no external id at all may repeat freely.
  perform pg_temp.must_accept('cc_external_id_once', $s$
    insert into public.customer_cases (workspace_id, channel, external_id, customer_email, subject)
    values ('cc000000-0000-0000-0000-0000000000a1', 'email', null, 'x@customer.example', 'again')
  $s$);
  raise notice 'matrix(cc_external_id_once): ok - a repeated external id in one company is 23505; the same id in the other company and a null id are taken';
end $$;

-- ═══════════════════════════════════════════════════════════════════════════
-- 11. The browser roles: zero rows read, every write refused
-- ═══════════════════════════════════════════════════════════════════════════

do $$
declare
  t text;
  n bigint;
begin
  foreach t in array array['customer_cases', 'case_drafts', 'case_messages'] loop
    execute format('select count(*) from public.%I', t) into n;
    if n = 0 then
      raise exception 'matrix(cc_browser_roles): HARNESS: public.% holds no rows, so a zero read below would prove nothing', t;
    end if;
    -- The platform's grants are in place (the gate script adds them), so a
    -- zero below is row security doing it, not a missing GRANT.
    if not (has_table_privilege('anon', 'public.' || t, 'SELECT,INSERT,UPDATE,DELETE')
            and has_table_privilege('authenticated', 'public.' || t, 'SELECT,INSERT,UPDATE,DELETE')) then
      raise exception 'matrix(cc_browser_roles): HARNESS: the browser roles lack the platform grants on public.%, so a refusal would be the GRANT and not the policy', t;
    end if;
  end loop;
  raise notice 'matrix(cc_browser_roles_control): ok - every case table holds rows, and both browser roles hold the platform grants on it';
end $$;

set role anon;
do $$
declare
  t text;
  n bigint;
  got text;
begin
  foreach t in array array['customer_cases', 'case_drafts', 'case_messages'] loop
    execute format('select count(*) from public.%I', t) into n;
    if n <> 0 then
      raise exception 'matrix(cc_browser_roles): anon READ % rows of public.%', n, t;
    end if;
    execute format('update public.%I set workspace_id = workspace_id', t);
    get diagnostics n = row_count;
    if n <> 0 then raise exception 'matrix(cc_browser_roles): anon UPDATED % rows of public.%', n, t; end if;
    execute format('delete from public.%I', t);
    get diagnostics n = row_count;
    if n <> 0 then raise exception 'matrix(cc_browser_roles): anon DELETED % rows of public.%', n, t; end if;
  end loop;
  begin
    insert into public.customer_cases (workspace_id, customer_email, subject)
    values ('cc000000-0000-0000-0000-0000000000a1', 'anon@example.com', 'anon');
    raise exception 'matrix(cc_browser_roles): anon INSERTED a case';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.case_drafts (workspace_id, case_id, draft_source, body, body_sha256, check_verdict, status)
    values ('cc000000-0000-0000-0000-0000000000a1', 'cc000000-0000-0000-0000-0000000000c3', 'founder', 'anon', repeat('1', 64), 'PASS', 'denied');
    raise exception 'matrix(cc_browser_roles): anon INSERTED a draft';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.case_messages (workspace_id, case_id, direction, author, body)
    values ('cc000000-0000-0000-0000-0000000000a1', 'cc000000-0000-0000-0000-0000000000c3', 'inbound', 'anon', 'anon');
    raise exception 'matrix(cc_browser_roles): anon INSERTED a message';
  exception when insufficient_privilege then null;
  end;
  raise notice 'matrix(cc_browser_roles_anon): ok - anon reads 0 rows, updates and deletes 0 rows, and every insert is refused 42501';
end $$;
reset role;

set role authenticated;
do $$
declare
  t text;
  n bigint;
begin
  foreach t in array array['customer_cases', 'case_drafts', 'case_messages'] loop
    execute format('select count(*) from public.%I', t) into n;
    if n <> 0 then
      raise exception 'matrix(cc_browser_roles): authenticated READ % rows of public.%', n, t;
    end if;
    execute format('update public.%I set workspace_id = workspace_id', t);
    get diagnostics n = row_count;
    if n <> 0 then raise exception 'matrix(cc_browser_roles): authenticated UPDATED % rows of public.%', n, t; end if;
    execute format('delete from public.%I', t);
    get diagnostics n = row_count;
    if n <> 0 then raise exception 'matrix(cc_browser_roles): authenticated DELETED % rows of public.%', n, t; end if;
  end loop;
  begin
    insert into public.customer_cases (workspace_id, customer_email, subject)
    values ('cc000000-0000-0000-0000-0000000000a1', 'auth@example.com', 'auth');
    raise exception 'matrix(cc_browser_roles): authenticated INSERTED a case';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.case_drafts (workspace_id, case_id, draft_source, body, body_sha256, check_verdict, status)
    values ('cc000000-0000-0000-0000-0000000000a1', 'cc000000-0000-0000-0000-0000000000c3', 'founder', 'auth', repeat('2', 64), 'PASS', 'denied');
    raise exception 'matrix(cc_browser_roles): authenticated INSERTED a draft';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.case_messages (workspace_id, case_id, direction, author, body)
    values ('cc000000-0000-0000-0000-0000000000a1', 'cc000000-0000-0000-0000-0000000000c3', 'inbound', 'auth', 'auth');
    raise exception 'matrix(cc_browser_roles): authenticated INSERTED a message';
  exception when insufficient_privilege then null;
  end;
  raise notice 'matrix(cc_browser_roles_authenticated): ok - authenticated reads 0 rows, updates and deletes 0 rows, and every insert is refused 42501';
end $$;
reset role;

-- ═══════════════════════════════════════════════════════════════════════════
-- 12. Deleting company A removes its rows from all three tables, in one
--     statement, through the NO ACTION send key and the template-author check,
--     and leaves company B's rows exactly as they were
-- ═══════════════════════════════════════════════════════════════════════════

do $$
declare
  a constant uuid := 'cc000000-0000-0000-0000-0000000000a1';
  b constant uuid := 'cc000000-0000-0000-0000-0000000000b1';
  t text;
  before_a bigint;
  before_b bigint;
  after_a bigint;
  after_b bigint;
begin
  foreach t in array array['customer_cases', 'case_drafts', 'case_messages'] loop
    execute format('select count(*) from public.%I where workspace_id = $1', t) into before_a using a;
    if before_a = 0 then
      raise exception 'matrix(cc_company_deletion): HARNESS: company A has no rows in public.% to delete', t;
    end if;
  end loop;
  -- A still holds the template draft d1 by agent a2, its outbound row, and
  -- approval a3: the three things that could each refuse the cascade.
  perform 1 from public.case_drafts
   where id = 'cc000000-0000-0000-0000-0000000000d1' and draft_source = 'template' and status = 'sent';
  if not found then
    raise exception 'matrix(cc_company_deletion): HARNESS: the sent template draft d1 is gone before the deletion it should test';
  end if;

  create temporary table cc_b_before on commit drop as
    select 'customer_cases' as tbl, to_jsonb(x) as r from public.customer_cases x where workspace_id = b
    union all select 'case_drafts', to_jsonb(x) from public.case_drafts x where workspace_id = b
    union all select 'case_messages', to_jsonb(x) from public.case_messages x where workspace_id = b;

  delete from public.workspaces where id = a;

  foreach t in array array['customer_cases', 'case_drafts', 'case_messages'] loop
    execute format('select count(*) from public.%I where workspace_id = $1', t) into after_a using a;
    if after_a <> 0 then
      raise exception 'matrix(cc_company_deletion): % rows of company A survived in public.%', after_a, t;
    end if;
    execute format('select count(*) from public.%I where workspace_id = $1', t) into after_b using b;
    select count(*) into before_b from cc_b_before where cc_b_before.tbl = t;
    if after_b <> before_b or before_b = 0 then
      raise exception 'matrix(cc_company_deletion): company B had % rows in public.% and has % after A was deleted', before_b, t, after_b;
    end if;
  end loop;
  if exists (
    select r from cc_b_before
    except
    select to_jsonb(x) from public.customer_cases x where workspace_id = b
    except
    select to_jsonb(x) from public.case_drafts x where workspace_id = b
    except
    select to_jsonb(x) from public.case_messages x where workspace_id = b
  ) then
    raise exception 'matrix(cc_company_deletion): a row of company B changed when company A was deleted';
  end if;
  raise notice 'matrix(cc_company_deletion): ok - deleting company A removed all its cases, drafts and messages in one statement; company B''s rows are unchanged';
end $$;
