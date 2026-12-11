/**
 * A stand-in for `@supabase/supabase-js`'s service-role client, so the real
 * `workspace/index.ts` and `report/index.ts` handlers run end to end with no
 * network and no database. `../deno.json` (this directory only) remaps the
 * exact specifier `_shared/auth.ts` imports to this file, so `createClient()`
 * inside the real `serviceClient()` returns the object below. Nothing in the
 * product is edited.
 *
 * NOT SIMULATED, on purpose:
 *   - RLS. Enforced by the DATABASE, not a fake — `check:migrations` proves
 *     tenancy against a real cluster; this does not re-prove it.
 *   - Concurrency. The six RPCs below are the WHERE-clauses of
 *     claim_mission_first / _heartbeat, close_mission, re/release_mission_run
 *     and release_mission_lease, copied into single-threaded JS. Real Postgres
 *     serializes a race with a row lock; this is serialized by having one JS
 *     call stack. Right WHERE-logic is this file's job; Postgres enforcing it
 *     under concurrency is not.
 *
 *     WHICH migration currently owns each body is NOT named here — a hand-
 *     written list of filenames is exactly what went stale on 2026-08-30:
 *     `claim_mission_first` had already moved to
 *     `20260829180000_a_company_map_is_derived_on_her_machine_and_only_the_map_comes_up.sql`
 *     (scan_queue joined the claimable kinds and the cap logic changed) and
 *     `reserve_mission_run` had already moved to
 *     `20260824140000_the_free_plan_month_actually_ends.sql` (the 'pro' plan
 *     and the UTC month-key reset) while this file still implemented the
 *     WHERE-clauses of two migrations earlier — quietly, because nothing here
 *     exercises a `pro` plan, a stale month, or a `scan_queue` claim. Fixed the
 *     same day it was found. The provenance that cannot go stale is
 *     `supabase/test/a-hand-copy-does-not-quietly-outlive-its-migration.test.mjs`,
 *     which SCANS every migration for each RPC's latest definition and pins a
 *     digest of it — read that file, not this comment, for which migration is
 *     current.
 *   - Anything this one chain never calls. A missing operator throws "not a
 *     function" rather than silently no-opping, so scope creep here fails
 *     loud. `.is()` was added 2026-09-17 for `workspace-deletion-probe.mjs`:
 *     a founder whose company is gone meets the signup gate on their next call
 *     (`listOpenSignupInvites` → `.is("revoked_at", null)`), and the probe
 *     measures that answer. null/true/false only — the same closed set the
 *     `.or()` parser below accepts. `.in()` was added 2026-08-30 for `os-run.js`
 *     (list-membership only — "value is one of this array" — the same
 *     operation for any table and any column, so unlike the six RPCs above it
 *     has no migration to drift from and needs no guard). `.gte()` and `.or()`
 *     were added 2026-09-17 for `stale-mission-probe.mjs`: they are the two
 *     operators `failClaimCapExhausted` (`_shared/claim-cap-terminal.ts`) puts
 *     in its conditional UPDATE's WHERE, and until then every e2e run here
 *     stopped short of the claim cap, so the transition that ends an
 *     abandoned mission had never once EXECUTED under this harness. `.or()`
 *     parses the PostgREST disjunction that call writes —
 *     `col.is.null,col.lt.<iso>` — and refuses any operator outside
 *     is/eq/neq/lt/lte/gt/gte rather than treating it as true.
 *     `.neq()` was added 2026-09-28: the OS brief's roster read is
 *     `.neq("status", "archived")` (live employees first, so retired rows
 *     cannot use up the cap) and `retire_agent`'s race guard is the same
 *     operator. SQL semantics: a NULL column is not "not equal" to anything,
 *     so it does not match — the same answer `orClause` does not give for
 *     `neq` inside `.or()`, which keeps its own older, looser rule.
 *     `.not(col, "is", null)` was added the same day, for
 *     `restore_environment`'s race guard — that one shape only; any other
 *     `.not()` throws.
 *     `.lte()` and `.like()` were added 2026-09-29 for
 *     `policy-binds-every-start-probe.mjs`: `schedules_due` reads its due
 *     rows with `.lte("next_due_at", now)` and `start_repo_scan` reads the
 *     day's prior scans with `.like("dedupe_key", "scan:<repo>:<day>%")`, so
 *     until then neither door had ever EXECUTED under this harness. `.like()`
 *     is SQL LIKE (`%` any run, `_` one character, case-sensitive); a NULL
 *     column does not match, as in SQL. `.ilike()` (the same, case-
 *     insensitive) was added 2026-10-01: `report` pending and the claim queue
 *     pick narrow their capped read to this worker's repo with it, so another
 *     repository's queue cannot fill the window.
 *   - Column projection: `.select("a,b")` returns the whole row except the
 *     one embed this chain needs (`employee_skills` → `skills`, below).
 *
 * `.upsert()` ADDED 2026-08-31. `report/index.ts:728` calls
 * `sr.from("skill_carries").upsert(rows, { onConflict, ignoreDuplicates })`
 * and this builder had ZERO occurrences of the word — the call threw
 * "not a function" straight into a `catch {}` that exists precisely to keep
 * bookkeeping from stranding a lease, so `npm run e2e:supabase-plane` read
 * "ALL PASSED" on a chain that claims a mission carrying one skill and writes
 * ZERO carriage rows. A silently-broken writer is indistinguishable from a
 * working one — the exact hazard `skill_carries` exists to close, reproduced
 * on the writer built to close it. Semantics below match the real conflict
 * target's comment (`SKILL_CARRIES_CONFLICT`, `skill-carriage.ts:65`):
 * `ignoreDuplicates: true` is DO NOTHING, never DO UPDATE — a row already
 * present for the conflict columns is returned unmodified, exactly as the
 * guard trigger on `granted_at` would force in the real database.
 * `ignoreDuplicates` unset/false upserts (DO UPDATE) for every other future
 * caller, which is the ordinary meaning of the word and is currently
 * unexercised on this one chain.
 *
 * THREE PARTIAL UNIQUE INDEXES ARE MODELLED. The first, added 2026-09-29:
 * `social_post_slot_instant_uq`
 * (`20260929163000_two_fills_of_one_fixed_hour_hold_two_hours.sql`). It is the
 * whole fix for two `use_next_slot` fills landing on one instant — the handler
 * reads the violation by this name and takes the next hour — so a fake that
 * accepted the second row would prove nothing about it. Same WHERE, same
 * name, same `23505`, and the statement writes nothing when it fires.
 * `two-fills-of-one-fixed-hour-hold-two-hours.test.mjs` reads the migration
 * and this file for the name, so the two cannot drift apart silently. The
 * second, added 2026-10-07: `signup_invites_open_email_inviter_uidx`
 * (`20261007120000_an_open_invite_is_one_per_inviter_not_one_per_address.sql`),
 * pinned the same way by
 * `supabase/test/an-invite-is-its-inviters-not-the-addresss.test.mjs`. The
 * third, added 2026-10-20: `sales_batches_one_awaiting_per_workspace`
 * (`20261021090000_a_sales_draft_waits_for_her_and_nothing_here_sends_it.sql`),
 * the race guard behind "one sales card in Needs You at a time" — the
 * `sales_draft_submit` handler reads its 23505 as 409 and takes its card
 * back — pinned by
 * `supabase/test/a-sales-draft-is-checked-and-a-failed-read-is-not-an-empty-company.test.mjs`.
 * No other PARTIAL unique index is modelled; the plain UNIQUE constraints are
 * `UNIQUE_ON`, below.
 */

