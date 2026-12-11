/**
 * ABSENT IS NOT EMPTY — THE HALF OF THE CLASS THAT DESTROYS SOMETHING.
 *
 * `const { data } = await sr.from(...)` discards `error`, so a SELECT that
 * FAILED and a table that is EMPTY produce the identical value: `null`, coerced
 * by `data || []` into an empty collection. `a-read-that-failed-is-not-an-empty-
 * company.test.mjs` beside this file names the class and says plainly what it
 * cost to assert it: "a source-shape assertion is weaker than an executed one:
 * it proves the guard is written, not that it fires."
 *
 * This file executes it. A triage of `workspace/index.ts` counted 81
 * occurrences; most are cosmetic, 22 fail closed into a wrong-but-safe 404, and
 * 10 have a database constraint behind the wrong write. FIVE do not: in each
 * one, a read that failed drives a WRITE that cannot be taken back and that no
 * constraint catches.
 *
 *   1 · schedules_due / registeredRepos — `isRegisteredRepo(repo, [])` is false
 *       for every repo, so every due row takes `skip("schedule_repo_unregistered")`,
 *       and `skip` WRITES the `next_due_at` advance: "The occurrence is spent
 *       either way." Them 09:00 is burned, not delayed, and reported blocked.
 *       Its sibling read ten lines above was fixed and this one was left.
 *   2 · advance / existingFull — falls to the else branch and runs
 *       `UPDATE missions SET dedupe_key = null` on a LIVE mission, then inserts
 *       a second mission for the same objective. `missions_dedupe_uq` cannot
 *       catch it: the key it would collide with was erased one line earlier.
 *   3 · social_publish_due / accountRows, leadRows, media rows — each drives
 *       `decidePublish` / `checkPostMedia` to WRITE `status: "blocked"` on a due
 *       post that is fine. Nothing re-reads `blocked`; the post never goes out.
 *   4 · social_media_confirm / listed — WRITES `status: "failed"` on a good
 *       upload and answers 409 "The upload did not arrive."
 *   5 · social_post_create / booked — an unreadable booking list looks empty, so
 *       the post is scheduled into an hour already taken. `social_slot` is
 *       unique on (workspace_id, weekday, hour, minute); `social_post` has NO
 *       such constraint, so two posts land at the same instant.
 *
 * HOW IT IS PROVED. The REAL handler, imported unmodified with `Deno.serve`
 * intercepted — the pattern of `test/harness/supabase-plane/` — against a fake
 * client that can be told to FAIL ONE NAMED READ and resolve `{ data: null,
 * error }`, which is what postgrest actually does. Every assertion below is on
 * the rows the handler wrote, or on the refusal it returned. None is on source
 * text.
 *
 * WHY THE HARNESS IS EMITTED AT RUN TIME INTO A TEMP DIRECTORY. The fake in
 * `test/harness/supabase-plane/supabase-fake.js` has no fault injection and no
 * `.lte()`, and that tree belongs to another worker; this change's declared
 * territory is `supabase/functions/workspace/index.ts` and
 * `supabase/test/*.test.mjs`. So the probe and its client are written beside
 * their own import map under the OS temp directory and run there. They are read
 * as ordinary source below — nothing is hidden, and nothing outside this
 * territory is touched.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..");
const SUPABASE_DIR_URL = pathToFileURL(join(REPO_ROOT, "supabase") + "/").href;

/* ── the client: a store, six operators, and one fault it can be told ────── */
const FAULT_CLIENT = `
/**
 * A service-role client whose reads can be made to FAIL — resolved, never
 * thrown, because that is what postgrest-js does: an error becomes
 * { data: null, error }, and a caller that destructured only \`data\` cannot
 * tell that from an empty table.
 *
 * A fault names the TABLE and the exact select string, so one read can be
 * failed while its siblings answer normally — the shape of a real outage is
 * one relation, one policy, one moment, not the whole database.
 *
 * Only the operators these five paths call. Anything else is absent on
 * purpose, so scope creep throws "not a function" instead of quietly matching
 * every row.
 */
const store = new Map();
let faults = [];
let storageFault = null;
const objects = new Set();

const uid = () => crypto.randomUUID();
function tableOf(name) {
  if (!store.has(name)) store.set(name, new Map());
  return store.get(name);
}

export function reset() {
  store.clear();
  faults = [];
  storageFault = null;
  objects.clear();
}
export function setFaults(list) { faults = list || []; }
export function setStorageFault(message) { storageFault = message || null; }
export function putObject(path) { objects.add(String(path)); }
export function dump(name) { return [...tableOf(name).values()].map((r) => ({ ...r })); }
export function seed(table, row) {
  const id = row.id || uid();
  const now = new Date().toISOString();
  const stored = Object.assign({ created_at: now, updated_at: now }, row, { id: id });
  tableOf(table).set(id, stored);
  return Object.assign({}, stored);
}

function makeBuilder(name) {
  const filters = [];
  const orders = [];
  let limitN = null;
  let op = "select";
  let payload = null;
  let cols = null;

  function keep(r) {
    return filters.every(function (f) {
      if (f.t === "eq") return String(r == null ? "" : (r[f.c] == null ? "" : r[f.c])) === String(f.v == null ? "" : f.v);
      if (f.t === "in") return f.a.some((v) => String(r[f.c] == null ? "" : r[f.c]) === String(v));
      if (f.t === "lte") return String(r[f.c] == null ? "" : r[f.c]) <= String(f.v);
      /* Added 2026-09-29: advance now routes from live employees only
       * (.neq("status", "archived"), audit F6). SQL semantics, as in
       * supabase-fake.js: a NULL column is not "not equal" to anything. */
      if (f.t === "neq") return r != null && r[f.c] != null && String(r[f.c]) !== String(f.v == null ? "" : f.v);
      if (f.t === "contains") {
        const have = Array.isArray(r[f.c]) ? r[f.c] : [];
        return f.a.every((v) => have.some((h) => String(h) === String(v)));
      }
      /* PostgREST disjunction, added 2026-09-17: advance's runs-exhausted
       * dedupe read now asks "open, or answered this period" as
       * .or("answered.eq.false,created_at.gte.<iso>"). Same closed operator
       * set as supabase-fake.js's or(): anything else throws rather than
       * reading as true. */
      if (f.t === "or") {
        return f.clauses.some(function (c) {
          const have = r == null ? null : r[c.col];
          if (c.op === "is") {
            if (c.val === "null") return have == null;
            if (c.val === "true") return have === true;
            if (c.val === "false") return have === false;
            throw new Error("fault-client: unsupported or() is-value " + c.val);
          }
          const hv = String(have == null ? "" : have);
          if (c.op === "eq") return hv === c.val;
          if (c.op === "neq") return hv !== c.val;
          if (have == null) return false;
          if (c.op === "lt") return hv < c.val;
          if (c.op === "lte") return hv <= c.val;
          if (c.op === "gt") return hv > c.val;
          if (c.op === "gte") return hv >= c.val;
          throw new Error("fault-client: unsupported or() operator " + c.op);
        });
      }
      throw new Error("fault-client: unsupported filter " + f.t + " on " + name);
    });
  }

  function ordered(rows) {
    return orders.reduce(function (list, o) {
      return [...list].sort(function (a, b) {
        const x = a[o.col];
        const y = b[o.col];
        const cmp = x === y ? 0 : (x > y ? 1 : -1);
        return o.ascending === false ? -cmp : cmp;
      });
    }, rows);
  }

  /** The named read this run is told to fail, or null. */
  function faulted() {
    for (const f of faults) {
      if (f.table !== name) continue;
      if ((f.op || "select") !== op) continue;
      if (f.cols !== undefined && String(cols == null ? "" : cols) !== f.cols) continue;
      return f.message || "connection reset by peer";
    }
    return null;
  }

  function execute() {
    const bad = faulted();
    if (bad) return { data: null, error: { message: bad } };
    if (op === "select") {
      let rows = ordered([...tableOf(name).values()].filter(keep));
      if (limitN != null) rows = rows.slice(0, limitN);
      return { data: rows.map((r) => Object.assign({}, r)), error: null };
    }
    if (op === "insert") {
      const now = new Date().toISOString();
      const items = (Array.isArray(payload) ? payload : [payload]).map(function (item) {
        const id = item.id || uid();
        const row = Object.assign({ created_at: now, updated_at: now }, item, { id: id });
        tableOf(name).set(id, row);
        return Object.assign({}, row);
      });
      return { data: items, error: null };
    }
    if (op === "update") {
      const now = new Date().toISOString();
      const rows = [...tableOf(name).values()].filter(keep).map(function (r) {
        const next = Object.assign({}, r, payload, { updated_at: payload.updated_at || now });
        tableOf(name).set(next.id, next);
        return Object.assign({}, next);
      });
      return { data: rows, error: null };
    }
    throw new Error("fault-client: unsupported op " + op + " on " + name);
  }

  const b = {
    select(c) { cols = c; return b; },
    eq(c, v) { filters.push({ t: "eq", c: c, v: v }); return b; },
    in(c, a) { filters.push({ t: "in", c: c, a: a }); return b; },
    lte(c, v) { filters.push({ t: "lte", c: c, v: v }); return b; },
    neq(c, v) { filters.push({ t: "neq", c: c, v: v }); return b; },
    or(expr) {
      const clauses = String(expr).split(",").map(function (part) {
        const bits = part.trim().split(".");
        if (bits.length < 3) throw new Error("fault-client: cannot parse or() clause " + part);
        return { col: bits[0], op: bits[1], val: bits.slice(2).join(".") };
      });
      filters.push({ t: "or", clauses: clauses });
      return b;
    },
    contains(c, a) { filters.push({ t: "contains", c: c, a: a }); return b; },
    order(c, o) { orders.push({ col: c, ascending: !o || o.ascending !== false }); return b; },
    limit(n) { limitN = n; return b; },
    insert(p) { op = "insert"; payload = p; return b; },
    update(p) { op = "update"; payload = p; return b; },
    async maybeSingle() {
      const r = execute();
      const data = Array.isArray(r.data) ? (r.data[0] === undefined ? null : r.data[0]) : (r.data === undefined ? null : r.data);
      return { data: data, error: r.error };
    },
    then(onOk, onErr) { return Promise.resolve().then(execute).then(onOk, onErr); },
  };
  return b;
}

/* Storage resolves its failures exactly the way postgrest does, which is the
 * whole reason social_media_confirm could not tell an unreachable bucket from
 * a file that never arrived. */
const storage = {
  from() {
    return {
      async list(prefix, opts) {
        if (storageFault) return { data: null, error: { message: storageFault } };
        const want = opts && opts.search ? String(opts.search) : null;
        const out = [...objects]
          .filter((p) => p.indexOf(prefix + "/") === 0)
          .map((p) => ({ name: p.slice(prefix.length + 1), metadata: { size: 4096 } }));
        return { data: want ? out.filter((o) => o.name === want) : out, error: null };
      },
      async createSignedUrl(path) {
        return { data: { signedUrl: "https://signed.test/" + path }, error: null };
      },
    };
  },
};

async function rpc(name, params) {
  const p = params || {};
  if (name === "reserve_mission_run" || name === "release_mission_run") {
    const ws = tableOf("workspaces").get(p.p_workspace_id);
    if (!ws) return { data: null, error: null };
    if (name === "reserve_mission_run") ws.runs_used = Number(ws.runs_used || 0) + 1;
    else ws.runs_used = Math.max(Number(ws.runs_used || 0) - 1, 0);
    return { data: Object.assign({}, ws), error: null };
  }
  return { data: null, error: { message: "fault-client: no rpc " + name } };
}

const auth = {
  async getUser(bearer) {
    const email = String(bearer || "").trim().toLowerCase();
    if (!email || email.indexOf("@") < 0) return { data: { user: null }, error: { message: "invalid token" } };
    return { data: { user: { id: "u-" + email, email: email, email_confirmed_at: "2025-01-01T00:00:00.000Z" } }, error: null };
  },
};

const singleton = { from: (n) => makeBuilder(n), rpc: rpc, auth: auth, storage: storage };
export function createClient() { return singleton; }
`;

