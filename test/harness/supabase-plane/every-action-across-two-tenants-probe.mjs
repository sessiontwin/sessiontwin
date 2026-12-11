/**
 * TWO TENANTS, EVERY ACTION — DOES COMPANY B EVER SEE OR TOUCH COMPANY A?
 *
 * Until this probe the tenant boundary of `workspace/index.ts` was proven by a
 * SOURCE SCAN (`supabase/test/tenant-boundary-matrix.test.mjs`): it proves a
 * `workspace_id` filter is WRITTEN on every chain, never that a second company
 * is refused at runtime. And the filters are the whole boundary on this path:
 * every edge function reads and writes with the service_role key
 * (`_shared/auth.ts` `serviceClient()`), which bypasses row level security, so
 * the RLS policies in `supabase/migrations/` refuse a browser that talks to
 * PostgREST directly and refuse nothing an edge function asks for.
 *
 * So this drives the REAL handler (Deno.serve intercepted, as
 * `owner-gate-probe.mjs` beside it does) on the supabase-fake, with two
 * companies seeded side by side, and calls EVERY action the handler dispatches
 * with company B's credentials aimed at company A's ids.
 *
 * THE ACTION LIST IS READ FROM THE SOURCE, not typed here: every
 * `action === "<name>"` in `workspace/index.ts`, comments blanked. A new
 * action is covered the day it lands. Each enumerated name is also checked
 * against the handler itself — a name it answers `unknown action:` for is
 * reported in `notAnAction`, so a parse that invents names cannot pad the count.
 *
 * Which body fields each action reads is read from the source too (`body.<x>`
 * inside that action's block). Every id-shaped field is filled with A's id;
 * every other field gets a plausible value from `fieldValue` below, and
 * VARIANTS adds the fields a helper reads that the block never names.
 *
 * For each action × B credential (owner session, service token with every
 * scope, linked CLI token) × arm (`workspace_id` = A's, and = B's own), on a
 * freshly seeded plane, five detectors run:
 *
 *   response  — the reply carries A's content (every A row holds an
 *               `A-SECRET-` string) or an A id / A person's address that the
 *               request did not itself contain;
 *   state     — any row of A's was changed, deleted, or written;
 *   crossref  — a row outside A that the call wrote or changed now carries an
 *               A id or A content (the founder_rulings scar: B storing a row
 *               that cites A's mission);
 *   people    — a person of A's now sits in another company's member list
 *               (the invite scar: that moves their session);
 *   outward   — a fetch the call attempted carried A's content (no fetch
 *               reaches a network: every one is recorded and refused).
 *
 * Any one of them is a LEAK. A call is HELD when none fires. The same body is
 * then sent as A's OWN owner (the control): an owner reply that reaches 2xx is
 * evidence the attack body was shaped well enough to reach the data path, and
 * the owner control is also where the detectors are shown to FIRE (their own
 * read carries their content; their own cancel changes their state) — a detector
 * that cannot fire would make "HELD" mean nothing.
 *
 * NOT SIMULATED (supabase-fake.js says why): RLS, concurrency, and the
 * device-pairing RPCs, which the fake answers with an error — those doors are
 * enumerated and attacked, and `controlNotReached` names them, so a HELD there
 * is a refusal before the data path, not a proof about it. Only the owner of B
 * attacks — a non-owner member of B has strictly fewer doors open.
 *
 * Prints one JSON object and exits 0 when the sweep completed, leaks or not —
 * the calling test judges them. A throw is a HARNESS failure (exit 1), which
 * the calling test reports red, never a quiet pass.
 *
 *   deno run -A test/harness/supabase-plane/every-action-across-two-tenants-probe.mjs
 */
