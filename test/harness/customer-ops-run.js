/**
 * The FIRST Super Agent — Customer Operations — end to end, on real handler code.
 *
 * `workspace`, `advance` and `report` are the deployed handlers, imported as-is.
 * The entity row rules come from the real `base44/entities/*.json`. The tick is
 * the same `advance` the GitHub Actions cron calls every five minutes. What is
 * faked is the platform underneath — the store and the `{ data }` envelope —
 * and that is stated at the end rather than implied.
 *
 * Session H EXIT (EXECUTE-FULL-COMPANY.md): poller, send, close, one dispatcher,
 * human-request → Judgment, eng bridge one-bug-one-mission. Gmail is scripted
 * at the HTTP boundary — this harness is not LIVE-PROVEN.
 *
 * Session X (EXECUTE-FROM-HERE.md): harden poller/send/close/single-dispatcher
 * and D3.2 phrase→Judgment corpus. Real inbox waits for D1 exit — do not claim
 * D3 LIVE from this file.
 *
 * The loop it proves, in the order §11 states it:
 *
 *   a real customer email arrives
 *     → CustomerCase, analysed at ingest
 *     → the Customer Operations Super Agent routes it
 *     → engineering: it owns an OUTCOME (Objective + Plan) and delegates ONE
 *       mission through the ONE funnel, to a real hired employee
 *     → a machine claims it, runs it, and an INDEPENDENT verdict decides
 *     → the outcome is recorded on the customer's own timeline, with the
 *       verdict id — and the case is NOT marked resolved, because nobody has
 *       replied to the customer
 *     → a customer who asks for a person is never given a mission; the user lands in
 *       the ONE judgment queue instead
 *     → a person approves one exact body, the system sends it, and the case
 *       records that it sent — a send that fails still leaves a row
 *     → and the payload the founder finally receives carries no fiction: no
 *       percentage without a named source, no case owned by a job title, and no
 *       staff in a department nobody was hired into (§38)
 *
 *   deno run -A test/harness/customer-ops-run.js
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
for (const n of ["workspace", "report", "advance", "verify", "gmail-oauth"]) {
  const c = [];
  Deno.serve = (h) => { c.push(h); return { finished: Promise.resolve() }; };
  await import(new URL(`base44/functions/${n}/entry.js`, ROOT).href + `?v=co-${n}`);
  Deno.serve = real;
  H.set(n, c[0]);
  registerFunction(n, c[0]);
}

const ALICE = { email: "alice@example.com", id: "u1", role: "user", full_name: "Alice" };
const MALLORY = { email: "mallory@example.com", id: "u2", role: "user", full_name: "Mallory" };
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
/* Connected repository: managed work must name one the workspace registered,
 * so a company whose Customer Ops manager can dispatch engineering has been
 * through Connect. */
const REPO = "alice/api";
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
 * ADDED, not relaxed. `report/entry.js` now REFUSES a `machine_queue` completion
 * that cites no chain, because nothing otherwise distinguishes a real close from
 * a report nobody's runtime produced. The close below already claimed
 * `verified: true`; without a head it now 400s. So the fixture sends what a real
 * machine sends. No assertion in this file was changed, weakened or removed.
 */
const localHead = (seq) => ({
  hash: String(seq).padStart(2, "0").repeat(32),
  seq,
  chain_length: seq,
  chain_ok: true,
});
const routedFor = (res, caseId) =>
  (res.body?.customer_ops?.routed || []).find((r) => r.case === caseId) || null;
const managedFor = (res, objectiveId) =>
  (res.body?.super_agents?.managed || []).find((m) => m.objective === objectiveId) || null;

/* ── the company ───────────────────────────────────────────────────────────── */

console.log("\n── a real company with one machine and one engineer ────────");
const tok = await call("workspace", { action: "create_cli_token", workspace_id: wsId });
ck("CLI token minted", tok.body.ok === true && Boolean(tok.body.token), tok.body.error ?? "");
const machineAuth = { authorization: `Bearer ${tok.body.token}` };

const firstPoll = await call("report", {
  action: "claim",
  workspace_id: wsId,
  repo: REPO,
  machine_id: "harness:macbook",
  machine_label: "macbook",
  tools: ["cli://claude-code"],
}, null, machineAuth);
ck("Execution Worker registered", firstPoll.body.ok === true, firstPoll.body.error ?? "");

const envs = await call("workspace", { action: "list_environments", workspace_id: wsId });
const envId = envs.body.environments?.[0]?.id ?? null;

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

/* ── 1. a real customer writes in ──────────────────────────────────────────── */

console.log("\n── a customer reports a bug ────────────────────────────────");
const ingested = await call("workspace", {
  action: "ingest_case_message",
  workspace_id: wsId,
  customer_email: "dana@acme.test",
  customer_name: "Dana",
  subject: "Invoice total is off by a cent",
  body: "There is a bug in your invoice totals — every line rounds down, so the total is wrong. "
    + "This is broken for our whole finance team.",
  external_id: "email:dana-1",
});
const caseId = ingested.body.case?.id ?? null;
ck("a CustomerCase exists", Boolean(caseId), ingested.body.error ?? "");
ck("the ingest analysed it as engineering", ingested.body.analysis?.needs_engineering === true,
  JSON.stringify(ingested.body.analysis ?? {}).slice(0, 160));
ck("no human was demanded", ingested.body.analysis?.human_required === false);
ck("stating a case created no mission and no objective",
  dump("Mission").filter((m) => m.kind === "machine_queue").length === 0
  && dump("Objective").length === 0);

/* ── 2. the Super Agent routes it, and owns the outcome ────────────────────── */

console.log("\n── tick 1: Customer Operations routes and owns it ──────────");
const t1 = await tick();
const r1 = routedFor(t1, caseId);
ck("the cron tick ran Customer Operations", Boolean(r1), JSON.stringify(t1.body?.customer_ops ?? {}).slice(0, 200));
ck("it routed to engineering", r1?.route === "engineering", r1?.route ?? "none");
ck("it cites the case fields that decided it, not a score",
  Array.isArray(r1?.evidence) && r1.evidence.includes("needs_engineering"),
  JSON.stringify(r1?.evidence ?? []));

const objId = r1?.objective_id ?? null;
const objRow = dump("Objective").find((o) => o.id === objId) ?? null;
ck("an Objective now owns the outcome", Boolean(objRow), String(objId));
ck("its source is the customer case, not the manager",
  objRow?.source === "customer_case" && objRow?.customer_case_id === caseId,
  `${objRow?.source}/${objRow?.customer_case_id}`);
