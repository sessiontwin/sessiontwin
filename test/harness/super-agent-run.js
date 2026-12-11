/**
 * The Super Agent, end to end, on the real function code.
 *
 * Nothing here is a unit test with a stub in front of it. `workspace`, `advance`
 * and `report` are the deployed handlers, imported as-is; the entity rules come
 * from the real `base44/entities/*.json`; the tick is the same `advance` the
 * GitHub Actions cron calls every five minutes. What is faked is the platform
 * underneath — the store and the { data } envelope — and that is stated at the
 * end rather than implied.
 *
 * What it proves, in order:
 *
 *   1. The founder states an OUTCOME and stops. The user names no agent, opens no
 *      terminal, creates no mission.
 *   2. The cron tick — not a button — reads real company state, picks a real
 *      hired employee, and creates ONE mission through the one funnel.
 *   3. A second tick creates nothing. Idempotence is a property of the dedupe
 *      key, not of luck.
 *   4. A failing verdict is recovered automatically. The founder is not told.
 *   5. The objective closes ONLY on an independent verdict.
 *   6. Every refusal path lands the founder in the ONE judgment queue, and says
 *      NOT STAFFED / no target rather than inventing a plan.
 *   7. The machine door works for an external Super Agent, and refuses to let
 *      one write its own direction.
 *   9. A Super Agent's `judgment` escalation reaches the founder, the user ANSWERS it,
 *      and the answer is carried out — the half of the channel that was missing.
 *  11. THE PRODUCT TEST. An objective stated as two sentences with NO steps: the
 *      manager writes the plan from the objective row and this company's own
 *      verified history, delegates it with their definition of success inside the
 *      mission goal, and it closes on an independent verdict. Zero questions.
 *  12. And the negative that keeps 11 honest — an objective nothing could judge
 *      produces a block and ZERO steps, not a plausible decomposition.
 *
 *   deno run -A test/harness/super-agent-run.js
 */
import { registerFunction, reset, setUser, rules, seedWorkspace, seedRepository, dump } from "./base44-fake.js";

const ROOT = new URL("../../", import.meta.url);
for await (const f of Deno.readDir(new URL("base44/entities/", ROOT))) {
  if (!f.name.endsWith(".json")) continue;
  rules.set(
    f.name.replace(".json", ""),
    JSON.parse(await Deno.readTextFile(new URL(`base44/entities/${f.name}`, ROOT))).rls ?? {},
  );
}

const H = new Map();
const real = Deno.serve;
for (const n of ["workspace", "report", "advance", "verify", "answer"]) {
  const c = [];
  Deno.serve = (h) => { c.push(h); return { finished: Promise.resolve() }; };
  await import(new URL(`base44/functions/${n}/entry.js`, ROOT).href + `?v=sa-${n}`);
  Deno.serve = real;
  H.set(n, c[0]);
  registerFunction(n, c[0]);
}

const REPO = "alice/api";
const ALICE = { email: "alice@example.com", id: "u1", role: "user", full_name: "Alice" };
setUser(ALICE);
reset();
Deno.env.set(
  "STWIN_SIGNING_JWK",
  JSON.stringify(await crypto.subtle.exportKey(
    "jwk",
    (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])).privateKey,
  )),
);
Deno.env.set("ALLOW_OPEN_INTERNAL", "1");
Deno.env.set("GIT_TOKEN_ENCRYPTION_SECRET", Deno.env.get("GIT_TOKEN_ENCRYPTION_SECRET") ?? "harness-git-token-secret");
Deno.env.set("NODE_ENV", Deno.env.get("NODE_ENV") ?? "test");

const wsId = seedWorkspace(ALICE, { plan: "pro" });
/* The company has a repository connected. Managed work must name one — the
 * funnel refuses a machine mission any linked checkout could claim — so a
 * company that can delegate at all has been through Connect. One row, so the
 * manager binds it without choosing between candidates. */
seedRepository(wsId, REPO);

