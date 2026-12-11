/**
 * A PLAN THE MAC PROPOSES WAITS FOR THEM — ON THE REAL HANDLERS, LOCALLY.
 *
 *   ./scripts/local-plane-plan.sh
 *
 * The same rig as chain.js: the real `workspace` and `answer` handlers,
 * unmodified, with Deno.serve intercepted, against a PostgreSQL cluster that
 * scripts/migrations-apply-check.sh built from every migration. The one
 * stand-in is the rig's own: a browser bearer is an email resolved against
 * auth.users (pg-supabase-client.js says so). No network, no deploy.
 *
 * It walks the founder's rulings of 2026-09-23/24 end to end: the worker
 * proposes, advance holds the objective, only their approval makes it the plan,
 * the plan's first step is what runs, and a declined proposal falls back to the
 * one-mission path it replaced.
 */
import { raw, rows } from "./pg-supabase-client.js";
import { hashCliToken } from "../../supabase/functions/_shared/cli-token.ts";
import { hashServiceToken } from "../../supabase/functions/_shared/service-token.ts";

const ROOT = new URL("../../supabase/", import.meta.url);
globalThis.fetch = (...a) => { throw new Error(`plan-proposal: unexpected real fetch — ${a[0]}`); };

const H = new Map();
const realServe = Deno.serve;
for (const name of ["workspace", "answer"]) {
  const captured = [];
  Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
  await import(new URL(`functions/${name}/index.ts`, ROOT).href + "?v=plan-proposal");
  Deno.serve = realServe;
  H.set(name, captured[0]);
}
Deno.env.set("SUPABASE_URL", "http://local.plane.invalid");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "local-plane-no-hosted-project");

const call = async (fn, body, bearer) => {
  const headers = { "content-type": "application/json" };
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  const res = await H.get(fn)(new Request(`http://fn/${fn}`, { method: "POST", headers, body: JSON.stringify(body ?? {}) }));
  return { status: res.status, body: await res.json() };
};

let failures = 0;
const check = (label, ok, detail = "") => {
  console.log(`  ${ok ? "✓" : "✗"} ${label}${ok ? "" : `  — ${detail}`}`);
  if (!ok) failures++;
};
const j = (v) => JSON.stringify(v);

const RUN = crypto.randomUUID().slice(0, 8);
const OWNER = `owner-${RUN}@localplane.test`;
const CLI = `stwin_plan_${RUN}`;
const WS = crypto.randomUUID();
const OBJ_A = crypto.randomUUID();
const OBJ_B = crypto.randomUUID();
const seed = await raw(`
  insert into auth.users (id, email) values ('${crypto.randomUUID()}', '${OWNER}');
  insert into public.workspaces (id, name, owner_email, member_emails, plan, cli_token_hash)
    values ('${WS}', 'Acme', '${OWNER}', array['${OWNER}']::text[], 'founder', '${await hashCliToken(CLI)}');
  insert into public.repositories (workspace_id, full_name, status) values ('${WS}', 'acme/api', 'active');
  insert into public.objectives (id, workspace_id, statement, status) values
    ('${OBJ_A}', '${WS}', 'Add rate limiting to the public API', 'open');
`);
if (!seed.ok) throw new Error(`seed failed: ${seed.error.message}\n${seed.error.details}`);

const STEPS = [
  { goal: "Add a token-bucket rate limiter middleware with tests", title: "Rate limiter", done_when: "npm-test" },
  { goal: "Apply the limiter to every public route and test a 429", title: "Wire public routes", done_when: "npm-test" },
];
const objRow = async (id) => (await rows(`select plan, proposed_plan, plan_decision from public.objectives where id = '${id}'`))[0];
const missionsFor = async (id) => await rows(`select goal from public.missions where objective_id = '${id}' order by created_at`);

const hired = await call("workspace", {
  action: "hire_agent", workspace_id: WS, display_name: "Ada", department_id: "engineering",
  executor_uri: "cli://claude-code", repo: "acme/api",
}, OWNER);
if (hired.status !== 200) throw new Error(`fixture hire failed: ${hired.status} ${j(hired.body)}`);
await raw(`update public.objectives set department_id = 'engineering' where workspace_id = '${WS}'`);