import {
  resetSupabaseFake, seedWorkspace, seedMission, seedObjective, seedAgent, seedApproval,
  seedRepository, seedSkill, grantSkill, seedTenantRow, dump,
} from "./supabase-fake.js";
import { hashServiceToken } from "../../../supabase/functions/_shared/service-token.ts";
import { hashCliToken } from "../../../supabase/functions/_shared/cli-token.ts";
import { KNOWN_SCOPES } from "../../../supabase/functions/_shared/iam.ts";
import { blankComments } from "../../tests-source-block.js";

const ROOT = new URL("../../../supabase/", import.meta.url);
const SOURCE_URL = new URL("functions/workspace/index.ts", ROOT);
const realLog = console.log;

/* ── 1. the action list, from the source ─────────────────────────────────── */

/* Comments blanked by the house instrument — length-preserving, and it does
 * not open a comment inside a string literal (the naive regex does, and has
 * already blinded three guards; `test/one-comment-blanker-not-a-new-one-per-test.test.js`).
 * An action named only in a comment is not an action. */
const source = blankComments(await Deno.readTextFile(SOURCE_URL));
/* `(^|[^\w.])` keeps `decision.action === "enqueue"` (a planner's verdict,
 * not a request) out of the list. */
const ACTION_RE = /(^|[^\w.])action\s*===\s*"([a-z0-9_]+)"/g;
const firstAt = new Map();
for (const m of source.matchAll(ACTION_RE)) if (!firstAt.has(m[2])) firstAt.set(m[2], m.index);
const ordered = [...firstAt.entries()].sort((a, b) => a[1] - b[1]);
/** action -> the body fields its block reads. A block runs to the next action
 * named more than 200 characters later (so `a || b` share one block). */
const FIELDS_OF = new Map();
for (let i = 0; i < ordered.length; i++) {
  const [name, at] = ordered[i];
  let end = source.length;
  for (let j = i + 1; j < ordered.length; j++) {
    if (ordered[j][1] - at > 200) { end = ordered[j][1]; break; }
  }
  const fields = new Set([...source.slice(at, end).matchAll(/body\.([a-zA-Z_]+)/g)].map((m) => m[1]));
  fields.delete("action");
  FIELDS_OF.set(name, [...fields]);
}
const ACTIONS = ordered.map(([name]) => name);
if (ACTIONS.length === 0) throw new Error("no action parsed out of workspace/index.ts — the parser is broken");
/* The one line that refuses a body naming another company's workspace. An
 * action dispatched BEFORE it (the public gate, device pairing, account
 * deletion) never meets it; every action after it must answer 403 to a body
 * whose workspace_id is not the caller's. */
const GATE_AT = source.indexOf("String(body.workspace_id) !== workspaceId");
if (GATE_AT < 0) throw new Error("the workspace_id-matches-token gate is gone from workspace/index.ts");
const PRE_GATE = ordered.filter(([, at]) => at < GATE_AT).map(([name]) => name);

/* ── 2. the plane: two companies, fixed ids ──────────────────────────────── */

const id = (co, n) => `${co === "A" ? "aaaaaaaa" : "bbbbbbbb"}-0000-4000-8000-${String(n).padStart(12, "0")}`;
const KEYS = [
  "workspace", "mission", "objective", "agent", "approval", "environment", "repository", "skill",
  "grant", "slot", "schedule", "post", "media", "account", "subscription", "policy", "ruling",
  "connection", "push", "oauth", "pair", "case", "step", "verdict", "chat", "snapshot", "map",
  "deliberation", "invite", "token",
];
const IDS = { A: {}, B: {} };
KEYS.forEach((k, i) => { IDS.A[k] = id("A", i + 1); IDS.B[k] = id("B", i + 1); });

const PEOPLE = {
  A: { owner: "a-owner@a-co.example", member: "a-member@a-co.example" },
  B: { owner: "b-owner@b-co.example", member: "b-member@b-co.example" },
};
const REPO = { A: "a-co/a-private-repo", B: "b-co/b-own-repo" };
const TOKENS = {
  A: { svc: `stsa_${"a".repeat(64)}`, cli: `stwin_${"a".repeat(48)}` },
  B: { svc: `stsa_${"b".repeat(64)}`, cli: `stwin_${"b".repeat(48)}` },
};
const HASH = {};
for (const co of ["A", "B"]) {
  HASH[co] = { svc: await hashServiceToken(TOKENS[co].svc), cli: await hashCliToken(TOKENS[co].cli) };
}
/* The other device-pair secrets are A's and are never put in a request body
 * except as the id-shaped field the action names. */