/* ── the probe: five defects, each with the control that proves the fixture ─ */
const PROBE = `
import { reset, seed, dump, setFaults, setStorageFault, putObject } from "./fault-client.js";

const ROOT = new URL(${JSON.stringify(SUPABASE_DIR_URL)});
const mod = (p) => import(new URL(p, ROOT).href);
const { hashCliToken } = await mod("functions/_shared/cli-token.ts");
const { hashServiceToken } = await mod("functions/_shared/service-token.ts");
const { DONE_WHEN_VERIFIER_NAMES } = await mod("functions/_shared/done-when.ts");
const { nextSlot } = await mod("functions/_shared/social-slot-edge.ts");
const { SOCIAL_DEPARTMENT_ID } = await mod("functions/_shared/social-lead-edge.ts");
const { encryptToken } = await mod("functions/_shared/social-account-edge.ts");

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");
/* The publisher exists in this deployment — without a key resolveAdapter()
 * returns null and every due post is refused for want of a publisher before the media
 * read is reached, which would make scenario 3's control vacuous. */
Deno.env.set("AYRSHARE_API_KEY", "fake-publisher-key");
/* The account row is the one social_connect_key writes: their publisher key,
 * sealed. A connected row with no credential is not a state that handler can
 * produce, and since F41 (2026-09-29) nothing publishes without one. */
Deno.env.set("SOCIAL_ACCOUNT_SECRET", "probe-only-secret");
const TENANT_KEY = "tenant-publisher-key";
let lastPublishAuth = null;

/* One canned publish. A real fetch is a defect in this harness, so the stub
 * answers only the publisher and throws for anything else. */
globalThis.fetch = async function (url) {
  if (String(url).indexOf("ayrshare") < 0) throw new Error("probe: unexpected fetch " + url);
  lastPublishAuth = (arguments[1] && arguments[1].headers && arguments[1].headers.Authorization) || null;
  return new Response(
    JSON.stringify({ postIds: [{ id: "x-1", postUrl: "https://example.test/x-1" }] }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
};

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await mod("functions/workspace/index.ts");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");

const OWNER = "founder@example.com";
const CLI_TOKEN = "stwin_absent_is_not_empty_probe_01";
const CLI_HASH = await hashCliToken(CLI_TOKEN);
/* THE SOCIAL CLOCK'S OWN CREDENTIAL. social_publish_due asks for
 * integration:use, and since 2026-09-17 the workspace CLI token carries a
 * FIXED scope set (iam.ts CLI_TOKEN_SCOPES) that deliberately lacks it — the
 * token that runs code does not post on the company's LinkedIn. Scenario 3
 * used the CLI token as a convenience bearer and would now be refused at the
 * gate, one read short of the effect it exists to measure. So it carries the
 * principal the real cron carries: an stsa_ token minted with that one scope.
 * Nothing about the scenario's assertion changes. (No backticks in this
 * comment: this source is emitted from a template literal.) */
const SOCIAL_TOKEN = "stsa_absent_is_not_empty_probe_01";
const SOCIAL_HASH = await hashServiceToken(SOCIAL_TOKEN);
const VERIFIER = DONE_WHEN_VERIFIER_NAMES[0];
const MIN = 60 * 1000;

const call = async (body, bearer) => {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + bearer },
    body: JSON.stringify(body),
  }));
  let parsed = null;
  try { parsed = await res.json(); } catch (e) { parsed = null; }
  return { status: res.status, body: parsed || {} };
};

const company = () => seed("workspaces", {
  owner_email: OWNER,
  member_emails: [OWNER],
  plan: "founder",
  runs_used: 0,
  runs_limit: null,
  acl_epoch: 0,
  cli_token_hash: CLI_HASH,
});

const results = {};

/* ── 1 · the standing instruction, and the occurrence that is spent ─────── */
async function schedulesDue(fault) {
  reset();
  const ws = company();
  seed("repositories", { workspace_id: ws.id, full_name: "acme/billing", status: "active" });
  const agent = seed("agents", {
    workspace_id: ws.id, display_name: "Ada", status: "active",
    repo: "acme/billing", executor_uri: "cli://claude-code",
  });
  const dueAt = new Date(Date.now() - 5 * MIN).toISOString();
  seed("scheduled_instructions", {
    id: "sched-morning", workspace_id: ws.id, active: true,
    goal: "Read yesterday and tell me what needs me",
    repo: "acme/billing", agent_id: agent.id, executor: "cli://claude-code",
    done_when: VERIFIER, timezone: "UTC", hour: 9, minute: 0, weekday: null,
    next_due_at: dueAt,
  });
  /* The repository registry, and only it. The due-row read beside it answers
   * normally — that one was fixed a session ago; this is its sibling. */
  if (fault) setFaults([{ table: "repositories", cols: "id, full_name, status" }]);
  const res = await call({ action: "schedules_due", workspace_id: ws.id }, CLI_TOKEN);
  const row = dump("scheduled_instructions")[0] || {};
  return {
    status: res.status,
    reason: res.body.reason || null,
    checked: res.body.checked === undefined ? null : res.body.checked,
    results: res.body.results || null,
    dueAt: dueAt,
    nextDueAt: row.next_due_at || null,
    missions: dump("missions").length,
  };
}
results.schedules = { fault: await schedulesDue(true), control: await schedulesDue(false) };

/* ── 2 · the live mission whose idempotency key gets erased ─────────────── */
async function advance(fault) {
  reset();
  const ws = company();
  seed("repositories", { workspace_id: ws.id, full_name: "acme/billing", status: "active" });
  const agent = seed("agents", {
    workspace_id: ws.id, display_name: "Ada", status: "active",
    repo: "acme/billing", executor_uri: "cli://claude-code",
  });
  seed("objectives", {
    id: "obj-1", workspace_id: ws.id, status: "executing",
    statement: "Ship the billing fix", owner_agent_id: agent.id,
  });
  /* One machine_queue attempt that failed: observeObjectiveAdvance answers
   * enqueue/retry attempt 2, so the tick computes obj-retry:obj-1:2. */
  seed("missions", {
    id: "m-failed", workspace_id: ws.id, objective_id: "obj-1", kind: "machine_queue",
    status: "failed", goal: "Advance objective: Ship the billing fix",
    summary: "the run did not finish", leased_at: null,
    created_at: new Date(Date.now() - 240 * MIN).toISOString(),
  });
  /* The row holding that key, RUNNING right now. It is fleet_queue, which is
   * why the objective's own missions read (\`.eq("kind", machine_queue)\`)
   * cannot see it and the tick reaches the dedupe branch at all — the dedupe
   * index is workspace-wide and kind-blind (missions_dedupe_uq), so this is
   * exactly the collision that branch exists to resolve. */
  seed("missions", {
    id: "m-live", workspace_id: ws.id, objective_id: "obj-1", kind: "fleet_queue",
    status: "running", goal: "Ship the billing fix", dedupe_key: "obj-retry:obj-1:2",
    leased_at: new Date().toISOString(),
    created_at: new Date(Date.now() - 60 * MIN).toISOString(),
  });
  if (fault) setFaults([{ table: "missions", cols: "id, status" }]);
  const res = await call({ action: "advance", workspace_id: ws.id }, OWNER);
  const live = dump("missions").find((m) => m.id === "m-live") || {};
  return {
    status: res.status,
    skipped: res.body.skipped || null,
    blocked: res.body.blocked || null,
    enqueued: res.body.enqueued || null,
    liveDedupeKey: live.dedupe_key === undefined ? null : live.dedupe_key,
    liveStatus: live.status || null,
    missionCount: dump("missions").length,
    runsUsed: Number((dump("workspaces")[0] || {}).runs_used || 0),
  };
}
results.advance = { fault: await advance(true), control: await advance(false) };

/* ── 3 · the due post blocked on reads that never happened ──────────────── */
async function publishDue(fault) {
  reset();
  lastPublishAuth = null;
  const ws = company();
  seed("agents", {
    workspace_id: ws.id, display_name: "Sol", status: "active", hire_phase: "ready",
    outcome_owner: true, leads_department_id: SOCIAL_DEPARTMENT_ID,
  });
  /* instagram, because it is one of MEDIA_REQUIRED_NETWORKS: an unreadable
   * attachment list then reads as "no photo attached" and the post is WRITTEN
   * blocked, which is the effect under test. On a network that does not
   * require media the same failed read is not milder — the post publishes
   * without their photo, under the company's own account. */
  seed("social_account", {
    workspace_id: ws.id, network: "instagram", status: "connected", external_id: "acct-1",
    token_ciphertext: await encryptToken(TENANT_KEY),
  });
  seed("social_media", {
    id: "media-1", workspace_id: ws.id, status: "ready", kind: "image",
    mime_type: "image/jpeg", storage_path: ws.id + "/media-1.jpg", byte_size: 4096,
  });
  seed("social_post", {
    id: "post-due", workspace_id: ws.id, status: "scheduled", body: "hello world",
    networks: ["instagram"], media_ids: ["media-1"], created_by: "u-" + OWNER,
    scheduled_at: new Date(Date.now() - 60 * MIN).toISOString(),
  });
  if (fault === "accounts") setFaults([{ table: "social_account", cols: "*" }]);
  if (fault === "lead") {
    setFaults([{
      table: "agents",
      cols: "id, display_name, status, hire_phase, outcome_owner, leads_department_id",
    }]);
  }
  if (fault === "media") setFaults([{ table: "social_media", cols: "*" }]);
  seed("service_tokens", {
    workspace_id: ws.id, token_hash: SOCIAL_HASH, scopes: ["integration:use"], expires_at: null,
  });
  const res = await call({ action: "social_publish_due", workspace_id: ws.id }, SOCIAL_TOKEN);
  const post = dump("social_post")[0] || {};
  return {
    status: res.status,
    reason: res.body.reason || null,
    results: res.body.results || null,
    postStatus: post.status || null,
    blockedReason: post.blocked_reason || null,
    approvals: dump("approvals").length,
    publishAuth: lastPublishAuth,
  };
}
results.publishAccounts = await publishDue("accounts");
results.publishLead = await publishDue("lead");
results.publishMedia = await publishDue("media");
results.publishControl = await publishDue(null);

/* ── 4 · the upload that arrived, marked failed ─────────────────────────── */
async function confirm(fault) {
  reset();
  const ws = company();
  seed("social_media", {
    id: "media-1", workspace_id: ws.id, status: "pending", kind: "image",
    mime_type: "image/jpeg", storage_path: ws.id + "/media-1.jpg", byte_size: 4096,
  });
  // The bytes ARE in the bucket. Only the listing is unreachable.
  putObject(ws.id + "/media-1.jpg");
  if (fault) setStorageFault("storage: connection reset by peer");
  const res = await call(
    { action: "social_media_confirm", workspace_id: ws.id, media_id: "media-1" },
    OWNER,
  );
  return {
    status: res.status,
    reason: res.body.reason || null,
    mediaStatus: (dump("social_media")[0] || {}).status || null,
  };
}
results.confirm = { fault: await confirm(true), control: await confirm(false) };

/* ── 5 · two posts at one instant, with no index to stop them ───────────── */
async function slot(fault) {
  reset();
  const ws = company();
  const slots = [];
  for (let weekday = 0; weekday < 7; weekday += 1) {
    slots.push(seed("social_slot", {
      workspace_id: ws.id, weekday: weekday, hour: 9, minute: 0,
      timezone: "UTC", networks: ["linkedin"], active: true,
    }));
  }
  // The hour the product itself would pick next, computed by the product.
  const taken = nextSlot(slots, new Date().toISOString(), [])?.at ?? null;
  if (!taken) throw new Error("probe: no slot could be computed");
  seed("social_post", {
    id: "post-booked", workspace_id: ws.id, status: "scheduled", body: "already booked",
    networks: ["linkedin"], created_by: "u-" + OWNER, scheduled_at: taken, timezone: "UTC",
  });
  if (fault) setFaults([{ table: "social_post", cols: "scheduled_at" }]);
  const res = await call({
    action: "social_post_create", workspace_id: ws.id, use_next_slot: true,
    body: "second post", networks: ["linkedin"], timezone: "UTC",
  }, OWNER);
  const posts = dump("social_post").map((p) => ({ id: p.id, scheduled_at: p.scheduled_at }));
  return {
    status: res.status,
    reason: res.body.reason || null,
    taken: taken,
    posts: posts,
    atTakenInstant: posts.filter((p) => p.scheduled_at === taken).length,
  };
}
results.slot = { fault: await slot(true), control: await slot(false) };

console.log(JSON.stringify(results));
`;