const call = async (n, b, u = ALICE, extraHeaders = {}) => {
  const r = await H.get(n)(new Request(`http://fn/${n}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-user": JSON.stringify(u), ...extraHeaders },
    body: JSON.stringify(b),
  }));
  return { status: r.status, body: await r.json() };
};

let bad = 0;
const ck = (l, ok, d = "") => {
  console.log(`  ${ok ? "✓" : "✗"} ${l}${d ? ` — ${d}` : ""}`);
  if (!ok) bad++;
};

/** The cron tick. Exactly what .github/workflows/tick.yml drives. */
const tick = () => call("advance", { cron_secret: "" }, null);

/**
 * The local ledger head a reporting runtime cites when it closes a machine
 * mission — `stwin report --json` emits it as `citations.local_head`.
 *
 * ADDED, not relaxed. `report/entry.js:readCloseHead` now REFUSES a
 * `machine_queue` completion that cites no chain, on the stated principle that
 * nothing otherwise distinguishes a real close from a report nobody's runtime
 * produced. Every close below already claimed `verified: true`; without a head
 * they were claims the cloud had no way to bind to a ledger, and they now 400.
 * So the fixture sends what a real machine sends. No assertion in this file was
 * changed, weakened or removed to make that true.
 */
const localHead = (seq) => ({
  hash: String(seq).padStart(2, "0").repeat(32),
  seq,
  chain_length: seq,
  chain_ok: true,
});

const managedFor = (res, objectiveId) =>
  (res.body?.super_agents?.managed || []).find((m) => m.objective === objectiveId) || null;

/* ── the company: one linked machine, one hired engineer ───────────────────── */

console.log("\n── setting up a real company ───────────────────────────────");
const tok = await call("workspace", { action: "create_cli_token", workspace_id: wsId });
ck("CLI token minted (the workspace has a linked machine)", tok.body.ok === true && Boolean(tok.body.token), tok.body.error ?? "");
const machineAuth = { authorization: `Bearer ${tok.body.token}` };

// A worker heartbeat registers the Execution Worker. No mission exists yet, so
// the claim comes back empty — the Environment row is the point.
const firstPoll = await call("report", {
  action: "claim",
  workspace_id: wsId,
  repo: REPO,
  machine_id: "harness:macbook",
  machine_label: "macbook",
  tools: ["cli://claude-code"],
}, null, machineAuth);
ck("Execution Worker registered by heartbeat", firstPoll.body.ok === true && firstPoll.body.empty === true, firstPoll.body.error ?? "");

const envs = await call("workspace", { action: "list_environments", workspace_id: wsId });
const envId = envs.body.environments?.[0]?.id ?? null;
ck("Environment visible in the OS", Boolean(envId), JSON.stringify(envs.body).slice(0, 120));

const hire = await call("workspace", {
  action: "hire_agent",
  workspace_id: wsId,
  display_name: "Claude",
  department_id: "engineering",
  role_title: "Lead Engineer",
  executor_uri: "cli://claude-code",
  auto_dispatch: false,
  hire_request_id: "hire-engineering-1",
});
const agentId = hire.body.agent?.id ?? null;
ck("AI Employee hired into Engineering", Boolean(agentId), hire.body.error ?? "");

const assigned = await call("workspace", {
  action: "assign_agent_environment",
  workspace_id: wsId,
  agent_id: agentId,
  environment_id: envId,
});
ck("Employee bound to the Execution Worker", assigned.body.ok === true, assigned.body.error ?? "");

/* ── 1. the founder states an outcome, and stops ───────────────────────────── */

console.log("\n── the founder states an objective ─────────────────────────");
const created = await call("workspace", {
  action: "create_objective",
  workspace_id: wsId,
  statement: "Fix the tax rounding bug and prove it with a test",
  target: "npm test passes with a regression test covering the rounding case",
  department_id: "engineering",
  horizon: "this week",
});
const objId = created.body.objective?.id ?? null;
ck("objective created", Boolean(objId), created.body.error ?? "");
ck("it does NOT claim to have started", created.body.state === "planning" && created.body.objective?.status === "planning");
ck("no mission was created by stating an objective", created.body.objective?.mission_ids?.length === 0);
// Zero, not one: the founder stated an outcome, the manager has not planned yet,
// and a plan that does not exist must not be rendered as a step in progress.
ck("progress is a count of nothing yet, not a fabricated percentage",
  created.body.objective?.steps_total === 0 && created.body.objective?.steps_verified === 0,
  `${created.body.objective?.steps_total}/${created.body.objective?.steps_verified}`);

const missionsBefore = dump("Mission").filter((m) => m.kind === "machine_queue").length;
ck("zero machine missions exist before the first tick", missionsBefore === 0, String(missionsBefore));

/* ── 2. the tick delegates, by itself ──────────────────────────────────────── */

console.log("\n── tick 1: the Super Agent manages ─────────────────────────");
const t1 = await tick();
const m1 = managedFor(t1, objId);
ck("the cron tick ran the Super Agent", Boolean(m1), JSON.stringify(t1.body).slice(0, 200));
ck("objective is executing", m1?.status === "executing", m1?.blocked_reason ?? "");
const delegated = (m1?.applied || []).find((a) => a.type === "delegate");
ck("it delegated through the one funnel", delegated?.ok === true, JSON.stringify(delegated ?? {}));
ck("it chose the real hired employee", delegated?.agent_id === agentId);

const missionId = delegated?.mission_id ?? null;
const missionRow = dump("Mission").find((m) => m.id === missionId) ?? null;
ck("a real machine_queue Mission row exists", missionRow?.kind === "machine_queue", missionRow?.kind ?? "none");
ck("it carries the employee and the worker",
  missionRow?.agent_id === agentId && missionRow?.environment_id === envId);
ck("it has a frozen Contract", Boolean(missionRow?.contract_id));

const delegationStep = dump("Step").find((s) =>
  s.mission_id === missionId && String(s.title || "").startsWith("Delegated by super-agent://"));
ck("the ledger names the manager that created the work", Boolean(delegationStep), delegationStep?.title ?? "none");
ck("the delegation step is signed", Boolean(delegationStep?.signature || delegationStep?.sig || delegationStep?.hash),
  Object.keys(delegationStep ?? {}).join(","));
ck("the step cites the objective", delegationStep?.payload?.objective_id === objId);

const osAfterDelegate = await call("workspace", { action: "os", workspace_id: wsId });
const osObj = (osAfterDelegate.body.objectives || []).find((o) => o.id === objId);
ck("the OS snapshot carries the objective", Boolean(osObj), JSON.stringify(osAfterDelegate.body.objectives ?? []).slice(0, 120));
ck("the plan is now persisted, one step", osObj?.steps_total === 1 && osObj?.steps_verified === 0);
ck("its plan step is delegated, not verified", osObj?.plan?.[0]?.status === "delegated");
ck("nothing is in the founder's judgment queue yet",
  (osAfterDelegate.body.judgment?.items || []).filter((i) => i.objective_id === objId).length === 0);

/* ── 3. a second tick must not create a second mission ─────────────────────── */

console.log("\n── tick 2: idempotence ─────────────────────────────────────");
await tick();
const queueCount = dump("Mission").filter((m) => m.kind === "machine_queue").length;
ck("still exactly one machine mission", queueCount === 1, String(queueCount));

/* ── 4. a real worker claims it, and the verdict says no ───────────────────── */

console.log("\n── the worker runs it and FAILS ────────────────────────────");
const claim = await call("report", {
  action: "claim",
  workspace_id: wsId,
  mission_id: missionId,
  repo: REPO,
  machine_id: "harness:macbook",
  tools: ["cli://claude-code"],
}, null, machineAuth);
ck("the linked machine claimed the mission", claim.body.ok === true && claim.body.mission_id === missionId, claim.body.error ?? "");
const claimToken = claim.body.claim_token;

const failed = await call("report", {
  action: "close",
  workspace_id: wsId,
  mission_id: missionId,
  claim_token: claimToken,
  passed: false,
  summary: "npm test — 1 failing (rounding still off by a cent)",
  executor: "cli://claude-code",
}, null, machineAuth);
ck("the machine reported a failure", failed.body.ok === true, failed.body.error ?? "");
const failVerdict = dump("Verdict").find((v) => v.mission_id === missionId);
ck("an independent Verdict recorded the failure", failVerdict?.passed === false);

console.log("\n── tick 3: recovery, with nobody asked ─────────────────────");
const t3 = await tick();
const m3 = managedFor(t3, objId);
ck("the objective is still executing — recovery, not escalation", m3?.status === "executing", m3?.blocked_reason ?? "");
const retry = (m3?.applied || []).find((a) => a.type === "delegate");
ck("it re-delegated on its own", retry?.ok === true);
ck("the retry is a NEW mission", retry?.mission_id && retry.mission_id !== missionId);
ck("no founder question was raised", (m3?.applied || []).every((a) => a.type !== "escalate"));

const osDuringRetry = await call("workspace", { action: "os", workspace_id: wsId });
ck("the founder's judgment queue is still clear of this objective",
  (osDuringRetry.body.judgment?.items || []).filter((i) => i.objective_id === objId).length === 0);

/* ── 5. the retry passes, and only a verdict closes it ─────────────────────── */

console.log("\n── the worker runs it again and PASSES ─────────────────────");
const retryMission = retry.mission_id;
const claim2 = await call("report", {
  action: "claim",
  workspace_id: wsId,
  mission_id: retryMission,
  repo: REPO,
  machine_id: "harness:macbook",
  tools: ["cli://claude-code"],
}, null, machineAuth);
ck("the machine claimed the retry", claim2.body.ok === true, claim2.body.error ?? "");

const passed = await call("report", {
  action: "close",
  workspace_id: wsId,
  mission_id: retryMission,
  claim_token: claim2.body.claim_token,
  passed: true,
  summary: "npm test — all green, rounding case covered",
  executor: "cli://claude-code",
  runtime_snapshot: {
    schema: "stwin.report.v1",
    verified: true,
    passed: true,
    phase: "COMPLETE",
    summary: "stwin verify PASS — clean worktree at HEAD",
    unattended_hours: 0.4,
    citations: { ledger_events: 31, local_head: localHead(31) },
  },
}, null, machineAuth);
ck("the machine reported a verified pass", passed.body.ok === true, passed.body.error ?? "");

console.log("\n── tick 4: close on verification ───────────────────────────");
const t4 = await tick();
const m4 = managedFor(t4, objId);
ck("the objective is ACHIEVED", m4?.status === "achieved", m4?.status ?? "none");
ck("every step is verified", m4?.steps_verified === m4?.steps_total && m4?.steps_total === 1);

const objRow = dump("Objective").find((o) => o.id === objId);
ck("the outcome cites the independent verdict",
  (objRow?.evidence || []).some((e) => e.type === "verdict"),
  JSON.stringify(objRow?.evidence ?? []).slice(0, 160));
ck("the outcome cites the runtime snapshot",
  (objRow?.evidence || []).some((e) => e.type === "runtime_snapshot"));
const planRow = dump("Plan").find((p) => p.objective_id === objId);
ck("the objective points at exactly one plan row",
  Boolean(planRow) && objRow?.plan_id === planRow.id,
  `${objRow?.plan_id} vs ${planRow?.id}`);
ck("both missions are recorded on the plan, not just the winning one",
  (planRow?.mission_ids || []).length === 2,
  JSON.stringify(planRow?.mission_ids ?? []));
ck("the plan links its verified step to the mission that actually closed it",
  planRow?.steps?.[0]?.status === "verified"
  && (planRow?.mission_ids || []).includes(planRow?.steps?.[0]?.mission_id),
  JSON.stringify(planRow?.steps?.[0] ?? {}).slice(0, 160));
// The plan was revised: it was written once, delegated, retried after the failing
// verdict, redelegated and closed. A revision counter that never moved would mean
// the manager's changes of mind were overwritten instead of recorded.
ck("the plan recorded that it was revised", (planRow?.revision || 0) >= 2, String(planRow?.revision));
ck("and says what changed, in the queue's own vocabulary",
  (planRow?.revisions || []).some((r) => r.reason === "delegate")
  && (planRow?.revisions || []).some((r) => r.reason === "retry" || r.reason === "pending")
  && (planRow?.revisions || []).some((r) => r.reason === "verified"),
  JSON.stringify((planRow?.revisions || []).map((r) => r.reason)));
ck("it is closed", Boolean(objRow?.closed_at));

const t5 = await tick();
ck("a terminal objective is not managed again", !managedFor(t5, objId));

/* ── 6. the refusal paths ──────────────────────────────────────────────────── */

console.log("\n── an objective with no definition of success ──────────────");
const noTarget = await call("workspace", {
  action: "create_objective",
  workspace_id: wsId,
  statement: "Make the product better",
  department_id: "engineering",
});
const noTargetId = noTarget.body.objective.id;
const tNoTarget = managedFor(await tick(), noTargetId);
ck("it is blocked, not started", tNoTarget?.status === "blocked", tNoTarget?.status ?? "");
ck("and it says why: no target", tNoTarget?.blocked_reason === "no_target");
ck("no mission was invented", dump("Mission").filter((m) => m.kind === "machine_queue").length === 2);

console.log("\n── an objective in a department with nobody in it ──────────");
const unstaffed = await call("workspace", {
  action: "create_objective",
  workspace_id: wsId,
  statement: "Close the books for Q3",
  target: "A reconciled ledger with no open items",
  department_id: "finance",
});
const unstaffedId = unstaffed.body.objective.id;
const tUnstaffed = managedFor(await tick(), unstaffedId);
ck("it is blocked NOT STAFFED", tUnstaffed?.blocked_reason === "not_staffed", tUnstaffed?.blocked_reason ?? "");
ck("no employee was fabricated", dump("Mission").filter((m) => m.kind === "machine_queue").length === 2);

console.log("\n── both land in the ONE judgment queue ─────────────────────");
const osBlocked = await call("workspace", { action: "os", workspace_id: wsId });
const queue = osBlocked.body.judgment?.items || [];
const objItems = queue.filter((i) => i.kind === "objective");
ck("two blocked objectives are in the queue", objItems.length === 2, String(objItems.length));
ck("the queue count includes them", osBlocked.body.judgment.count >= 2);
ck("citations name them as objectives", osBlocked.body.judgment.citations.blocked_objectives === 2);
ck("NOT STAFFED is stated, not softened",
  objItems.some((i) => /NOT STAFFED/.test(i.title)),
  objItems.map((i) => i.title).join(" | "));
ck("Finance shows the judgment it owns",
  (osBlocked.body.departments?.departments || []).find((d) => d.id === "finance")?.needs_you === 1);
ck("doing nothing is described honestly",
  objItems.every((i) => /stays blocked/.test(i.decision?.if_nothing || "")));
ck("no second 'needs you' counter was invented",
  osBlocked.body.brief.stats.awaiting_you === osBlocked.body.judgment.count);

const tRepeat = managedFor(await tick(), unstaffedId);
ck("a blocked objective does not ask again every tick",
  (tRepeat?.applied || []).filter((a) => a.type === "escalate" && a.approval_id).length === 0);

/* ── 7. the machine door: a Super Agent as an external program ─────────────── */

console.log("\n── the machine door (P0-A) ─────────────────────────────────");
const minted = await call("workspace", {
  action: "create_service_token",
  workspace_id: wsId,
  name: "super-agent-harness",
});
ck("service-account token minted", minted.body.ok === true && String(minted.body.token || "").startsWith("stsa_"), minted.body.error ?? "");
const saAuth = { authorization: `Bearer ${minted.body.token}` };

const machineOs = await call("workspace", { action: "os", workspace_id: wsId }, null, saAuth);
ck("a program can read company state", machineOs.body.ok === true, machineOs.body.error ?? "");
ck("including its own objectives", (machineOs.body.objectives || []).length >= 3, String((machineOs.body.objectives || []).length));
ck("and the same single judgment queue", machineOs.body.judgment?.count === osBlocked.body.judgment.count);

const machineDetail = await call("workspace", {
  action: "mission_detail",
  workspace_id: wsId,
  mission_id: retryMission,
}, null, saAuth);
ck("a program can observe an outcome", machineDetail.body.verdict?.passed === true, machineDetail.body.error ?? "");

const machineDirection = await call("workspace", {
  action: "create_objective",
  workspace_id: wsId,
  statement: "Give myself more work",
  target: "more work",
}, null, saAuth);
ck("a program may NOT write its own direction",
  machineDirection.status === 403 && machineDirection.body.reason === "action_not_available_to_machine_principal",
  `${machineDirection.status} ${JSON.stringify(machineDirection.body).slice(0, 120)}`);

const machineCancel = await call("workspace", {
  action: "cancel_objective",
  workspace_id: wsId,
  objective_id: objId,
}, null, saAuth);
ck("nor cancel one", machineCancel.status === 403);

/* ── 8. the founder can still stop it ──────────────────────────────────────── */

console.log("\n── the founder stops an objective ──────────────────────────");
const cancelled = await call("workspace", {
  action: "cancel_objective",
  workspace_id: wsId,
  objective_id: unstaffedId,
});
ck("cancelled", cancelled.body.objective?.status === "cancelled", cancelled.body.error ?? "");
ck("and the manager stops managing it", !managedFor(await tick(), unstaffedId));

/* ── 9. the user is asked, the user answers, and the answer is carried out ───────────── */

/**
 * The escalation channel, both ways, on real handler code.
 *
 * Raising a `judgment` question was already built. READING the reply was not:
 * the tick loaded only unanswered rows, so Approve and Deny produced identical
 * behaviour and the manager re-ran the work either way. Everything below runs
 * through `functions/answer` — the same handler the founder's button calls.
 */
console.log("\n── an objective that exhausts recovery asks THEM ────────────");
const askObj = await call("workspace", {
  action: "create_objective",
  workspace_id: wsId,
  statement: "Make the invoice PDF render on Windows",
  target: "npm test passes with a Windows rendering case covered",
  department_id: "engineering",
});
const askId = askObj.body.objective?.id ?? null;
ck("objective created", Boolean(askId), askObj.body.error ?? "");

/** Claim a mission and report a real failing verdict on it. */
const failMission = async (id, note) => {
  const c = await call("report", {
    action: "claim", workspace_id: wsId, mission_id: id,
    repo: REPO,
    machine_id: "harness:macbook", tools: ["cli://claude-code"],
  }, null, machineAuth);
  return call("report", {
    action: "close", workspace_id: wsId, mission_id: id,
    claim_token: c.body.claim_token, passed: false, summary: note,
    executor: "cli://claude-code",
  }, null, machineAuth);
};

const a1 = managedFor(await tick(), askId);
const askMission1 = (a1?.applied || []).find((x) => x.type === "delegate")?.mission_id ?? null;
ck("delegated once", Boolean(askMission1), JSON.stringify(a1 ?? {}).slice(0, 140));
await failMission(askMission1, "npm test — 1 failing (fonts)");

const a2 = managedFor(await tick(), askId);
const askMission2 = (a2?.applied || []).find((x) => x.type === "delegate")?.mission_id ?? null;
ck("the first failure is recovered without asking", a2?.status === "executing" && Boolean(askMission2),
  a2?.blocked_reason ?? "");
await failMission(askMission2, "npm test — still 1 failing (fonts)");

const a3 = managedFor(await tick(), askId);
ck("the SECOND failure exhausts recovery and blocks", a3?.status === "blocked", a3?.status ?? "");
ck("and it says why", a3?.blocked_reason === "recovery_exhausted", a3?.blocked_reason ?? "");
const raised = (a3?.applied || []).find((x) => x.type === "escalate");
ck("a real Approval was raised, not a notification", Boolean(raised?.approval_id), JSON.stringify(raised ?? {}));

const askApproval = dump("Approval").find((x) => x.id === raised?.approval_id) ?? null;
ck("it is the THIRD kind — not payment, not operational", askApproval?.kind === "judgment", askApproval?.kind ?? "none");
ck("it names the manager that asked", askApproval?.raised_by === "super-agent://engineering", askApproval?.raised_by ?? "");
ck("it points at the objective the founder is really deciding about", askApproval?.objective_id === askId);
ck("it is born unanswered — a manager never answers itself", askApproval?.answered === false);
ck("and the question offers the two moves the manager actually has",
  /Approve to try again/.test(askApproval?.question || "") && /deny to stop/.test(askApproval?.question || ""),
  String(askApproval?.question).slice(0, 120));

console.log("\n── it reaches the ONE queue, exactly once ──────────────────");
const osAsked = await call("workspace", { action: "os", workspace_id: wsId });
const mine = (osAsked.body.judgment?.items || []).filter((i) =>
  i.approval_id === askApproval?.id || i.objective_id === askId || i.mission_id === askMission2);
ck("one problem is one row", mine.length === 1, JSON.stringify(mine.map((i) => i.kind)));
ck("it arrives as an approval the user can answer", mine[0]?.kind === "approval");
ck("carrying real evidence, not a generated summary", Boolean(mine[0]?.evidence));
ck("and citations that name the approval and the mission",
  (mine[0]?.citations || []).some((c) => c.type === "approval" && c.id === askApproval?.id)
  && (mine[0]?.citations || []).some((c) => c.type === "mission"),
  JSON.stringify(mine[0]?.citations ?? []));
ck("the Twin shows what it knows and applies none of it", mine[0]?.twin?.confident === false);
ck("no second 'needs you' counter appeared",
  osAsked.body.brief.stats.awaiting_you === osAsked.body.judgment.count,
  `${osAsked.body.brief.stats.awaiting_you} vs ${osAsked.body.judgment.count}`);
const deptSum = (osAsked.body.departments?.departments || []).reduce((n, d) => n + d.needs_you, 0)
  + (osAsked.body.departments?.unassigned?.needs_you || 0);
ck("sum(dept.needs_you) + unassigned === judgment.count, with the new kind present",
  deptSum === osAsked.body.judgment.count, `${deptSum} vs ${osAsked.body.judgment.count}`);

console.log("\n── the founder answers ─────────────────────────────────────");
const stranger = await call("answer",
  { approval_id: askApproval.id, answer: "approve" },
  { email: "mallory@elsewhere.test", id: "u9", role: "user" });
ck("someone outside the workspace cannot answer it", stranger.status === 403, String(stranger.status));

const offMenu = await call("answer", { approval_id: askApproval.id, answer: "maybe" });
ck("an answer outside the offered options is refused", offMenu.status === 400, String(offMenu.status));

const missionBefore = dump("Mission").find((m) => m.id === askMission2)?.status;
const answered = await call("answer", { approval_id: askApproval.id, answer: "approve" });
ck("the user answers through the real handler", answered.body.ok === true, answered.body.error ?? "");
ck("and it becomes precedent, with a pattern to learn against",
  typeof answered.body.twin?.pattern === "string" && answered.body.twin.pattern.length > 0,
  JSON.stringify(answered.body.twin ?? {}));
ck("one answer is not yet a policy — the Twin will still ask",
  answered.body.twin?.will_answer_next_time === false, answered.body.twin?.reason ?? "");

// The bug this closes on the cloud side: `answer` used to flip ANY non-payment
// approval's mission to `running`. A judgment row is a question about an
// objective, and the failed mission it cites is evidence — resurrecting it would
// have shown the founder a mission running that nobody was running.
const missionAfter = dump("Mission").find((m) => m.id === askMission2)?.status;
ck("answering did not resurrect the failed mission it cites",
  missionAfter === missionBefore && missionAfter === "failed", `${missionBefore} → ${missionAfter}`);
ck("the approval is recorded as answered by a human",
  dump("Approval").find((x) => x.id === askApproval.id)?.answered_by === "human");

console.log("\n── and the manager carries it out ──────────────────────────");
const a4 = managedFor(await tick(), askId);
ck("the objective resumed — their answer was READ, not just stored",
  a4?.status === "executing", `${a4?.status} / ${a4?.blocked_reason}`);
const resumed = (a4?.applied || []).find((x) => x.type === "delegate");
ck("with a fresh attempt on a NEW mission", resumed?.ok === true
  && resumed.mission_id !== askMission1 && resumed.mission_id !== askMission2,
  JSON.stringify(resumed ?? {}));
ck("and it did not ask the same question again",
  (a4?.applied || []).every((x) => x.type !== "escalate"), JSON.stringify(a4?.applied ?? []));

const osAnswered = await call("workspace", { action: "os", workspace_id: wsId });
ck("the row left their queue when the user answered it",
  (osAnswered.body.judgment?.items || []).every((i) => i.approval_id !== askApproval.id));
ck("the answered decision is folded into company memory (§22)",
  (osAnswered.body.memory || []).length > 0, String((osAnswered.body.memory || []).length));

const a5 = managedFor(await tick(), askId);
ck("and a five-minute cron does not re-decide the same answer",
  (a5?.applied || []).every((x) => x.type !== "delegate" && x.type !== "escalate"),
  JSON.stringify(a5?.applied ?? []));

/* ── 10. CONTINUE: it does not stop after one mission ──────────────────────── */

/**
 * The responsibility that decides whether the founder is still the dispatcher.
 *
 * Everything above proves ONE mission managed well. A manager that handles one
 * mission and goes quiet has removed nothing — the founder still has to come
 * back, notice the worker finished, and hand out the next piece. The product
 * test is *"Did the founder still have to manage the agents by hand?"*
 *
 * So this section states a three-step objective ONCE and then never speaks to
 * the system as the founder again. The only calls made between the first tick
 * and the last are `advance` (the cron) and `report` (a machine reporting its
 * own work). If a founder decision were load-bearing anywhere in the chain, the
 * approval count at the end could not be zero.
 */
console.log("\n── a three-step objective, stated once ─────────────────────");
const contObj = await call("workspace", {
  action: "create_objective",
  workspace_id: wsId,
  statement: "Land the multi-currency invoice change",
  target: "npm test passes with a currency case covered, and the change is documented",
  department_id: "engineering",
  horizon: "this week",
  plan: [
    { title: "Write the failing test", goal: "Add a failing test for multi-currency rounding", done_when: "npm-test" },
    { title: "Fix the conversion", goal: "Fix the currency conversion so the new test passes", done_when: "npm-test" },
    { title: "Document it", goal: "Document the currency handling in the README" },
  ],
});
const contId = contObj.body.objective?.id ?? null;
ck("objective created with a founder-authored plan", Boolean(contId), contObj.body.error ?? "");
ck("all three steps are recorded, none of them started",
  contObj.body.objective?.steps_total === 3 && contObj.body.objective?.steps_verified === 0,
  `${contObj.body.objective?.steps_total}/${contObj.body.objective?.steps_verified}`);

/** A machine claims the mission and reports a verified pass. No founder involved. */
const workerVerifies = async (missionId, summary) => {
  const c = await call("report", {
    action: "claim", workspace_id: wsId, mission_id: missionId,
    repo: REPO,
    machine_id: "harness:macbook", tools: ["cli://claude-code"],
  }, null, machineAuth);
  return call("report", {
    action: "close", workspace_id: wsId, mission_id: missionId,
    claim_token: c.body.claim_token, passed: true, summary,
    executor: "cli://claude-code",
    runtime_snapshot: {
      schema: "stwin.report.v1", verified: true, passed: true, phase: "COMPLETE",
      summary: "stwin verify PASS — clean worktree at HEAD",
      unattended_hours: 0.3, citations: { ledger_events: 22, local_head: localHead(22) },
    },
  }, null, machineAuth);
};

/** Every question this objective has ever put to the founder. Must stay empty. */
const askedHer = () => dump("Approval").filter((a) => a.objective_id === contId);

const contMissions = [];
for (const n of [1, 2, 3]) {
  const t = managedFor(await tick(), contId);
  const del = (t?.applied || []).find((a) => a.type === "delegate");
  ck(`tick delegated step ${n}`, del?.ok === true && del.step_order === n,
    `${del?.step_order ?? "none"} — ${JSON.stringify(t ?? {}).slice(0, 140)}`);
  ck(`step ${n} went to the real hired employee`, del?.agent_id === agentId, del?.agent_id ?? "none");
  ck(`step ${n} is a NEW mission, not a resurrected one`,
    Boolean(del?.mission_id) && !contMissions.includes(del.mission_id), del?.mission_id ?? "none");
  ck(`the objective is executing, not waiting on them`, t?.status === "executing", t?.blocked_reason ?? "");
  ck(`${n - 1} of 3 verified so far — progress is counted, never estimated`,
    t?.steps_verified === n - 1 && t?.steps_total === 3, `${t?.steps_verified}/${t?.steps_total}`);
  ck(`nothing was asked of the founder to reach step ${n}`, askedHer().length === 0,
    JSON.stringify(askedHer().map((a) => a.question)).slice(0, 160));

  contMissions.push(del.mission_id);
  const closed = await workerVerifies(del.mission_id, `step ${n} — all green`);
  ck(`the machine reported step ${n} verified`, closed.body.ok === true, closed.body.error ?? "");
}

console.log("\n── the objective closes itself ─────────────────────────────");
const contFinal = managedFor(await tick(), contId);
ck("the objective is ACHIEVED", contFinal?.status === "achieved", contFinal?.status ?? "none");
ck("all three steps closed on independent verdicts",
  contFinal?.steps_verified === 3 && contFinal?.steps_total === 3,
  `${contFinal?.steps_verified}/${contFinal?.steps_total}`);

// THE PROOF. One founder action (stating the outcome), three real missions,
// three independent verdicts, zero founder questions.
ck("THE FOUNDER WAS NEVER THE DISPATCHER — zero questions across the whole plan",
  askedHer().length === 0, JSON.stringify(askedHer().map((a) => a.question)).slice(0, 200));
ck("three distinct missions were created, one per step",
  new Set(contMissions).size === 3, JSON.stringify(contMissions));

const contPlan = dump("Plan").find((p) => p.objective_id === contId);
ck("the plan records all three missions", (contPlan?.mission_ids || []).length === 3,
  JSON.stringify(contPlan?.mission_ids ?? []));
ck("each step names the mission that actually closed it",
  (contPlan?.steps || []).every((s, i) => s.status === "verified" && s.mission_id === contMissions[i]),
  JSON.stringify((contPlan?.steps || []).map((s) => [s.order, s.status, s.mission_id])));
ck("the plan revision history shows three delegations and three closures",
  (contPlan?.revisions || []).filter((r) => r.reason === "delegate").length === 3
  && (contPlan?.revisions || []).filter((r) => r.reason === "verified").length === 3,
  JSON.stringify((contPlan?.revisions || []).map((r) => r.reason)));
// A clean run is not a recovery. Every step here succeeded first time, so the
// word "retry" must not appear anywhere in the history the founder reads.
ck("and it does not call a first attempt a retry",
  (contPlan?.revisions || []).every((r) => r.reason !== "retry"),
  JSON.stringify((contPlan?.revisions || []).map((r) => r.reason)));

const contRow = dump("Objective").find((o) => o.id === contId);
ck("the outcome names the missions, so the founder can follow it to a row",
  contMissions.every((m) => String(contRow?.outcome_summary || "").includes(m)),
  String(contRow?.outcome_summary ?? "").slice(0, 200));
ck("and it cites three independent verdicts, one per step",
  new Set((contRow?.evidence || []).filter((e) => e.type === "verdict").map((e) => e.mission_id)).size === 3,
  JSON.stringify((contRow?.evidence || []).filter((e) => e.type === "verdict")).slice(0, 220));
const reported = (contFinal?.applied || []).find((a) => a.type === "report_outcome");
ck("the reported outcome carries a citation per step",
  (reported?.citations || []).length === 3
  && reported.citations.every((c) => contMissions.includes(c.mission_id)),
  JSON.stringify(reported?.citations ?? []));

const osCont = await call("workspace", { action: "os", workspace_id: wsId });
// Checked by mission id as well as by objective id: a `stuck_worker` row names a
// mission and may carry no objective, so an objective-only check could pass
// simply because the queue speaks a different language about the same work.
ck("it never appeared in the founder's judgment queue, by objective or by mission",
  (osCont.body.judgment?.items || []).every((i) =>
    i.objective_id !== contId && !contMissions.includes(i.mission_id)),
  JSON.stringify((osCont.body.judgment?.items || []).map((i) => [i.kind, i.mission_id])));
ck("a terminal multi-step objective is not managed again", !managedFor(await tick(), contId));

/* ── 11. THE PRODUCT TEST: one objective, no plan, nobody asked ─────────────── */

/**
 * ONE OBJECTIVE, AND THE FOUNDER WRITES NO STEPS.
 *
 * Section 10 above proves the manager can CARRY a plan. It does not prove the
 * founder can stop writing one — every step there, including its `done_when`,
 * was typed into `create_objective` by them. The readiness audit is precise about
 * what that leaves: *"There is no planner … 'Give one objective and walk away' is
 * not implementable today."*
 *
 * So this section states an outcome and a definition of success — the two fields
 * `create_objective` requires — and NOTHING ELSE. No `plan`, no `done_when`, no
 * step titles. From there to a verified outcome the only calls made are
 * `advance` (the cron) and `report` (a machine reporting its own work).
 *
 * THE DISTINGUISHING OBSERVABLE, and it is not "a mission appeared". A mission
 * appeared before this lane too — it just carried the statement alone. What is
 * asserted here is that the delegated mission carries
 *
 *   · the founder's TARGET, in the goal a real worker reads, and
 *   · a `done_when` from the vocabulary, chosen because THIS company has already
 *     closed verified steps on it, cited by mission id,
 *
 * neither of which existed on a plan-less objective before. If the planner were
 * removed, the goal would be the bare statement and `done_when` would be null,
 * and both assertions fail on the exact strings.
 */
console.log("\n── ONE objective, no plan, no questions ────────────────────");
const soloBefore = dump("Mission").filter((m) => m.kind === "machine_queue").length;
const solo = await call("workspace", {
  action: "create_objective",
  workspace_id: wsId,
  statement: "Stop the nightly export dropping the last row",
  target: "npm test passes with a case covering the final row of the export",
  department_id: "engineering",
  horizon: "by Friday",
  // No `plan`. This is the whole point of the section.
});
const soloId = solo.body.objective?.id ?? null;
ck("objective created from two sentences and nothing else", Boolean(soloId), solo.body.error ?? "");
ck("the user authored no steps", (solo.body.objective?.steps_total ?? 0) === 0,
  String(solo.body.objective?.steps_total));

const s1 = managedFor(await tick(), soloId);
ck("the cron tick PLANNED it — the plan is the manager's, not theirs",
  s1?.plan_source === "objective", `${s1?.plan_source} / ${s1?.blocked_reason}`);
ck("and it is one step, not invented sub-steps", s1?.steps_total === 1, String(s1?.steps_total));
ck("the objective is executing", s1?.status === "executing", s1?.blocked_reason ?? "");

const soloDel = (s1?.applied || []).find((a) => a.type === "delegate");
ck("it delegated through the one funnel", soloDel?.ok === true, JSON.stringify(soloDel ?? {}));
const soloMission = soloDel?.mission_id ?? null;
ck("exactly one new machine mission exists",
  dump("Mission").filter((m) => m.kind === "machine_queue").length === soloBefore + 1);

const soloRow = dump("Mission").find((m) => m.id === soloMission) ?? null;
// THE FIELD THAT USED TO STOP AT THE OBJECTIVE ROW.
ck("the mission a real worker will claim carries the founder's definition of success",
  String(soloRow?.goal || "").includes("npm test passes with a case covering the final row of the export"),
  String(soloRow?.goal || "").slice(0, 160));
ck("and their horizon", String(soloRow?.goal || "").includes("by Friday"));
ck("and it says the manager wrote this step, not them",
  /written by the Super Agent from the objective row/.test(String(soloRow?.goal || "")));
// The definition of done is frozen into the CONTRACT, as a verifier NAME — the
// only shape the wire is allowed to carry. Checked on the frozen row rather than
// on the manager's own report of itself.
const soloContract = dump("Contract").find((c) => c.id === soloRow?.contract_id) ?? null;
ck("its frozen contract names a verifier from the vocabulary, not a command",
  JSON.stringify(soloContract?.checks ?? []).includes("Local verification: npm-test"),
  JSON.stringify(soloContract?.checks ?? []).slice(0, 200));
const soloQueued = dump("Step").find((s) =>
  s.mission_id === soloMission && String(s.title || "").startsWith("Queued"));
ck("nothing was quarantined — the manager did not hand a command to a shell",
  soloQueued?.payload?.done_when === "npm-test" && !soloQueued?.payload?.done_when_rejected,
  JSON.stringify(soloQueued?.payload ?? {}).slice(0, 200));

const soloLedger = dump("Step").find((s) =>
  s.mission_id === soloMission && String(s.title || "").startsWith("Delegated by super-agent://"));
ck("the signed ledger records WHERE the step came from",
  soloLedger?.payload?.plan_source === "objective", JSON.stringify(soloLedger?.payload ?? {}).slice(0, 160));
ck("citing the objective fields it was read out of",
  (soloLedger?.payload?.plan_provenance || []).some((c) => c.type === "objective_field" && c.field === "target"),
  JSON.stringify(soloLedger?.payload?.plan_provenance ?? []).slice(0, 200));
ck("and the verified step whose verifier it adopted",
  (soloLedger?.payload?.plan_provenance || []).some((c) => c.type === "verified_step" && c.mission_id),
  JSON.stringify(soloLedger?.payload?.plan_provenance ?? []).slice(0, 240));

const soloPlanRow = dump("Plan").find((p) => p.objective_id === soloId);
ck("the founder's revision history says the plan was written and by what source",
  (soloPlanRow?.revisions || []).some((r) => r.reason === "planned" && /source: objective/.test(r.detail || "")),
  JSON.stringify((soloPlanRow?.revisions || []).map((r) => r.reason)));

/** Every question this objective has ever put to the founder. Must stay empty. */
const soloAsked = () => dump("Approval").filter((a) => a.objective_id === soloId);
ck("nothing was asked of them to get this far", soloAsked().length === 0,
  JSON.stringify(soloAsked().map((a) => a.question)).slice(0, 200));

const soloClaim = await call("report", {
  action: "claim", workspace_id: wsId, mission_id: soloMission,
  repo: REPO,
  machine_id: "harness:macbook", tools: ["cli://claude-code"],
}, null, machineAuth);
ck("a linked machine claimed the planned mission", soloClaim.body.ok === true, soloClaim.body.error ?? "");
// The machine is handed the SAME definition of done the plan declared — a plan
// that says one bar while the worker runs another is a plan the founder is shown
// and the verdict does not measure.
ck("and is handed the definition of done the plan declared",
  soloClaim.body.done_when === "npm-test", String(soloClaim.body.done_when));

const soloClose = await call("report", {
  action: "close", workspace_id: wsId, mission_id: soloMission,
  claim_token: soloClaim.body.claim_token, passed: true,
  summary: "npm test — all green, final row covered",
  executor: "cli://claude-code",
  runtime_snapshot: {
    schema: "stwin.report.v1", verified: true, passed: true, phase: "COMPLETE",
    summary: "stwin verify PASS — clean worktree at HEAD",
    unattended_hours: 0.2, citations: { ledger_events: 17, local_head: localHead(17) },
  },
}, null, machineAuth);
ck("the machine reported a verified pass", soloClose.body.ok === true, soloClose.body.error ?? "");

const soloFinal = managedFor(await tick(), soloId);
ck("the objective is ACHIEVED", soloFinal?.status === "achieved", soloFinal?.status ?? "none");
ck("on an independent verdict, not on the manager's own say-so",
  (dump("Objective").find((o) => o.id === soloId)?.evidence || []).some((e) => e.type === "verdict"));

// THE PROOF. One founder action — two sentences — and a verified outcome.
ck("THE FOUNDER WROTE NO PLAN AND ANSWERED NO QUESTION",
  soloAsked().length === 0 && soloFinal?.status === "achieved",
  `${soloAsked().length} question(s), status ${soloFinal?.status}`);

/* ── 12. and what it refuses to do instead of inventing one ────────────────── */

/**
 * The negative that keeps the positive honest.
 *
 * An objective with no definition of success cannot be planned — not because the
 * words are hard, but because nothing could ever judge it. A planner willing to
 * fill that in is a planner willing to fill anything in. §6 above already proves
 * `no_target` blocks; what is asserted here is that the PLANNER did not quietly
 * write a step first and let the block arrive afterwards.
 */
console.log("\n── an objective it cannot honestly plan ────────────────────");
const unplannableBefore = dump("Mission").filter((m) => m.kind === "machine_queue").length;
const unplannable = await call("workspace", {
  action: "create_objective",
  workspace_id: wsId,
  statement: "Make the export better and faster and also nicer to read",
  department_id: "engineering",
  // No target. Nothing here could judge it.
});
const unplannableId = unplannable.body.objective?.id ?? null;
const u1 = managedFor(await tick(), unplannableId);
ck("it is blocked, not started", u1?.status === "blocked", u1?.status ?? "");
ck("and it says why, in the founder's own vocabulary", u1?.blocked_reason === "no_target", u1?.blocked_reason ?? "");
ck("no step was written for it — five conjunctions produced zero phases",
  (u1?.steps_total ?? 0) === 0, String(u1?.steps_total));
ck("and no mission was created",
  dump("Mission").filter((m) => m.kind === "machine_queue").length === unplannableBefore,
  String(dump("Mission").filter((m) => m.kind === "machine_queue").length));
const unplannablePlan = dump("Plan").find((p) => p.objective_id === unplannableId);
ck("its plan row stayed empty rather than acquiring invented steps",
  (unplannablePlan?.steps || []).length === 0, JSON.stringify(unplannablePlan?.steps ?? []).slice(0, 160));

const osUnplannable = await call("workspace", { action: "os", workspace_id: wsId });
ck("it reaches the founder through the ONE queue, as a sentence not a token",
  (osUnplannable.body.judgment?.items || []).some((i) =>
    i.objective_id === unplannableId && /definition of success/i.test(i.title || "")),
  JSON.stringify((osUnplannable.body.judgment?.items || [])
    .filter((i) => i.objective_id === unplannableId).map((i) => i.title)));

console.log(`\n${bad ? "FAILED" : "ALL PASSED"} — Super Agent v1 end to end (${bad} failures)`);
console.log(`
Proven here on real handler code: objective → plan → employee selection →
delegation through enqueueMachineMission → observation → automatic recovery →
close on an independent verdict → escalation into the one judgment queue → the
founder ANSWERING that escalation through the answer function, the answer being
folded into the Twin, and the manager carrying it out on the next tick.

And CONTINUE: a three-step objective stated once, carried to ACHIEVED across
three missions and three independent verdicts, with zero Approval rows raised —
the founder acted exactly once, at the start.

And PLAN: an objective stated as two sentences with NO steps at all, planned by
the manager from the objective row plus this company's own verified history,
delegated with the founder's definition of success inside the mission goal and a
done_when cited to the missions that already passed it, closed on an
independent verdict — and beside it an objective that cannot be judged, which
produced a block and zero steps rather than a plausible decomposition.

NOT proven here: that a real Claude Code session executed the mission. This
harness's "worker" is the real report/claim/close API driven by the test, not
morning + stwin on a machine. The live proof of that link is a separate run.
`);
Deno.exit(bad ? 1 : 0);
