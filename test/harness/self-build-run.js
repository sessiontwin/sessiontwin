/**
 * The internal company — SessionTwin building SessionTwin — end to end, on the
 * real handlers.
 *
 * `workspace`, `advance` and `report` are the deployed functions, imported as-is.
 * The entity row rules come from the real `base44/entities/*.json`. The tick is
 * the same `advance` the cron calls every five minutes. What is faked is the
 * platform underneath — the store and the `{ data }` envelope — and the closing
 * note says so rather than implying otherwise.
 *
 * The loop it proves:
 *
 *   the founder hands over them `.stwin/build-backlog.yaml`
 *     → ONE Objective (the outcome: the backlog is empty and the suite is green)
 *       and ONE Plan whose steps are the items, in dependency order
 *     → the Engineering Super Agent delegates item 1 — and ONLY item 1 —
 *       through the ONE funnel, to a real hired employee
 *     → a machine claims it, runs it, and an INDEPENDENT verdict decides
 *     → item 1 is PASS *because of the verdict*, and only then does item 2 start
 *     → a mission that closes "completed" with no verdict does NOT advance the
 *       backlog; it blocks and enters the ONE judgment queue
 *     → the whole backlog closes only when every item carries a verdict
 *
 * And the refusals: no employee → NOT STAFFED in the founder's one queue; a
 * done_when that is a command → refused at the door; a cycle → refused and
 * named; a second backlog while one is running → refused.
 *
 *   deno run -A test/harness/self-build-run.js
 */
import { registerFunction, reset, setUser, rules, seedWorkspace, seedRepository, dump } from "./base44-fake.js";

/**
 * The chain a real machine cites when it closes.
 *
 * ADDED, not relaxed. `report/entry.js:readCloseHead` refuses a `machine_queue`
 * completion that cites no chain, because nothing otherwise distinguishes a
 * real close from a report nobody's runtime produced. Every close below already
 * claimed a verified result; without a head those were claims the cloud could
 * not bind to a ledger. The fixture now sends what a real machine sends. No
 * assertion in this file was changed, weakened or removed to make that true.
 */
const localHead = (seq) => ({
  hash: String(seq).padStart(2, "0").repeat(32),
  seq,
  chain_length: seq,
  chain_ok: true,
});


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
for (const n of ["workspace", "report", "advance", "verify"]) {
  const c = [];
  Deno.serve = (h) => { c.push(h); return { finished: Promise.resolve() }; };
  await import(new URL(`base44/functions/${n}/entry.js`, ROOT).href + `?v=sb-${n}`);
  Deno.serve = real;
  H.set(n, c[0]);
  registerFunction(n, c[0]);
}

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
/* The backlog document names this repository on its first line, and the
 * workspace has registered it — which is what makes the name a permission
 * rather than a wish. */
const REPO = "alice/sessiontwin";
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

const tick = () => call("advance", { cron_secret: "" }, null);
const managedFor = (res, objectiveId) =>
  (res.body?.super_agents?.managed || []).find((m) => m.objective === objectiveId) || null;
const selfBuildFor = (res, objectiveId) =>
  (res.body?.self_build?.self_build || []).find((s) => s.objective_id === objectiveId) || null;

/** The founder's own backlog document, in the shape `stwin backlog` reads. */
const BACKLOG = `
repo: alice/sessiontwin
parent_goal: "SessionTwin builds itself"

items:
  - id: regression-test
    goal: "Add the failing regression test for the rounding bug"
    done_when: "npm-test"
  - id: the-fix
    goal: "Fix the rounding so the new test passes"
    done_when: "npm-test"
    depends: [regression-test]
`;

/* ── 0. before anything is staffed ─────────────────────────────────────────── */

console.log("\n── the internal company, before it is staffed ──────────────");
const emptyStatus = await call("workspace", { action: "self_build_status", workspace_id: wsId });
ck("no backlog submitted reads as nothing submitted, not as green",
  emptyStatus.body.ok === true && (emptyStatus.body.self_build || []).length === 0
  && /No self-build backlog/.test(emptyStatus.body.note || ""),
  JSON.stringify(emptyStatus.body).slice(0, 140));

