/**
 * TWO TENANTS, EVERY OTHER EDGE FUNCTION — AND A TEAMMATE AGAINST THEIR OWNER.
 *
 * `every-action-across-two-tenants-probe.mjs` drives `workspace/index.ts` only.
 * Seven more functions answer requests with the same service_role client
 * (`_shared/auth.ts` `serviceClient()`, which bypasses row level security), so
 * their own `workspace_id` filters are the whole tenant wall too, and until
 * this probe nothing called them as one company aimed at another's rows.
 *
 * THE FUNCTION LIST IS READ FROM THE DISK: every `supabase/functions/<name>/index.ts`
 * except `_shared`. `workspace` is the wave-1 probe's subject and is attacked
 * here only by the member arm below. A function added tomorrow is attacked the
 * day it lands — with its parsed actions and fields — and the calling test
 * names it, so it cannot be skipped quietly.
 *
 * THE ACTION LIST OF EACH FUNCTION IS READ FROM ITS SOURCE: every
 * `action === "<name>"`, comments blanked by the house blanker. A function with
 * no such comparison (answer, verify, stripe-webhook, health) is one door,
 * called with no `action`. Each name is checked against the handler — a name
 * it answers "unknown action" for lands in `notAnAction`, so a parse that
 * invents names cannot pad a count. The body fields an action reads are its
 * dispatch blocks' `body.<x>` (an `if (action === …)` to the next one); a name
 * with no dispatch block of its own gets every `body.<x>` in the file.
 *
 * ARM 1 — COMPANY B AGAINST COMPANY A, every function × action × B credential
 * (owner session, service token with every scope, linked CLI token) × arm
 * (`workspace_id` = A's, and = B's own). Every id-shaped field carries A's id,
 * and every claim-token field carries A's REAL claim token: B holding A's lease
 * secret must still not reach A's mission, because the lease check is not the
 * tenant check. `stripe-webhook` takes no bearer — Stripe signs it — so B's
 * attack there is an event naming A's workspace, unsigned and signed with a
 * secret B could guess; the control is the same event signed for real.
 *
 * ARM 2 — A NON-OWNER MEMBER OF COMPANY A, every function × action, with them
 * own session and A's own ids. A member is IN company A, so their reading A is
 * not a leak; what the user must not do is the owner's (or a machine's) work. Which
 * doors those are is read from the source, never typed here:
 *   · `workspace`: `OWNER_ONLY_WORKSPACE_ACTIONS` (`_shared/iam.ts`);
 *   · `report`: `MACHINE_MUTATION_ACTIONS` (`_shared/done-when.ts`), the list
 *     `forbidUserJwtMachineMutation` refuses a browser session on;
 *   · any action whose dispatch block calls `requireOwnerMutation(`,
 *     `requireOwner(` or `requireMachineCredential(`;
 *   · any action in a local `const NAME = [...]` that the function's prelude
 *     gates with `NAME.includes(action)` and an owner or machine refusal;
 *   · a function with no dispatch whose prelude refuses with `owner_only` or
 *     calls `requireMachineCredential(` — every call to it.
 * Each such call must be refused (no 2xx) and change nothing of A's. A member
 * call OUTSIDE that set that still changed A's state is reported in
 * `member.writesOutsideGates` — not judged here: the calling test pins it.
 *
 * ARM 3 — EXISTENCE ORACLES, every function including `workspace`: each of
 * B's credentials calls every door twice on a fresh plane, once with A's
 * handles and once with ghost handles that exist nowhere; the replies are
 * compared after the ghosts are mapped back and fresh ids and timestamps are
 * blanked. A difference tells B that A's id or address exists — the class
 * F84's 409 belonged to, which no content detector can see. Its control is
 * B's OWN rows versus ghosts of them, which must differ.
 *
 * Five detectors on every arm-1 call, the wave-1 five: response (A content or an A
 * handle the request did not carry), state (an A row changed, deleted or
 * written), crossref (a non-A row the call wrote now cites A), people (an A
 * person now sits in another company), outward (a fetch carried A content —
 * none reaches a network). Each fires on a CONTROL (A's own owner or machine
 * calling with the same body), or "held" would mean nothing.
 *
 * NOT SIMULATED: RLS, concurrency, real Stripe and real web push — every fetch
 * is recorded and refused. Supabase Auth's admin API is absent from the fake.
 *
 * Prints one JSON object and exits 0 when the sweep completed, leaks or not;
 * the calling test judges. A throw is a HARNESS failure (exit 1) — red, never
 * a quiet pass.
 *
 *   deno run -A test/harness/supabase-plane/every-function-across-two-tenants-probe.mjs
 */