console.log("\n── 1. the worker asks which objectives want a plan");
const listed = await call("workspace", { action: "objectives_to_plan", workspace_id: WS }, CLI);
check("the open, unplanned objective is offered", listed.status === 200 && listed.body.objectives?.some((o) => o.id === OBJ_A), j(listed.body).slice(0, 200));

console.log("\n── 2. it proposes");
const one = await call("workspace", { action: "propose_plan", workspace_id: WS, objective_id: OBJ_A, plan: STEPS.slice(0, 1) }, CLI);
check("a one-step plan is refused — the objective restated", one.status === 400, `${one.status} ${j(one.body)}`);
const proposed = await call("workspace", { action: "propose_plan", workspace_id: WS, objective_id: OBJ_A, plan: STEPS }, CLI);
check("a two-step plan is accepted as a PROPOSAL with an approval", proposed.status === 200 && Boolean(proposed.body.approval_id), `${proposed.status} ${j(proposed.body)}`);
const a1 = await objRow(OBJ_A);
check("plan is still empty; the steps sit in proposed_plan", a1.plan === null && Array.isArray(a1.proposed_plan) && a1.proposed_plan.length === 2, j(a1));
const again = await call("workspace", { action: "propose_plan", workspace_id: WS, objective_id: OBJ_A, plan: STEPS }, CLI);
check("a second proposal for the same objective is refused", again.status === 409, `${again.status} ${j(again.body)}`);
const listed2 = await call("workspace", { action: "objectives_to_plan", workspace_id: WS }, CLI);
check("the proposed objective is no longer offered", !listed2.body.objectives?.some((o) => o.id === OBJ_A), j(listed2.body));
const appr = (await rows(`select pattern, kind, answered, question from public.approvals where id = '${proposed.body.approval_id}'`))[0];
check("one plan_proposal approval, unanswered, listing both steps by their goals",
  appr?.pattern === "plan_proposal" && appr?.answered === false
    && /1\. Add a token-bucket rate limiter/.test(appr?.question) && /2\. Apply the limiter/.test(appr?.question), j(appr));

console.log("\n── 3. advance holds the objective while the user has not answered");
const adv1 = await call("workspace", { action: "advance", workspace_id: WS }, OWNER);
check("advance answers", adv1.status === 200, `${adv1.status} ${j(adv1.body).slice(0, 300)}`);
check("no mission was started for the proposed objective", (await missionsFor(OBJ_A)).length === 0, j(await missionsFor(OBJ_A)));
check("advance says why", j(adv1.body).includes("their answer to the proposed plan"), j(adv1.body).slice(0, 400));

console.log("\n── 4. only the user can make it the plan");
const machineAnswer = await call("answer", { approval_id: proposed.body.approval_id, answer: "approve", workspace_id: WS }, CLI);
check("the worker's own token cannot answer it", machineAnswer.status >= 400, `${machineAnswer.status} ${j(machineAnswer.body)}`);
check("…and the plan is still empty", (await objRow(OBJ_A)).plan === null, j(await objRow(OBJ_A)));
const approved = await call("answer", { approval_id: proposed.body.approval_id, answer: "approve", workspace_id: WS }, OWNER);
check("the user approves", approved.status === 200 && approved.body.plan_adopted === true, `${approved.status} ${j(approved.body).slice(0, 300)}`);
const a2 = await objRow(OBJ_A);
check("the proposal is now the plan, and the decision is theirs", j(a2.plan) === j(a2.proposed_plan) && a2.plan_decision === "approved", j(a2));

console.log("\n── 5. advance runs the plan's first step");
const adv2 = await call("workspace", { action: "advance", workspace_id: WS }, OWNER);
const mA = await missionsFor(OBJ_A);
check("one mission, and it is step 1's goal", adv2.status === 200 && mA.length === 1 && mA[0].goal === STEPS[0].goal, `${adv2.status} ${j(mA)} ${j(adv2.body).slice(0, 300)}`);

console.log("\n── 6. a declined proposal falls back to one mission");
await raw(`insert into public.objectives (id, workspace_id, statement, status, department_id)
  values ('${OBJ_B}', '${WS}', 'Write the onboarding email', 'open', 'engineering')`);