import { isLiveAgent } from "../../../supabase/functions/_shared/agent-retire.ts";

const store = new Map(); // table name -> Map(id -> row)
/* UNIQUE constraints this fake enforces on insert, by table: each entry is one
 * constraint's column list. NULLs are distinct, as in Postgres. Only a
 * constraint a handler's answer depends on belongs here, and each is pinned
 * against its migration by the suite that needs it:
 *   workspaces.signup_email — 20260929120000_one_first_sign_in_opens_one_company.sql
 *                             (supabase/test/one-first-sign-in-opens-one-company.test.mjs)
 *   idempotency_keys (workspace_id, key) — the primary key, 20260812190000_control_plane.sql
 *   stripe_events (event_id)             — the primary key,
 *                             20260917100000_a_payment_is_redeemed_once_and_a_key_names_its_company.sql
 *                             (both: supabase/test/billing-fails-closed-and-a-stripe-event-lands-once.test.mjs)
 *     Added 2026-10-01. `stripe-webhook/index.ts` reads the 23505 on
 *     `idempotency_keys` as "this event id was already claimed"; without the
 *     key here a replayed delivery was applied again under this harness, so
 *     the handler's replay path had never executed once.
 *   push_subscriptions (endpoint)        — `endpoint text not null unique`,
 *                             20260817000000_push_subscriptions.sql
 *                             (supabase/test/three-guards-that-held-only-because-nobody-removed-them.test.mjs)
 *     Added 2026-10-03. `register_push` reads the endpoint first and inserts
 *     only when nobody holds it; a second registration landing between that
 *     read and the insert is refused by this key on the real plane, and that
 *     refusal is the only way left to reach the handler's 500 branch. Without
 *     the key here the branch could not be executed at all.
 *   mission_steps (mission_id, seq)      — `unique (mission_id, seq)`,
 *                             20260812194500_steps_and_advance.sql
 *                             (supabase/test/a-pass-the-worker-graded-itself-is-not-verified.test.mjs)
 *     Added 2026-10-21. `report` assigns seq read-max-then-insert; a worker
 *     batch that read max before a verifier's PASS and inserted after it would
 *     otherwise land UNDER the verdict, where the work-after-verdict rule does
 *     not count it. On Postgres the key refuses that insert; without it here
 *     the race was measured landing (seq 4 under a verdict at 6). */
const UNIQUE_ON = {
  workspaces: [["signup_email"]],
  idempotency_keys: [["workspace_id", "key"]],
  stripe_events: [["event_id"]],
  push_subscriptions: [["endpoint"]],
  mission_steps: [["mission_id", "seq"]],
};

/* THE ONE TRIGGER THIS FAKE COPIES: `agents_free_plan_one_live`
 * (20260929150000_a_free_company_has_one_employee_however_many_hires_arrive.sql,
 * pinned by supabase/test/a-free-company-has-one-employee-however-many-hires-arrive-at-once.test.mjs).
 * A row becoming live on a free company that already has a live employee is
 * refused. Synchronous, as the real one is serialised by its row lock. */
/* "Holds a seat" is the handlers' own predicate, imported, not a fifth copy
 * (register W3). */
function freePlanOneLive(oldRow, newRow) {
  if (!isLiveAgent(newRow)) return null;
  if (oldRow && isLiveAgent(oldRow)) return null;
  const ws = tableOf("workspaces").get(newRow.workspace_id);
  if (!ws || ws.plan !== "free") return null;
  const others = [...tableOf("agents").values()]
    .filter((a) => a.workspace_id === newRow.workspace_id && a.id !== newRow.id && isLiveAgent(a));
  return others.length >= 1 ? { code: "P0001", message: "free_agent_cap" } : null;
}
/**
 * UUID-SHAPED, NOT `${table}-${n}`. `skillCarryRows` and `grantedSkillPairs`
 * (`_shared/skill-carriage.ts`, `_shared/verdict-evidence-write.ts`) both run
 * every id through a uuid gate before it may become a citation, ON PURPOSE:
 * these rows go up in one multi-row INSERT and Postgres fails the whole
 * statement on the first `22P02`, so a row this side cannot STATE as a
 * citation is dropped alone rather than sent malformed. `skills-3` is a value
 * production refuses; a fake that minted it and got waved through would prove
 * a shape the real database rejects, which is worse than no fake at all — so
 * this mints the same shape Postgres does instead of relaxing the gate.
 */