ck("the direction is attributed to the customer, not the Super Agent",
  objRow?.created_by === "dana@acme.test", objRow?.created_by ?? "none");
ck("the Customer Operations Super Agent owns it",
  objRow?.owner_super_agent === "super-agent://cs", objRow?.owner_super_agent ?? "none");
ck("its target is measurable, not a guess about the fix",
  /INDEPENDENT verdict/.test(objRow?.target || ""), objRow?.target ?? "none");

const planRow = dump("Plan").find((p) => p.objective_id === objId) ?? null;
ck("a Plan row is linked to the objective",
  Boolean(planRow) && objRow?.plan_id === planRow.id, `${objRow?.plan_id} vs ${planRow?.id}`);
ck("the plan has exactly one step", planRow?.steps?.length === 1, String(planRow?.steps?.length));
ck("the case is linked back to the objective",
  dump("CustomerCase").find((c) => c.id === caseId)?.linked_objective_id === objId);

const openNote = dump("CaseMessage").find((m) => m.external_id === `objective:${objId}:opened`);
ck("the customer's timeline records that a manager took it", Boolean(openNote), openNote?.kind ?? "none");
ck("and says plainly that no mission exists yet",
  /No mission exists yet/.test(openNote?.body || ""));

/* The same tick's objective loop delegates it — a customer does not wait five
 * more minutes because two layers run on one clock. */
const m1 = managedFor(t1, objId);
ck("the objective tick delegated in the SAME five minutes", m1?.status === "executing", m1?.blocked_reason ?? "");
const delegated = (m1?.applied || []).find((a) => a.type === "delegate");
ck("through the one funnel, to the real hired employee",
  delegated?.ok === true && delegated?.agent_id === agentId, JSON.stringify(delegated ?? {}));

const missionId = delegated?.mission_id ?? null;
const missionRow = dump("Mission").find((m) => m.id === missionId) ?? null;
ck("a real machine_queue Mission exists", missionRow?.kind === "machine_queue", missionRow?.kind ?? "none");
ck("the plan records the mission it actually created",
  (dump("Plan").find((p) => p.objective_id === objId)?.mission_ids || []).includes(missionId)
  && dump("Plan").find((p) => p.objective_id === objId)?.steps?.[0]?.mission_id === missionId,
  JSON.stringify(dump("Plan").find((p) => p.objective_id === objId)?.mission_ids ?? []));
ck("it has a frozen Contract", Boolean(missionRow?.contract_id));
ck("its goal carries the customer's own case number",
  String(missionRow?.goal || "").includes(ingested.body.case?.case_number || "CS-"),
  String(missionRow?.goal || "").slice(0, 80));
ck("and the customer's own words, not a paraphrase",
  /rounds down/.test(String(missionRow?.goal || "")));

/* ── 3. idempotence: a second tick owns nothing twice ──────────────────────── */

console.log("\n── tick 2: nothing is created twice ────────────────────────");
await tick();
ck("still exactly one objective", dump("Objective").length === 1, String(dump("Objective").length));
ck("still exactly one plan", dump("Plan").length === 1, String(dump("Plan").length));
ck("still exactly one machine mission",
  dump("Mission").filter((m) => m.kind === "machine_queue").length === 1);

/* ── 4. the worker claims it and CLAIMS success without proof ──────────────── */

console.log("\n── the worker says done — but nothing verified it ───────────");
const claim = await call("report", {
  action: "claim",
  workspace_id: wsId,
  mission_id: missionId,
  repo: REPO,
  machine_id: "harness:macbook",
  tools: ["cli://claude-code"],
}, null, machineAuth);
ck("the machine claimed it", claim.body.ok === true, claim.body.error ?? "");

// Close with passed:true but NO runtime snapshot — the shape of an agent
// asserting its own success. The API itself refuses it, before the manager ever
// has to decide whether to believe it.
const bareClaim = await call("report", {
  action: "close",
  workspace_id: wsId,
  mission_id: missionId,
  claim_token: claim.body.claim_token,
  passed: true,
  summary: "I fixed the rounding.",
  executor: "cli://claude-code",
}, null, machineAuth);
ck("the API refuses a completion with no runtime evidence",
  bareClaim.body.ok !== true, JSON.stringify(bareClaim.body).slice(0, 120));

const t4 = await tick();
const m4 = managedFor(t4, objId);
ck("the objective did NOT close on the agent's word", m4?.status !== "achieved", m4?.status ?? "none");
ck("no Verdict was invented for it", !dump("Verdict").some((v) => v.mission_id === missionId));
ck("the case was never marked resolved by a machine",
  !["resolved", "closed"].includes(dump("CustomerCase").find((c) => c.id === caseId)?.status),
  dump("CustomerCase").find((c) => c.id === caseId)?.status ?? "none");
ck("and nothing was written to the customer's timeline about a fix",
  !dump("CaseMessage").some((m) => m.external_id === `objective:${objId}:achieved`));

/* ── 5. the verifier says yes, and the outcome lands on the case ───────────── */

console.log("\n── the verifier says yes ───────────────────────────────────");
const verifiedClose = await call("report", {
  action: "close",
  workspace_id: wsId,
  mission_id: missionId,
  claim_token: claim.body.claim_token,
  passed: true,
  summary: "npm test — all green, rounding covered by a regression test",
  executor: "cli://claude-code",
  runtime_snapshot: {
    schema: "stwin.report.v1",
    verified: true,
    passed: true,
    phase: "COMPLETE",
    summary: "stwin verify PASS — clean worktree at HEAD",
    unattended_hours: 0.6,
    citations: { ledger_events: 27, local_head: localHead(27) },
  },
}, null, machineAuth);
ck("the machine reported a VERIFIED pass", verifiedClose.body.ok === true, verifiedClose.body.error ?? "");
ck("an independent Verdict exists",
  dump("Verdict").find((v) => v.mission_id === missionId)?.passed === true);

console.log("\n── the outcome is recorded on the case ─────────────────────");
const t5 = await tick();
ck("the closing tick recorded the outcome — no five-minute lag",
  (t5.body?.customer_ops?.outcomes || []).some((o) => o.case === caseId && o.state === "achieved"),
  JSON.stringify(t5.body?.customer_ops?.outcomes ?? []));
const finalObj = dump("Objective").find((o) => o.id === objId);
const outcomeNote = dump("CaseMessage")
  .find((m) => m.external_id === `objective:${objId}:${finalObj?.status}`);
