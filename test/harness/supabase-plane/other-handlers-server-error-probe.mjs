/**
 * WHAT A CLIENT IS TOLD WHEN A QUERY FAILS — in the four handlers beside
 * `workspace`: `verify`, `answer`, `notify` and `stripe-webhook`, executed
 * unmodified with `Deno.serve` intercepted and one table made to fail in the
 * shape PostgREST fails (a message naming a relation, a column, a
 * constraint). `server-error-probe.mjs` is the same probe for `workspace`.
 *
 * A PROBE: prints one JSON object of named results and exits 0 when every
 * call completed; a throw is a harness failure (exit 1), which the calling
 * test reads as NOT_MEASURED, never as a quiet pass.
 *
 *   deno run -A test/harness/supabase-plane/other-handlers-server-error-probe.mjs
 *
 * Every failing call carries the planted MARKER in its database sentence. The
 * caller asserts the marker reaches the function log (stderr, captured here)
 * and never the response body. Each case records a CONTROL call with nothing
 * failing, so a 500 cannot pass by being the only answer the action gives.
 */
import {
  createClient, grantSkill, resetSupabaseFake, seedAgent, seedApproval, seedMission, seedObjective, seedSkill,
  seedWorkspace,
} from "./supabase-fake.js";
import { hashCliToken } from "../../../supabase/functions/_shared/cli-token.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);
const MARKER = "tbl_secret_marker_5e1c";

globalThis.fetch = (...args) => { throw new Error(`other-handlers-server-error-probe: unexpected real fetch — ${args[0]}`); };

const H = new Map();
const realServe = Deno.serve;
for (const name of ["verify", "answer", "notify", "stripe-webhook", "report"]) {
  const captured = [];
  Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
  await import(new URL(`functions/${name}/index.ts`, ROOT).href + "?v=other-handlers-server-error-probe");
  Deno.serve = realServe;
  if (!captured.length) throw new Error(`${name} never called Deno.serve`);
  H.set(name, captured[0]);
}

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");
const WEBHOOK_SECRET = "whsec_" + "probe_not_a_real_secret";
Deno.env.set("STRIPE_WEBHOOK_SECRET", WEBHOOK_SECRET);

/* ── the log, captured ──────────────────────────────────────────────────── */
const logged = [];
const realError = console.error;
const realLog = console.log;
console.error = (...args) => { logged.push(args.map(String).join(" ")); };

/* ── the failing-table wrapper (same shape as server-error-probe.mjs) ───── */
const client = createClient();
const realFrom = client.from;
let failing = null; // { table, mode: "error" | "throw" }
const pgError = (table) => ({
  code: "23505",
  message: `duplicate key value violates unique constraint "${table}_${MARKER}_key" on relation "public.${table}"`,
  details: `Key (workspace_id, ${MARKER})=(x) already exists.`,
  hint: null,
});
client.from = (name) => {
  if (failing && failing.table === name && failing.mode === "throw") {
    throw new Error(`column ${name}.${MARKER} does not exist`);
  }
  const b = realFrom(name);
  if (!failing || failing.table !== name) return b;
  b.then = (ok, ko) => Promise.resolve({ data: null, error: pgError(name) }).then(ok, ko);
  b.maybeSingle = async () => ({ data: null, error: pgError(name) });
  return b;
};

const OWNER = "founder@example.com";
const RAW_CLI_TOKEN = "stwin_other_handlers_probe_0001";