/* ── 1. the two refusals at the door ───────────────────────────────────────── */

console.log("\n── what the door refuses ───────────────────────────────────");
const commandBacklog = await call("workspace", {
  action: "submit_backlog",
  workspace_id: wsId,
  backlog: { items: [{ id: "a", goal: "g", done_when: "node --test test/backlog.test.js" }] },
});
ck("a done_when that is a COMMAND is refused, and the vocabulary is named",
  commandBacklog.status === 400 && (commandBacklog.body.accepted || []).includes("npm-test"),
  `${commandBacklog.status} ${String(commandBacklog.body.error).slice(0, 90)}`);

const cyclic = await call("workspace", {
  action: "submit_backlog",
  workspace_id: wsId,
  backlog: { items: [
    { id: "a", goal: "g", done_when: "npm-test", depends: ["b"] },
    { id: "b", goal: "g", done_when: "npm-test", depends: ["a"] },
  ] },
});
ck("a dependency CYCLE is refused and named, not left to look finished",
  cyclic.status === 400 && Array.isArray(cyclic.body.cycle) && cyclic.body.cycle.length >= 2,
  JSON.stringify(cyclic.body).slice(0, 120));

const empty = await call("workspace", { action: "submit_backlog", workspace_id: wsId, backlog: { items: [] } });
ck("an empty backlog is refused — nothing to do is not success", empty.status === 400,
  String(empty.body.error).slice(0, 80));

ck("and none of the three wrote an Objective", dump("Objective").length === 0, String(dump("Objective").length));

/* ── 2. NOT STAFFED, before anyone is hired ────────────────────────────────── */

console.log("\n── a backlog with nobody hired to run it ───────────────────");
const submitted = await call("workspace", { action: "submit_backlog", workspace_id: wsId, backlog: BACKLOG });
const objId = submitted.body.objective?.id ?? null;
ck("the backlog became ONE Objective and ONE Plan", Boolean(objId) && Boolean(submitted.body.plan?.id),
  submitted.body.error ?? "");
ck("the Engineering Super Agent owns the outcome",
  submitted.body.objective?.owner_super_agent === "super-agent://engineering");
ck("the FOUNDER owns the direction — source is founder, created_by is them",
  submitted.body.objective?.source === "founder" && submitted.body.objective?.created_by === ALICE.email);
ck("the items are in dependency order", JSON.stringify(submitted.body.order) === JSON.stringify(["regression-test", "the-fix"]),
  JSON.stringify(submitted.body.order));
ck("each plan step names its backlog item",
  (submitted.body.plan?.steps || []).map((s) => s.backlog_id).join(",") === "regression-test,the-fix");
ck("it does NOT claim to have started",
  submitted.body.state === "planning" && submitted.body.objective?.status === "planning");
ck("no mission was created by submitting a backlog",
  dump("Mission").filter((m) => m.kind === "machine_queue").length === 0);
ck("and nothing is PASS yet", submitted.body.self_build?.passed === 0 && submitted.body.self_build?.total === 2,
  JSON.stringify(submitted.body.self_build?.passed));

const tNotStaffed = await tick();
const mNotStaffed = managedFor(tNotStaffed, objId);
ck("the tick blocks it NOT STAFFED rather than inventing an employee",
  mNotStaffed?.blocked_reason === "not_staffed", mNotStaffed?.blocked_reason ?? "none");
ck("no mission was fabricated", dump("Mission").filter((m) => m.kind === "machine_queue").length === 0);

const sbNotStaffed = selfBuildFor(tNotStaffed, objId);
ck("and the tick's own report says NOT STAFFED", sbNotStaffed?.staffing === "NOT STAFFED",
  JSON.stringify(sbNotStaffed).slice(0, 140));