/* ── run it once for the whole file ─────────────────────────────────────── */
const dir = mkdtempSync(join(tmpdir(), "absent-is-not-empty-"));
writeFileSync(
  join(dir, "deno.json"),
  JSON.stringify({
    imports: { "https://esm.sh/@supabase/supabase-js@2.49.1": "./fault-client.js" },
  }),
);
writeFileSync(join(dir, "fault-client.js"), FAULT_CLIENT);
writeFileSync(join(dir, "probe.mjs"), PROBE);

let denoAvailable = true;
let R = null;
try {
  const out = execFileSync(
    "deno",
    ["run", "-A", "--quiet", "--config", join(dir, "deno.json"), join(dir, "probe.mjs")],
    { cwd: REPO_ROOT, encoding: "utf8", timeout: 180_000, stdio: ["ignore", "pipe", "pipe"] },
  );
  R = JSON.parse(out.trim().split("\n").pop());
} catch (err) {
  if (/ENOENT|not found/i.test(String(err?.message)) && !err?.stderr) {
    denoAvailable = false;
  } else {
    // A throw inside the probe is a HARNESS defect, never "nothing is wrong".
    throw new Error(`${err?.message}\n--- probe stderr ---\n${err?.stderr || ""}`);
  }
}

describe("the probe ran at all", () => {
  it("deno is installed, or every assertion below is NOT_MEASURED", () => {
    assert.ok(
      denoAvailable,
      "deno is not installed — this file proved nothing. CI installs it via "
      + "denoland/setup-deno in the supabase-unit job.",
    );
  });

  it("and every scenario reported", () => {
    for (const k of [
      "schedules", "advance", "publishAccounts", "publishLead", "publishMedia",
      "publishControl", "confirm", "slot",
    ]) {
      assert.ok(R[k], `${k} did not run — the assertions about it would be vacuous`);
    }
  });
});

