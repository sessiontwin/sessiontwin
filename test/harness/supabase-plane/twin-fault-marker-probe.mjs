/**
 * THE TWIN'S FAULTS REACH THE LOG, NOT THE CALLER — EXECUTED.
 *
 * `advance` returns `twin: twinReport` to whoever called it: the founder's
 * browser, a member, the cron's service token, a Mac's CLI token. Until
 * register W7 the Twin's ADMIT / FOLD / PROPOSE / replay steps wrote the
 * database's own sentence into that report at every fault site —
 * `twinReport.admit_error = String(apErr.message …)`, the fold's
 * `${name}: ${e.message}`, a replay `recentErr.message`, and the `why` of an
 * admit or propose refusal — in shapes the source-regex leak guard
 * (`RAW_DETAIL`, a-billing-failure-names-no-table) does not match.
 *
 * So this is measured by behaviour, not spelling. Each arm drives the REAL
 * `workspace/index.ts` (`Deno.serve` intercepted) on a fresh fake plane, and
 * makes exactly one Twin query fail — as an error result, or as a throw —
 * with a message carrying a unique marker (`relation public.TWINMARK_<arm>`).
 * It records:
 *
 *   field           the report field that fault site writes (non-null proves
 *                   the fault reached the site: an arm whose fault never
 *                   fired cannot pass by saying nothing)
 *   marker_in_body  whether the marker reached the caller — must be false
 *   marker_in_log   whether the marker reached the function log — must be
 *                   true, so the detail is kept, not lost
 *
 * Prints one JSON object and exits 0. A throw is a HARNESS failure (exit 1),
 * which the calling Node suite reads as NOT_MEASURED, never as a pass.
 *
 *   deno run -A test/harness/supabase-plane/twin-fault-marker-probe.mjs
 */
import {
  createClient, resetSupabaseFake, seedWorkspace, seedAgent, seedApproval, seedMission, seedRepository,
} from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);

globalThis.fetch = (...args) => { throw new Error(`twin-fault-marker-probe: unexpected real fetch — ${args[0]}`); };

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=twin-fault-marker-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const OWNER = "founder@example.com";
const SUBSCRIPTION_RAISED_BY = "twin-subscription";

/* ── one query, made to fail ────────────────────────────────────────────── */

const sr = createClient();
const realFrom = sr.from;
/** { table, when(trail), mode: "error" | "throw", marker } — or null. */
let fault = null;

sr.from = (name) => {
  const b = realFrom(name);
  if (!fault || fault.table !== name) return b;
  const armed = fault;
  const trail = { op: "select", select: null, eq: {}, payload: null };
  const wrap = (method, record) => {
    const orig = b[method];
    b[method] = (...args) => { record(...args); return orig.apply(b, args); };
  };
  wrap("select", (cols) => { trail.select = cols; });
  wrap("eq", (col, val) => { trail.eq[col] = val; });
  wrap("insert", (row) => { trail.op = "insert"; trail.payload = row; });
  wrap("update", (patch) => { trail.op = "update"; trail.payload = patch; });
  const hit = () => fault === armed && armed.when(trail);
  /* Not 42P01 and no "does not exist": those are the "migration not pushed"
   * shapes the handler exempts on purpose, and this probe measures faults. */
  const failure = () => armed.mode === "throw"
    ? Promise.reject(new Error(`permission denied for relation public.${armed.marker}`))
    : Promise.resolve({ data: null, error: { code: "42501", message: `permission denied for relation public.${armed.marker}` } });
  const origThen = b.then;
  const origMaybe = b.maybeSingle;
  b.then = (ok, ko) => (hit() ? failure() : origThen.call(b)).then(ok, ko);
  b.maybeSingle = () => (hit() ? failure() : origMaybe.call(b));
  return b;
};