const osUnstaffed = await call("workspace", { action: "os", workspace_id: wsId });
const queueItems = (osUnstaffed.body.judgment?.items || []).filter((i) => i.objective_id === objId);
ck("it is in the ONE judgment queue", queueItems.length === 1, String(queueItems.length));
ck("NOT STAFFED is stated, not softened", /NOT STAFFED/.test(queueItems[0]?.title || ""), queueItems[0]?.title ?? "");
ck("no second 'needs you' counter was invented",
  osUnstaffed.body.brief.stats.awaiting_you === osUnstaffed.body.judgment.count,
  `${osUnstaffed.body.brief.stats.awaiting_you} vs ${osUnstaffed.body.judgment.count}`);

/* ── 3. hire a real employee and a real worker ─────────────────────────────── */

console.log("\n── the company hires an engineer ───────────────────────────");
const tok = await call("workspace", { action: "create_cli_token", workspace_id: wsId });
const machineAuth = { authorization: `Bearer ${tok.body.token}` };
await call("report", {
  action: "claim", workspace_id: wsId, machine_id: "harness:macbook",
  machine_label: "macbook", tools: ["cli://claude-code"],
}, null, machineAuth);
const envs = await call("workspace", { action: "list_environments", workspace_id: wsId });
const envId = envs.body.environments?.[0]?.id ?? null;
const hire = await call("workspace", {
  action: "hire_agent", workspace_id: wsId, display_name: "Claude",
  department_id: "engineering", role_title: "Lead Engineer",
  executor_uri: "cli://claude-code", auto_dispatch: false, hire_request_id: "hire-eng-1",
});
const agentId = hire.body.agent?.id ?? null;
ck("an AI Employee is hired into Engineering", Boolean(agentId), hire.body.error ?? "");
await call("workspace", {
  action: "assign_agent_environment", workspace_id: wsId, agent_id: agentId, environment_id: envId,
});

// The objective is blocked on an unanswered question; the founder unblocks it by
// hiring. Cancel + resubmit is how the user says "try again" without a new mechanism.
await call("workspace", { action: "cancel_objective", workspace_id: wsId, objective_id: objId });
const resubmitted = await call("workspace", { action: "submit_backlog", workspace_id: wsId, backlog: BACKLOG });
const obj = resubmitted.body.objective?.id ?? null;
ck("the backlog is resubmitted now that someone can run it", Boolean(obj), resubmitted.body.error ?? "");

const dup = await call("workspace", { action: "submit_backlog", workspace_id: wsId, backlog: BACKLOG });
ck("a SECOND backlog while one is running is refused — one manager per repository",
  dup.status === 409, `${dup.status} ${String(dup.body.error).slice(0, 70)}`);

/* ── 4. the manager delegates item 1, and only item 1 ──────────────────────── */

console.log("\n── tick: item 1 is delegated, item 2 waits ─────────────────");
const t1 = await tick();
const m1 = managedFor(t1, obj);
ck("the objective is executing", m1?.status === "executing", m1?.blocked_reason ?? "");
const d1 = (m1?.applied || []).find((a) => a.type === "delegate");
ck("it delegated through the one funnel", d1?.ok === true, JSON.stringify(d1 ?? {}));
ck("to the real hired employee", d1?.agent_id === agentId);
ck("exactly ONE machine mission exists", dump("Mission").filter((m) => m.kind === "machine_queue").length === 1,
  String(dump("Mission").filter((m) => m.kind === "machine_queue").length));

const sb1 = selfBuildFor(t1, obj);
ck("the self-build report says 0 of 2 passed and names what is running",
  sb1?.total === 2 && sb1?.passed === 0, JSON.stringify(sb1?.items));
ck("item 2 is blocked BY item 1, and says so",
  JSON.stringify(sb1?.items?.[1]?.blocked_by) === JSON.stringify(["regression-test"]),
  JSON.stringify(sb1?.items?.[1]));
ck("'the suite is green' is not claimed without a verdict", sb1?.suite?.observed === false);

const mission1 = d1?.mission_id;
const step1 = (resubmitted.body.plan?.steps || [])[0];
ck("the delegated step is the FIRST backlog item", step1?.backlog_id === "regression-test");