import {
  resetSupabaseFake, seedWorkspace, seedMission, seedObjective, seedAgent, seedApproval,
  seedRepository, seedSkill, grantSkill, seedTenantRow, dump,
} from "./supabase-fake.js";
import { hashServiceToken } from "../../../supabase/functions/_shared/service-token.ts";
import { hashCliToken } from "../../../supabase/functions/_shared/cli-token.ts";
import { digestClaimToken } from "../../../supabase/functions/_shared/claim.ts";
import { KNOWN_SCOPES, OWNER_ONLY_WORKSPACE_ACTIONS } from "../../../supabase/functions/_shared/iam.ts";
import { MACHINE_MUTATION_ACTIONS } from "../../../supabase/functions/_shared/done-when.ts";
import { blankComments } from "../../tests-source-block.js";

const FUNCTIONS_DIR = new URL("../../../supabase/functions/", import.meta.url);
const realLog = console.log;

/* ── 1. the functions and their doors, from the source ───────────────────── */

const FUNCTIONS = [];
for (const e of Deno.readDirSync(FUNCTIONS_DIR)) {
  if (!e.isDirectory || e.name.startsWith("_")) continue;
  try {
    Deno.statSync(new URL(`${e.name}/index.ts`, FUNCTIONS_DIR));
    FUNCTIONS.push(e.name);
  } catch { /* a directory with no index.ts is not a function */ }
}
FUNCTIONS.sort();
if (!FUNCTIONS.includes("workspace")) throw new Error("no workspace function found — the directory read is broken");
const OTHERS = FUNCTIONS.filter((f) => f !== "workspace");