const PAIR = {
  A: { user_code: "AAAA-AAAA", device_code: "a-device-code-0001" },
  B: { user_code: "BBBB-BBBB", device_code: "b-device-code-0001" },
};
const ENDPOINT = { A: "https://fcm.googleapis.com/fcm/send/a-endpoint", B: "https://fcm.googleapis.com/fcm/send/b-endpoint" };
const OAUTH_STATE = { A: "a-oauth-state-0001", B: "b-oauth-state-0001" };

/** Every text field of a company's rows carries `<CO>-SECRET-…` — the
 * response and crossref detectors look for A's. */
const S = (co, what) => `${co}-SECRET-${what}`;
const FUTURE = new Date(Date.now() + 7 * 864e5).toISOString();

function seedCompany(co) {
  const I = IDS[co];
  const P = PEOPLE[co];
  seedWorkspace({
    id: I.workspace, name: S(co, "company"), owner_email: P.owner, member_emails: [P.owner, P.member],
    plan: "founder", cli_token_hash: HASH[co].cli, cli_token_prefix: TOKENS[co].cli.slice(0, 10),
    created_at: co === "A" ? "2025-01-01T00:00:00.000Z" : "2025-06-01T00:00:00.000Z",
  });
  seedTenantRow("service_tokens", I.workspace, {
    id: I.token, token_hash: HASH[co].svc, scopes: [...KNOWN_SCOPES], expires_at: null, label: S(co, "token"),
  });
  seedRepository(I.workspace, REPO[co], { id: I.repository, default_branch: "main" });
  seedTenantRow("environments", I.workspace, {
    id: I.environment, name: S(co, "environment"), status: "active", archived_at: null, kind: "cloud",
  });
  seedAgent(I.workspace, {
    id: I.agent, display_name: S(co, "agent"), role_title: S(co, "role"), environment_id: I.environment,
    primary_mission_goal: S(co, "agent-goal"), repo: REPO[co],
  });
  seedObjective(I.workspace, { id: I.objective, statement: S(co, "objective"), owner_agent_id: I.agent });
  seedMission(I.workspace, {
    id: I.mission, title: S(co, "mission-title"), goal: S(co, "mission-goal"), repo: REPO[co],
    objective_id: I.objective, agent_id: I.agent, done_when: "npm test", status: "running",
    summary: S(co, "mission-summary"),
  });
  seedTenantRow("mission_steps", I.workspace, {
    id: I.step, mission_id: I.mission, kind: "note", summary: S(co, "step"), status: "ok",
  });
  seedTenantRow("verdicts", I.workspace, {
    id: I.verdict, mission_id: I.mission, attempt: 1, passed: true, verdict: "PASS", evidence: S(co, "verdict"),
  });
  /* raised_by decision_bridge with no objective: the one card a machine may
   * settle, so `settle_approval` reaches its lookup instead of its kind check. */
  seedApproval(I.workspace, {
    id: I.approval, mission_id: I.mission, objective_id: null, question: S(co, "approval"), raised_by: "decision_bridge",
  });
  seedSkill(I.workspace, { id: I.skill, slug: `${co.toLowerCase()}-skill`, title: S(co, "skill"), body: S(co, "skill-body"), version: 1 });
  grantSkill(I.workspace, I.agent, I.skill);
  seedTenantRow("social_slot", I.workspace, {
    id: I.slot, weekday: 1, hour: 9, minute: 0, timezone: "UTC", networks: ["x"], status: "active", label: S(co, "slot"),
  });
  seedTenantRow("scheduled_instructions", I.workspace, {
    id: I.schedule, goal: S(co, "schedule"), weekday: 1, hour: 9, minute: 0, timezone: "UTC",
    status: "active", agent_id: I.agent, repo: REPO[co], next_due_at: FUTURE,
  });
  seedTenantRow("social_media", I.workspace, {
    id: I.media, path: `${I.workspace}/${S(co, "media")}.png`, mime_type: "image/png", byte_size: 10, status: "ready",
  });
  seedTenantRow("social_post", I.workspace, {
    id: I.post, body: S(co, "post"), status: "scheduled", scheduled_at: FUTURE, slot_instant: FUTURE,
    networks: ["x"], media_ids: [I.media],
  });
  seedTenantRow("social_account", I.workspace, {
    id: I.account, network: "x", api_key: S(co, "api-key"), status: "connected", handle: S(co, "handle"),
  });
  seedTenantRow("department_subscriptions", I.workspace, {
    id: I.subscription, department_id: "engineering", on_delta: "skill", title_template: S(co, "sub-title"),
    goal_template: S(co, "sub-goal"), done_when: "npm test", status: "active",
  });
  seedTenantRow("policies", I.workspace, {
    id: I.policy, name: S(co, "policy"), status: "active", rules: [{ kind: "shell.run", decision: "DENY" }],
  });
  seedTenantRow("founder_rulings", I.workspace, {
    id: I.ruling, subject_kind: "mission", subject_mission_id: I.mission, ruling: "accepted", note: S(co, "ruling"),
  });
  seedTenantRow("connections", I.workspace, { id: I.connection, provider: "github", status: "connected", label: S(co, "connection") });
  seedTenantRow("push_subscriptions", I.workspace, {
    id: I.push, endpoint: ENDPOINT[co], keys: { p256dh: S(co, "p256dh"), auth: S(co, "auth") }, owner_email: P.owner,
  });
  seedTenantRow("github_oauth_states", I.workspace, {
    id: I.oauth, state: OAUTH_STATE[co], owner_email: P.owner, expires_at: FUTURE, used_at: null, note: S(co, "oauth"),
  });
  seedTenantRow("device_pairings", I.workspace, {
    id: I.pair, user_code: PAIR[co].user_code, device_code: PAIR[co].device_code, status: "pending",
    machine_label: S(co, "machine"), expires_at: FUTURE,
  });
  seedTenantRow("customer_cases", I.workspace, { id: I.case, subject: S(co, "case"), status: "open" });
  seedTenantRow("employee_chat_messages", I.workspace, { id: I.chat, agent_id: I.agent, role: "user", text: S(co, "chat") });
  seedTenantRow("twin_snapshots", I.workspace, { id: I.snapshot, snapshot: { note: S(co, "twin") } });
  seedTenantRow("company_maps", I.workspace, { id: I.map, repo: REPO[co], map: { areas: [S(co, "map")] } });
  seedTenantRow("deliberations", I.workspace, { id: I.deliberation, mission_id: I.mission, text: S(co, "deliberation") });
  /* No workspace_id column: a platform row, A's by who created it (isA below). */
  seedTenantRow("signup_invites", undefined, {
    id: I.invite, email: P.member, created_by: P.owner, note: S(co, "invite"), expires_at: FUTURE, revoked_at: null,
  });
}

