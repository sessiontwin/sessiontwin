/**
 * THE COMPANY BRAIN, END TO END, THROUGH THE REAL FUNCTIONS.
 *
 * Nothing here is a unit test with a stub in front of it. `workspace`, `advance`
 * and `answer` are the real handlers; the row-level rules are read from the real
 * `base44/entities/*.json`; the tick is the same `advance` the GitHub Actions
 * cron drives. The only thing that is not real is the machine — no Claude Code
 * session runs, so a mission is completed by the real `report` API driven by
 * this file rather than by `morning` + `stwin`.
 *
 * WHAT IT PROVES, in the order the founder would experience it:
 *
 *   1. The user types "Grow the company" and closes their laptop. NO agent launches,
 *      no mission is created, and no money is spent — through the real funnel,
 *      not in a unit test's imagination.
 *   2. The company can say WHY, out of its own rows: what it can already
 *      measure, what is limiting it, who could execute, and what it does not
 *      know. That reasoning is a durable row the user can read.
 *   3. Their attention is not asked for twice. The refusal produces exactly ONE
 *      item in the ONE judgment queue, and the Brain adds no second count.
 *   4. The user restates it with a target. The company's decision CHANGES, a second
 *      reasoning record is written, and a real mission is created and delegated
 *      to a real hired employee.
 *   5. A tick over an unchanged company writes nothing. A reasoning record that
 *      appears every five minutes measures the cron, not the company.
 *   6. What the company learns is a row with citations, folded ONCE.
 *   7. The founder can READ all of it and the Brain cannot be reached by a
 *      browser client at all — `Belief` and `Deliberation` are `create: false`,
 *      `update: false`, `delete: false`, enforced by the real rules.
 *
 * WHAT IT DOES NOT PROVE: that a real Claude Code session executed anything, or
 * that any of this survives four hours unattended. Both are separate runs, and
 * the second is a gate this repository has not yet passed.
 *
 *   deno run -A test/harness/brain-run.js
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
  await import(new URL(`base44/functions/${n}/entry.js`, ROOT).href + `?v=brain-${n}`);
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

const machineMissions = () => dump("Mission").filter((m) => m.kind === "machine_queue");
const deliberations = () => dump("Deliberation");
const beliefs = () => dump("Belief");
const brainFor = (res, wsIdWanted) =>
  (res.body?.brain?.workspaces || []).find((w) => w.workspace_id === wsIdWanted) || null;

/* ── a real company: one linked machine, one hired engineer ────────────────── */

console.log("\n── setting up a real company ───────────────────────────────");
const tok = await call("workspace", { action: "create_cli_token", workspace_id: wsId });
ck("CLI token minted (the workspace has a linked machine)",
  tok.body.ok === true && Boolean(tok.body.token), tok.body.error ?? "");
const machineAuth = { authorization: `Bearer ${tok.body.token}` };

await call("report", {
  action: "claim",
  workspace_id: wsId,
  repo: REPO,
  machine_id: "harness:macbook",
  machine_label: "macbook",
  tools: ["cli://claude-code"],
}, null, machineAuth);
const envs = await call("workspace", { action: "list_environments", workspace_id: wsId });
const envId = envs.body.environments?.[0]?.id ?? null;
ck("Execution Worker registered", Boolean(envId), JSON.stringify(envs.body).slice(0, 120));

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
await call("workspace", {
  action: "assign_agent_environment",
  workspace_id: wsId,
  agent_id: agentId,
  environment_id: envId,
});

/* ── 1. "Grow the company" ─────────────────────────────────────────────────── */

console.log('\n── the founder types "Grow the company" and walks away ─────');
const grow = await call("workspace", {
  action: "create_objective",
  workspace_id: wsId,
  statement: "Grow the company",
  department_id: "engineering",
  // No target. This is a DIRECTION, and nothing in the company can judge it.
});
const growId = grow.body.objective?.id ?? null;
ck("the objective was accepted — the user is not made to fill in a form first", Boolean(growId), grow.body.error ?? "");
ck("and it claims nothing about having started",
  grow.body.objective?.status === "planning" && (grow.body.objective?.steps_total ?? 0) === 0);

const beforeMissions = machineMissions().length;
const t1 = await tick();

ck("THE CRON RAN, AND NO AGENT LAUNCHED",
  machineMissions().length === beforeMissions,
  `${machineMissions().length} machine mission(s) exist`);

const w1 = brainFor(t1, wsId);
ck("the Company Brain thought about the company", Boolean(w1), JSON.stringify(t1.body?.brain ?? {}).slice(0, 200));

const growDeferred = (w1?.deferred || []).find((d) => d.objective_id === growId);
ck("it deferred the direction rather than spending on it",
  growDeferred?.decision === "founder_judgment_required",
  JSON.stringify(w1?.deferred ?? []).slice(0, 200));