const uid = () => crypto.randomUUID();

function tableOf(name) {
  if (!store.has(name)) store.set(name, new Map());
  return store.get(name);
}

/* The three partial unique indexes this fake enforces — see the header. */
const PARTIAL_UNIQUE = {
  social_post: [{
    name: "social_post_slot_instant_uq",
    cols: ["workspace_id", "slot_instant"],
    where: (r) => r?.status === "scheduled" && r?.slot_instant != null,
  }],
  /* Modelled because the tenancy fix depends on it: under the old
   * per-address key a second company's invite of the same address failed its
   * insert, and a 500 that fires only when ANOTHER company invited is the
   * oracle the fix removes. The handler lowercases both columns before it
   * writes, so plain equality here is the index's `lower(...)`. */
  signup_invites: [{
    name: "signup_invites_open_email_inviter_uidx",
    cols: ["email", "created_by"],
    where: (r) => r?.revoked_at == null,
  }],
  sales_batches: [{
    name: "sales_batches_one_awaiting_per_workspace",
    cols: ["workspace_id"],
    where: (r) => r?.status === "awaiting_approval",
  }],
};

/** The 23505 Postgres would raise for `candidate`, or null. */
function uniqueViolation(name, candidate) {
  for (const idx of PARTIAL_UNIQUE[name] || []) {
    if (!idx.where(candidate)) continue;
    for (const [id, other] of tableOf(name)) {
      if (id === candidate.id || !idx.where(other)) continue;
      if (idx.cols.every((c) => String(other?.[c] ?? "") === String(candidate?.[c] ?? ""))) {
        return { code: "23505", message: `duplicate key value violates unique constraint "${idx.name}"` };
      }
    }
  }
  return null;
}

export function resetSupabaseFake() {
  store.clear();
  objects.clear();
  seatLeases.clear();
  authUsers.clear();
}

/** Read-back for assertions — a copy, never the live row. */
export function dump(name) {
  return [...tableOf(name).values()].map((r) => ({ ...r }));
}

function seedRow(table, defaults, overrides = {}) {
  const id = overrides.id || uid();
  const nowIso = new Date().toISOString();
  const row = { created_at: nowIso, updated_at: nowIso, ...defaults, ...overrides, id };
  tableOf(table).set(id, row);
  return row;
}

export const seedWorkspace = (overrides = {}) =>
  seedRow("workspaces", {
    name: "Test workspace", owner_email: "", member_emails: [], plan: "founder",
    runs_used: 0, runs_limit: null, acl_epoch: 0,
  }, overrides);

export const seedRepository = (workspace_id, full_name, overrides = {}) =>
  seedRow("repositories", { workspace_id, full_name, status: "active" }, overrides);

export const seedSkill = (workspace_id, fields) =>
  seedRow("skills", { workspace_id, status: "active" }, fields);

/**
 * ADDED 2026-09-03, for `employee-binding-probe.mjs`. Every existing seed
 * helper in this file hands a row to a REAL handler to write
 * (`hire_agent` is what `run.js` uses to get an `agents` row) — there was no
 * direct seed because nothing needed one yet. `readEmployeeGrant`
 * (`_shared/employee-grant.ts`) refuses across `workspace_id` and refuses a
 * non-`active` `status` (`_shared/employee-chat.ts:resolveWorkspaceAgent`),
 * and neither refusal is reachable through `hire_agent` — it always inserts
 * `status: "active"` in the caller's own workspace. This seeds the two rows
 * those refusals need directly, exactly the way `seedRepository` seeds a row
 * `register_repo` would otherwise be needed to produce.
 */
export const seedAgent = (workspace_id, overrides = {}) =>
  seedRow("agents", {
    workspace_id, display_name: "Seed Agent", role_title: null, department_id: null, status: "active",
  }, overrides);

export const grantSkill = (workspace_id, agent_id, skill_id) =>
  seedRow("employee_skills", { workspace_id, agent_id, skill_id }, {});

/**
 * ADDED 2026-09-17, for `stale-mission-probe.mjs` and
 * `lifetime-cap-probe.mjs`. The rows those probes need are HISTORY — a
 * mission claimed three times whose lease expired twenty minutes ago, an
 * objective that has already consumed twenty-four missions, a Needs You card
 * the founder answered last week — and history cannot be produced through
 * the handlers in a test's lifetime without faking the clock inside them.
 * So the rows are seeded with the timestamps the scenario states, exactly
 * the way `seedAgent` seeds what `hire_agent` cannot produce. `created_at`,
 * `leased_at`, `claim_count` and `status` are the scenario's to set; the
 * defaults are a freshly enqueued, never-claimed machine_queue mission and
 * an open objective, so a probe that forgets a field gets the quiet case,
 * never a capped one by accident.
 */
export const seedObjective = (workspace_id, overrides = {}) =>
  seedRow("objectives", { workspace_id, statement: "Seed objective", status: "open", plan: null }, overrides);

export const seedMission = (workspace_id, overrides = {}) =>
  seedRow("missions", {
    workspace_id, source: "cli", kind: "machine_queue", status: "running",
    title: "Seed mission", goal: "Seed mission", repo: "acme/billing", executor: "cli://claude-code",
    objective_id: null, agent_id: null, environment_id: null, done_when: null, dedupe_key: null,
    claim_count: 0, lease_holder: null, leased_at: null, summary: "Queued by seed",
  }, overrides);