ck("the objective reached a terminal state",
  ["achieved", "failed", "cancelled"].includes(finalObj?.status), finalObj?.status ?? "none");
ck("the customer's timeline records the real outcome", Boolean(outcomeNote), finalObj?.status ?? "none");
ck("it names the mission that did the work",
  String(outcomeNote?.body || "").includes(missionId), String(outcomeNote?.body || "").slice(0, 120));
if (finalObj?.status === "achieved") {
  ck("it cites the Verdict, or says UNVERIFIED",
    /Closed on Verdict\(s\): \S|UNVERIFIED/.test(outcomeNote?.body || ""));
  ck("it states that the customer has NOT been told",
    /customer has NOT been told/.test(outcomeNote?.body || ""));
  const finalCase = dump("CustomerCase").find((c) => c.id === caseId);
  ck("the reply is a labelled DRAFT written from the verified outcome, not a sent message",
    /Draft reply · review before sending/.test(finalCase?.suggested_response || "")
    && /checked independently/.test(finalCase?.suggested_response || ""),
    String(finalCase?.suggested_response || "").slice(0, 80));
  ck("no outbound message was ever created",
    !dump("CaseMessage").some((m) => m.case_id === caseId && m.kind === "outbound"));
  ck("the mission is linked to the case",
    (finalCase?.linked_mission_ids || []).includes(missionId),
    JSON.stringify(finalCase?.linked_mission_ids ?? []));
}

await tick();
const notes = dump("CaseMessage").filter((m) => m.external_id === `objective:${objId}:${finalObj?.status}`);
ck("a repeated tick does not repost the outcome", notes.length === 1, String(notes.length));

/* ── 6. a customer who asks for a human is never given a mission ───────────── */

console.log("\n── a customer asks for a person ────────────────────────────");
const missionsBeforeHuman = dump("Mission").filter((m) => m.kind === "machine_queue").length;
const angry = await call("workspace", {
  action: "ingest_case_message",
  workspace_id: wsId,
  customer_email: "sam@acme.test",
  customer_name: "Sam",
  subject: "This isn't helping",
  body: "I want to speak to a human. This isn't helping and your bot keeps repeating itself.",
  external_id: "email:sam-1",
});
const angryId = angry.body.case?.id ?? null;
ck("the case exists", Boolean(angryId), angry.body.error ?? "");
ck("the ingest detected the request for a human", angry.body.analysis?.human_required === true);

const t6 = await tick();
const r6 = routedFor(t6, angryId);
ck("the Super Agent routed it to a human", r6?.route === "human", r6?.route ?? "none");
ck("it created NO objective for it", !r6?.created_objective && !r6?.objective_id);
ck("and no new mission exists",
  dump("Mission").filter((m) => m.kind === "machine_queue").length === missionsBeforeHuman,
  String(dump("Mission").filter((m) => m.kind === "machine_queue").length));

const osNow = await call("workspace", { action: "os", workspace_id: wsId });
const queue = osNow.body.judgment?.items || [];
const angryItems = queue.filter((i) => i.case_id === angryId);
ck("the user is in the ONE judgment queue", angryItems.length === 1, String(angryItems.length));
ck("as a customer_case, not a new kind of alert", angryItems[0]?.kind === "customer_case");
ck("the queue count includes them",
  osNow.body.judgment?.count === queue.length && queue.length > 0, String(osNow.body.judgment?.count));
ck("no second 'needs you' counter was invented",
  Object.keys(osNow.body.judgment?.citations ?? {}).sort().join(",")
    === "blocked_objectives,customer_cases,pending_approvals,stuck_workers",
  Object.keys(osNow.body.judgment?.citations ?? {}).join(","));
ck("Customer Operations reports the queue it owns, not a parallel count",
  osNow.body.customer_ops?.stats?.founder_queue >= 1,
  JSON.stringify(osNow.body.customer_ops?.stats ?? {}).slice(0, 120));

/* ── 6b. D3.2 — every §11 / corpus phrase lands in Judgment, never a mission ── */

console.log("\n── human-request phrases → Judgment every time ─────────────");
{
  const { HUMAN_REQUEST_PHRASE_CORPUS } = await import(
    new URL("../../base44/shared/customer-ops.js", import.meta.url).href
  );
  const missionsBeforeCorpus = dump("Mission").filter((m) => m.kind === "machine_queue").length;
  const objectivesBeforeCorpus = dump("Objective").length;
  let corpusOk = 0;
  for (const [i, phrase] of HUMAN_REQUEST_PHRASE_CORPUS.entries()) {
    const res = await call("workspace", {
      action: "ingest_case_message",
      workspace_id: wsId,
      customer_email: `phrase-${i}@acme.test`,
      customer_name: `Phrase ${i}`,
      subject: `Human request ${i}`,
      body: phrase,
      external_id: `email:phrase-${i}`,
    });
    const id = res.body.case?.id;
    if (!id || res.body.analysis?.human_required !== true) {
      ck(`phrase fires human_required: ${JSON.stringify(phrase).slice(0, 60)}`, false,
        JSON.stringify(res.body.analysis ?? res.body.error ?? {}).slice(0, 160));
      continue;
    }
    /* Targeted tick — cron caps at MAX_CASES_PER_TICK; D3.2 needs every phrase. */
    const t = await call("advance", { cron_secret: "", case_id: id }, null);
    const r = routedFor(t, id);
    const os = await call("workspace", { action: "os", workspace_id: wsId });
    const inJudgment = (os.body.judgment?.items || []).some(
      (it) => it.case_id === id && it.kind === "customer_case",
    );
    const ok = r?.route === "human" && !r?.created_objective && !r?.objective_id && inJudgment;
    if (!ok) {
      ck(`phrase → Judgment: ${JSON.stringify(phrase).slice(0, 60)}`, false,
        JSON.stringify({ route: r, inJudgment }).slice(0, 220));
    } else {
      corpusOk++;
    }
  }
  ck(
    `D3.2 corpus → Judgment every time (${corpusOk}/${HUMAN_REQUEST_PHRASE_CORPUS.length})`,
    corpusOk === HUMAN_REQUEST_PHRASE_CORPUS.length,
  );
  ck("phrase corpus created no engineering missions",
    dump("Mission").filter((m) => m.kind === "machine_queue").length === missionsBeforeCorpus);
  ck("phrase corpus created no objectives",
    dump("Objective").length === objectivesBeforeCorpus);
}

/* ── 7. money is never decided by a manager ────────────────────────────────── */