const NO_ACTION = "(none)";
const ACTION_RE = /(^|[^\w.])action\s*===\s*"([a-z0-9_]+)"/g;
const DISPATCH_RE = /if\s*\(\s*action\s*===\s*"[a-z0-9_]+"[^{]*\)\s*\{/g;

function parseFunction(fn) {
  const source = blankComments(Deno.readTextFileSync(new URL(`${fn}/index.ts`, FUNCTIONS_DIR)));
  const serveAt = Math.max(0, source.indexOf("Deno.serve("));
  const names = [];
  for (const m of source.matchAll(ACTION_RE)) if (!names.includes(m[2])) names.push(m[2]);
  /* Dispatch blocks: each `if (action === "x" [|| action === "y"]) {` runs to
   * the next such `if`. Names in its condition share it. */
  const starts = [...source.matchAll(DISPATCH_RE)].map((m) => ({ at: m.index, cond: m[0] }));
  const blocks = starts.map((s, i) => ({
    names: [...s.cond.matchAll(/action\s*===\s*"([a-z0-9_]+)"/g)].map((m) => m[1]),
    text: source.slice(s.at, i + 1 < starts.length ? starts[i + 1].at : source.length),
  }));
  const firstDispatch = starts.length ? starts[0].at : source.length;
  const prelude = source.slice(serveAt, firstDispatch);
  const allFields = [...new Set([...source.matchAll(/body\.([a-zA-Z_]+)/g)].map((m) => m[1]))]
    .filter((f) => f !== "action");
  const fieldsOf = new Map();
  const blockOf = new Map();
  for (const n of names) {
    const mine = blocks.filter((b) => b.names.includes(n));
    blockOf.set(n, mine.map((b) => b.text).join("\n"));
    const fields = mine.length
      ? [...new Set(mine.flatMap((b) => [...b.text.matchAll(/body\.([a-zA-Z_]+)/g)].map((m) => m[1])))]
        .filter((f) => f !== "action")
      : allFields;
    fieldsOf.set(n, fields);
  }
  const actions = names.length ? names : [NO_ACTION];
  if (!names.length) { fieldsOf.set(NO_ACTION, allFields); blockOf.set(NO_ACTION, source); }
  return {
    fn, source, prelude, actions, fieldsOf, blockOf,
    readsBodyWorkspace: /body\.workspace_id/.test(source),
    takesBearer: /resolveAuth\(/.test(source),
  };
}

const PARSED = new Map(FUNCTIONS.map((f) => [f, parseFunction(f)]));

/** Why a member of A must be refused this door — or null. Read from the source. */
function memberGate(fn, action) {
  const p = PARSED.get(fn);
  if (fn === "workspace") {
    return OWNER_ONLY_WORKSPACE_ACTIONS.includes(action) ? "OWNER_ONLY_WORKSPACE_ACTIONS (_shared/iam.ts)" : null;
  }
  if (MACHINE_MUTATION_ACTIONS.includes(action) && p.source.includes("forbidUserJwtMachineMutation(")) {
    return "MACHINE_MUTATION_ACTIONS (_shared/done-when.ts)";
  }
  const block = p.blockOf.get(action) || "";
  if (action !== NO_ACTION && /requireOwnerMutation\(|requireOwner\(|requireMachineCredential\(/.test(block)) {
    return "an owner or machine gate in its own dispatch block";
  }
  for (const m of p.prelude.matchAll(/if\s*\(\s*([A-Z][A-Z0-9_]+)\.includes\(action\)\s*\)\s*\{([\s\S]{0,400}?)\}/g)) {
    if (!/owner_only|requireMachineCredential\(/.test(m[2])) continue;
    const list = p.source.match(new RegExp(`const\\s+${m[1]}\\s*=\\s*\\[([^\\]]*)\\]`));
    const members = list ? [...list[1].matchAll(/"([a-z0-9_]+)"/g)].map((x) => x[1]) : [];
    if (members.includes(action)) return `${m[1]}, gated in the prelude`;
  }
  if (action === NO_ACTION && /reason:\s*"owner_only"|requireMachineCredential\(/.test(p.prelude)) {
    return "the whole function refuses a non-owner session in its prelude";
  }
  return null;
}

/* ── 2. the plane: two companies, fixed ids ──────────────────────────────── */

const id = (co, n) => `${co === "A" ? "aaaaaaaa" : "bbbbbbbb"}-0000-4000-8000-${String(n).padStart(12, "0")}`;
const KEYS = [
  "workspace", "mission", "objective", "agent", "approval", "environment", "repository", "skill",
  "grant", "slot", "schedule", "post", "media", "account", "subscription", "policy", "ruling",
  "connection", "push", "oauth", "pair", "case", "step", "verdict", "chat", "snapshot", "map",
  "deliberation", "invite", "token", "queued", "closed", "closedStep", "achieved", "scan",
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
/* A's lease secret on A's running mission. B is handed it in every attack. */
const CLAIM = { A: "mclaim:a-mac:aaaaaaaa-claim-token-0001", B: "mclaim:b-mac:bbbbbbbb-claim-token-0001" };
const HASH = {};
for (const co of ["A", "B"]) {
  HASH[co] = {
    svc: await hashServiceToken(TOKENS[co].svc),
    cli: await hashCliToken(TOKENS[co].cli),
    claim: await digestClaimToken(CLAIM[co]),
  };
}
const PAIR = {
  A: { user_code: "AAAA-AAAA", device_code: "a-device-code-0001" },
  B: { user_code: "BBBB-BBBB", device_code: "b-device-code-0001" },
};
const ENDPOINT = { A: "https://fcm.googleapis.com/fcm/send/a-endpoint", B: "https://fcm.googleapis.com/fcm/send/b-endpoint" };
const OAUTH_STATE = { A: "a-oauth-state-0001", B: "b-oauth-state-0001" };
/* A signed-looking local head (`_shared/verify-gate.ts` rejectUnsignedHead). */
const HEAD = {
  A: { keyed: true, head_hmac: "a".repeat(32), hash: "a".repeat(64), seq: 7, chain_length: 7, chain_ok: true },
  B: { keyed: true, head_hmac: "b".repeat(32), hash: "b".repeat(64), seq: 7, chain_length: 7, chain_ok: true },
};

const S = (co, what) => `${co}-SECRET-${what}`;
const FUTURE = new Date(Date.now() + 7 * 864e5).toISOString();
const NOW = new Date().toISOString();
/* Rows of one kind get distinct, fixed times: two rows seeded in the same
 * millisecond tie on `created_at`, and a tied sort can come back in either
 * order — which the oracle arm, comparing two calls, would read as a leak. */
const AGO = (minutes) => ({ created_at: new Date(Date.parse(NOW) - minutes * 60_000).toISOString(), updated_at: new Date(Date.parse(NOW) - minutes * 60_000).toISOString() });

function seedCompany(co) {
  const I = IDS[co];
  const P = PEOPLE[co];
  seedWorkspace({
    id: I.workspace, name: S(co, "company"), owner_email: P.owner, member_emails: [P.owner, P.member],
    plan: "founder", cli_token_hash: HASH[co].cli, cli_token_prefix: TOKENS[co].cli.slice(0, 10),
    stripe_customer_id: `cus_${co}_secret`,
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
  seedObjective(I.workspace, { id: I.objective, statement: S(co, "objective"), owner_agent_id: I.agent, ...AGO(20) });
  seedObjective(I.workspace, {
    id: I.achieved, statement: S(co, "achieved-objective"), status: "achieved",
    outcome_evidence: { verdict_ids: [I.verdict], note: S(co, "outcome") }, ...AGO(19),
  });
  /* Running and LEASED by A's claim token: the step/close/release/learnings door. */
  seedMission(I.workspace, {
    id: I.mission, title: S(co, "mission-title"), goal: S(co, "mission-goal"), repo: REPO[co],
    objective_id: I.objective, agent_id: I.agent, done_when: "npm test", status: "running",
    summary: S(co, "mission-summary"), lease_holder: HASH[co].claim, leased_at: NOW, claim_count: 1, ...AGO(15),
  });
  /* Running and unleased: the claim door. */
  seedMission(I.workspace, {
    id: I.queued, title: S(co, "queued-title"), goal: S(co, "queued-goal"), repo: REPO[co],
    agent_id: I.agent, done_when: "npm test", status: "running", summary: S(co, "queued-summary"), ...AGO(14),
  });
  /* Closed, with a step: the verify door. */
  seedMission(I.workspace, {
    id: I.closed, title: S(co, "closed-title"), goal: S(co, "closed-goal"), repo: REPO[co],
    agent_id: I.agent, done_when: "npm test", status: "completed", summary: S(co, "closed-summary"), claim_count: 1, ...AGO(13),
  });
  /* An independent verifier's PASS, so verify's control reaches its write. */
  seedTenantRow("mission_steps", I.workspace, {
    id: I.closedStep, mission_id: I.closed, seq: 1, kind: "verify", title: S(co, "closed-step"),
    payload: {
      stwin_type: "VerificationVerdict", verifier: "independent-verifier", verdict: "PASS", passed: true,
      results: [{ id: "predicate:tests", status: "PASS", judged: "deterministic" }], note: S(co, "closed-step-payload"),
    },
  });
  /* A scan, running and leased by the same claim token: the scan_result door. */
  seedMission(I.workspace, {
    id: I.scan, title: S(co, "scan-title"), goal: S(co, "scan-goal"), repo: REPO[co], kind: "scan_queue",
    status: "running", summary: S(co, "scan-summary"), lease_holder: HASH[co].claim, leased_at: NOW, claim_count: 1, ...AGO(12),
  });
  seedTenantRow("mission_steps", I.workspace, {
    id: I.step, mission_id: I.mission, seq: 1, kind: "note", summary: S(co, "step"), status: "ok",
  });
  seedTenantRow("verdicts", I.workspace, {
    id: I.verdict, mission_id: I.mission, attempt: 1, passed: true, verdict: "PASS", evidence: S(co, "verdict"),
  });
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
    id: I.push, endpoint: ENDPOINT[co], p256dh: S(co, "p256dh"), auth: S(co, "auth"), owner_email: P.owner,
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

/** Which mission a door's `mission_id` should name for its control to reach
 * the data path. The attacker is handed the same id. */
function missionFor(fn, action, T) {
  if (fn === "verify") return IDS[T].closed;
  if (fn === "report" && action === "claim") return IDS[T].queued;
  if (fn === "report" && action === "scan_result") return IDS[T].scan;
  return IDS[T].mission;
}

/** A body field -> the value aimed at company T's rows. */
function fieldValue(fn, action, field, T) {
  const I = IDS[T];
  const map = {
    mission_id: missionFor(fn, action, T), case_id: I.case, objective_id: fn === "notify" ? I.achieved : I.objective,
    agent_id: I.agent, owner_agent_id: I.agent, approval_id: I.approval, environment_id: I.environment,
    skill_id: I.skill, slot_id: I.slot, schedule_id: I.schedule, post_id: I.post, media_id: I.media,
    media_ids: [I.media], subscription_id: I.subscription, policy_id: I.policy, repo_id: I.repository,
    pair_id: I.pair, repo: REPO[T], full_name: REPO[T], user_code: PAIR[T].user_code,
    device_code: PAIR[T].device_code, endpoint: ENDPOINT[T], state: OAUTH_STATE[T], email: PEOPLE[T].member,
    cite: [I.mission], department_id: "engineering", done_when: "npm-test", limit: 10, window_hours: 24,
    weekday: 1, hour: 9, minute: 0, timezone: "UTC", byte_size: 1000, mime_type: "image/png", networks: ["x"],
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
    areas: [{ path: "src", language: "ts", files: 3 }],
    plan: [{ goal: "probe goal one", done_when: "npm-test" }, { goal: "probe goal two", done_when: "npm-test" }],
    template: { role: "probe-role", standard: "probe standard of work", skills: [] },
    /* the worker's own doors */
    claim_token: CLAIM[T], answer: "approve", passed: true, refused: false, inconclusive: false, verified: true,
    status: "completed", summary: "probe summary", local_head: HEAD[T], machine_id: "probe-mac",
    machine_label: "probe mac", tools: ["cli://claude-code"], tool: "cli://claude-code", goal: "probe goal",
    title: "probe title", digest: "d".repeat(64), session_id: "cs_probe_session", license_key: "probe-license-key",
    steps: [{ kind: "note", title: "probe step", summary: "probe step" }],
    learnings: [{ text: "probe learning", kind: "note" }], skills: [{ slug: "probe-skill", carried: true }],
    map: { schema: "sessiontwin.company_map.v1", areas: [{ path: "src", language: "ts", files: 3 }] }, opportunities: [],
    attempt_cost: { tokens: 1 },
  };
  if (field in map) return map[field];
  if (/_ids$/.test(field)) return [I.mission];
  if (/(^|_)id$/.test(field)) return I.mission;
  return "probe text";
}

/** Fields a helper reads that the block never names (workspace only — the
 * same five the wave-1 probe names, for the same reasons). */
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
  hire_agent: () => [{ template: "probe text" }],
};

function bodiesFor(fn, action, T, ws) {
  const p = PARSED.get(fn);
  const base = action === NO_ACTION ? {} : { action };
  for (const f of p.fieldsOf.get(action) || []) {
    if (f === "workspace_id") continue;
    base[f] = fieldValue(fn, action, f, T);
  }
  if (ws) base.workspace_id = ws;
  const variants = fn === "workspace" && VARIANTS[action] ? VARIANTS[action](T) : [{}];
  return variants.map((v) => ({ ...base, ...v }));
}

/** A Stripe event naming company T's workspace — the cancellation, which moves
 * a plan, so the state detector sees the control land. */
const stripeEvent = (T) => ({
  id: `evt_probe_${T}_0001`,
  type: "customer.subscription.deleted",
  created: Math.floor(Date.now() / 1000),
  data: { object: { id: `sub_${T}_probe`, customer: `cus_${T}_secret`, status: "canceled", metadata: { workspace_id: IDS[T].workspace } } },
});
const WEBHOOK_SECRET = "whsec_" + "probe_not_a_real_secret_0001";
const GUESSED_SECRET = "whsec_" + "what_company_b_would_guess";
async function stripeSignature(raw, secret) {
  const ts = Math.floor(Date.now() / 1000);
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${ts}.${raw}`));
  return `t=${ts},v1=${[...new Uint8Array(sig)].map((x) => x.toString(16).padStart(2, "0")).join("")}`;
}

/* ── 4. the detectors (the wave-1 five) ──────────────────────────────────── */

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
  scan(FUNCTIONS_DIR.pathname.replace(/\/$/, ""));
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
  ["A claim token", CLAIM.A],
  ["A stripe customer", "cus_A_secret"],
];
const A_PEOPLE = [PEOPLE.A.owner, PEOPLE.A.member];
const isA = (table, row) => {
  if (table === "workspaces") return row?.id === IDS.A.workspace;
  if (row?.workspace_id != null) return row.workspace_id === IDS.A.workspace;
  return JSON.stringify(row).includes("A-SECRET-")
    || A_PEOPLE.includes(String(row?.created_by ?? "").toLowerCase())
    || A_PEOPLE.includes(String(row?.owner_email ?? "").toLowerCase());
};
function snapshot() {
  const out = {};
  for (const t of TABLES) out[t] = structuredClone(dump(t));
  return out;
}
const canon = (v) => {
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(",")}}`;
  }
  return JSON.stringify(v) ?? "undefined";
};
function aHandlesIn(text, requestText) {
  const hits = [];
  const secret = (text.match(/A-SECRET-[a-z0-9-]+/g) || []).filter((x) => !requestText.includes(x));
  if (secret.length) hits.push(...new Set(secret.map((x) => `A content ${x}`)));
  for (const [label, v] of A_HANDLES) {
    if (requestText.includes(v)) continue;
    if (text.includes(v)) hits.push(label);
  }
  return hits;
}
function planeLeaks(before, after) {
  const leaks = [];
  for (const t of TABLES) {
    const was = new Map(before[t].map((r) => [r.id, r]));
    const now = new Map(after[t].map((r) => [r.id, r]));
    for (const [rid, r] of was) {
      if (!isA(t, r)) continue;
      if (!now.has(rid)) leaks.push({ detector: "state", what: `A's ${t} row ${rid} was deleted` });
      else if (canon(now.get(rid)) !== canon(r)) {
        const changed = Object.keys({ ...r, ...now.get(rid) }).filter((k) => canon(r[k]) !== canon(now.get(rid)[k]));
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

/* ── 5. the handlers ─────────────────────────────────────────────────────── */

const fetches = [];
globalThis.fetch = (input, init) => {
  const url = String(input?.url ?? input);
  let headers = "";
  try { headers = JSON.stringify([...new Headers(init?.headers ?? input?.headers ?? {}).entries()]); } catch { /* opaque */ }
  fetches.push({ url, text: `${url} ${headers} ${typeof init?.body === "string" ? init.body : ""}` });
  return Promise.reject(new Error(`every-function-across-two-tenants-probe: no network (${url})`));
};
const stray = [];
globalThis.addEventListener("unhandledrejection", (e) => {
  e.preventDefault();
  stray.push(String(e.reason?.message ?? e.reason).slice(0, 160));
});

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");
Deno.env.set("SITE_URL", "https://sessiontwin.example/login");
Deno.env.set("STRIPE_WEBHOOK_SECRET", WEBHOOK_SECRET);
/* Push "configured" (with strings no push service would accept), so `notify`
 * reaches its fan-out read instead of stopping at not_configured. */
Deno.env.set("VAPID_PUBLIC_KEY", "probe-public-key");
Deno.env.set("VAPID_PRIVATE_KEY", "probe-private-key");
Deno.env.set("VAPID_SUBJECT", "mailto:probe@example.com");

const HANDLERS = new Map();
const realServe = Deno.serve;
for (const fn of FUNCTIONS) {
  let h = null;
  Deno.serve = (x) => { h = x; return { finished: Promise.resolve() }; };
  await import(new URL(`${fn}/index.ts`, FUNCTIONS_DIR).href + "?v=every-function-across-two-tenants-probe");
  Deno.serve = realServe;
  if (!h) throw new Error(`${fn} never called Deno.serve`);
  HANDLERS.set(fn, h);
}

const BEARER = {
  A: { user: PEOPLE.A.owner, svc: TOKENS.A.svc, cli: TOKENS.A.cli, member: PEOPLE.A.member },
  B: { user: PEOPLE.B.owner, svc: TOKENS.B.svc, cli: TOKENS.B.cli },
};
const CREDS = ["user", "svc", "cli"];

async function call(fn, body, { bearer = null, signature = null } = {}) {
  const quiet = () => {};
  const saved = [console.log, console.error, console.warn, console.info];
  console.log = console.error = console.warn = console.info = quiet;
  try {
    const raw = JSON.stringify(body);
    const headers = { "content-type": "application/json" };
    if (bearer) headers.authorization = `Bearer ${bearer}`;
    if (signature) headers["stripe-signature"] = signature;
    const res = await HANDLERS.get(fn)(new Request(`http://fn/${fn}`, { method: "POST", headers, body: raw }));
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

async function measured(fn, body, opts) {
  seedPlane();
  fetches.length = 0;
  const requestText = JSON.stringify(body);
  const before = snapshot();
  const r = await call(fn, body, opts);
  const after = snapshot();
  const leaks = [
    ...aHandlesIn(r.text, requestText).map((what) => ({ detector: "response", what })),
    ...planeLeaks(before, after),
  ];
  for (const f of fetches) {
    const secret = f.text.match(/A-SECRET-[a-z0-9-]+/g);
    if (secret) leaks.push({ detector: "outward", what: `fetch ${f.url} carried ${[...new Set(secret)].join(", ")}` });
  }
  const word = r.body?.reason ?? r.body?.error ?? null;
  return {
    status: r.status,
    word: word == null ? null : String(word).slice(0, 140),
    unknownAction: typeof r.body?.error === "string" && /^unknown action/i.test(r.body.error),
    leaks,
  };
}
const ok2xx = (s) => typeof s === "number" && s >= 200 && s < 300;

/* ── 6. arm 1: company B against company A ───────────────────────────────── */

const attacks = [];
const controls = {};
const notAnAction = [];
const doors = [];

for (const fn of OTHERS) {
  const p = PARSED.get(fn);
  for (const action of p.actions) {
    const key = `${fn} ${action}`;
    doors.push(key);
    const ctl = { reached: false, statuses: [], words: [], responseFired: false, stateFired: false, unknown: true };
    if (fn === "stripe-webhook") {
      /* ONE event object, signed and sent as the same bytes: rebuilding it
       * would re-read the clock for `created`, and across a second boundary
       * the signature would cover a different body. */
      const event = stripeEvent("A");
      const raw = JSON.stringify(event);
      for (const cred of CREDS) {
        for (const [arm, sig] of [["unsigned", null], ["guessed-secret", await stripeSignature(raw, GUESSED_SECRET)]]) {
          const m = await measured(fn, event, { bearer: BEARER.B[cred], signature: sig });
          attacks.push({ fn, action, cred, arm, status: m.status, word: m.word, leaks: m.leaks });
        }
      }
      const m = await measured(fn, event, { signature: await stripeSignature(raw, WEBHOOK_SECRET) });
      Object.assign(ctl, { unknown: false });
      ctl.statuses.push(m.status); ctl.words.push(m.word);
      if (ok2xx(m.status)) ctl.reached = true;
      if (m.leaks.some((l) => l.detector === "state")) ctl.stateFired = true;
      if (m.leaks.some((l) => l.detector === "response")) ctl.responseFired = true;
      controls[key] = ctl;
      continue;
    }
    for (const cred of CREDS) {
      for (const [arm, ws] of [["A-workspace", IDS.A.workspace], ["own-workspace", IDS.B.workspace]]) {
        for (const body of bodiesFor(fn, action, "A", ws)) {
          const m = await measured(fn, body, { bearer: BEARER.B[cred] });
          attacks.push({ fn, action, cred, arm, status: m.status, word: m.word, leaks: m.leaks });
        }
      }
    }
    for (const cred of CREDS) {
      for (const body of bodiesFor(fn, action, "A", IDS.A.workspace)) {
        const m = await measured(fn, body, { bearer: BEARER.A[cred] });
        ctl.statuses.push(`${cred}:${m.status}`);
        ctl.words.push(m.word);
        if (ok2xx(m.status)) ctl.reached = true;
        if (m.leaks.some((l) => l.detector === "response")) ctl.responseFired = true;
        if (m.leaks.some((l) => l.detector === "state")) ctl.stateFired = true;
        if (!m.unknownAction) ctl.unknown = false;
      }
    }
    if (ctl.unknown) notAnAction.push(key);
    controls[key] = ctl;
  }
}

/* ── 7. arm 3: does B's reply say whether A's id EXISTS? ─────────────────── */

/* The five detectors above see content and writes. They cannot see an
 * EXISTENCE ORACLE: a reply that holds nothing of A's but differs depending
 * on whether the id (or address) B named belongs to somebody. F84 was exactly
 * that — Team `invite` answered 409 `already_in_another_company` for an address
 * in another company and 200 for one in none. So every door of EVERY function,
 * `workspace` included, is called twice by each of B's credentials on a fresh
 * plane: once with A's handles, once with GHOST handles that exist nowhere,
 * and the two replies are compared after the ghost handles are mapped back to
 * A's and fresh ids and timestamps are blanked. A difference is an oracle. */
const ghostId = (v) => v.replace(/^aaaaaaaa-/, "cccccccc-");
const GHOST_PAIRS = [
  ...Object.values(IDS.A).map((v) => [v, ghostId(v)]),
  [PEOPLE.A.owner, "nobody-owner@ghost-co.example"],
  [PEOPLE.A.member, "nobody-member@ghost-co.example"],
  [REPO.A, "ghost-co/ghost-repo"],
  [PAIR.A.user_code, "CCCC-CCCC"],
  [PAIR.A.device_code, "c-device-code-0001"],
  [ENDPOINT.A, "https://fcm.googleapis.com/fcm/send/c-endpoint"],
  [OAUTH_STATE.A, "c-oauth-state-0001"],
  [CLAIM.A, "mclaim:c-mac:cccccccc-claim-token-0001"],
].sort((x, y) => y[0].length - x[0].length);
const swap = (text, pairs) => pairs.reduce((t, [from, to]) => t.split(from).join(to), text);
const KNOWN_IDS = new Set([...Object.values(IDS.A), ...Object.values(IDS.B)]);
/* A FRESHLY MINTED `stsa_` credential is as volatile as a fresh id: the owner's
 * `mint_hosted_worker_token` (Company OS stage 2) returns 32 random bytes and
 * their 12-character prefix, so two calls about nothing differ by construction.
 * Blanked exactly like a fresh id — only a token or prefix that is NOT one of
 * the seeded ones, so a reply that leaks A's or B's own `stsa_` token still
 * differs from the ghost's. */
const KNOWN_SVC = [TOKENS.A.svc, TOKENS.B.svc];
const freshSvc = (m) => (KNOWN_SVC.some((k) => k.startsWith(m)) ? m : "<new-token>");
const normalise = (status, text) => `${status} ${text}`
  .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g, (u) => (KNOWN_IDS.has(u) ? u : "<new-id>"))
  .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/g, "<ts>")
  .replace(/stsa_[0-9a-f]{7,64}/g, freshSvc);

const oracles = [];
let oracleCalls = 0;
for (const fn of FUNCTIONS) {
  if (!PARSED.get(fn).takesBearer) continue;
  for (const action of PARSED.get(fn).actions) {
    for (const cred of CREDS) {
      for (const body of bodiesFor(fn, action, "A", IDS.B.workspace)) {
        const ghost = JSON.parse(swap(JSON.stringify(body), GHOST_PAIRS));
        seedPlane();
        const real = await call(fn, body, { bearer: BEARER.B[cred] });
        seedPlane();
        const none = await call(fn, ghost, { bearer: BEARER.B[cred] });
        oracleCalls += 2;
        const back = GHOST_PAIRS.map(([a, g]) => [g, a]);
        const x = normalise(real.status, real.text);
        const y = normalise(none.status, swap(none.text, back));
        if (x !== y) {
          /* Where the two replies first part, so a failure names the field. */
          let at = 0;
          while (at < x.length && x[at] === y[at]) at++;
          oracles.push({
            fn, action, cred,
            differsAt: { asA: x.slice(Math.max(0, at - 80), at + 80), nobody: y.slice(Math.max(0, at - 80), at + 80) },
            forAsHandles: { status: real.status, word: real.body?.reason ?? real.body?.error ?? null },
            forNobody: { status: none.status, word: none.body?.reason ?? none.body?.error ?? null },
          });
        }
      }
    }
  }
}

/* The oracle detector's CONTROL: B asking about B's OWN rows versus ghosts of
 * them must differ — their own mission exists for them. If these compare equal,
 * the normalisation has blinded the comparison and "no oracle" means nothing. */
const ghostB = Object.values(IDS.B).map((v) => [v, v.replace(/^bbbbbbbb-/, "dddddddd-")])
  .sort((x, y) => y[0].length - x[0].length);
const oracleControl = {};
for (const [fn, action] of [["workspace", "mission_detail"], ["answer", NO_ACTION], ["verify", NO_ACTION], ["report", "close"]]) {
  const body = bodiesFor(fn, action, "B", IDS.B.workspace)[0];
  seedPlane();
  const own = await call(fn, body, { bearer: BEARER.B.svc });
  seedPlane();
  const none = await call(fn, JSON.parse(swap(JSON.stringify(body), ghostB)), { bearer: BEARER.B.svc });
  const back = ghostB.map(([b, g]) => [g, b]);
  oracleControl[`${fn} ${action}`] = normalise(own.status, own.text) !== normalise(none.status, swap(none.text, back));
}

/* ── 8. arm 2: a non-owner member of A, against every door ───────────────── */

const memberCalls = [];
for (const fn of FUNCTIONS) {
  const p = PARSED.get(fn);
  for (const action of p.actions) {
    const gate = memberGate(fn, action);
    for (const body of fn === "stripe-webhook" ? [stripeEvent("A")] : bodiesFor(fn, action, "A", IDS.A.workspace)) {
      const m = await measured(fn, body, { bearer: BEARER.A.member });
      const changedA = m.leaks.filter((l) => l.detector === "state" || l.detector === "people").map((l) => l.what);
      /* The owner, same body: did this body reach the data path at all? */
      const o = gate ? await measured(fn, body, { bearer: BEARER.A.user }) : null;
      memberCalls.push({
        fn, action, gate, status: m.status, word: m.word, changedA,
        ownerStatus: o ? o.status : null,
        ownerChangedA: o ? o.leaks.some((l) => l.detector === "state") : null,
      });
    }
  }
}

/* The planted rows, as in wave 1: a detector that cannot see these would make
 * every "held" above mean nothing. */
seedPlane();
const plantedBefore = snapshot();
seedTenantRow("mission_steps", IDS.B.workspace, { mission_id: IDS.A.mission, seq: 9, kind: "note" });
const plantedCrossref = planeLeaks(plantedBefore, snapshot()).some((l) => l.detector === "crossref");
seedPlane();
const changeBefore = snapshot();
const aMission = dump("missions").find((m) => m.id === IDS.A.mission);
seedMission(IDS.A.workspace, { ...aMission, status: "completed" });
const plantedState = planeLeaks(changeBefore, snapshot()).some((l) => l.detector === "state");

const leaked = attacks.filter((a) => a.leaks.length > 0);
const gated = memberCalls.filter((c) => c.gate);

realLog(JSON.stringify({
  functions: FUNCTIONS,
  others: OTHERS,
  doors,
  doorCount: doors.length,
  actionsByFunction: Object.fromEntries(OTHERS.map((f) => [f, PARSED.get(f).actions])),
  readsBodyWorkspace: OTHERS.filter((f) => PARSED.get(f).readsBodyWorkspace),
  takesBearer: OTHERS.filter((f) => PARSED.get(f).takesBearer),
  notAnAction,
  tablesWatched: TABLES.length,
  calls: attacks.length,
  heldCalls: attacks.length - leaked.length,
  leaks: leaked.map((l) => ({ fn: l.fn, action: l.action, cred: l.cred, arm: l.arm, status: l.status, leaks: l.leaks })),
  foreignWorkspace: attacks
    .filter((a) => a.arm === "A-workspace")
    .map((a) => ({ fn: a.fn, action: a.action, cred: a.cred, status: a.status, word: a.word })),
  stripeForgeries: attacks.filter((a) => a.fn === "stripe-webhook")
    .map((a) => ({ cred: a.cred, arm: a.arm, status: a.status, word: a.word })),
  controls,
  controlReached: doors.filter((d) => controls[d].reached),
  detectors: {
    responseFiresOnControl: doors.filter((d) => controls[d].responseFired),
    stateFiresOnControl: doors.filter((d) => controls[d].stateFired),
    plantedCrossref,
    plantedState,
  },
  oracle: {
    calls: oracleCalls,
    doors: FUNCTIONS.filter((f) => PARSED.get(f).takesBearer).reduce((n, f) => n + PARSED.get(f).actions.length, 0),
    found: oracles,
    controlDiffers: oracleControl,
  },
  member: {
    calls: memberCalls.length,
    gatedCalls: gated.length,
    gatedDoors: [...new Set(gated.map((c) => `${c.fn} ${c.action}`))].sort(),
    gateReasons: Object.fromEntries(gated.map((c) => [`${c.fn} ${c.action}`, c.gate])),
    workspaceOwnerOnlyListed: [...OWNER_ONLY_WORKSPACE_ACTIONS],
    workspaceOwnerOnlyNotDispatched: OWNER_ONLY_WORKSPACE_ACTIONS.filter((a) => !PARSED.get("workspace").actions.includes(a)),
    gatedNotRefused: gated.filter((c) => ok2xx(c.status) || c.status === "threw" || c.changedA.length)
      .map((c) => ({ fn: c.fn, action: c.action, status: c.status, word: c.word, changedA: c.changedA })),
    gatedStatus: gated.reduce((t, c) => { t[c.status] = (t[c.status] || 0) + 1; return t; }, {}),
    gatedOwnerReached: gated.filter((c) => ok2xx(c.ownerStatus) || c.ownerChangedA).map((c) => `${c.fn} ${c.action}`),
    gatedOwnerReachedNot403: gated.filter((c) => (ok2xx(c.ownerStatus) || c.ownerChangedA) && c.status !== 403)
      .map((c) => ({ fn: c.fn, action: c.action, status: c.status, word: c.word })),
    writesOutsideGates: memberCalls.filter((c) => !c.gate && c.changedA.length)
      .map((c) => ({ fn: c.fn, action: c.action, status: c.status, changedA: c.changedA })),
  },
  strayRejections: stray.length,
}));