const pB = await call("workspace", { action: "propose_plan", workspace_id: WS, objective_id: OBJ_B, plan: STEPS }, CLI);
check("a fresh objective takes a proposal", pB.status === 200, `${pB.status} ${j(pB.body)}`);
const denied = await call("answer", { approval_id: pB.body.approval_id, answer: "deny", workspace_id: WS }, OWNER);
const b1 = await objRow(OBJ_B);
check("declined: no plan, the decision recorded", denied.status === 200 && b1.plan === null && b1.plan_decision === "declined", `${denied.status} ${j(b1)}`);
const listed3 = await call("workspace", { action: "objectives_to_plan", workspace_id: WS }, CLI);
check("a declined objective is not offered for planning again", !listed3.body.objectives?.some((o) => o.id === OBJ_B), j(listed3.body));
await call("workspace", { action: "advance", workspace_id: WS }, OWNER);
const mB = await missionsFor(OBJ_B);
check("advance starts it as one mission, as before", mB.length === 1 && /^Advance objective: /.test(mB[0].goal), j(mB));

// ── review 2026-09-24: the dead ends it found, each walked ───────────────
const newObjective = async (statement) => {
  const id = crypto.randomUUID();
  await raw(`insert into public.objectives (id, workspace_id, statement, status, department_id)
    values ('${id}', '${WS}', '${statement}', 'open', 'engineering')`);
  return id;
};

console.log("\n── 7. a machine cannot answer a plan — even one holding mission:answer");
const SVC = `stsa_plan_${RUN}`;
await raw(`insert into public.service_tokens (workspace_id, token_prefix, token_hash, scopes)
  values ('${WS}', 'stsa_', '${await hashServiceToken(SVC)}', array['mission:answer','mission:enqueue'])`);
const OBJ_C = await newObjective("Add audit logging");
const pC = await call("workspace", { action: "propose_plan", workspace_id: WS, objective_id: OBJ_C, plan: STEPS }, CLI);
const svcAnswer = await call("answer", { approval_id: pC.body.approval_id, answer: "approve", workspace_id: WS }, SVC);
check("refused before anything is written", svcAnswer.status === 403 && svcAnswer.body.reason === "plan_needs_founder", `${svcAnswer.status} ${j(svcAnswer.body)}`);
const cardC = (await rows(`select answered from public.approvals where id = '${pC.body.approval_id}'`))[0];
check("the card is still open for them", cardC?.answered === false, j(cardC));

console.log("\n── 8. a proposal whose card is gone does not hold the objective for ever");
await raw(`update public.approvals set answered = true, answer = 'approve', answered_by = 'policy' where id = '${pC.body.approval_id}'`);
await call("workspace", { action: "advance", workspace_id: WS }, OWNER);
const c1 = await objRow(OBJ_C);
const mC = await missionsFor(OBJ_C);
check("recorded as declined, and the objective runs as one mission", c1.plan_decision === "declined" && mC.length === 1, `${j(c1)} ${j(mC)}`);

console.log("\n── 9. cancelling an objective closes its plan card");
const OBJ_D = await newObjective("Rename the billing module");
const pD = await call("workspace", { action: "propose_plan", workspace_id: WS, objective_id: OBJ_D, plan: STEPS }, CLI);
const cancelled = await call("workspace", { action: "cancel_objective", workspace_id: WS, objective_id: OBJ_D }, OWNER);
const cardD = (await rows(`select answered from public.approvals where id = '${pD.body.approval_id}'`))[0];
check("cancelled, and its card no longer asks", cancelled.status === 200 && cardD?.answered === true, `${cancelled.status} ${j(cardD)}`);
const lateApprove = await call("answer", { approval_id: pD.body.approval_id, answer: "approve", workspace_id: WS }, OWNER);
check("a late approve adopts nothing", lateApprove.status === 409 && (await objRow(OBJ_D)).plan === null, `${lateApprove.status} ${j(await objRow(OBJ_D))}`);