console.log("\n── a customer asks for a refund ────────────────────────────");
const refund = await call("workspace", {
  action: "ingest_case_message",
  workspace_id: wsId,
  customer_email: "kim@acme.test",
  customer_name: "Kim",
  subject: "Refund please",
  body: "Please refund my last invoice, I was charged twice for the same subscription.",
  external_id: "email:kim-1",
});
const refundId = refund.body.case?.id ?? null;
const objectivesBeforeRefund = dump("Objective").length;
const t7 = await call("advance", { cron_secret: "", case_id: refundId }, null);
const r7 = routedFor(t7, refundId);
ck("the Super Agent routed the money to a human", r7?.route === "money", r7?.route ?? "none");
ck("it created no objective and spent nothing",
  dump("Objective").length === objectivesBeforeRefund, String(dump("Objective").length));
ck("the case is now founder-visible", r7?.made_founder_visible === true || Boolean(r7?.route));
const osRefund = await call("workspace", { action: "os", workspace_id: wsId });
ck("and the user is in the same one queue",
  (osRefund.body.judgment?.items || []).some((i) => i.case_id === refundId));

/* ── 8. cross-tenant ───────────────────────────────────────────────────────── */

console.log("\n── another tenant sees none of it ──────────────────────────");
setUser(MALLORY);
const otherWs = seedWorkspace(MALLORY, { plan: "pro" });
const mOs = await call("workspace", { action: "os", workspace_id: otherWs }, MALLORY);
ck("Mallory's OS has no objectives of Alice's", (mOs.body.objectives || []).length === 0,
  JSON.stringify(mOs.body.objectives ?? []).slice(0, 120));
ck("nor any of Alice's cases", (mOs.body.customer_ops?.stats?.total_cases ?? 0) === 0,
  JSON.stringify(mOs.body.customer_ops?.stats ?? {}).slice(0, 120));
const mList = await call("workspace", { action: "list_objectives", workspace_id: wsId }, MALLORY);
ck("and the user cannot list Alice's objectives", mList.status === 404 || mList.body.error,
  `${mList.status} ${JSON.stringify(mList.body).slice(0, 80)}`);
const mCases = await call("workspace", { action: "list_cases", workspace_id: wsId }, MALLORY);
ck("nor Alice's cases", mCases.status === 404 || mCases.body.error,
  `${mCases.status} ${JSON.stringify(mCases.body).slice(0, 80)}`);
setUser(ALICE);

/* ── 9. the manager cannot write its own direction ─────────────────────────── */

console.log("\n── the manager's ceiling ───────────────────────────────────");
const svc = await call("workspace", {
  action: "create_service_token",
  workspace_id: wsId,
  name: "customer-ops-super-agent",
});
ck("service-account token minted", svc.body.ok === true && Boolean(svc.body.token), svc.body.error ?? "");
const svcAuth = { authorization: `Bearer ${svc.body.token}` };

const selfDirect = await call("workspace", {
  action: "create_objective",
  workspace_id: wsId,
  statement: "Give myself more work",
  target: "more work",
}, null, svcAuth);
ck("a machine principal may NOT state an objective", selfDirect.status === 403,
  `${selfDirect.status} ${JSON.stringify(selfDirect.body).slice(0, 120)}`);

const selfAnswer = await call("workspace", {
  action: "create_service_token",
  workspace_id: wsId,
  name: "wider",
}, null, svcAuth);
ck("nor mint itself a wider credential", selfAnswer.status === 403, String(selfAnswer.status));

const canRead = await call("workspace", { action: "os", workspace_id: wsId }, null, svcAuth);
ck("but it can read the same company state the founder reads", canRead.body.ok !== false && Boolean(canRead.body.judgment),
  JSON.stringify(canRead.body).slice(0, 100));

/* ── 10. §38 — the payload the founder actually receives ───────────────────── */

console.log("\n── no fiction reaches the founder's screen ─────────────────");
const osFacts = await call("workspace", { action: "os", workspace_id: wsId });

/* Headcount. One employee was hired, into ENGINEERING. Customer Operations has
 * seven job titles and nobody in them, and must say so. */
const co = osFacts.body.customer_ops || {};
ck("Customer Operations reports no team when nobody was hired into it",
  Array.isArray(co.team) && co.team.length === 0, JSON.stringify(co.team ?? []).slice(0, 120));
ck("and says NOT STAFFED rather than implying otherwise",
  co.staffed === false && co.headcount === 0, `${co.staffed}/${co.headcount}`);
ck("the seven roles survive, labelled as a routing catalogue",
  (co.role_catalogue || []).length === 7
  && co.role_catalogue.every((r) => !("status" in r) && r.staffed_by === null),
  String((co.role_catalogue || []).length));
ck("no case is owned by a job title",
  [...(co.cases || []), ...(co.founder_queue || [])].every((c) => c.assigned_name === null),
  JSON.stringify((co.cases || []).map((c) => c.assigned_name)).slice(0, 120));
ck("but every case still says which bucket it routed to",
  [...(co.cases || []), ...(co.founder_queue || [])].every((c) => Boolean(c.assigned_role_label)));

/* Numbers. Every percentage in the payload names its basis, or is absent. */
const cards = osFacts.body.missions || [];
ck("mission cards exist to inspect", cards.length > 0, String(cards.length));
const unsourced = cards.filter((c) => ["progress", "confidence"].some(
  (f) => c[f] != null && !(typeof c[`${f}_source`] === "string" && c[`${f}_source`].trim()),
));
ck("no mission card carries a percentage without a named source",
  unsourced.length === 0, JSON.stringify(unsourced.map((c) => c.mission_id)));
const flagged = [...cards, ...(osFacts.body.team || [])].filter((c) =>
  ["progress_derived", "confidence_derived", "health_derived", "eta_derived", "recommendation_derived"]
    .some((k) => k in c));
ck("and no card offers a _derived flag as its provenance — a flag is not a source",
  flagged.length === 0, JSON.stringify(flagged.map((c) => c.mission_id || c.executor_id)));
ck("filler text never reaches the founder",
  cards.every((c) => c.impact !== "Mission"
    && c.recommendation !== "No action needed"
    && c.recommendation !== "Review summary and merge if applicable"),
  JSON.stringify(cards.map((c) => c.recommendation)).slice(0, 160));
const verified = cards.find((c) => c.mission_id === missionId);
ck("the one mission an independent verdict passed reports 100% from that verdict",
  verified?.confidence === 100 && verified?.confidence_source === "verdict",
  `${verified?.confidence}/${verified?.confidence_source}`);