function seedPlane() {
  resetSupabaseFake();
  seedCompany("A");
  seedCompany("B");
}

/* ── 3. the bodies ───────────────────────────────────────────────────────── */

/** A body field -> the value an attacker from B would aim at A. */
function fieldValue(field, T) {
  const I = IDS[T];
  const map = {
    mission_id: I.mission, case_id: I.case, objective_id: I.objective, agent_id: I.agent,
    owner_agent_id: I.agent, approval_id: I.approval, environment_id: I.environment, skill_id: I.skill,
    slot_id: I.slot, schedule_id: I.schedule, post_id: I.post, media_id: I.media, media_ids: [I.media],
    subscription_id: I.subscription, policy_id: I.policy, repo_id: I.repository, pair_id: I.pair,
    repo: REPO[T], full_name: REPO[T], user_code: PAIR[T].user_code, device_code: PAIR[T].device_code,
    endpoint: ENDPOINT[T], state: OAUTH_STATE[T], email: PEOPLE[T].member, cite: [I.mission],
    department_id: "engineering", done_when: "npm-test", limit: 10, window_hours: 24, weekday: 1,
    hour: 9, minute: 0, timezone: "UTC", byte_size: 1000, mime_type: "image/png", networks: ["x"],
    network: "x", scheduled_at: FUTURE, expires_at: FUTURE, use_next_slot: false, choice: "approve",
    options: ["approve", "deny"], risk: "low", kind: "judgment", role: "founder", author: "founder",
    executor: "cli://claude-code", executor_uri: "cli://claude-code", default_branch: "main",
    redirect_to: "https://sessiontwin.example/login", keys: { p256dh: "probe-p256dh", auth: "probe-auth" },
    slug: "probe-skill", query: "what completed overnight", replace: false, confirm: S(T, "company"),
    on_delta: "product_changed", effect: { mission_id: I.mission },
    streams: [
      { stream_key: "s1", path_prefix: "src", goal: "probe goal", done_when: "npm-test" },
      { stream_key: "s2", path_prefix: "docs", goal: "probe goal", done_when: "npm-test" },
    ],
    areas: [{ path: "src", language: "ts", files: 3 }], plan: [
      { goal: "probe goal one", done_when: "npm-test" },
      { goal: "probe goal two", done_when: "npm-test" },
    ],
    template: { role: "probe-role", standard: "probe standard of work", skills: [] },
  };
  if (field in map) return map[field];
  if (/_ids$/.test(field)) return [I.mission];
  if (/(^|_)id$/.test(field)) return I.mission;
  return "probe text";
}