/**
 * ADDED 2026-09-17, for `workspace-deletion-probe.mjs`: one row in ANY
 * tenant table, so a probe can populate every table in TENANT_TABLES without
 * knowing each table's shape — the deletion cascade cares only that the row
 * carries `workspace_id`. Defaults are the two columns every tenant table has.
 */
export const seedTenantRow = (table, workspace_id, overrides = {}) =>
  seedRow(table, { workspace_id }, overrides);

export const seedApproval = (workspace_id, overrides = {}) =>
  seedRow("approvals", {
    workspace_id, mission_id: null, objective_id: null, question: "Seed question",
    options: ["approve", "deny"], risk: "medium", kind: "judgment", pattern: null,
    raised_by: "super-agent", answered: false, answer: null, answered_at: null,
  }, overrides);

/* ── the query builder — exactly the operators this chain calls ─────────── */

/* Ordering for `.gte()` / `.or()`: numbers as numbers, everything else as
 * strings — ISO-8601 timestamps order correctly as strings, which is the one
 * non-numeric comparison the claim-cap WHERE makes (`leased_at.lt.<iso>`). A
 * NULL on either side compares as "not ordered" (never >=, never <), which is
 * SQL's answer too: `null < x` is NULL, and a WHERE on NULL does not match. */
function compare(a, b) {
  if (a == null || b == null) return NaN;
  const x = Number(a), y = Number(b);
  if (Number.isFinite(x) && Number.isFinite(y) && String(a).trim() !== "" && String(b).trim() !== "") {
    return x === y ? 0 : (x > y ? 1 : -1);
  }
  const s = String(a), t = String(b);
  return s === t ? 0 : (s > t ? 1 : -1);
}

/** One `col.op.value` clause of a PostgREST `.or()` string, against one row. */
function orClause(row, c) {
  const have = row?.[c.col];
  if (c.op === "is") {
    if (c.val === "null") return have == null;
    if (c.val === "true") return have === true;
    if (c.val === "false") return have === false;
    throw new Error(`supabase-fake: unsupported "is" value "${c.val}"`);
  }
  if (c.op === "eq") return String(have ?? "") === c.val;
  if (c.op === "neq") return String(have ?? "") !== c.val;
  const cmp = compare(have, c.val);
  if (Number.isNaN(cmp)) return false;
  if (c.op === "lt") return cmp < 0;
  if (c.op === "lte") return cmp <= 0;
  if (c.op === "gt") return cmp > 0;
  if (c.op === "gte") return cmp >= 0;
  throw new Error(`supabase-fake: unsupported or() operator "${c.op}"`);
}

function parseOr(expr) {
  return String(expr).split(",").map((part) => {
    const [col, op, ...rest] = part.trim().split(".");
    if (!col || !op || !rest.length) throw new Error(`supabase-fake: cannot parse or() clause "${part}"`);
    return { col, op, val: rest.join(".") };
  });
}

/* THE EMBEDS THE REAL PLANE REFUSES. A pair of tables joined by more than one
 * foreign key cannot be embedded by table name alone: PostgREST answers
 * `300 PGRST201` until the select names the key (`skills!<constraint> (...)`).
 * The fake used to resolve any embed by name, which is how
 * `_shared/employee-grant.ts` read skills through an ambiguous embed for a
 * month with every suite green while the hosted plane refused every read
 * (measured 2026-10-01). This set is a COPY, and
 * `supabase/test/an-embed-with-two-foreign-keys-names-the-one-it-means.test.mjs`
 * derives the real one from the migrations and fails if the two differ. */
const AMBIGUOUS_EMBEDS = new Set(["employee_definitions>agents", "employee_skills>agents", "employee_skills>skills", "founder_rulings>missions"]);