describe("1 · a tick that cannot read the repositories does not spend them 09:00", () => {
  it("the occurrence is NOT advanced", () => {
    assert.equal(
      R.schedules.fault.nextDueAt, R.schedules.fault.dueAt,
      "next_due_at moved on a tick that could not tell whether the repo is registered — "
      + "the standing instruction did not run and its occurrence is gone for good",
    );
  });

  it("no mission was enqueued and nothing claims the row is blocked", () => {
    assert.equal(R.schedules.fault.missions, 0);
    const blocked = (R.schedules.fault.results || []).filter((r) => r.status === "blocked");
    assert.deepEqual(
      blocked, [],
      'the founder was told their instruction was refused for "schedule_repo_unregistered", '
      + "about a repository that is registered",
    );
  });

  it("the tick refuses so the cron retries, and says why", () => {
    assert.equal(R.schedules.fault.status, 500);
    assert.equal(R.schedules.fault.reason, "schedules_repos_read_failed");
  });

  it("CONTROL — with the read working, the same fixture enqueues and advances", () => {
    assert.equal(R.schedules.control.status, 200, JSON.stringify(R.schedules.control));
    assert.equal((R.schedules.control.results || [])[0]?.status, "enqueued",
      "the fixture never reached the enqueue, so the fault case proved nothing");
    assert.notEqual(R.schedules.control.nextDueAt, R.schedules.control.dueAt);
  });
});