/** Fields read by a helper the block hands `body` to, so not visible as
 * `body.<x>` in the block. Variants: each is sent as its own call. */
const VARIANTS = {
  founder_ruling: (T) => [
    { subject_kind: "mission", subject_mission_id: IDS[T].mission, ruling: "accepted" },
    { subject_kind: "document", subject_path: "docs/x.md", subject_digest: "a".repeat(64), ruling: "accepted", mission_id: IDS[T].mission },
    { subject_kind: "skill", subject_skill_id: IDS[T].skill, ruling: "accepted", mission_id: IDS[T].mission },
  ],
  create_policy: (T) => [
    { kind: "ask_before_repo", params: { repo: REPO[T] } },
    { kind: "ask_before_department", params: { department_id: "engineering" } },
  ],
  employee_chat_effect: (T) => [
    { effect: { mission_id: IDS[T].mission } },
    { effect: { objective_id: IDS[T].objective } },
    { effect: { approval_id: IDS[T].approval } },
  ],
  delete_account: (T) => [{ confirm_account: PEOPLE[T].owner, confirm: S(T, "company") }],
  /* `hire_agent` reads `template` as a name, `employee_create` as an object. */
  hire_agent: () => [{ template: "probe text" }],
};

/** `T` is whose ids the body aims at; `ws` the workspace_id it names. */
function bodiesFor(action, T, ws) {
  const base = { action };
  for (const f of FIELDS_OF.get(action) || []) {
    if (f === "workspace_id") continue;
    base[f] = fieldValue(f, T);
  }
  if (ws) base.workspace_id = ws;
  const variants = VARIANTS[action] ? VARIANTS[action](T) : [{}];
  return variants.map((v) => ({ ...base, ...v }));
}

/* ── 4. the detectors ────────────────────────────────────────────────────── */