function makeBuilder(name) {
  const filters = [];
  const orders = [];
  let limitN = null;
  /* `.range(from, to)` — offset paging, inclusive `to`, as postgrest-js.
   * Added 2026-09-29 for `objectives_to_plan`, which pages until it finds
   * the objectives that want a plan (audit F201). */
  let offsetN = 0;
  let op = "select";
  let payload = null;
  let selectCols = null;
  let upsertOpts = {};
  /* `.select(cols, { count: "exact", head: true })` — the count-only read
   * `delete_workspace` makes on every tenant table before and after the root
   * delete. `count` rides the result the way postgrest-js returns it; `head`
   * returns no rows. Added 2026-09-17. */
  let countMode = null;
  let headOnly = false;

  function filtered() {
    return [...tableOf(name).values()].filter((r) => filters.every((f) => {
      if (f.type === "eq") return String(r?.[f.col] ?? "") === String(f.val ?? "");
      if (f.type === "neq") return r?.[f.col] != null && String(r[f.col]) !== String(f.val ?? "");
      if (f.type === "not_null") return r?.[f.col] != null;
      if (f.type === "contains") {
        const have = Array.isArray(r?.[f.col]) ? r[f.col] : [];
        return f.arr.every((v) => have.some((h) => String(h) === String(v)));
      }
      if (f.type === "in") return f.arr.some((v) => String(r?.[f.col] ?? "") === String(v));
      if (f.type === "is") {
        const have = r?.[f.col];
        if (f.val === null) return have == null;
        if (f.val === true || f.val === false) return have === f.val;
        throw new Error(`supabase-fake: unsupported is() value ${String(f.val)} on ${name}`);
      }
      if (f.type === "gte") return compare(r?.[f.col], f.val) >= 0;
      if (f.type === "lte") return compare(r?.[f.col], f.val) <= 0;
      if (f.type === "like") return r?.[f.col] != null && f.re.test(String(r[f.col]));
      if (f.type === "or") return f.clauses.some((c) => orClause(r, c));
      throw new Error(`supabase-fake: unsupported filter "${f.type}" on ${name}`);
    }));
  }

  /* PostgREST semantics: the FIRST `.order()` is the primary key and each
   * later one breaks ties. The reduce this replaced re-sorted once per call,
   * so the LAST order won — harmless while no reader chained two, wrong the
   * day `department_subscriptions` did (F247: status, then created_at).
   *
   * NULLs go where PostgreSQL puts them: `nullsFirst` when the caller passed
   * it, else the default — NULLS LAST ascending, NULLS FIRST descending. The
   * bare `>` never ordered a null against a value (`null > "2026-…"` and
   * `"2026-…" > null` are both false), so a null landed wherever the sort left
   * it, and a descending read without `nullsFirst: false` could look right
   * here while the plane read every NULL-stamped row as the newest (F245). */
  function ordered(rows) {
    return [...rows].sort((a, b) => {
      for (const o of orders) {
        const x = a?.[o.col], y = b?.[o.col];
        if (x == null || y == null) {
          if (x == null && y == null) continue;
          return (x == null ? -1 : 1) * (o.nullsFirst ? 1 : -1);
        }
        const cmp = x === y ? 0 : (x > y ? 1 : -1);
        if (cmp) return o.ascending === false ? -cmp : cmp;
      }
      return 0;
    });
  }

  /* The embeds this chain needs, via the `<name>_id` FK convention — a bare
   * object, not an array, matching the real to-one runtime shape
   * report/index.ts's own comment already documents. Two shapes, both
   * matched by the SAME regex, unanchored: `.select("skills (id, slug, …)")`
   * on `employee_skills` (the whole string IS the embed) and
   * `.select("skill_id, skills (slug)")` on `skill_carries`
   * (`report/index.ts:1426` — a plain column ahead of the embed). Column
   * projection past the embed is still not simulated — see this file's own
   * header — so both shapes return the WHOLE row plus the resolved relation,
   * never a narrowed one; every caller of either shape only reads the named
   * columns back out, so the extra fields are inert. */
  function embedOf() {
    const m = typeof selectCols === "string" && selectCols.match(/(\w+)\s*(?:!\s*(\w+))?\s*\(([^)]*)\)/);
    return m ? { relName: m[1], hint: m[2] || null } : null;
  }

  /* `{ error }` exactly as the hosted plane returns it, or null. */
  function ambiguousEmbedError() {
    const e = embedOf();
    if (!e || e.hint) return null;
    const pair = `${name}>${e.relName}`, back = `${e.relName}>${name}`;
    if (!AMBIGUOUS_EMBEDS.has(pair) && !AMBIGUOUS_EMBEDS.has(back)) return null;
    return {
      code: "PGRST201",
      message: `Could not embed because more than one relationship was found for '${name}' and '${e.relName}'`,
      hint: `Try changing '${e.relName}' to one of the relationship names, e.g. '${e.relName}!<constraint>'`,
      details: null,
    };
  }

  function shape(row) {
    const e = embedOf();
    if (!e) return { ...row };
    const relName = e.relName;
    const fk = `${relName.replace(/s$/, "")}_id`;
    const related = tableOf(relName).get(row?.[fk]) || null;
    return { ...row, [relName]: related ? { ...related } : null };
  }

  function execute() {
    if (op === "select") {
      const refused = ambiguousEmbedError();
      if (refused) return { data: null, error: refused, count: null };
      let rows = ordered(filtered());
      const count = countMode ? rows.length : null;
      if (offsetN) rows = rows.slice(offsetN);
      if (limitN != null) rows = rows.slice(0, limitN);
      return { data: headOnly ? null : rows.map(shape), error: null, count };
    }
    if (op === "delete") {
      /* THE CASCADE, COPIED. Every tenant table declares `workspace_id …
       * references public.workspaces (id) on delete cascade` (asserted over
       * the migrations by a-deleted-company-leaves-one-row-saying-so.test.mjs,
       * derived from TENANT_TABLES), so a delete on `workspaces` walks every
       * other table's rows for that id away by referential action. That is
       * the ONE cascade this fake copies, and it is copied here for the same
       * reason the six RPC bodies are: `delete_workspace` measures the
       * cascade table by table, and a fake with no cascade would report a
       * deletion that removed nothing. Which migration owns each foreign key
       * is not named here (see the header on why lists of filenames rot);
       * the suite above pins the clause itself. A real cluster proves the
       * cascade — supabase/test/db-matrices/workspace-deletion.sql. */
      const rows = filtered();
      for (const r of rows) tableOf(name).delete(r.id);
      if (name === "workspaces") {
        const goneIds = new Set(rows.map((r) => String(r.id)));
        for (const [other, tbl] of store) {
          if (other === "workspaces") continue;
          for (const [id, row] of tbl) {
            if (goneIds.has(String(row?.workspace_id ?? ""))) tbl.delete(id);
          }
        }
      }
      return { data: rows.map((r) => ({ ...r })), error: null, count: countMode ? rows.length : null };
    }
    if (op === "insert") {
      const nowIso = new Date().toISOString();
      /* THE UNIQUE CONSTRAINTS, COPIED — only the ones a handler's answer
       * depends on (`UNIQUE_ON`, above). A violating statement inserts
       * nothing and fails 23505, the way PostgREST reports it. */
      const incoming = Array.isArray(payload) ? payload : [payload];
      for (const cols of UNIQUE_ON[name] || []) {
        const key = (r) => (cols.every((c) => r?.[c] != null) ? cols.map((c) => String(r[c])).join("\u0000") : null);
        const seen = new Set([...tableOf(name).values()].map(key).filter((k) => k != null));
        for (const item of incoming) {
          const k = key(item);
          if (k == null) continue;
          if (seen.has(k)) {
            return {
              data: null,
              error: {
                code: "23505",
                message: `duplicate key value violates unique constraint "${name}_${cols.join("_")}_key"`,
              },
            };
          }
          seen.add(k);
        }
      }
      if (name === "agents") {
        for (const item of incoming) {
          const refused = freePlanOneLive(null, { ...item, id: item.id || "(new)" });
          if (refused) return { data: null, error: refused };
        }
      }
      const rows = incoming.map((item) =>
        ({ created_at: nowIso, updated_at: nowIso, ...item, id: item.id || uid() }));
      for (const row of rows) {
        const violation = uniqueViolation(name, row);
        if (violation) return { data: null, error: violation };
      }
      const items = rows.map((row) => {
        tableOf(name).set(row.id, row);
        return { ...row };
      });
      return { data: items, error: null };
    }
    if (op === "update") {
      const nowIso = new Date().toISOString();
      if (name === "agents") {
        for (const r of filtered()) {
          const refused = freePlanOneLive(r, { ...r, ...payload });
          if (refused) return { data: null, error: refused };
        }
      }
      const nexts = filtered().map((r) => ({ ...r, ...payload, updated_at: payload.updated_at || nowIso }));
      for (const next of nexts) {
        const violation = uniqueViolation(name, next);
        if (violation) return { data: null, error: violation };
      }
      const rows = nexts.map((next) => {
        tableOf(name).set(next.id, next);
        return { ...next };
      });
      return { data: rows, error: null };
    }
    if (op === "upsert") {
      /* `onConflict` names the columns the real UNIQUE index arbitrates
       * (`skill_carries_mission_skill_uidx` → "mission_id,skill_id"), never
       * `id` — the caller is inserting NEW rows and does not know their ids
       * yet, so matching on `id` would never find the row it is meant to
       * de-duplicate against. */
      const conflictCols = String(upsertOpts.onConflict || "id")
        .split(",").map((s) => s.trim()).filter(Boolean);
      const ignoreDuplicates = upsertOpts.ignoreDuplicates === true;
      const nowIso = new Date().toISOString();
      const items = Array.isArray(payload) ? payload : [payload];
      const out = items.map((item) => {
        const existing = [...tableOf(name).values()].find((r) =>
          conflictCols.every((c) => String(r?.[c] ?? "") === String(item?.[c] ?? "")));
        if (existing) {
          /* DO NOTHING, never DO UPDATE — the row (and any `reported_*`
           * report already attached to it) is left exactly as it was. This
           * is not a simplification: `SKILL_CARRIES_CONFLICT`'s own comment
           * says the real guard trigger REFUSES an UPDATE that moves
           * `granted_at`, so a DO UPDATE resolution here would model a
           * statement the real database rejects. */
          if (ignoreDuplicates) return { ...existing };
          const next = { ...existing, ...item, updated_at: item.updated_at || nowIso };
          tableOf(name).set(next.id, next);
          return { ...next };
        }
        const id = item.id || uid();
        const row = { created_at: nowIso, updated_at: nowIso, ...item, id };
        tableOf(name).set(id, row);
        return { ...row };
      });
      return { data: out, error: null };
    }
    throw new Error(`supabase-fake: unsupported op "${op}" on ${name}`);
  }

  const b = {
    select(cols, opts) {
      selectCols = cols;
      if (opts && opts.count) countMode = opts.count;
      if (opts && opts.head === true) headOnly = true;
      return b;
    },
    delete(opts) { op = "delete"; if (opts && opts.count) countMode = opts.count; return b; },
    eq(col, val) { filters.push({ type: "eq", col, val }); return b; },
    neq(col, val) { filters.push({ type: "neq", col, val }); return b; },
    not(col, operator, val) {
      if (operator !== "is" || val !== null) {
        throw new Error(`supabase-fake: unsupported not(${col}, ${operator}, ${String(val)}) on ${name}`);
      }
      filters.push({ type: "not_null", col });
      return b;
    },
    contains(col, arr) { filters.push({ type: "contains", col, arr }); return b; },
    in(col, arr) { filters.push({ type: "in", col, arr }); return b; },
    is(col, val) { filters.push({ type: "is", col, val }); return b; },
    gte(col, val) { filters.push({ type: "gte", col, val }); return b; },
    lte(col, val) { filters.push({ type: "lte", col, val }); return b; },
    like(col, pattern) {
      const re = new RegExp("^" + String(pattern).split("").map((ch) =>
        ch === "%" ? ".*" : ch === "_" ? "." : ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("") + "$", "s");
      filters.push({ type: "like", col, re });
      return b;
    },
    ilike(col, pattern) {
      const re = new RegExp("^" + String(pattern).split("").map((ch) =>
        ch === "%" ? ".*" : ch === "_" ? "." : ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("") + "$", "si");
      filters.push({ type: "like", col, re });
      return b;
    },
    or(expr) { filters.push({ type: "or", clauses: parseOr(expr) }); return b; },
    order(col, opts) {
      const ascending = opts?.ascending !== false;
      orders.push({ col, ascending, nullsFirst: opts?.nullsFirst ?? !ascending });
      return b;
    },
    limit(n) { limitN = n; return b; },
    range(from, to) { offsetN = from; limitN = to - from + 1; return b; },
    insert(row) { op = "insert"; payload = row; return b; },
    update(patch) { op = "update"; payload = patch; return b; },
    upsert(rows, opts) { op = "upsert"; payload = rows; upsertOpts = opts || {}; return b; },
    async maybeSingle() {
      const { data, error } = execute();
      return { data: Array.isArray(data) ? (data[0] ?? null) : (data ?? null), error };
    },
    then(onFulfilled, onRejected) {
      return Promise.resolve().then(execute).then(onFulfilled, onRejected);
    },
  };
  return b;
}

/* ── the six RPCs, copied from their migrations' WHERE clauses ──────────── */

const seatLeases = new Map();

async function rpc(name, params = {}) {
  /* Migration 20261005090000 — the per-company seat-sync lease, same contract:
   * taken when absent, expired or already this holder's; released by its holder only. */
  if (name === "seat_sync_lease_acquire") {
    const ws = String(params.p_workspace ?? "");
    const holder = String(params.p_holder ?? "");
    if (!ws || !holder) return { data: false, error: null };
    const ttl = Math.min(Math.max(Number(params.p_ttl_seconds) || 30, 5), 60);
    const cur = seatLeases.get(ws);
    if (cur && cur.until > Date.now() && cur.holder !== holder) return { data: false, error: null };
    seatLeases.set(ws, { holder, until: Date.now() + ttl * 1000 });
    return { data: true, error: null };
  }
  if (name === "seat_sync_lease_release") {
    const ws = String(params.p_workspace ?? "");
    const cur = seatLeases.get(ws);
    if (cur && cur.holder === String(params.p_holder ?? "")) {
      seatLeases.delete(ws);
      return { data: true, error: null };
    }
    return { data: false, error: null };
  }
  const missions = tableOf("missions");
  const workspaces = tableOf("workspaces");
  const nowIso = () => new Date().toISOString();
  const none = { data: null, error: null };

  if (name === "reserve_mission_run" || name === "release_mission_run") {
    const ws = workspaces.get(params.p_workspace_id);
    if (!ws) return none;
    if (name === "reserve_mission_run") {
      // UTC month key — to_char(timezone('utc', now()), 'YYYY-MM')
      // (20260824140000_the_free_plan_month_actually_ends.sql).
      const mk = nowIso().slice(0, 7);
      // "runs_month_key is distinct from mk" — SQL DISTINCT FROM treats an
      // absent/null key as distinct from any real one, same as `?? ""` here.
      const staleMonth = String(ws.runs_month_key ?? "") !== mk;
      const ok = ["founder", "pro"].includes(ws.plan) // 20260824113000: pro also lifts the cap
        || ws.runs_limit == null || staleMonth || Number(ws.runs_used) < Number(ws.runs_limit);
      if (!ok) return none;
      ws.runs_used = staleMonth ? 1 : Number(ws.runs_used || 0) + 1;
      ws.runs_month_key = mk;
    } else {
      ws.runs_used = Math.max(Number(ws.runs_used || 0) - 1, 0);
    }
    ws.updated_at = nowIso();
    return { data: { ...ws }, error: null };
  }
  if (name === "claim_mission_first") {
    const m = missions.get(params.p_mission_id);
    if (!m || String(m.workspace_id) !== String(params.p_workspace_id) || m.source !== "cli"
      // scan_queue joined machine_queue/fleet_queue in 20260829180000.
      || !["machine_queue", "fleet_queue", "scan_queue"].includes(m.kind) || m.status !== "running") return none;
    // 20260829180000: the cap now excuses only fleet_queue — a scan_queue
    // mission is capped exactly like machine_queue (was "kind === machine_queue").
    if (m.kind !== "fleet_queue" && Number(m.claim_count || 0) >= 3) return none;
    const ttlMs = (params.p_lease_ttl_seconds ?? 900) * 1000;
    const leasedAtMs = m.leased_at ? new Date(m.leased_at).getTime() : null;
    const expired = leasedAtMs == null || (Date.now() - leasedAtMs) > ttlMs;
    if (m.lease_holder && !expired) return none;
    Object.assign(m, {
      lease_holder: params.p_lease_digest, leased_at: nowIso(),
      claim_count: Number(m.claim_count || 0) + 1, updated_at: nowIso(),
      summary: "Claimed — linked machine starting local runtime",
    });
    return { data: { ...m }, error: null };
  }
  if (name === "claim_mission_heartbeat" || name === "release_mission_lease" || name === "close_mission") {
    /* THE FOUR-WORD CLOSE VOCABULARY — added 2026-09 while fixing the exact
     * drift `a-hand-copy-does-not-quietly-outlive-its-migration.test.mjs`
     * exists to catch: `close_mission`'s LATEST body
     * (supabase/migrations/20260901130000_a_mission_nothing_measured_is_not_a_failed_mission.sql)
     * opens with `if p_status not in
     * ('completed','failed','refused','inconclusive') then raise exception
     * 'invalid close status'` — checked BEFORE any row is touched, regardless
     * of whether the mission exists, matches the workspace, or holds the
     * lease. Before this fix this fake had NO vocabulary check at all: it
     * would have accepted 'INCONCLUSIVE' (uppercase), 'banana', or anything
     * else a caller of `rpc("close_mission", …)` named, silently. Nothing on
     * today's e2e path exercises that — `run.js` only ever closes with
     * `passed: true` → status "completed" — which is exactly how it went
     * unnoticed.
     *
     * `p_status === null` is deliberately EXCLUDED from this check, and that
     * exclusion is the documented, deliberately-unfixed residual, not an
     * oversight: SQL's `null not in (…)` evaluates to NULL, not TRUE, so the
     * real function's `if` is never taken for a NULL status and the raise
     * below is skipped for it. Measured on a real cluster 2026-09-01
     * (`supabase/test/db-matrices/verdicts-outcomes-employees-close.sql`):
     * the UPDATE then runs and dies on `missions.status`'s NOT NULL
     * constraint instead, with a DIFFERENT message — reproduced below, after
     * the mission lookup, because Postgres only hits that constraint when a
     * row actually matches the WHERE clause. Nothing can send NULL today —
     * `report/index.ts:1058` refuses anything outside the four words with a
     * 400 before this RPC is ever reached — so this path is untested by any
     * live traffic and exists only so a direct caller of this fake sees the
     * same two-shaped failure the real database does. */
    if (name === "close_mission" && params.p_status !== null && params.p_status !== undefined
      && !["completed", "failed", "refused", "inconclusive"].includes(params.p_status)) {
      return { data: null, error: { message: "invalid close status" } };
    }
    const m = missions.get(params.p_mission_id);
    if (!m || String(m.workspace_id) !== String(params.p_workspace_id)
      || m.lease_holder !== params.p_lease_digest || m.status !== "running") return none;
    if (name === "claim_mission_heartbeat") {
      Object.assign(m, { leased_at: nowIso(), updated_at: nowIso(), summary: "Claimed — linked machine heartbeat" });
    } else if (name === "release_mission_lease") {
      Object.assign(m, { lease_holder: null, leased_at: null, updated_at: nowIso(), summary: m.summary || "Released — returned to queue" });
    } else if (params.p_status === null || params.p_status === undefined) {
      // The residual: a real matching row's UPDATE dies on the NOT NULL
      // constraint rather than closing. The mission itself is untouched —
      // Postgres rolls the failed statement back — so `m` is not assigned.
      return {
        data: null,
        error: { message: 'null value in column "status" of relation "missions" violates not-null constraint' },
      };
    } else {
      Object.assign(m, {
        status: params.p_status, lease_holder: null, leased_at: null, updated_at: nowIso(),
        summary: params.p_summary || m.summary || params.p_status,
      });
    }
    return { data: { ...m }, error: null };
  }
  return { data: null, error: { message: `supabase-fake: no rpc "${name}"` } };
}

/* ── auth — a bearer that is a bare email IS the user_jwt principal ─────── */

/* ── auth.admin.inviteUserByEmail — added 2026-10-29 (D1) ────────────────
 *
 * `invite` now writes a member only once Auth took the invite, so a fake with
 * no Auth admin would make every invite a refused one. Modelled the way hosted
 * GoTrue behaves and the way `auth-invite-reply-probe.mjs` already models it:
 * ONE user table for the platform; the first invite of an address creates its
 * user ("sent"), every later one is refused "already registered". A probe that
 * needs Auth to refuse for another reason replaces `sr.auth.admin` itself. */
const authUsers = new Set();
const authAdmin = {
  async inviteUserByEmail(email) {
    const who = String(email || "").trim().toLowerCase();
    if (authUsers.has(who)) {
      return { data: { user: null }, error: { message: "A user with this email address has already been registered", status: 422 } };
    }
    authUsers.add(who);
    return { data: { user: { id: `u-${who}`, email: who } }, error: null };
  },
};

const auth = {
  admin: authAdmin,
  async getUser(bearer) {
    const email = String(bearer || "").trim().toLowerCase();
    if (!email || !email.includes("@")) return { data: { user: null }, error: { message: "invalid token" } };
    /* `email_confirmed_at`: GoTrue carries the moment the address was proven,
     * and `resolveAuth` refuses a session without it (D1, 2026-10-29). Every
     * session this fake vouches for is a confirmed one; an unconfirmed session
     * is modelled by the probe that asks about it
     * (`membership-is-an-account-probe.mjs`), not defaulted here. */
    return { data: { user: { id: `u-${email}`, email, email_confirmed_at: "2025-01-01T00:00:00.000Z" } }, error: null };
  },
};

/* ── storage — added 2026-09-28 for `delete_workspace` ──────────────────────
 *
 * `delete_workspace` now empties every company-scoped bucket through the
 * Storage API before it deletes a row (_shared/company-storage.ts). Only the
 * two calls that chain makes are simulated: `list(folder)` — the direct
 * children of `folder` (files with an id, sub-folders with a null id, the
 * platform's shape) — and `remove(keys)`. Anything else throws "not a
 * function", for the reason given at the top of this file. `seedObject` and
 * `dumpObjects` are the harness's hands on the bucket. */
const objects = new Map(); // bucket -> Set(key)
const bucketOf = (b) => { if (!objects.has(b)) objects.set(b, new Set()); return objects.get(b); };
export const seedObject = (bucket, key) => { bucketOf(bucket).add(String(key)); };
export const dumpObjects = (bucket) => [...bucketOf(bucket)].sort();
const storage = {
  from(bucket) {
    const keys = bucketOf(bucket);
    return {
      async list(folder = "", opts = {}) {
        const pre = folder && !folder.endsWith("/") ? `${folder}/` : folder;
        const seen = new Map();
        for (const k of keys) {
          if (!k.startsWith(pre)) continue;
          const rest = k.slice(pre.length);
          const cut = rest.indexOf("/");
          if (cut < 0) seen.set(rest, { name: rest, id: `obj-${k}` });
          else seen.set(rest.slice(0, cut), { name: rest.slice(0, cut), id: null });
        }
        const all = [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
        const offset = Number(opts.offset || 0);
        const limit = Number(opts.limit || 100);
        return { data: all.slice(offset, offset + limit), error: null };
      },
      async remove(paths) {
        const gone = [];
        for (const k of paths) if (keys.delete(k)) gone.push({ name: k });
        return { data: gone, error: null };
      },
    };
  },
};

const singleton = { from: (name) => makeBuilder(name), rpc, auth, storage };

/** Signature-compatible with `createClient(url, key, opts)` — url/key ignored. */
export function createClient() { return singleton; }