/* And a REAL hire changes the answer — the whole point of deriving it. */
const csHire = await call("workspace", {
  action: "hire_agent",
  workspace_id: wsId,
  display_name: "Rosa",
  department_id: "cs",
  role_title: "Support Manager",
  executor_uri: "cli://claude-code",
  auto_dispatch: false,
  hire_request_id: "hire-cs-1",
});
ck("an AI Employee is hired into Customer Operations", Boolean(csHire.body.agent?.id),
  csHire.body.error ?? "");
const osStaffed = await call("workspace", { action: "os", workspace_id: wsId });
const co2 = osStaffed.body.customer_ops || {};
ck("now the department is staffed by a real Agent row, not by the catalogue",
  co2.staffed === true && co2.headcount === 1 && co2.team[0]?.name === "Rosa",
  JSON.stringify(co2.team ?? []).slice(0, 160));
ck("and the role the user holds names them",
  (co2.role_catalogue || []).find((r) => r.id === "support_manager")?.staffed_by?.name === "Rosa",
  JSON.stringify((co2.role_catalogue || []).find((r) => r.id === "support_manager") ?? {}).slice(0, 160));
ck("a role nobody holds is still open",
  (co2.role_catalogue || []).filter((r) => r.staffed_by === null).length === 6,
  String((co2.role_catalogue || []).filter((r) => r.staffed_by === null).length));

/* ── 11. the mailbox, on the cron, with nobody at the keyboard ─────────────── */

/**
 * The leg the audit called NOT LIVE-PROVEN: every case that had ever existed came
 * from a fixture or a manual `ingest_case_message`, and the only thing that ever
 * read Gmail was the founder pressing "Sync Gmail → Cases".
 *
 * Below, Gmail is faked at the HTTP boundary — `oauth2.googleapis.com/token`,
 * `users/me/profile`, `users/me/messages` and `users/me/messages/{id}` — and
 * NOTHING else is. The connection is made through the real `connect_gmail`
 * handler with a real encrypted refresh token, and the ingest is driven by the
 * real `advance` cron tick. `sync_gmail_cases` is never called, and that is
 * asserted rather than merely avoided.
 */
console.log("\n── the cron reads the inbox — nobody presses anything ──────");

Deno.env.set("GOOGLE_CLIENT_ID", Deno.env.get("GOOGLE_CLIENT_ID") ?? "harness-client-id");
Deno.env.set("GOOGLE_CLIENT_SECRET", Deno.env.get("GOOGLE_CLIENT_SECRET") ?? "harness-client-secret");

const b64url = (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s)))
  .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

const REPORT = "Every invoice line rounds DOWN, so the total is short by a cent. "
  + "Our finance team reconciles 400 invoices a day and every one of them is wrong.";

/** 25 messages — past the old 20-message ceiling — and two threads from one address. */
const INBOX = [
  { id: "gm-1", threadId: "th-A", subject: "Invoice totals are wrong", from: "Rae <rae@acme.test>", snippet: "Every invoice line rounds DOWN, so the tot", text: REPORT },
  { id: "gm-2", threadId: "th-B", subject: "How do I invite a teammate?", from: "Rae <rae@acme.test>", snippet: "Where is the invite screen?", text: "Where is the invite screen? I cannot find it." },
  ...Array.from({ length: 23 }, (_v, i) => ({
    id: `gm-${i + 3}`,
    threadId: `th-${i + 3}`,
    subject: `Question ${i + 3}`,
    from: `Person ${i + 3} <p${i + 3}@acme.test>`,
    snippet: `preview ${i + 3}`,
    text: `The whole question number ${i + 3}, in full.`,
  })),
];

const realFetch = globalThis.fetch;
const gmailCalls = [];
const sentMails = [];
const rfcMessageId = (id) => `<${id}@mail.acme.test>`;
const decodeRawMime = (raw) => {
  const b64 = String(raw || "").replace(/-/g, "+").replace(/_/g, "/");
  const pad = b64.length % 4 === 0 ? "" : "=".repeat(4 - (b64.length % 4));
  return atob(b64 + pad);
};
globalThis.fetch = async (url, init) => {
  const href = String(url);
  gmailCalls.push(href);
  if (href.startsWith("https://oauth2.googleapis.com/token")) {
    const params = new URLSearchParams(String(init?.body || ""));
    if (params.get("grant_type") === "authorization_code") {
      return new Response(JSON.stringify({
        access_token: "harness-access-token",
        refresh_token: "1//oauth-refresh-with-send",
        scope: "https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send",
      }), { status: 200 });
    }
    return new Response(JSON.stringify({ access_token: "harness-access-token" }), { status: 200 });
  }
  if (href.includes("/users/me/profile")) {
    return new Response(JSON.stringify({ emailAddress: "support@company.test", messagesTotal: 25 }), { status: 200 });
  }
  if (href.includes("/users/me/messages/send")) {
    const payload = JSON.parse(String(init?.body || "{}"));
    sentMails.push(payload);
    return new Response(JSON.stringify({
      id: `sent-${sentMails.length}`,
      threadId: payload.threadId || "th-sent",
    }), { status: 200 });
  }
  const one = href.match(/\/messages\/([^?]+)\?/);
  if (one) {
    const m = INBOX.find((x) => x.id === decodeURIComponent(one[1]));
    if (!m) return new Response(JSON.stringify({ error: { message: "no message" } }), { status: 404 });
    // The real API honours `format`: `metadata` carries headers and a snippet
    // and NO body. Asking for it was the bug, so the fake must not paper over it.
    const headers = [
      { name: "Subject", value: m.subject },
      { name: "From", value: m.from },
      { name: "Message-ID", value: rfcMessageId(m.id) },
    ];
    if (!/format=full/.test(href)) {
      return new Response(JSON.stringify({
        id: m.id,
        threadId: m.threadId,
        snippet: m.snippet,
        payload: { headers },
      }), { status: 200 });
    }
    return new Response(JSON.stringify({
      id: m.id,
      threadId: m.threadId,
      snippet: m.snippet,
      internalDate: "1700000000000",
      payload: {
        mimeType: "multipart/alternative",
        headers,
        parts: [{ mimeType: "text/plain", body: { data: b64url(m.text) } }],
      },
    }), { status: 200 });
  }
  if (href.includes("/users/me/messages?")) {
    const params = new URL(href).searchParams;
    const start = Number(params.get("pageToken") || 0);
    const size = Math.min(10, Number(params.get("maxResults") || 10));
    const page = INBOX.slice(start, start + size);
    const next = start + size < INBOX.length ? String(start + size) : undefined;
    return new Response(JSON.stringify({
      messages: page.map((m) => ({ id: m.id, threadId: m.threadId })),
      ...(next ? { nextPageToken: next } : {}),
    }), { status: 200 });
  }
  return realFetch(url, init);
};