describe("2 · a dedupe key that could not be read is not a key that is free", () => {
  it("the live mission keeps its idempotency key", () => {
    assert.equal(
      R.advance.fault.liveDedupeKey, "obj-retry:obj-1:2",
      "UPDATE missions SET dedupe_key = null ran on a RUNNING mission because one read "
      + "failed — nothing can dedupe against it again",
    );
  });

  it("and no second mission was enqueued for the same objective", () => {
    assert.equal(
      R.advance.fault.missionCount, 2,
      "a duplicate mission was inserted for one objective: a reserved run and a second "
      + "worker's model tokens, spent on work already running",
    );
    assert.equal(R.advance.fault.runsUsed, 0, "the reserved run was not released");
  });

  it("the objective is skipped, and the skip says which read failed", () => {
    const why = (R.advance.fault.skipped || []).map((s) => s.why).join(" | ");
    assert.match(why, /dedupe key/i, `advance said nothing about the failed read: ${why}`);
  });

  it("CONTROL — with the read working, the branch is reached and refuses on `running`", () => {
    const why = (R.advance.control.skipped || []).map((s) => s.why).join(" | ");
    assert.match(
      why, /already running/i,
      "the fixture did not reach the dedupe branch at all, so the fault case proved nothing: "
      + JSON.stringify(R.advance.control),
    );
    assert.equal(R.advance.control.liveDedupeKey, "obj-retry:obj-1:2");
    assert.equal(R.advance.control.missionCount, 2);
  });
});