await tick();
ck("a second tick creates no second mission",
  dump("Mission").filter((m) => m.kind === "machine_queue").length === 1);

/* ── 5. a claim of success is not success ──────────────────────────────────── */

console.log("\n── the worker says done, and nobody verified it ────────────");
const claim1 = await call("report", {
  action: "claim", workspace_id: wsId, mission_id: mission1,
  repo: REPO,
  machine_id: "harness:macbook", tools: ["cli://claude-code"],
}, null, machineAuth);
ck("the linked machine claimed it", claim1.body.ok === true, claim1.body.error ?? "");

/* The agent's own word, with nothing behind it. The cloud refuses to record it
 * at all — a machine_queue mission cannot reach `completed` without a runtime
 * snapshot — so the backlog is not advanced by a claim, and the claim does not
 * even become a row. (`decideNext` has a second, later line of defence for a
 * mission that reaches a terminal status with no verdict: `unverified_close`,
 * covered in test/engineering-super-agent.test.js. This is the earlier one.) */
const unverified = await call("report", {
  action: "close", workspace_id: wsId, mission_id: mission1,
  claim_token: claim1.body.claim_token, status: "completed",
  summary: "I did it, trust me", executor: "cli://claude-code",
}, null, machineAuth);
ck("the cloud REFUSES a completion with no runtime evidence",
  unverified.body.ok !== true && /runtime_snapshot/.test(String(unverified.body.error)),
  String(unverified.body.error).slice(0, 90));

const tUnverified = await tick();
const sbUnverified = selfBuildFor(tUnverified, obj);
ck("no backlog item became PASS on a claim", sbUnverified?.passed === 0,
  JSON.stringify(sbUnverified?.items?.map((i) => i.status)));
ck("item 2 was not started behind it",
  dump("Mission").filter((m) => m.kind === "machine_queue").length === 1,
  String(dump("Mission").filter((m) => m.kind === "machine_queue").length));
ck("and no Verdict row was written by the claim",
  dump("Verdict").filter((v) => v.mission_id === mission1 && v.passed === true).length === 0);

/* ── 6. a real verdict, and only then does item 2 start ────────────────────── */

console.log("\n── the same mission, closed on real evidence ───────────────");
const obj3 = obj;
const missionA = mission1;
const claimA = claim1;
await call("report", {
  action: "close", workspace_id: wsId, mission_id: missionA,
  claim_token: claimA.body.claim_token, passed: true,
  summary: "npm test — the new regression test is in and red-then-green",
  executor: "cli://claude-code",
  runtime_snapshot: {
    schema: "stwin.report.v1", verified: true, passed: true, phase: "COMPLETE",
    summary: "stwin verify PASS", unattended_hours: 0.2, citations: { ledger_events: 24, local_head: localHead(24) },
  },
}, null, machineAuth);
const verdictA = dump("Verdict").find((v) => v.mission_id === missionA);
ck("an INDEPENDENT verdict was recorded", verdictA?.passed === true, JSON.stringify(verdictA ?? {}).slice(0, 100));

const tB = await tick();
const mB = managedFor(tB, obj3);
const sbB = selfBuildFor(tB, obj3);
ck("item 1 is PASS — because of the verdict, not the claim",
  sbB?.items?.[0]?.status === "PASS", JSON.stringify(sbB?.items?.[0]));
ck("and ONLY now is item 2 delegated",
  (mB?.applied || []).some((a) => a.type === "delegate" && a.ok), JSON.stringify(mB?.applied));
ck("the self-build report is 1 of 2, with a verdict cited",
  sbB?.passed === 1 && sbB?.total === 2 && sbB?.suite?.observed === true,
  JSON.stringify({ passed: sbB?.passed, suite: sbB?.suite }));
ck("the objective is still executing — not achieved on half a backlog",
  mB?.status === "executing", mB?.status ?? "");