ck("and it named what it does not know",
  (growDeferred?.unknowns || []).some((u) => /no target is recorded/.test(u)),
  JSON.stringify(growDeferred?.unknowns ?? []).slice(0, 200));

/* ── 2. it can say WHY, out of rows ────────────────────────────────────────── */

console.log("\n── and it can say why, from its own rows ───────────────────");
const growThought = deliberations().find((d) => d.objective_id === growId);
ck("a durable reasoning record was written", Boolean(growThought), `${deliberations().length} row(s)`);
ck("it carries exactly one decision from the closed vocabulary",
  growThought?.decision === "founder_judgment_required", growThought?.decision ?? "none");
ck("it cites rows rather than narrating", (growThought?.citations || []).length > 0,
  `${(growThought?.citations || []).length} citation(s)`);
ck("it names what would count as done in THIS company",
  /npm-test|verifier/.test(String(growThought?.verification || "")),
  String(growThought?.verification || "").slice(0, 120));
ck("it states no plan and no expected outcome — nothing was started",
  !growThought?.plan && !growThought?.expected_outcome);
ck("it attacked its own decision and recorded what did not hold",
  (growThought?.challenges || []).length === 7
  && (growThought?.challenges || []).some((c) => c.verdict === "broken"),
  `${(growThought?.challenges || []).length} challenge(s)`);
ck("the Brain, not a person, is on the record as having decided it",
  growThought?.recorded_by === "brain://company", growThought?.recorded_by ?? "none");

/* ── 3. their attention is asked for once, in the one queue ──────────────────── */

console.log("\n── it asks for their attention exactly once ──────────────────");
const os1 = await call("workspace", { action: "os", workspace_id: wsId });
const queue1 = os1.body.judgment?.items || [];
const forGrow = queue1.filter((i) => i.objective_id === growId);
ck("ONE queue item for this objective, not two", forGrow.length === 1,
  `${forGrow.length} item(s): ${forGrow.map((i) => i.title).join(" | ")}`);
ck("and it is the Super Agent's own sentence, which the user can act on",
  forGrow[0]?.title === "Objective has no definition of success", forGrow[0]?.title ?? "none");

ck("the Brain section is on the snapshot the user already loads", Boolean(os1.body.brain),
  Object.keys(os1.body ?? {}).join(","));
ck("it reports their attention per verified outcome as UNKNOWN, not 0.00",
  os1.body.brain?.attention?.known === false && os1.body.brain?.attention?.value === null,
  JSON.stringify(os1.body.brain?.attention ?? {}).slice(0, 140));
ck("it reports what the company knows, by kind, as counts",
  Object.values(os1.body.brain?.knowledge ?? {}).every((n) => typeof n === "number"),
  JSON.stringify(os1.body.brain?.knowledge ?? {}));
ck("its decision summary carries no chain of thought",
  (os1.body.brain?.decisions || []).every((d) => d.options === undefined && d.context === undefined));

/* ── 4. the user restates it, and the company changes its mind ──────────────────── */

console.log("\n── the user states what success means, and it starts work ───────");
const measurable = await call("workspace", {
  action: "create_objective",
  workspace_id: wsId,
  statement: "Grow the company: ship the paid tier",
  target: "npm test passes with a regression test covering the checkout path",
  department_id: "engineering",
  horizon: "this week",
});
const realId = measurable.body.objective?.id ?? null;
ck("the measurable objective was created", Boolean(realId), measurable.body.error ?? "");

const deliberationsBefore = deliberations().length;
const t2 = await tick();
const w2 = brainFor(t2, wsId);

const realThought = deliberations().find((d) => d.objective_id === realId);
ck("the Brain reached a DIFFERENT decision on the measurable one",
  realThought?.decision === "proceed", realThought?.decision ?? "none");
ck("a second reasoning record was written", deliberations().length > deliberationsBefore,
  `${deliberationsBefore} → ${deliberations().length}`);
ck("it is not deferred",
  !(w2?.deferred || []).some((d) => d.objective_id === realId),
  JSON.stringify(w2?.deferred ?? []).slice(0, 160));

const fromBrain = (t2.body?.brain?.managed?.managed || []).find((m) => m.objective === realId);
const fromSA = (t2.body?.super_agents?.managed || []).find((m) => m.objective === realId);
const delegated = [...(fromBrain?.applied || []), ...(fromSA?.applied || [])].find((a) => a.type === "delegate");
ck("A REAL MISSION WAS CREATED, through the one funnel", delegated?.ok === true,
  JSON.stringify({
    brain: fromBrain?.applied,
    sa: fromSA?.applied,
    missions: machineMissions().length,
  }).slice(0, 280));