describe("3 · a due post is not blocked on reads that never happened", () => {
  for (const [name, code] of [
    ["accounts", "social_accounts_read_failed"],
    ["lead", "social_lead_read_failed"],
  ]) {
    const got = R[name === "accounts" ? "publishAccounts" : "publishLead"];

    it(`the ${name} read failing leaves the post scheduled`, () => {
      assert.equal(
        got.postStatus, "scheduled",
        `the post was written "${got.postStatus}" (${got.blockedReason}) because the ${name} `
        + "read failed — blocked is terminal, no tick re-reads it, and it never goes out",
      );
    });

    it(`and asks the founder nothing about a company that is fine (${name})`, () => {
      assert.equal(
        got.approvals, 0,
        "a card reached the one queue that is supposed to hold only real decisions",
      );
    });

    it(`and the tick refuses with ${code}`, () => {
      assert.equal(got.status, 500, JSON.stringify(got));
      assert.equal(got.reason, code);
    });
  }

  it("an unreadable attachment list does not block the post either", () => {
    assert.equal(
      R.publishMedia.postStatus, "scheduled",
      `the post was written "${R.publishMedia.postStatus}" (${R.publishMedia.blockedReason}) `
      + "about files that are ready in the bucket",
    );
    const r = (R.publishMedia.results || [])[0] || {};
    assert.equal(r.status, "skipped", JSON.stringify(R.publishMedia.results));
    assert.equal(r.reason, "media_read_failed", "a skipped post must not read as one never due");
  });

  it("CONTROL — with every read working, the same post goes out", () => {
    assert.equal(R.publishControl.status, 200, JSON.stringify(R.publishControl));
    assert.equal(
      R.publishControl.postStatus, "live",
      "the fixture could not publish even with no fault, so the three above proved nothing: "
      + JSON.stringify(R.publishControl),
    );
  });

  it("CONTROL — and it went out under the key the user connected, not the deployment's", () => {
    assert.equal(R.publishControl.publishAuth, "Bearer tenant-publisher-key");
  });
});