const planB = dump("Plan").find((p) => p.objective_id === obj3);
const missionB = planB?.steps?.[1]?.mission_id;
ck("the second mission carries the second backlog item",
  planB?.steps?.[1]?.backlog_id === "the-fix" && Boolean(missionB),
  JSON.stringify(planB?.steps?.[1] ?? {}).slice(0, 120));

const claimB = await call("report", {
  action: "claim", workspace_id: wsId, mission_id: missionB,
  repo: REPO,
  machine_id: "harness:macbook", tools: ["cli://claude-code"],
}, null, machineAuth);
await call("report", {
  action: "close", workspace_id: wsId, mission_id: missionB,
  claim_token: claimB.body.claim_token, passed: true,
  summary: "npm test — all green",
  executor: "cli://claude-code",
  runtime_snapshot: {
    schema: "stwin.report.v1", verified: true, passed: true, phase: "COMPLETE",
    summary: "stwin verify PASS", unattended_hours: 0.3, citations: { ledger_events: 31, local_head: localHead(31) },
  },
}, null, machineAuth);

console.log("\n── the backlog is empty and the suite is green ─────────────");
const tC = await tick();
const mC = managedFor(tC, obj3);
const sbC = selfBuildFor(tC, obj3);
ck("the objective is ACHIEVED", mC?.status === "achieved", mC?.status ?? "");
ck("every backlog item is PASS", sbC?.passed === 2 && sbC?.complete === true,
  JSON.stringify(sbC?.items?.map((i) => i.status)));
ck("the self-build state reads COMPLETE", sbC?.state === "COMPLETE", sbC?.state ?? "");
ck("there is nothing eligible left to do", sbC?.next === null, JSON.stringify(sbC?.next));
const objRow = dump("Objective").find((o) => o.id === obj3);
ck("the outcome cites the independent verdicts",
  (objRow?.evidence || []).filter((e) => e.type === "verdict").length >= 2,
  JSON.stringify((objRow?.evidence || []).map((e) => e.type)));
ck("and the plan recorded that it was revised, step by step",
  (planB && dump("Plan").find((p) => p.objective_id === obj3)?.revision) >= 2,
  String(dump("Plan").find((p) => p.objective_id === obj3)?.revision));

ck("the founder's queue is clear of it", (await call("workspace", { action: "os", workspace_id: wsId }))
  .body.judgment.items.every((i) => i.objective_id !== obj3));

const tD = await tick();
ck("a finished backlog is not managed again", !managedFor(tD, obj3));

/* ── 7. the manager's ceiling ──────────────────────────────────────────────── */

console.log("\n── a program cannot hand itself a backlog ──────────────────");
const sa = await call("workspace", { action: "create_service_token", workspace_id: wsId, name: "self-build-harness" });
const saAuth = { authorization: `Bearer ${sa.body.token}` };
const machineSubmit = await call("workspace", {
  action: "submit_backlog", workspace_id: wsId, backlog: BACKLOG,
}, null, saAuth);
ck("a machine principal may NOT submit a backlog",
  machineSubmit.status === 403 && machineSubmit.body.reason === "action_not_available_to_machine_principal",
  `${machineSubmit.status} ${JSON.stringify(machineSubmit.body).slice(0, 100)}`);

console.log(`\n${bad ? "FAILED" : "ALL PASSED"} — the internal company, end to end (${bad} failures)`);
console.log(`
Proven here on real handler code: a backlog document → one Objective + one Plan →
employee selection → delegation through enqueueMachineMission → an independent
verdict → the NEXT item only after the previous one passed → achieved, with the
verdict ids cited. And the refusals: NOT STAFFED, command done_when, cycle,
duplicate backlog, machine principal.

NOT proven here: that a real Claude Code session executed any of it. This
harness's "worker" is the real report/claim/close API driven by the test, not
morning + stwin on a machine — so this is INTEGRATION-TESTED, not LIVE-PROVEN.
The machine-side runner (\`stwin backlog run\`) is a separate program that reads
the same document from disk; the two share the format and the eligibility rule,
and \`test/engineering-super-agent.test.js\` is what keeps them agreeing.
`);
Deno.exit(bad ? 1 : 0);