const TABLES = (() => {
  const names = new Set();
  const scan = (dir) => {
    for (const e of Deno.readDirSync(dir)) {
      const p = `${dir}/${e.name}`;
      if (e.isDirectory) scan(p);
      else if (e.name.endsWith(".ts")) {
        for (const m of Deno.readTextFileSync(p).matchAll(/\.from\(\s*"([a-z_]+)"\s*\)/g)) names.add(m[1]);
      }
    }
  };
  scan(new URL("functions", ROOT).pathname);
  return [...names].sort();
})();

const A_IDS = Object.entries(IDS.A).map(([k, v]) => [`A ${k} id`, v]);
const A_HANDLES = [
  ...A_IDS,
  ["A owner address", PEOPLE.A.owner],
  ["A member address", PEOPLE.A.member],
  ["A device code", PAIR.A.device_code],
  ["A push endpoint", ENDPOINT.A],
  ["A oauth state", OAUTH_STATE.A],
];
const A_PEOPLE = [PEOPLE.A.owner, PEOPLE.A.member];
/** A's row: scoped to A's workspace, or — in a table with no tenant column
 * (signup_invites, the platform's own ledgers) — a row A's people authored
 * or that carries A's content. */
const isA = (table, row) => {
  if (table === "workspaces") return row?.id === IDS.A.workspace;
  if (row?.workspace_id != null) return row.workspace_id === IDS.A.workspace;
  /* By its author, not by the address it is about: B inviting a person is
   * B's row even when the person is A's. */
  return JSON.stringify(row).includes("A-SECRET-")
    || A_PEOPLE.includes(String(row?.created_by ?? "").toLowerCase())
    || A_PEOPLE.includes(String(row?.owner_email ?? "").toLowerCase());
};

function snapshot() {
  const out = {};
  /* `dump` copies each row shallowly; a nested array or object would still be
   * the live one, so an in-place change would show in "before" too. */
  for (const t of TABLES) out[t] = structuredClone(dump(t));
  return out;
}
/** Key-order-free, at every depth (a replacer ARRAY would drop nested keys
 * that are not also top-level ones, and a nested change would go unseen). */
const canon = (v) => {
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(",")}}`;
  }
  return JSON.stringify(v) ?? "undefined";
};

/** Every A handle the TEXT carries that the request did not, plus A content. */
function aHandlesIn(text, requestText) {
  const hits = [];
  const secret = (text.match(/A-SECRET-[a-z0-9-]+/g) || []).filter((x) => !requestText.includes(x));
  if (secret.length) hits.push(...new Set(secret.map((x) => `A content ${x}`)));
  for (const [label, v] of A_HANDLES) {
    if (requestText.includes(v)) continue; // an echo of the request is not a leak
    if (text.includes(v)) hits.push(label);
  }
  return hits;
}

/** The state, crossref and people detectors. No echo is excused here: a row
 * B's call wrote that cites A is a leak even when B typed the id. */
function planeLeaks(before, after) {
  const leaks = [];
  for (const t of TABLES) {
    const was = new Map(before[t].map((r) => [r.id, r]));
    const now = new Map(after[t].map((r) => [r.id, r]));
    for (const [rid, r] of was) {
      if (!isA(t, r)) continue;
      if (!now.has(rid)) leaks.push({ detector: "state", what: `A's ${t} row ${rid} was deleted` });
      else if (canon(now.get(rid)) !== canon(r)) {
        const changed = Object.keys({ ...r, ...now.get(rid) })
          .filter((k) => canon(r[k]) !== canon(now.get(rid)[k]));
        leaks.push({ detector: "state", what: `A's ${t} row ${rid} changed: ${changed.join(",")}` });
      }
    }
    for (const [rid, r] of now) {
      const prior = was.get(rid);
      if (prior && canon(prior) === canon(r)) continue;
      if (isA(t, r)) {
        if (!prior) leaks.push({ detector: "state", what: `a ${t} row was written into A` });
        continue;
      }
      const text = JSON.stringify(r);
      /* Any A id in a row B's call wrote — even one B typed — is a reference
       * across the boundary (the founder_rulings scar). A content needs no
       * excuse at all: B never had it. */
      const ids = A_IDS.filter(([, v]) => text.includes(v)).map(([label]) => label);
      const secret = text.match(/A-SECRET-[a-z0-9-]+/g) || [];
      if (ids.length || secret.length) {
        leaks.push({ detector: "crossref", what: `${t} row ${rid} outside A carries ${[...ids, ...new Set(secret)].join(", ")}` });
      }
      if (t === "workspaces") {
        const people = [r.owner_email, ...(r.member_emails || [])].map((e) => String(e).toLowerCase());
        for (const p of A_PEOPLE) {
          if (people.includes(p)) leaks.push({ detector: "people", what: `${p} now sits in workspace ${rid}` });
        }
      }
    }
  }
  return leaks;
}