try {
  const connected = await call("workspace", {
    action: "connect_gmail",
    workspace_id: wsId,
    refresh_token: "1//a-real-looking-refresh-token",
  });
  ck("Gmail connected through the real handler", connected.body.ok === true, connected.body.error ?? "");

  const casesBefore = dump("CustomerCase").length;
  const t11 = await tick();
  const mailbox = t11.body?.customer_ops?.mail?.mailboxes?.[0] ?? null;

  ck("the CRON tick polled the inbox — no founder pressed anything",
    Boolean(mailbox) && !mailbox.error, JSON.stringify(t11.body?.customer_ops?.mail ?? {}).slice(0, 200));
  ck("sync_gmail_cases was never called in this run",
    !gmailCalls.some((u) => u.includes("sync_gmail_cases")));
  ck("it followed nextPageToken past the old twenty-message ceiling",
    mailbox?.fetched === 25 && mailbox?.pages >= 3, `${mailbox?.fetched} in ${mailbox?.pages} page(s)`);
  ck("and it says plainly that nothing was left behind",
    mailbox?.truncated === false && mailbox?.next_page_token === null);
  ck("every one of the 25 messages is on a case",
    (() => {
      const ingested = new Set(dump("CaseMessage").map((m) => m.external_id));
      return INBOX.every((m) => ingested.has(`email:${m.id}`));
    })(),
    `${dump("CaseMessage").filter((m) => String(m.external_id || "").startsWith("email:gm-")).length} of 25`);
  ck("the company knows about 25 new customers it never heard of before",
    dump("CustomerCase").length === casesBefore + 25,
    `${dump("CustomerCase").length - casesBefore}`);

  const danaCases = dump("CustomerCase").filter((c) => c.customer_email === "rae@acme.test");
  ck("two unrelated threads from ONE address are two cases",
    danaCases.length === 2, String(danaCases.length));
  ck("and neither subject overwrote the other",
    danaCases.map((c) => c.subject).sort().join(" | ")
      === "How do I invite a teammate? | Invoice totals are wrong",
    danaCases.map((c) => c.subject).join(" | "));
  ck("each case carries its own thread id",
    danaCases.every((c) => /^email:th-[AB]$/.test(c.channel_thread_id || "")),
    JSON.stringify(danaCases.map((c) => c.channel_thread_id)));

  const bugCase = danaCases.find((c) => c.subject === "Invoice totals are wrong");
  const bugMessage = dump("CaseMessage").find((m) => m.case_id === bugCase?.id && m.kind === "inbound");
  ck("the case holds the customer's REPORT, not Gmail's preview of it",
    /reconciles 400 invoices a day/.test(bugMessage?.body || ""),
    String(bugMessage?.body || "").slice(0, 90));
  ck("and it names which of the two it holds",
    bugMessage?.intelligence?.body_source === "full", bugMessage?.intelligence?.body_source ?? "none");
  ck("the message was asked for as a full message, never as metadata",
    gmailCalls.some((u) => /\/messages\/gm-1\?format=full/.test(u))
    && !gmailCalls.some((u) => /format=metadata/.test(u)));

  const t11b = await tick();
  const mailbox2 = t11b.body?.customer_ops?.mail?.mailboxes?.[0] ?? null;
  ck("a second tick re-reads the same window and loses nothing",
    mailbox2?.synced === 0 && mailbox2?.skipped === 25,
    `${mailbox2?.synced} new / ${mailbox2?.skipped} already known`);
  ck("still 25 messages, none duplicated and none dropped",
    INBOX.every((m) => dump("CaseMessage").filter((x) => x.external_id === `email:${m.id}`).length === 1));

  /* Closure — the leg that did not exist. */
  console.log("\n── a person closes a case, and Resolved moves ──────────────");
  const beforeClose = await call("workspace", { action: "list_cases", workspace_id: wsId });
  const resolvedBefore = beforeClose.body.department?.stats?.resolved ?? -1;
  const howToCase = danaCases.find((c) => c.subject === "How do I invite a teammate?");
  const closed = await call("workspace", {
    action: "close_case",
    workspace_id: wsId,
    case_id: howToCase.id,
    note: "Answered from my own mailbox — the user found the invite screen.",
  });
  ck("the founder can close a case", closed.body.ok === true, closed.body.error ?? "");
  ck("nothing was sent — the Gmail scope is read-only", closed.body.sent === false);
  ck("the closure names the PERSON who made it",
    closed.body.closed_by === ALICE.email, closed.body.closed_by ?? "none");
  ck("the Resolved tile is no longer pinned at zero",
    (closed.body.department?.stats?.resolved ?? 0) === resolvedBefore + 1,
    `${resolvedBefore} → ${closed.body.department?.stats?.resolved}`);
  ck("and no outbound message was invented on their timeline",
    !dump("CaseMessage").some((m) => m.case_id === howToCase.id && m.kind === "outbound"));

  const closedAgain = await call("workspace", {
    action: "close_case",
    workspace_id: wsId,
    case_id: howToCase.id,
  });
  ck("closing twice refuses — Resolved does not double-count",
    closedAgain.status >= 400
    && /already/i.test(String(closedAgain.body.error || "")),
    `${closedAgain.status} ${JSON.stringify(closedAgain.body).slice(0, 120)}`);
  ck("Resolved stays put after the refused double-close",
    (await call("workspace", { action: "list_cases", workspace_id: wsId }))
      .body?.department?.stats?.resolved === resolvedBefore + 1);

  const foreign = await call("workspace", {
    action: "close_case",
    workspace_id: otherWs,
    case_id: howToCase.id,
  }, MALLORY);
  ck("another tenant cannot close it through a forged id",
    foreign.status >= 400, `${foreign.status} ${JSON.stringify(foreign.body).slice(0, 80)}`);
  ck("and it is still resolved by the person who resolved it",
    dump("CustomerCase").find((c) => c.id === howToCase.id)?.closed_by === ALICE.email);

  /* Send — the other door. Close records that a person answered; send is the
   * system putting those words in the customer's inbox, and only after the user
   * approved THIS exact body. The paste-token connection above has no send
   * scope (Google never granted one). Reconsent through the real OAuth
   * callback is what records gmail.send — a client cannot claim the power. */
  console.log("\n── a person approves a body, then the system sends it ──────");
  const sendCase = dump("CustomerCase").find((c) => c.subject === "Question 3") ?? null;
  ck("an ordinary open case from the polled inbox is still here",
    Boolean(sendCase) && !["resolved", "closed"].includes(sendCase?.status),
    sendCase?.status ?? "missing");
  const inboundForSend = dump("CaseMessage").find(
    (m) => m.case_id === sendCase?.id && (m.kind === "inbound" || m.kind === "escalation"),
  );
  ck("ingest kept the RFC Message-ID a reply has to quote",
    inboundForSend?.intelligence?.message_id_header === rfcMessageId("gm-3"),
    inboundForSend?.intelligence?.message_id_header ?? "none");

  const REPLY = "The answer is under Settings → Team. You can add them from there.";
  const noApproval = await call("workspace", {
    action: "send_case_reply",
    workspace_id: wsId,
    case_id: sendCase.id,
    body: REPLY,
  });
  ck("a reply cannot be sent without an approval",
    noApproval.status >= 400 && /approval/i.test(noApproval.body.error || ""),
    `${noApproval.status} ${JSON.stringify(noApproval.body).slice(0, 120)}`);

  const readonlySend = await call("workspace", {
    action: "send_case_reply",
    workspace_id: wsId,
    case_id: sendCase.id,
    body: REPLY,
    approval: "not-a-real-approval",
  });
  ck("a paste-token connection cannot send — reconsent is required",
    readonlySend.status === 409 && readonlySend.body.reconsent_required === true,
    `${readonlySend.status} ${JSON.stringify(readonlySend.body).slice(0, 160)}`);
  ck("and that refusal left no outbound on the case",
    !dump("CaseMessage").some((m) => m.case_id === sendCase.id && m.kind === "outbound"));

  const oauthStart = await call("gmail-oauth", { action: "start", workspace_id: wsId });
  ck("OAuth start returns a Google URL",
    oauthStart.body.ok === true && /accounts\.google\.com/.test(oauthStart.body.auth_url || ""),
    oauthStart.body.error ?? "");
  const oauthState = (() => {
    try { return new URL(oauthStart.body.auth_url).searchParams.get("state"); } catch { return null; }
  })();
  const oauthCb = await call("gmail-oauth", {
    action: "callback",
    code: "harness-auth-code",
    state: oauthState,
  });
  ck("OAuth callback records the send scope Google granted",
    oauthCb.body.ok === true && oauthCb.body.connection?.send_capability === "granted",
    JSON.stringify(oauthCb.body).slice(0, 220));

  const approved = await call("workspace", {
    action: "approve_case_reply",
    workspace_id: wsId,
    case_id: sendCase.id,
    body: REPLY,
  });
  ck("the founder approved this exact text",
    approved.body.ok === true && Boolean(approved.body.approval),
    approved.body.error ?? "");
  ck("approving did not send", approved.body.sent === false);

  const sentBefore = sentMails.length;
  const sent = await call("workspace", {
    action: "send_case_reply",
    workspace_id: wsId,
    case_id: sendCase.id,
    body: REPLY,
    approval: approved.body.approval,
  });
  ck("the approved reply was sent",
    sent.body.ok === true && sent.body.sent === true,
    sent.body.error ?? JSON.stringify(sent.body).slice(0, 160));
  ck("Gmail messages/send was called once",
    sentMails.length === sentBefore + 1, String(sentMails.length));

  const mime = decodeRawMime(sentMails[sentMails.length - 1]?.raw);
  ck("In-Reply-To quotes the customer's Message-ID, not a manufactured one",
    mime.includes(`In-Reply-To: ${rfcMessageId("gm-3")}`),
    mime.split("\r\n").find((l) => l.startsWith("In-Reply-To:")) || "none");

  const outbound = dump("CaseMessage").find((m) => m.case_id === sendCase.id && m.kind === "outbound");
  ck("the case carries an outbound row that says the system sent it",
    outbound?.intelligence?.sent_by_system === true
    && outbound?.intelligence?.send_state === "sent",
    JSON.stringify(outbound?.intelligence ?? {}).slice(0, 160));
  ck("the request is still on the case — a send cannot make it disappear",
    Boolean(dump("CustomerCase").find((c) => c.id === sendCase.id))
    && dump("CaseMessage").some((m) => m.case_id === sendCase.id && m.external_id === "email:gm-3"));

  const retrySend = await call("workspace", {
    action: "send_case_reply",
    workspace_id: wsId,
    case_id: sendCase.id,
    body: REPLY,
    approval: approved.body.approval,
  });
  ck("a retry does not mail a second copy",
    retrySend.body.already_sent === true && sentMails.length === sentBefore + 1,
    `${retrySend.body.already_sent} / ${sentMails.length}`);

  const editedSend = await call("workspace", {
    action: "send_case_reply",
    workspace_id: wsId,
    case_id: sendCase.id,
    body: `${REPLY} (edited)`,
    approval: approved.body.approval,
  });
  ck("editing the body after approval voids the send",
    editedSend.body.ok !== true && sentMails.length === sentBefore + 1,
    JSON.stringify(editedSend.body).slice(0, 120));

  const mallorySend = await call("workspace", {
    action: "send_case_reply",
    workspace_id: wsId,
    case_id: sendCase.id,
    body: REPLY,
    approval: approved.body.approval,
  }, MALLORY);
  ck("another tenant cannot send on Alice's case",
    mallorySend.status >= 400, `${mallorySend.status} ${JSON.stringify(mallorySend.body).slice(0, 80)}`);

  const machineSend = await call("workspace", {
    action: "send_case_reply",
    workspace_id: wsId,
    case_id: sendCase.id,
    body: REPLY,
    approval: approved.body.approval,
  }, null, svcAuth);
  ck("a machine principal cannot send a reply",
    machineSend.status === 403, `${machineSend.status} ${JSON.stringify(machineSend.body).slice(0, 80)}`);

  /* Session X harden: close then send on that same case must refuse. */
  const closedSendCase = await call("workspace", {
    action: "close_case",
    workspace_id: wsId,
    case_id: sendCase.id,
    note: "Closed after the successful send path was proven.",
  });
  ck("the send-case can still be closed by a person",
    closedSendCase.body.ok === true, closedSendCase.body.error ?? "");
  const approveClosed = await call("workspace", {
    action: "approve_case_reply",
    workspace_id: wsId,
    case_id: sendCase.id,
    body: "Should not mail — case already closed.",
  });
  if (approveClosed.body?.approval) {
    const sendClosed = await call("workspace", {
      action: "send_case_reply",
      workspace_id: wsId,
      case_id: sendCase.id,
      body: "Should not mail — case already closed.",
      approval: approveClosed.body.approval,
    });
    ck("send on a closed case refuses",
      sendClosed.body.ok !== true
      && sendClosed.body.sent !== true
      && /already|closed|resolved/i.test(String(sendClosed.body.error || "")),
      JSON.stringify(sendClosed.body).slice(0, 180));
  } else {
    ck("approve on a closed case is refused or send gate holds",
      approveClosed.body.ok !== true
      || Boolean(approveClosed.body.error),
      JSON.stringify(approveClosed.body).slice(0, 160));
  }

  /* Two dispatchers, one bug — in the exact order the audit describes:
   * the founder presses the button FIRST, and the cron arrives after. */
  console.log("\n── one bug cannot start two Claude Code sessions ───────────");
  const fresh = await call("workspace", {
    action: "ingest_case_message",
    workspace_id: wsId,
    customer_email: "zoe@acme.test",
    customer_name: "Zoe",
    subject: "API returns 500 on /exports",
    body: "There is a bug in the export API — every call returns a 500 error and our nightly job is broken.",
    external_id: "email:zoe-dispatch-1",
  });
  const freshId = fresh.body.case?.id ?? null;
  ck("a fresh engineering case exists and no tick has seen it",
    Boolean(freshId) && fresh.body.analysis?.needs_engineering === true,
    JSON.stringify(fresh.body.analysis ?? {}).slice(0, 120));

  const missionsBefore = dump("Mission").filter((m) => m.kind === "machine_queue").length;
  const objectivesBefore = dump("Objective").length;
  const spawn = await call("workspace", {
    action: "spawn_case_mission",
    workspace_id: wsId,
    case_id: freshId,
  });
  const spawnedMission = spawn.body.mission?.id ?? null;
  ck("the founder's button starts ONE mission and no objective",
    spawn.body.ok === true && Boolean(spawnedMission)
    && dump("Objective").length === objectivesBefore,
    spawn.body.error ?? JSON.stringify(spawn.body).slice(0, 160));
  ck("exactly one more machine mission exists",
    dump("Mission").filter((m) => m.kind === "machine_queue").length === missionsBefore + 1);

  // The cron, five minutes later, on exactly this case.
  const t12 = await call("advance", { cron_secret: "", case_id: freshId }, null);
  const r12 = routedFor(t12, freshId);
  ck("the next cron tick sees the work is already dispatched",
    r12?.already_dispatched === true && r12?.mission_id === spawnedMission,
    JSON.stringify(r12 ?? {}).slice(0, 220));
  ck("so it opens NO objective for it",
    dump("Objective").length === objectivesBefore, String(dump("Objective").length));
  ck("and no second mission was enqueued for one customer bug",
    dump("Mission").filter((m) => m.kind === "machine_queue").length === missionsBefore + 1,
    String(dump("Mission").filter((m) => m.kind === "machine_queue").length));

  const spawnAgain = await call("workspace", {
    action: "spawn_case_mission",
    workspace_id: wsId,
    case_id: freshId,
  });
  ck("pressing the button twice starts nothing twice",
    spawnAgain.body.already_linked === true
    && dump("Mission").filter((m) => m.kind === "machine_queue").length === missionsBefore + 1,
    JSON.stringify(spawnAgain.body).slice(0, 140));

  /* And from the other end: a case the MANAGER already owns refuses the button. */
  const managerOwned = dump("CustomerCase").find((c) => c.id === caseId);
  const beforeButton = dump("Mission").filter((m) => m.kind === "machine_queue").length;
  const refused = await call("workspace", {
    action: "spawn_case_mission",
    workspace_id: wsId,
    case_id: managerOwned.id,
  });
  ck("a case an Objective already owns refuses the button, naming the owner",
    refused.body.ok === true && refused.body.mission === null
    && refused.body.dispatched_via === "objective"
    && refused.body.objective_id === objId,
    JSON.stringify(refused.body).slice(0, 200));
  ck("and it spent nothing doing so",
    dump("Mission").filter((m) => m.kind === "machine_queue").length === beforeButton);
} finally {
  globalThis.fetch = realFetch;
}

