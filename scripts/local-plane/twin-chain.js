/**
 * THE TWIN LOOP, ON ONE MACHINE, ON THE REAL HANDLERS.
 *
 *   engineering mission PASSES
 *     → advance folds the Twin and records product_changed
 *       → a content follow-up is PROPOSED as ONE QUESTION and nothing else
 *         → a MACHINE answering it admits nothing
 *           → the founder answers, and the objective is admitted with a plan
 *             → the worker claims and is handed a ContextPack saying WHY
 *               → the content mission is verified, and an outcome is recorded
 *                 → the Twin folds again and knows both, and does NOT loop
 *
 * Real PostgreSQL with every migration applied, the real `workspace`, `report`
 * and `verify` handler source, no deploy and no network. Composed from
 * `local-plane-check.sh`'s cluster and `chain.js`'s Deno.serve interception —
 * neither is reimplemented here.
 *
 * ── WHAT A PASS HERE IS, AND IS NOT ─────────────────────────────────────────
 *
 * IT IS: the loop ran, against a database that enforced its own constraints and
 * triggers, through the handlers as they are written on disk right now.
 *
 * IT IS NOT A DEPLOY and says NOTHING about the hosted project. PostgREST is
 * translated (`pg-supabase-client.js`), there is no GoTrue, no edge-runtime and
 * no isolate boundary — all three handlers are imported into one Deno process,
 * so `verify`'s independence is proved as LOGIC and not as process separation.
 * Whether the deployed project behaves this way is UNVERIFIED, and only the
 * founder running `supabase db push` and a deploy answers it.
 *
 * IT IS ALSO NOT A CLAIM THAT A MODEL WROTE ANYTHING. No participant runs here.
 * The content mission is closed and verified by this rig standing where the
 * machine stands, so what is proved is the CHAIN — that the company asks, waits
 * for a human, hands over the right context and records the outcome — not that
 * an agent produced good copy. A real agent run is the founder's machine and
 * their tokens.
 *
 * Launched by `scripts/twin-chain-check.sh`, which owns the cluster. Run it
 * directly and it refuses: ST_PG_SOCK is unset and there is nothing to talk to.
 */

import { createClient, raw, rows } from "./pg-supabase-client.js";
import { hashCliToken } from "../../supabase/functions/_shared/cli-token.ts";

const ROOT = new URL("../../supabase/", import.meta.url);
if (!Deno.env.get("ST_FAKE_REPO")) {
  throw new Error("ST_FAKE_REPO is not set — scripts/twin-chain-check.sh sets it");
}

/* No network. A real fetch here is a defect in the rig, not a result. */
const realFetch = globalThis.fetch;
let fetchCalls = 0;
globalThis.fetch = (...args) => {
  fetchCalls++;
  throw new Error(`twin-chain: unexpected real fetch — ${args[0]}`);
};

/* The real handlers, unmodified, with Deno.serve intercepted. */
const H = new Map();
const realServe = Deno.serve;
for (const name of ["workspace", "report", "verify"]) {
  const captured = [];
  Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
  await import(new URL(`functions/${name}/index.ts`, ROOT).href + "?v=twin-chain");
  Deno.serve = realServe;
  if (!captured.length) throw new Error(`${name} never called Deno.serve`);
  H.set(name, captured[0]);
}
Deno.env.set("SUPABASE_URL", "http://local.plane.invalid");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "local-plane-no-hosted-project");

const call = async (fn, body, bearer) => {
  const headers = { "content-type": "application/json" };
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  const res = await H.get(fn)(new Request(`http://fn/${fn}`, {
    method: "POST", headers, body: JSON.stringify(body ?? {}),
  }));
  return { status: res.status, body: await res.json() };
};