async function sign(payload) {
  const ts = Math.floor(Date.now() / 1000);
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(WEBHOOK_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${ts}.${payload}`));
  return `t=${ts},v1=${[...new Uint8Array(sig)].map((x) => x.toString(16).padStart(2, "0")).join("")}`;
}

const call = async (fn, body, bearer) => {
  const raw = JSON.stringify(body ?? {});
  const headers = { "content-type": "application/json" };
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  if (fn === "stripe-webhook") headers["stripe-signature"] = await sign(raw);
  const res = await H.get(fn)(new Request(`http://fn/${fn}`, { method: "POST", headers, body: raw }));
  return { status: res.status, text: await res.text() };
};

/** A fresh company: one owner, a CLI token, one running mission, one open
 * operational approval about it, one achieved objective. */
async function fresh() {
  resetSupabaseFake();
  const ws = seedWorkspace({
    owner_email: OWNER, member_emails: [OWNER], plan: "founder",
    cli_token_hash: await hashCliToken(RAW_CLI_TOKEN),
  });
  const mission = seedMission(ws.id, { status: "running" });
  const approval = seedApproval(ws.id, {
    kind: "operational", risk: "low", question: "Continue?", answered: false, mission_id: mission.id,
  });
  const objective = seedObjective(ws.id, { status: "achieved", outcome_evidence: { verdict: "PASS" } });
  return { ws, mission, approval, objective };
}

/** One site: the control call, then the same call with `failure` set. */
async function site(name, fn, bodyFor, bearer, failure) {
  let ids = await fresh();
  failing = null;
  const control = await call(fn, bodyFor(ids), bearer);
  ids = await fresh();
  const before = logged.length;
  failing = failure;
  const failed = await call(fn, bodyFor(ids), bearer);
  failing = null;
  return {
    [name]: {
      control: { status: control.status, text: control.text },
      failed: { status: failed.status, text: failed.text },
      log: logged.slice(before),
    },
  };
}

const results = { marker: MARKER };
const put = (o) => Object.assign(results, o);

/* verify — the mission read, and the catch-all (a query that THROWS). */
put(await site("verify_mission_read", "verify", ({ mission }) => ({ mission_id: mission.id }), RAW_CLI_TOKEN,
  { table: "missions", mode: "error" }));
put(await site("verify_catch_all", "verify", ({ mission }) => ({ mission_id: mission.id }), RAW_CLI_TOKEN,
  { table: "missions", mode: "throw" }));

/* answer — the approval read, and the lease release that runs AFTER the
 * answer is recorded (a 200 whose `lease_release_error` used to carry the
 * database's sentence). */
put(await site("answer_approval_read", "answer", ({ approval }) => ({ approval_id: approval.id, answer: "approve" }), OWNER,
  { table: "approvals", mode: "error" }));
put(await site("answer_lease_release", "answer", ({ approval }) => ({ approval_id: approval.id, answer: "approve" }), OWNER,
  { table: "missions", mode: "error" }));
put(await site("answer_catch_all", "answer", ({ approval }) => ({ approval_id: approval.id, answer: "approve" }), OWNER,
  { table: "approvals", mode: "throw" }));

/* notify — both reads, and the catch-all. */
put(await site("notify_send", "notify", ({ approval }) => ({ action: "send", approval_id: approval.id }), OWNER,
  { table: "approvals", mode: "error" }));
put(await site("notify_send_objective", "notify", ({ objective }) => ({ action: "send_objective", objective_id: objective.id }), OWNER,
  { table: "objectives", mode: "error" }));
put(await site("notify_catch_all", "notify", ({ approval }) => ({ action: "send", approval_id: approval.id }), OWNER,
  { table: "approvals", mode: "throw" }));

/* notify — the push_subscriptions read INSIDE the fan-out (audit F114). The
 * read happens only when push is configured, so VAPID is set for these two
 * sites alone, and the approval is a judgment card (an operational one is
 * withheld before any read). Placeholder values: nothing is ever sent. */
const VAPID = { VAPID_PUBLIC_KEY: "probe-public-key", VAPID_PRIVATE_KEY: "probe-private-key", VAPID_SUBJECT: "mailto:probe@example.com" };
for (const [k, v] of Object.entries(VAPID)) Deno.env.set(k, v);
const judgmentCard = ({ ws }) => ({
  action: "send",
  approval_id: seedApproval(ws.id, { kind: "judgment", risk: "medium", question: "Ship it?", answered: false }).id,
});
put(await site("notify_send_push_read", "notify", judgmentCard, OWNER, { table: "push_subscriptions", mode: "error" }));
put(await site("notify_send_push_read_threw", "notify", judgmentCard, OWNER, { table: "push_subscriptions", mode: "throw" }));
for (const k of Object.keys(VAPID)) Deno.env.delete(k);

/* report — the worker door (audit F116): the pending queue read, the
 * environments read a machine_id triggers (it used to THROW a message-bearing
 * Error into the catch-all), and a claim's by-id mission read (a 503 refusal
 * whose `detail` carried the sentence). */
const pendingBody = () => ({ action: "pending", machine_id: "mac-probe", repo: "acme/app", tools: ["cli://claude-code"] });
put(await site("report_pending_read", "report", pendingBody, RAW_CLI_TOKEN, { table: "missions", mode: "error" }));
put(await site("report_environment_read", "report", pendingBody, RAW_CLI_TOKEN, { table: "environments", mode: "error" }));
put(await site("report_claim_mission_read", "report", ({ mission }) => ({
  action: "claim", mission_id: mission.id, machine_id: "mac-probe", tools: ["cli://claude-code"],
}), RAW_CLI_TOKEN, { table: "missions", mode: "error" }));

/* report — the employee grant's best-effort writes (rework of audit F116).
 * `recorded.errors` on start AND claim is copied out of
 * `_shared/employee-grant.ts`, whose `writeFailure` put the database's
 * sentence there. The call still succeeds (200): the mission exists and the
 * lease is taken, so the failure is REPORTED — as the table and a fixed word.
 * `mission_steps` failing reaches the grant step's seq read; `skill_carries`
 * failing needs an employee holding a skill, seeded per call. */
const withSkilledAgent = (ws) => {
  const agent = seedAgent(ws.id, { display_name: "Ada", role_title: "Staff Engineer" });
  const skill = seedSkill(ws.id, { slug: "probe-skill", title: "Probe", trigger: "probe work", body: "Probe.", version: 1 });
  grantSkill(ws.id, agent.id, skill.id);
  return agent.id;
};
put(await site("report_start_grant_steps", "report", () => ({ action: "start", goal: "grant probe: start" }),
  RAW_CLI_TOKEN, { table: "mission_steps", mode: "error" }));
put(await site("report_claim_grant_steps", "report", ({ mission }) => ({
  action: "claim", mission_id: mission.id, machine_id: "mac-probe", repo: mission.repo, tools: ["cli://claude-code"],
}), RAW_CLI_TOKEN, { table: "mission_steps", mode: "error" }));
put(await site("report_start_grant_carriage", "report", ({ ws }) => ({
  action: "start", goal: "grant probe: carriage", agent_id: withSkilledAgent(ws),
}), RAW_CLI_TOKEN, { table: "skill_carries", mode: "error" }));

/* stripe-webhook — a signed cancellation naming its workspace; the workspace
 * lookup fails. Stripe's delivery log is a client like any other. */
const cancellation = ({ ws }) => ({
  id: `evt_probe_${crypto.randomUUID()}`,
  type: "customer.subscription.deleted",
  created: Math.floor(Date.now() / 1000),
  data: { object: { id: "sub_probe", status: "canceled", metadata: { workspace_id: ws.id } } },
});
put(await site("stripe_workspace_lookup", "stripe-webhook", cancellation, null, { table: "workspaces", mode: "error" }));

console.error = realError;
realLog(JSON.stringify(results));