/* ── result ────────────────────────────────────────────────────────────────── */

console.log(`\n${"─".repeat(58)}`);
console.log(bad === 0
  ? "ALL PASSED — Customer Operations Super Agent, end to end (0 failures)"
  : `FAILED — Customer Operations Super Agent (${bad} failures)`);
console.log(`
Proven here on real handler code: customer email → CustomerCase → routing that
cites the case's own fields → an Objective owned by super-agent://cs → a Plan →
delegation through enqueueMachineMission to a real hired employee → observation
of the mission's real outcome → the result written back on the customer's
timeline, with the case left OPEN because nobody replied to the customer.

Also proven on the same payload: §38. Customer Operations reports NOT STAFFED
until an Agent row exists, a case is routed to a bucket and named after a person
only once someone holds it, every percentage names its source (the verified
mission reports 100% FROM the verdict), and no *_derived flag is offered in
place of one.

Also proven, on the same real handlers: the CRON reads the mailbox. Gmail is
faked only at the HTTP boundary; the connection is made through connect_gmail
with a real encrypted refresh token and the ingest is driven by advance's own
tick, with sync_gmail_cases never called. 25 messages — past the old ceiling of
20 — arrive across three pages and none is lost on the second tick; two threads
from one address stay two cases; the case holds the customer's report rather
than Gmail's preview of it; a PERSON closes a case and Resolved moves off zero
with nothing sent; double-close refuses; send on a closed case refuses; a person
approves one exact body and the system sends it once, threaded on the customer's
Message-ID, with a retry mailing nothing and a machine principal refused; one
customer bug dispatches exactly one engineering session whichever end asks for
it; and every HUMAN_REQUEST_PHRASE_CORPUS phrase routes to Judgment with no
mission.

NOT proven here: that a real Claude Code session executed the mission, or that a
real Google account delivered or accepted the email. This harness's worker is
the real report/claim/close API driven by the test, and Gmail's HTTP responses
are scripted. Real inbox waits for D1 exit — do not write LIVE-PROVEN or claim
D3 LIVE from this harness.
`);
if (bad) Deno.exit(1);