const call = async (body) => {
  const log = [];
  const realError = console.error;
  console.error = (...a) => { log.push(a.map(String).join(" ")); };
  let res;
  try {
    res = await handler(new Request("http://fn/workspace", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${OWNER}` },
      body: JSON.stringify(body ?? {}),
    }));
  } finally {
    console.error = realError;
  }
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { parsed = null; }
  return { status: res.status, text, body: parsed, log };
};

/* ── the three fixtures the Twin's steps need ───────────────────────────── */

/** A workspace with one employee. Every tick folds and replays. */
function plain() {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  seedAgent(ws.id, { display_name: "Eng", department_id: "engineering" });
  return ws;
}

/** A card the user approved, waiting to be ADMITTED on the next tick. */
function approvedCard() {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  seedAgent(ws.id, { display_name: "Writer", department_id: "content" });
  seedRepository(ws.id, "acme/app");
  seedApproval(ws.id, {
    pattern: `${SUBSCRIPTION_RAISED_BY}:product_changed:content:v-1`,
    raised_by: SUBSCRIPTION_RAISED_BY,
    kind: "judgment",
    options: ["approve", "deny"],
    answered: true,
    answer: "approve",
    answered_by: "human",
    answered_at: new Date().toISOString(),
    proposal: {
      kind: "department_subscription",
      department_id: "content",
      on_delta: "product_changed",
      subject_id: "v-1",
      title: "Write up v-1",
      goal: "Document verdict v-1",
    },
  });
  return ws;
}

/** A content subscription and one engineering PASS that lands after the first
 *  tick, so the next tick has a delta to PROPOSE. */
async function subscribedWithVerdict() {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  const eng = seedAgent(ws.id, { display_name: "Eng", department_id: "engineering" });
  seedAgent(ws.id, { display_name: "Writer", department_id: "content" });
  const sub = await call({
    action: "department_subscription_create",
    workspace_id: ws.id,
    on_delta: "product_changed",
    department_id: "content",
    title_template: "Write up {{subject_id}}",
    goal_template: "Document verdict {{subject_id}} on mission {{mission_id}}",
  });
  if (sub.status !== 200) throw new Error(`subscription create failed: ${sub.text.slice(0, 200)}`);
  await call({ action: "advance", workspace_id: ws.id });
  const m = seedMission(ws.id, { status: "completed", agent_id: eng.id, title: "eng 0" });
  await sr.from("verdicts").insert({
    workspace_id: ws.id, mission_id: m.id, verdict: "PASS", attempt: 1, evidence: [],
    head_authenticated: true, created_at: new Date().toISOString(),
  });
  return ws;
}

/* ── the arms ───────────────────────────────────────────────────────────── */

const refusalWhy = (list, reason) => (Array.isArray(list) ? list : []).find((r) => r?.reason === reason)?.why ?? null;

const ARMS = {
  admit_read_error: {
    setup: approvedCard, mode: "error", table: "approvals",
    when: (t) => t.op === "select" && t.eq.answered_by === "human",
    field: (tw) => tw?.admit_error,
  },
  admit_read_throw: {
    setup: approvedCard, mode: "throw", table: "approvals",
    when: (t) => t.op === "select" && t.eq.answered_by === "human",
    field: (tw) => tw?.admit_error,
  },
  admit_refused_read_error: {
    setup: approvedCard, mode: "error", table: "approvals",
    when: (t) => t.op === "select" && t.select === "id, pattern, answered, answered_by, answer, objective_id",
    field: (tw) => tw?.admit_refused_error,
  },
  admit_refused_read_throw: {
    setup: approvedCard, mode: "throw", table: "approvals",
    when: (t) => t.op === "select" && t.select === "id, pattern, answered, answered_by, answer, objective_id",
    field: (tw) => tw?.admit_refused_error,
  },
  objective_create_error: {
    setup: approvedCard, mode: "error", table: "objectives",
    when: (t) => t.op === "insert",
    field: (tw) => refusalWhy(tw?.admit_refused, "objective_create_failed"),
  },
  link_write_error: {
    setup: approvedCard, mode: "error", table: "approvals",
    when: (t) => t.op === "update" && t.payload && "objective_id" in t.payload,
    field: (tw) => refusalWhy(tw?.admit_refused, "link_write_failed"),
  },
  fold_read_error: {
    setup: plain, mode: "error", table: "company_maps",
    when: (t) => t.op === "select" && t.select === "id, repository_id, created_at",
    field: (tw) => tw?.error,
  },
  snapshot_read_error: {
    setup: plain, mode: "error", table: "twin_snapshots",
    when: (t) => t.op === "select" && t.select === "seq, digest, state",
    field: (tw) => tw?.error,
  },
  snapshot_write_error: {
    setup: plain, mode: "error", table: "twin_snapshots",
    when: (t) => t.op === "insert",
    field: (tw) => tw?.error,
  },
  fold_throw: {
    setup: plain, mode: "throw", table: "twin_snapshots",
    when: (t) => t.op === "select" && t.select === "seq, digest, state",
    field: (tw) => tw?.error,
  },
  replay_read_error: {
    setup: plain, mode: "error", table: "twin_snapshots",
    when: (t) => t.op === "select" && t.select === "seq, deltas, computed_at",
    field: (tw) => tw?.replay_status,
  },
  replay_read_throw: {
    setup: plain, mode: "throw", table: "twin_snapshots",
    when: (t) => t.op === "select" && t.select === "seq, deltas, computed_at",
    field: (tw) => tw?.replay_status,
  },
  subscriptions_read_error: {
    setup: subscribedWithVerdict, mode: "error", table: "department_subscriptions",
    when: (t) => t.op === "select" && String(t.select || "").startsWith("id, on_delta"),
    field: (tw) => tw?.subscriptions_status,
  },
  propose_throw: {
    setup: subscribedWithVerdict, mode: "throw", table: "department_subscriptions",
    when: (t) => t.op === "select" && String(t.select || "").startsWith("id, on_delta"),
    field: (tw) => tw?.propose_error,
  },
  card_insert_error: {
    setup: subscribedWithVerdict, mode: "error", table: "approvals",
    when: (t) => t.op === "insert" && t.payload?.raised_by === SUBSCRIPTION_RAISED_BY,
    field: (tw) => refusalWhy(tw?.propose_skipped, "approval_create_failed"),
  },
  /* The replay's "which were already asked" read runs only when an earlier
   * snapshot holds a delta this tick did not fold: the card is raised on one
   * tick, and the next (unchanged) tick replays it. */
  replay_asked_read_error: {
    setup: async () => {
      const ws = await subscribedWithVerdict();
      await call({ action: "advance", workspace_id: ws.id });
      return ws;
    },
    mode: "error", table: "approvals",
    when: (t) => t.op === "select" && t.select === "pattern" && t.eq.raised_by === SUBSCRIPTION_RAISED_BY,
    field: (tw) => tw?.replay_status,
  },
};

const results = {};
for (const [arm, spec] of Object.entries(ARMS)) {
  const ws = await spec.setup();
  const marker = `TWINMARK_${arm}`;
  fault = { table: spec.table, when: spec.when, mode: spec.mode, marker };
  let r;
  try {
    r = await call({ action: "advance", workspace_id: ws.id });
  } finally {
    fault = null;
  }
  const value = spec.field(r.body?.twin);
  results[arm] = {
    status: r.status,
    field: value == null ? null : String(value).slice(0, 300),
    marker_in_body: r.text.includes(marker),
    marker_in_log: r.log.some((l) => l.includes(marker)),
  };
}

console.log(JSON.stringify(results));