console.log("\n── 10. the user can read every step the user approves");
const OBJ_E = await newObjective("Rebuild the reporting pipeline");
const LONG = Array.from({ length: 12 }, (_, i) => ({
  goal: `Step ${i + 1}: ${"migrate one report and prove it matches the old output exactly ".repeat(3)}`,
  title: `Step ${i + 1}`, done_when: "npm-test",
}));
const pE = await call("workspace", { action: "propose_plan", workspace_id: WS, objective_id: OBJ_E, plan: LONG }, CLI);
// A goal the card would cut with "…" is text the user would approve unseen: refused, nothing stored (audit F61).
check("a plan whose card would cut a goal is refused, and nothing is stored",
  pE.status === 400 && pE.body.reason === "plan_too_long_to_show" && (await objRow(OBJ_E)).proposed_plan === null, `${pE.status} ${j(pE.body)}`);
const FITS = Array.from({ length: 12 }, (_, i) => ({
  goal: `Step ${i + 1}: migrate one report`, title: `Step ${i + 1}`, done_when: "npm-test",
}));
const pE2 = await call("workspace", { action: "propose_plan", workspace_id: WS, objective_id: OBJ_E, plan: FITS }, CLI);
const qE = (await rows(`select question from public.approvals where id = '${pE2.body.approval_id}'`))[0]?.question || "";
check("a 12-step plan that fits is shown whole, every step numbered, the closing line kept",
  pE2.status === 200 && qE.length <= 1000 && /\n12\. /.test(qE) && /Deny and the objective runs as one mission/.test(qE)
  && FITS.every((st) => qE.includes(st.goal)), `${pE2.status} len=${qE.length}`);
check("each line shows the step's goal, not only its title", /1\. Step 1: migrate one report/.test(qE), qE.slice(0, 200));

console.log("\n── 11. settle_approval closes only the worker's own questions");
const missionId = (await rows(`select id from public.missions where objective_id = '${OBJ_A}' limit 1`))[0].id;
const esc = crypto.randomUUID();
await raw(`insert into public.approvals (id, workspace_id, mission_id, objective_id, question, kind, raised_by, owner_email)
  values ('${esc}', '${WS}', '${missionId}', '${OBJ_A}', 'escalation', 'judgment', 'super-agent', '${OWNER}')`);
const settleEsc = await call("workspace", { action: "settle_approval", workspace_id: WS, approval_id: esc, mission_id: missionId, choice: "approve", author: "default" }, CLI);
check("an escalation is refused", settleEsc.status === 403 && settleEsc.body.reason === "not_a_worker_question", `${settleEsc.status} ${j(settleEsc.body)}`);
// A card that names no raiser is not the worker's (audit F238): create_approval
// tags the linked CLI token's cards decision_bridge, and only those settle.
const unraised = crypto.randomUUID();
await raw(`insert into public.approvals (id, workspace_id, mission_id, question, owner_email)
  values ('${unraised}', '${WS}', '${missionId}', 'Ship on Friday?', '${OWNER}')`);
const settleUnraised = await call("workspace", { action: "settle_approval", workspace_id: WS, approval_id: unraised, mission_id: missionId, choice: "approve", author: "twin" }, CLI);
check("a card with no raiser is refused", settleUnraised.status === 403 && settleUnraised.body.reason === "not_a_worker_question", `${settleUnraised.status} ${j(settleUnraised.body)}`);
const own = crypto.randomUUID();
await raw(`insert into public.approvals (id, workspace_id, mission_id, question, raised_by, owner_email)
  values ('${own}', '${WS}', '${missionId}', 'Run ls?', 'decision_bridge', '${OWNER}')`);
const badChoice = await call("workspace", { action: "settle_approval", workspace_id: WS, approval_id: own, mission_id: missionId, choice: "maybe", author: "default" }, CLI);
check("a choice that is not one of its options is refused", badChoice.status === 400 && badChoice.body.reason === "not_an_option", `${badChoice.status} ${j(badChoice.body)}`);
const goodChoice = await call("workspace", { action: "settle_approval", workspace_id: WS, approval_id: own, mission_id: missionId, choice: "deny", author: "default" }, CLI);
check("its own question, with one of its options, is closed as policy", goodChoice.status === 200 && goodChoice.body.answered_by === "policy", `${goodChoice.status} ${j(goodChoice.body)}`);

console.log(failures ? `\n✗ ${failures} check(s) failed` : "\n✓ every check passed");
Deno.exit(failures ? 1 : 0);