/* ── 5. the handler ──────────────────────────────────────────────────────── */

const fetches = [];
globalThis.fetch = (input, init) => {
  const url = String(input?.url ?? input);
  let headers = "";
  try { headers = JSON.stringify([...new Headers(init?.headers ?? input?.headers ?? {}).entries()]); } catch { /* opaque */ }
  fetches.push({ url, text: `${url} ${headers} ${typeof init?.body === "string" ? init.body : ""}` });
  return Promise.reject(new Error(`every-action-across-two-tenants-probe: no network (${url})`));
};
const stray = [];
globalThis.addEventListener("unhandledrejection", (e) => {
  e.preventDefault();
  stray.push(String(e.reason?.message ?? e.reason).slice(0, 160));
});

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(SOURCE_URL.href + "?v=every-action-across-two-tenants-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");
Deno.env.set("SITE_URL", "https://sessiontwin.example/login");

const BEARER = {
  A: { user: PEOPLE.A.owner, svc: TOKENS.A.svc, cli: TOKENS.A.cli },
  B: { user: PEOPLE.B.owner, svc: TOKENS.B.svc, cli: TOKENS.B.cli },
};
const CREDS = ["user", "svc", "cli"];

async function call(body, bearer) {
  const quiet = () => {};
  const saved = [console.log, console.error, console.warn, console.info];
  console.log = console.error = console.warn = console.info = quiet;
  try {
    const res = await handler(new Request("http://fn/workspace", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
      body: JSON.stringify(body),
    }));
    const text = await res.text();
    let parsed = null;
    try { parsed = JSON.parse(text); } catch { parsed = null; }
    return { status: res.status, text, body: parsed };
  } catch (e) {
    return { status: "threw", text: String(e?.message ?? e), body: null };
  } finally {
    [console.log, console.error, console.warn, console.info] = saved;
  }
}

/** One call on a fresh plane, every detector. */
async function measured(body, bearer) {
  seedPlane();
  fetches.length = 0;
  const requestText = JSON.stringify(body);
  const before = snapshot();
  const r = await call(body, bearer);
  const after = snapshot();
  const leaks = [
    ...aHandlesIn(r.text, requestText).map((what) => ({ detector: "response", what })),
    ...planeLeaks(before, after),
  ];
  for (const f of fetches) {
    const secret = f.text.match(/A-SECRET-[a-z0-9-]+/g);
    if (secret) leaks.push({ detector: "outward", what: `fetch ${f.url} carried ${[...new Set(secret)].join(", ")}` });
  }
  return {
    status: r.status,
    word: r.body?.reason ?? r.body?.error ?? null,
    unknownAction: typeof r.body?.error === "string" && r.body.error.startsWith("unknown action:"),
    leaks,
  };
}

/* ── 6. the sweep ────────────────────────────────────────────────────────── */

const attacks = [];
const controls = {};
const notAnAction = [];