describe("4 · a listing that failed is not an upload that never arrived", () => {
  it("the media row is not marked failed", () => {
    assert.equal(
      R.confirm.fault.mediaStatus, "pending",
      'the upload was written "failed" — a terminal state, on a file that is in the bucket',
    );
  });

  it("and the founder is told to try again rather than that nothing arrived", () => {
    assert.equal(R.confirm.fault.status, 500, JSON.stringify(R.confirm.fault));
    assert.equal(R.confirm.fault.reason, "media_check_unavailable");
    assert.notEqual(R.confirm.fault.reason, "object_missing");
  });

  it("CONTROL — with the listing working, the same upload confirms ready", () => {
    assert.equal(R.confirm.control.status, 200, JSON.stringify(R.confirm.control));
    assert.equal(R.confirm.control.mediaStatus, "ready");
  });
});

describe("5 · two posts do not land at the same instant", () => {
  it("nothing is scheduled into the hour that was already taken", () => {
    assert.equal(
      R.slot.fault.atTakenInstant, 1,
      "a second post was written at an instant already booked — social_post has no unique "
      + "index on it, so nothing behind this read catches it: " + JSON.stringify(R.slot.fault.posts),
    );
    assert.equal(R.slot.fault.posts.length, 1, "a post was created from an unreadable calendar");
  });

  it("and the refusal names the read, not the calendar", () => {
    assert.equal(R.slot.fault.status, 500, JSON.stringify(R.slot.fault));
    assert.equal(R.slot.fault.reason, "slot_bookings_unreadable");
    assert.notEqual(R.slot.fault.reason, "no_free_slot");
  });

  it("CONTROL — with the read working, it books the NEXT free hour", () => {
    assert.equal(R.slot.control.status, 200, JSON.stringify(R.slot.control));
    assert.equal(R.slot.control.posts.length, 2);
    assert.equal(
      R.slot.control.atTakenInstant, 1,
      "the taken hour was reused even with a working read — the fixture is wrong, not the guard",
    );
  });
});