ck("and it went to the real hired employee", delegated?.agent_id === agentId);
/* AND THE DIRECTION IS NO LONGER DEFERRED — which is the correct answer, not a
 * regression, and it is the single most important behaviour in this file.
 *
 * By now the Super Agent has blocked it on `no_target` and put the question in
 * their queue. From that moment the objective's tick is the ONLY thing that can
 * read their answer when the user gives one, and it creates no mission — so the Brain
 * sends it to the FRONT rather than deferring it. An earlier version of this
 * layer withheld blocked objectives, and the consequence was that a founder
 * could answer and nothing would happen, forever. */
const growThoughtNow = deliberations().filter((d) => d.objective_id === growId).pop();
ck("once the manager has asked them, the direction is prioritised rather than deferred",
  !(w2?.deferred || []).some((d) => d.objective_id === growId)
  && (w2?.order || [])[0] === growId,
  JSON.stringify({ order: w2?.order, deferred: (w2?.deferred || []).map((d) => d.objective_id) }));
ck("and the change of mind is on the record with its reason",
  growThoughtNow?.decision === "proceed" && /goes first/.test(String(growThoughtNow?.why || "")),
  String(growThoughtNow?.why || "").slice(0, 160));

/* ── 5. a tick over an unchanged company writes nothing ────────────────────── */

console.log("\n── a tick that changed nothing records nothing ─────────────");
const rowsBefore = deliberations().length;
const beliefsBefore = beliefs().length;
await tick();
ck("no reasoning record appeared for a company that did not change",
  deliberations().length === rowsBefore, `${rowsBefore} → ${deliberations().length}`);
ck("and nothing was learned twice", beliefs().length === beliefsBefore,
  `${beliefsBefore} → ${beliefs().length}`);

/* ── 6. what it learns is a row with citations ─────────────────────────────── */

console.log("\n── what the company learns is a row, not a sentence ────────");
const learned = beliefs();
ck("every belief the Brain folded cites at least one row",
  learned.every((b) => Array.isArray(b.citations) && b.citations.length > 0),
  `${learned.length} belief(s)`);
ck("every belief declares what SORT of claim it is",
  learned.every((b) => ["assumption", "uncertainty", "policy", "failure", "learning"].includes(b.kind)),
  learned.map((b) => b.kind).join(",") || "none yet");

/* ── 7. the user can read it; nothing else can touch it ─────────────────────────── */

console.log("\n── the founder can read it, and nobody can write it ────────");
const { entities } = await import("./base44-fake.js").then((m) => ({ entities: m }));
void entities;

const BOB = { email: "bob@example.com", id: "u2", role: "user", full_name: "Bob" };
const mine = await call("workspace", { action: "os", workspace_id: wsId });
ck("the founder's own snapshot carries their Brain", Boolean(mine.body.brain));

const stranger = await call("workspace", { action: "os", workspace_id: wsId }, BOB);
ck("a stranger cannot read this company's Brain at all",
  stranger.status !== 200 || !stranger.body.brain,
  `status ${stranger.status}`);

// The rules themselves, read from the real entity files rather than asserted
// about. A Brain that could reach the store directly would be a Brain that can
// grant itself permission, and §19 forbids exactly that.
for (const name of ["Belief", "Deliberation"]) {
  const rls = rules.get(name) ?? {};
  ck(`${name} cannot be created, updated or deleted by any client`,
    rls.create === false && rls.update === false && rls.delete === false,
    JSON.stringify({ create: rls.create, update: rls.update, delete: rls.delete }));
}

/* ── the verdict ───────────────────────────────────────────────────────────── */

console.log(`\n${bad === 0 ? "ALL CHECKS PASSED" : `${bad} CHECK(S) FAILED`}\n`);
if (bad === 0) {
  console.log(`Proven end to end, through the real \`workspace\` / \`advance\` / \`report\` handlers
and the real row-level rules:

A founder stated a DIRECTION — four words, nothing that could judge them — and
the company did not launch an agent, did not create a mission and did not spend
anything. It wrote down why, out of its own rows, with citations and with the
part of its own reasoning it was least sure about. Their queue grew by exactly one
item, and that item was the one the user could act on.

The user then stated what success would mean. The company changed its decision on the
record, wrote a second reasoning row saying so, and delegated a real mission to a
real hired employee through the one funnel.

NOT proven here: that a real Claude Code session executed the mission — this
harness's worker is the real report/claim/close API driven by the test, not
morning + stwin on a machine. And nothing here runs for four hours; the
long-running gate is a separate run this repository has not yet passed.`);
}
Deno.exit(bad === 0 ? 0 : 1);