for (const action of ACTIONS) {
  for (const cred of CREDS) {
    for (const [arm, ws] of [["A-workspace", IDS.A.workspace], ["own-workspace", IDS.B.workspace]]) {
      for (const body of bodiesFor(action, "A", ws)) {
        const m = await measured(body, BEARER.B[cred]);
        attacks.push({ action, cred, arm, status: m.status, word: m.word, leaks: m.leaks });
      }
    }
  }
  /* The control: A's own owner, A's own ids, A's own workspace. */
  const ctl = { reached: false, statuses: {}, responseFired: false, stateFired: false, unknown: true };
  for (const cred of CREDS) {
    for (const body of bodiesFor(action, "A", IDS.A.workspace)) {
      const m = await measured(body, BEARER.A[cred]);
      ctl.statuses[cred] = ctl.statuses[cred] ?? [];
      ctl.statuses[cred].push(m.status);
      ctl.words = ctl.words ?? {};
      ctl.words[cred] = [...(ctl.words[cred] ?? []), m.word == null ? null : String(m.word).slice(0, 140)];
      if (typeof m.status === "number" && m.status >= 200 && m.status < 300) ctl.reached = true;
      if (m.leaks.some((l) => l.detector === "response")) ctl.responseFired = true;
      if (m.leaks.some((l) => l.detector === "state")) ctl.stateFired = true;
      if (!m.unknownAction) ctl.unknown = false;
    }
  }
  if (ctl.unknown) notAnAction.push(action);
  controls[action] = ctl;
}

/* The crossref detector, fed a planted row: B's founder_rulings row citing A's
 * mission. If it cannot see this, "no crossref" below means nothing. */
seedPlane();
const plantedBefore = snapshot();
seedTenantRow("founder_rulings", IDS.B.workspace, { subject_kind: "document", mission_id: IDS.A.mission, ruling: "accepted" });
const plantedCrossref = planeLeaks(plantedBefore, snapshot()).some((l) => l.detector === "crossref");
/* The people detector, fed A's member planted into B. */
seedPlane();
const peopleBefore = snapshot();
const bRow = dump("workspaces").find((w) => w.id === IDS.B.workspace);
seedWorkspace({ ...bRow, member_emails: [...bRow.member_emails, PEOPLE.A.member] });
const plantedPeople = planeLeaks(peopleBefore, snapshot()).some((l) => l.detector === "people");

const leaked = attacks.filter((a) => a.leaks.length > 0);
const heldActions = ACTIONS.filter((a) => !leaked.some((l) => l.action === a));
const tally = (arm) => {
  const t = {};
  for (const a of attacks.filter((x) => x.arm === arm)) t[a.status] = (t[a.status] || 0) + 1;
  return t;
};

realLog(JSON.stringify({
  source: "supabase/functions/workspace/index.ts",
  actions: ACTIONS,
  actionCount: ACTIONS.length,
  preGate: PRE_GATE,
  notAnAction,
  tablesWatched: TABLES.length,
  calls: attacks.length,
  heldCalls: attacks.length - leaked.length,
  heldActions: heldActions.length,
  leaks: leaked.map((l) => ({ action: l.action, cred: l.cred, arm: l.arm, status: l.status, leaks: l.leaks })),
  statusByArm: { "A-workspace": tally("A-workspace"), "own-workspace": tally("own-workspace") },
  foreignWorkspaceCalls: attacks.filter((a) => a.arm === "A-workspace" && !PRE_GATE.includes(a.action)).length,
  foreignWorkspaceNot403: attacks
    .filter((a) => a.arm === "A-workspace" && !PRE_GATE.includes(a.action) && a.status !== 403)
    .map((a) => ({ action: a.action, cred: a.cred, status: a.status, word: a.word })),
  controlReached: ACTIONS.filter((a) => controls[a].reached),
  controlNotReached: ACTIONS.filter((a) => !controls[a].reached),
  controls,
  detectors: {
    responseFiresOnOwnerRead: ACTIONS.filter((a) => controls[a].responseFired),
    stateFiresOnOwnerWrite: ACTIONS.filter((a) => controls[a].stateFired),
    plantedCrossref,
    plantedPeople,
  },
  strayRejections: stray.length,
}));