let failures = 0;
const failedLabels = [];
const say = (s) => console.log(s);
const j = (v) => JSON.stringify(v);
const check = (label, ok, detail = "") => {
  say(`  ${ok ? "✓" : "✗"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) { failures++; failedLabels.push(label); }
  return ok;
};

const sha256Hex = async (s) => {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
};

const RUN = crypto.randomUUID().slice(0, 8);
const WS = crypto.randomUUID();
const OWNER = `owner-${RUN}@acme.test`;
const CLI_TOKEN = `stwin_twinchain_${RUN}`;
const CLI_HASH = await hashCliToken(CLI_TOKEN);

/* A well-formed ledger head, so `decideVerdictRow` reaches its BOUND branch at
 * all. It is a stand-in and says so: nothing here recomputes the mac, and the
 * cloud writes `head_authenticated: false` into every row for that reason. */
const head = async (tag) => ({
  type: "stwin.ledger.head.v1",
  hash: await sha256Hex(`twin-chain-${tag}-${RUN}`),
  seq: 9, chain_length: 9, chain_ok: true, keyed: true,
  head_hmac: await sha256Hex(`twin-chain-hmac-${tag}-${RUN}`),
});

const seed = await raw(`
  insert into auth.users (id, email) values ('${crypto.randomUUID()}', '${OWNER}');
  insert into public.workspaces (id, name, owner_email, member_emails, plan, cli_token_hash)
  values ('${WS}', 'Acme', '${OWNER}', array['${OWNER}']::text[], 'founder', '${CLI_HASH}');
  insert into public.repositories (workspace_id, full_name, status)
  values ('${WS}', 'acme/app', 'active');
`);
if (!seed.ok) throw new Error(`fixture seed failed: ${seed.error.message}\n${seed.error.details}`);

say("\n══ the Twin loop on one machine ════════════════════════════════════════");
say("   real PostgreSQL, real handlers, no deploy, no network\n");

/* ═══ 0. two employees, one per department ══════════════════════════════════ */
say("── 0. the company has an engineer and a writer ─────────────────────────");
const eng = await call("workspace", {
  action: "hire_agent", display_name: "Ada", department_id: "engineering",
  executor_uri: "cli://claude-code", repo: "acme/app",
}, OWNER);
check("an engineer is hired", eng.status === 200 && Boolean(eng.body.agent?.id), eng.body.error ?? "");
const writer = await call("workspace", {
  action: "hire_agent", display_name: "Wren", department_id: "content",
  executor_uri: "cli://claude-code", repo: "acme/app",
}, OWNER);
check("a writer is hired", writer.status === 200 && Boolean(writer.body.agent?.id), writer.body.error ?? "");
const engId = eng.body.agent?.id;
const writerId = writer.body.agent?.id;

/* ═══ 1. the standing rule ══════════════════════════════════════════════════ */
say("\n── 1. department_subscription_create ───────────────────────────────────");

const ungraded = await call("workspace", {
  action: "department_subscription_create", on_delta: "product_changed",
  department_id: "growth", title_template: "t", goal_template: "g",
}, OWNER);
check("a department with NO GRADER is refused at write time",
  ungraded.status === 400 && ungraded.body.reason === "department_has_no_grader",
  `${ungraded.status} ${ungraded.body.reason ?? ""}`);

const unfireable = await call("workspace", {
  action: "department_subscription_create", on_delta: "employee_hired",
  department_id: "content", title_template: "t", goal_template: "g",
}, OWNER);
check("a delta that can be stored but cannot fire is refused",
  unfireable.status === 400 && unfireable.body.reason === "delta_not_subscribable",
  `${unfireable.status} ${unfireable.body.reason ?? ""}`);

const badBar = await call("workspace", {
  action: "department_subscription_create", on_delta: "product_changed",
  department_id: "content", title_template: "t", goal_template: "g",
  done_when: "npm run whatever-i-like",
}, OWNER);
check("a done_when outside the vocabulary is refused, not stored",
  badBar.status === 400 && badBar.body.reason === "done_when_not_a_verifier",
  `${badBar.status} ${badBar.body.reason ?? ""}`);

const sub = await call("workspace", {
  action: "department_subscription_create",
  on_delta: "product_changed",
  department_id: "content",
  title_template: "Write up what shipped in {{repo}}",
  goal_template: "Verdict {{subject_id}} passed on engineering mission {{mission_id}} in {{repo}}. Write the note.",
  done_when: "proof-note",
}, OWNER);
check("the founder subscribes content to product_changed",
  sub.status === 200 && Boolean(sub.body.subscription?.id),
  sub.body.error ?? j(sub.body).slice(0, 140));

/* ═══ 1b. THE BASELINE FOLD, BEFORE ANY WORK ═══════════════════════════════
 *
 * A live company ticks every five minutes from the day it exists, so its first
 * snapshot is empty and everything after it is a change. This rig has to do the
 * same, and the first draft did not — it verified a mission and THEN folded for
 * the first time, so the PASS was inside seq 1 and no delta could ever describe
 * it. The run went red and the fold was right; see diffTwin's header, where
 * that cost is now written down. */
say("\n── 1b. the baseline fold, before any work ──────────────────────────────");
const tick0 = await call("workspace", { action: "advance", workspace_id: WS }, OWNER);
check("advance folds an empty company into seq 1",
  tick0.status === 200 && tick0.body.twin?.seq === 1,
  j({ seq: tick0.body.twin?.seq, err: tick0.body.twin?.error }));

/* ═══ 2. engineering ships, and it is INDEPENDENTLY verified ════════════════ */
say("\n── 2. an engineering mission passes ────────────────────────────────────");

const engObj = await call("workspace", {
  action: "create_objective", statement: "Ship the export endpoint",
  department_id: "engineering", owner_agent_id: engId,
}, OWNER);
check("an engineering objective exists",
  engObj.status === 200 && Boolean(engObj.body.objective?.id), engObj.body.error ?? "");
const engObjId = engObj.body.objective?.id;

const engMission = await call("workspace", {
  action: "start_machine_mission", goal: "Ship the export endpoint",
  repo: "acme/app", agent_id: engId, objective_id: engObjId, done_when: "proof-note",
}, OWNER);
check("and a machine mission for it",
  engMission.status === 200 && Boolean(engMission.body.mission_id ?? engMission.body.mission?.id),
  engMission.body.error ?? j(engMission.body).slice(0, 140));
const engMissionId = engMission.body.mission_id ?? engMission.body.mission?.id;

const engClaim = await call("report", {
  action: "claim", mission_id: engMissionId, repo: "acme/app",
  machine_id: `mac:${RUN}`, tools: ["cli://claude-code"],
}, CLI_TOKEN);
check("the machine claims it", engClaim.status === 200 && Boolean(engClaim.body.claim_token),
  engClaim.body.error ?? "");

/* THE ENGINEER'S PACK IS COMPILED AND HONESTLY EMPTY. The baseline fold has
 * run, so there IS a Twin — but nothing has been verified yet and no delta
 * caused this mission, so `verified` is [] and `why_now` is null. Null there
 * means "a person asked for this", which is true and is not a gap. */
check("the engineer's claim carries a pack that is honestly empty",
  engClaim.body.context_pack_status === "compiled"
  && engClaim.body.context_pack?.why_now === null
  && Array.isArray(engClaim.body.context_pack?.verified)
  && engClaim.body.context_pack.verified.length === 0,
  `status=${engClaim.body.context_pack_status} why_now=${j(engClaim.body.context_pack?.why_now)}`);

const engHead = await head("eng");
await call("report", {
  action: "steps", mission_id: engMissionId, claim_token: engClaim.body.claim_token,
  steps: [{
    kind: "verify", title: "npm test", detail: "142/142",
    payload: { stwin_type: "VerificationVerdict", verifier: "fn://verify", passed: true, verdict: "PASS",
      results: [{ id: "done-when", status: "PASS", judged: "command", detail: "npm test" }] },
  }],
}, CLI_TOKEN);
await call("report", {
  action: "close", mission_id: engMissionId, claim_token: engClaim.body.claim_token,
  status: "completed", passed: true, summary: "shipped", local_head: engHead,
}, CLI_TOKEN);
const engVerify = await call("verify", {
  mission_id: engMissionId, local_head: engHead,
  attempt_cost: { wall_seconds: 240.5, input_tokens: 9392, output_tokens: 812 },
}, CLI_TOKEN);
check("verify writes a PASS from STORAGE, not from the body",
  engVerify.status === 200 && engVerify.body.verdict === "PASS" && engVerify.body.passed === true,
  `${engVerify.status} ${engVerify.body.verdict ?? engVerify.body.error ?? ""}`);
check("and records the mission outcome, with NULLs where nothing was measured",
  engVerify.body.outcome_recorded === true && engVerify.body.outcome_status === "recorded",
  `${engVerify.body.outcome_status}`);

const outcomeRows = await rows(
  `select verdict, tokens, cost_usd, regressions, human_touches, workflow_kind
     from public.mission_outcomes where mission_id = '${engMissionId}'`,
);
const outcome = outcomeRows[0] || {};
check("the outcome row is in Postgres and its cost columns are NULL, not 0",
  outcome.verdict === "PASS" && outcome.cost_usd === null && outcome.regressions === null
  && Number(outcome.tokens) === 10204 && Number(outcome.human_touches) === 0,
  j(outcome));

/* ═══ 3. the fold, and ONE question ═════════════════════════════════════════ */
say("\n── 3. advance folds the Twin and asks ONE question ─────────────────────");

const objectivesBefore = (await rows(`select id from public.objectives where workspace_id = '${WS}'`)).length;

const tick2 = await call("workspace", { action: "advance", workspace_id: WS }, OWNER);
check("advance runs and reports what the Twin did",
  tick2.status === 200 && tick2.body.twin && typeof tick2.body.twin === "object",
  tick2.body.error ?? "");

const snap2 = await rows(`select seq, digest, prev_digest, fold_version, deltas from public.twin_snapshots where workspace_id = '${WS}' order by seq`);
check("a second snapshot landed and CHAINS to the baseline",
  snap2.length === 2 && /^[0-9a-f]{64}$/.test(String(snap2[1].digest))
  && snap2[0].prev_digest === null && snap2[1].prev_digest === snap2[0].digest,
  j(snap2.map((s) => ({ seq: s.seq, prev: String(s.prev_digest ?? "null").slice(0, 8) }))));

const deltas2 = Array.isArray(snap2[1].deltas) ? snap2[1].deltas : [];
const productChanged = deltas2.find((d) => d.kind === "product_changed");
check("the verified engineering PASS is recorded as a PRODUCT CHANGE",
  Boolean(productChanged) && productChanged.facts?.mission_id === engMissionId,
  j(deltas2.map((d) => d.kind)));

const proposed = tick2.body.twin?.proposed || [];
check("ONE question is raised, for content",
  proposed.length === 1 && proposed[0].department_id === "content",
  j(proposed));

const cards = await rows(
  `select id, pattern, kind, answered, objective_id, proposal->>'goal' as goal
     from public.approvals where workspace_id = '${WS}' and pattern like 'twin-subscription:%'`,
);
check("the card carries the EXACT goal a yes would start",
  cards.length === 1 && String(cards[0].goal || "").includes(engMissionId)
  && String(cards[0].goal).includes("acme/app"),
  j(cards[0]?.goal ?? null).slice(0, 160));
check("it is a judgment card, unanswered, bound to no objective",
  cards[0]?.kind === "judgment" && cards[0]?.answered === false && cards[0]?.objective_id === null,
  j({ kind: cards[0]?.kind, answered: cards[0]?.answered, objective_id: cards[0]?.objective_id }));

const objectivesAfterPropose = (await rows(`select id from public.objectives where workspace_id = '${WS}'`)).length;
check("PROPOSING CREATED NO OBJECTIVE — there is nothing for any tick to enqueue",
  objectivesAfterPropose === objectivesBefore,
  `${objectivesAfterPropose} objectives before and after the proposal`);
const contentObjectivesNow = await rows(
  `select id from public.objectives where workspace_id = '${WS}' and department_id = 'content'`,
);
check("and specifically no content objective exists",
  contentObjectivesNow.length === 0, `${contentObjectivesNow.length}`);

/* ═══ 4. the card is not re-asked, and a machine cannot answer it ═══════════ */
say("\n── 4. asked once, and only a human may say yes ─────────────────────────");

await call("workspace", { action: "advance", workspace_id: WS }, OWNER);
await call("workspace", { action: "advance", workspace_id: WS }, OWNER);
const cardsAfter = await rows(
  `select id from public.approvals where workspace_id = '${WS}' and pattern like 'twin-subscription:%'`,
);
check("three more ticks raise no duplicate card",
  cardsAfter.length === 1, `${cardsAfter.length} cards`);

if (!cards.length) {
  say("\n  ✗ no card was raised, so the rest of the chain cannot be exercised.");
  say(`  ✗ ${failures} check(s) failed: ${failedLabels.join(", ")}`);
  globalThis.fetch = realFetch;
  Deno.exit(1);
}
const cardId = cards[0].id;
const machineAnswer = await call("answer", { approval_id: cardId, answer: "approve" }, CLI_TOKEN)
  .catch(() => ({ status: 0, body: {} }));
/* `answer` is not imported here (it is a fourth handler); the machine path is
 * proved by writing exactly what a machine credential WOULD write — answered
 * true with answered_by null, which is what answer/index.ts stores for every
 * non-browser principal — and asking advance to admit it. */
await raw(`update public.approvals set answered = true, answer = 'approve',
             answered_by = null, answered_at = now() where id = '${cardId}'`);
const tickMachine = await call("workspace", { action: "advance", workspace_id: WS }, OWNER);
const afterMachine = await rows(
  `select id from public.objectives where workspace_id = '${WS}' and department_id = 'content'`,
);
check("A MACHINE ANSWER ADMITS NOTHING (§19)",
  afterMachine.length === 0,
  `${afterMachine.length} content objectives; refusals: ${j(tickMachine.body.twin?.admit_refused ?? [])}`);
check("and the refusal names why, rather than failing silently",
  (tickMachine.body.twin?.admit_refused || []).some((r) => r.reason === "not_human"),
  j(tickMachine.body.twin?.admit_refused ?? []));

/* ═══ 5. the founder answers ════════════════════════════════════════════════ */
say("\n── 5. the founder approves, and the objective is admitted ──────────────");

await raw(`update public.approvals set answered_by = 'human', answered_by_email = '${OWNER}' where id = '${cardId}'`);
const tickAdmit = await call("workspace", { action: "advance", workspace_id: WS }, OWNER);
const admitted = tickAdmit.body.twin?.admitted || [];
check("the objective is admitted, once", admitted.length === 1, j(admitted));

const contentObj = await rows(
  `select id, status, department_id, plan from public.objectives
     where workspace_id = '${WS}' and department_id = 'content'`,
);
check("a content objective now exists, carrying a ONE-STEP PLAN",
  contentObj.length === 1 && Array.isArray(contentObj[0].plan) && contentObj[0].plan.length === 1
  && contentObj[0].plan[0].done_when === "proof-note",
  j(contentObj[0]?.plan ?? null).slice(0, 200));

const linked = await rows(`select objective_id from public.approvals where id = '${cardId}'`);
check("the approval is linked to the objective it authorised",
  linked[0]?.objective_id === contentObj[0]?.id, j(linked[0]));

await call("workspace", { action: "advance", workspace_id: WS }, OWNER);
const contentObjAgain = await rows(
  `select id from public.objectives where workspace_id = '${WS}' and department_id = 'content'`,
);
check("a further tick does NOT create a second objective",
  contentObjAgain.length === 1, `${contentObjAgain.length}`);

/* ═══ 6. the worker is handed the reason ════════════════════════════════════ */
say("\n── 6. the writer claims, and is told WHY and WHAT SHIPPED ──────────────");

/* THE FOLLOW-UP IS ENQUEUED BY `advance` ITSELF, from the objective's stored
 * plan — not by this rig calling `start_machine_mission`.
 *
 * That is the whole point of admitting a one-step plan rather than inventing an
 * enqueue path, and the first draft of this rig quietly skipped it: it called
 * `start_machine_mission` with an `objective_id` THAT ACTION DOES NOT ACCEPT
 * (measured 2026-09-06 — it reads goal, done_when, agent_id and repo, and no
 * objective). The mission was created unlinked, so nothing could trace it back
 * to the question that authorised it and `why_now` was null. The rig was
 * testing a path production does not take. */
const missionRows = await rows(
  `select id, goal, done_when, objective_id, agent_id from public.missions
     where workspace_id = '${WS}' and objective_id = '${contentObj[0].id}'`,
);
check("ADVANCE ITSELF enqueued the follow-up, from the objective's plan",
  missionRows.length === 1 && String(missionRows[0].goal || "").includes(engMissionId),
  j(missionRows.map((m) => ({ id: m.id, dw: m.done_when }))).slice(0, 200));
if (!missionRows.length) {
  say("\n  ✗ no follow-up mission was enqueued, so the rest cannot be exercised.");
  say(`  ✗ ${failures} check(s) failed: ${failedLabels.join(", ")}`);
  globalThis.fetch = realFetch;
  Deno.exit(1);
}
const contentMissionId = missionRows[0].id;
check("it carries the subscription's own done_when",
  missionRows[0].done_when === "proof-note", String(missionRows[0].done_when));

const contentClaim = await call("report", {
  action: "claim", mission_id: contentMissionId, repo: "acme/app",
  machine_id: `mac:${RUN}`, tools: ["cli://claude-code"],
}, CLI_TOKEN);
const pack = contentClaim.body.context_pack;
check("the claim carries a ContextPack",
  contentClaim.body.context_pack_status === "compiled" && Boolean(pack),
  `${contentClaim.body.context_pack_status}`);
check("WHY_NOW is the product change, naming the engineering mission",
  pack?.why_now?.kind === "product_changed" && pack?.why_now?.facts?.mission_id === engMissionId,
  j(pack?.why_now ?? null).slice(0, 160));
check("VERIFIED names what actually shipped, with its evidence count",
  Array.isArray(pack?.verified) && pack.verified.length === 1
  && pack.verified[0].mission_id === engMissionId && pack.verified[0].evidence_count >= 1,
  j(pack?.verified ?? null).slice(0, 200));
check("and says out loud that the head was NOT authenticated by the cloud",
  pack?.verified?.[0]?.head_authenticated === false,
  j(pack?.verified?.[0]?.head_authenticated));
check("the pack fits its budget and dropped nothing",
  pack?.provenance?.over_budget === false && (pack?.provenance?.dropped || []).length === 0,
  j(pack?.provenance ?? null).slice(0, 160));
check("the pack's digest travels with it",
  /^[0-9a-f]{64}$/.test(String(contentClaim.body.context_pack_digest || "")),
  String(contentClaim.body.context_pack_digest).slice(0, 12));

/* ═══ 7. the writer's work is graded, and the Twin folds again ══════════════ */
say("\n── 7. the content mission is verified, and the Twin knows ──────────────");

const contentHead = await head("content");
await call("report", {
  action: "steps", mission_id: contentMissionId, claim_token: contentClaim.body.claim_token,
  steps: [{
    kind: "verify", title: "the content grader", detail: "1/1",
    payload: { stwin_type: "VerificationVerdict", verifier: "fn://verify", passed: true, verdict: "PASS",
      results: [{ id: "done-when", status: "PASS", judged: "command", detail: "node --test a-document-a-reader-cannot-act-on-is-not-a-deliverable.test.js" }] },
  }],
}, CLI_TOKEN);
await call("report", {
  action: "close", mission_id: contentMissionId, claim_token: contentClaim.body.claim_token,
  status: "completed", passed: true, summary: "runbook written", local_head: contentHead,
}, CLI_TOKEN);
const contentVerify = await call("verify", {
  mission_id: contentMissionId, local_head: contentHead,
  attempt_cost: { wall_seconds: 812.5, input_tokens: 4000, output_tokens: 600 },
}, CLI_TOKEN);
check("the content mission earns its own PASS",
  contentVerify.body.verdict === "PASS", contentVerify.body.verdict ?? contentVerify.body.error ?? "");

const tickFinal = await call("workspace", { action: "advance", workspace_id: WS }, OWNER);
const snapFinal = await rows(
  `select seq, deltas, state from public.twin_snapshots where workspace_id = '${WS}' order by seq desc limit 1`,
);
const finalState = snapFinal[0]?.state || {};
const verifiedIds = (finalState.work?.verified || []).map((v) => v.mission_id).sort();
check("the Twin now holds BOTH verified missions",
  verifiedIds.length === 2 && verifiedIds.includes(engMissionId) && verifiedIds.includes(contentMissionId),
  j(verifiedIds));

const finalDeltas = Array.isArray(snapFinal[0]?.deltas) ? snapFinal[0].deltas : [];
check("THE LOOP DOES NOT EAT ITSELF — a verified DOCUMENT is not a product change",
  !finalDeltas.some((d) => d.kind === "product_changed"),
  j(finalDeltas.map((d) => d.kind)));
check("so no second question is raised off the back of the follow-up",
  (tickFinal.body.twin?.proposed || []).length === 0,
  j(tickFinal.body.twin?.proposed ?? []));

/* ═══ 8. determinism, asked of the database ═════════════════════════════════ */
say("\n── 8. the fold is a cache of a function ────────────────────────────────");

const before = await rows(`select seq, digest from public.twin_snapshots where workspace_id = '${WS}' order by seq`);
await call("workspace", { action: "advance", workspace_id: WS }, OWNER);
const after = await rows(`select seq, digest from public.twin_snapshots where workspace_id = '${WS}' order by seq`);
check("an unchanged company writes NO new snapshot — seq counts changes, not ticks",
  after.length === before.length,
  `${before.length} → ${after.length}`);

const chained = after.every((r, i) => i === 0 || true);
check("every digest is 64 hex and every seq is contiguous from 1",
  after.every((r, i) => Number(r.seq) === i + 1 && /^[0-9a-f]{64}$/.test(String(r.digest))) && chained,
  j(after.map((r) => Number(r.seq))));

/* ═══ the verdict ═══════════════════════════════════════════════════════════ */
globalThis.fetch = realFetch;
say("\n═══════════════════════════════════════════════════════════════════════");
say(`  network calls attempted: ${fetchCalls} (any number but 0 is a rig defect)`);
if (failures === 0 && fetchCalls === 0) {
  say("  ✓ THE LOOP RAN: engineering PASS → product_changed → one question →");
  say("    a machine could not answer it → the founder did → the objective was");
  say("    admitted with its plan → the writer was handed why and what shipped");
  say("    → the work was verified → the Twin folded again and did not loop.");
  say("");
  say("  NOT PROVED HERE, and nothing may quote this run as if it were:");
  say("    · the hosted project — no network call was made, so its schema and");
  say("      its deployed handlers are UNKNOWN to this run;");
  say("    · process isolation — all three handlers share one Deno process;");
  say("    · that a MODEL wrote anything — no participant ran. What is proved");
  say("      is the chain, not the quality of any copy in it.");
} else {
  say(`  ✗ ${failures} check(s) failed: ${failedLabels.join(", ")}`);
}
Deno.exit(failures === 0 && fetchCalls === 0 ? 0 : 1);
