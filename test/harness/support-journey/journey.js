/**
 * STAGE 1, THE GATE: A CUSTOMER WRITES, AND ONE HONEST REPLY LEAVES ONCE, ON THEM YES.
 *
 * Launched by `scripts/support-journey-check.sh`, which owns the cluster (it
 * borrows one from `scripts/migrations-apply-check.sh` through ST_KEEP_CLUSTER,
 * exactly as `scripts/stranger-journey-check.sh` does). Run directly it
 * refuses: ST_PG_SOCK is not set and there is nothing to talk to.
 *
 * COMPOSED FROM THE STRANGER JOURNEY, NOT FORKED FROM IT. The loading trick is
 * the one `test/harness/stranger-journey/journey.js` uses (intercept
 * `Deno.serve` while importing each REAL handler, then serve them on
 * 127.0.0.1:0); every row goes through that journey's `plane-client.js`, to
 * which this directory's `deno.json` maps the supabase-js specifier; the step,
 * check, must/Halt and planted-defect bookkeeping is the same shape.
 *
 * ── WHAT DRAFTS AND WHAT SENDS, SAID BEFORE ANYTHING RUNS ──────────────────
 *
 * The drafter is the product's scripted template (`case_draft` with no body),
 * not a model. The connector is `./fake-connector.mjs` (fake://support-outbox):
 * no imports, no network, a recorder. It is installed through
 * `installSupportConnector`, imported from the SAME `_shared/support-connector.ts`
 * module URL the workspace handler resolves, so the handler and this rig share
 * one module instance and one installed connector. Every run prints:
 *
 *   drafter: scripted template · connector: fake://support-outbox — no email is sent
 *
 * "Exactly one send" is counted twice and the two must agree: the fake's own
 * `sent` array, and the database's count of outbound `case_messages` rows.
 *
 * ── PLANTED DEFECTS (SUPPORT_JOURNEY_PLANT) ────────────────────────────────
 *
 *   deny-instead-of-approve    A answers deny through the `answer` function.
 *                              Expected: nothing is sent — step 5 goes red.
 *   answered-by-twin           raw SQL marks the approval answered approve with
 *                              answered_by 'twin'. Expected: only their own yes
 *                              sends, so nothing is sent — step 5 goes red.
 *   tenant-b-borrows-a-bearer  B's step-7 calls carry A's bearer. Expected: the
 *                              blindness checks see A's case — step 7 goes red.
 *                              This one perturbs the rig, not the product: it
 *                              proves the blindness checks can fail at all.
 *
 * No check is red BY CONSTRUCTION under a plant: under the two answer plants,
 * the rig only asserts that the planted answer was written, and the step goes
 * red only if the product sends anyway — or, as it must, refuses to send.
 * A planted run never prints PASS.
 *
 * A PLANTED RUN ALWAYS EXITS 1, AND ITS LAST LINE SAYS WHETHER THE PLANT WAS
 * CAUGHT. The exit code cannot tell a caught plant from a missed one — the
 * contract is 0/1/2/3 and a planted run is never 0 — so the verdict on the
 * plant is the last line, one of exactly two shapes:
 *
 *   PLANT <name>: CAUGHT at step <n>
 *   PLANT <name>: NOT CAUGHT — <never armed | planting failed | the product let it through>
 *
 * The plant is ARMED at the moment it takes effect (their planted answer
 * written, the twin's row updated, B's bearer swapped after the control held),
 * and only on a run with no red before that moment: every earlier step reached
 * and held. A run already red when it gets there never arms, because whatever
 * goes red after it is not the plant's. CAUGHT means armed, and its own step
 * then went red by a check — not by a rig crash. Otherwise NOT CAUGHT:
 *   never armed                 the run stopped or was red before the plant's
 *                               moment (or the plant name is unknown);
 *   planting failed             the planted write itself was refused;
 *   the product let it through  armed on a clean run, and its step held — or
 *                               the rig threw, and a crash is not a refusal.
 * The line above it gives the detail. So "the plant exits 1" can never hold
 * vacuously: the grep is on CAUGHT, not on the exit code (#143).
 *
 * ── EXIT (this file; the script maps anything else to 1) ───────────────────
 *   0  every one of the seven steps was measured and every check in it held;
 *      never under a plant
 *   1  a check failed, or a step was never reached (a skipped step is never 0);
 *      and every planted run, caught or not — read the last line
 * 2 (usage) and 3 (NOT_MEASURED) are the script's, decided before this runs.
 */

import { raw, rows, stats } from "../stranger-journey/plane-client.js";
import { createFakeConnector } from "./fake-connector.mjs";

const PLANT = Deno.env.get("SUPPORT_JOURNEY_PLANT") || "";
const PLANTS = Object.freeze({
  "deny-instead-of-approve": 5,
  "answered-by-twin": 5,
  "tenant-b-borrows-a-bearer": 7,
});
/** The plant's verdict, always the last line of a planted run. */
const NOT_CAUGHT = Object.freeze({
  neverArmed: "never armed",
  plantingFailed: "planting failed",
  letThrough: "the product let it through",
});
function plantNotCaught(why) {
  console.log(`PLANT ${PLANT}: NOT CAUGHT — ${why}`);
  Deno.exit(1);
}
if (Deno.env.get("SUPPORT_JOURNEY_LIST_PLANTS") === "1") {
  if (PLANT) {
    console.log("✗ SUPPORT_JOURNEY_LIST_PLANTS lists the plants and runs nothing; it is not a planted run.");
    plantNotCaught(NOT_CAUGHT.neverArmed);
  }
  for (const k of Object.keys(PLANTS)) console.log(k);
  Deno.exit(0);
}
if (PLANT && !(PLANT in PLANTS)) {
  console.log(`✗ unknown SUPPORT_JOURNEY_PLANT=${PLANT} — known: ${Object.keys(PLANTS).join(", ")}`);
  plantNotCaught(NOT_CAUGHT.neverArmed);
}

const WORK = Deno.env.get("ST_JOURNEY_WORK") || "";
if (!Deno.env.get("ST_PG_SOCK") || !WORK) {
  throw new Error("ST_PG_SOCK / ST_JOURNEY_WORK are not set — run scripts/support-journey-check.sh");
}

const DRAFTER_LINE = "drafter: scripted template · connector: fake://support-outbox — no email is sent";
/* The closed vocabularies, written here as literals rather than imported from
 * the module under test, so a word the product adds does not widen the check
 * with it: a case verdict is PASS, FAIL or UNVERIFIED and no fourth word,
 * and a draft's status is one of the six `replyStageFor`
 * (src/lib/support-cases-api.js) renders. */
const CASE_VERDICTS = Object.freeze(["PASS", "FAIL", "UNVERIFIED"]);
const DRAFT_STATUSES = Object.freeze(["refused", "awaiting_approval", "denied", "sending", "sent", "send_failed"]);
const ROOT = new URL("../../../supabase/", import.meta.url);

/* ── no outbound network from the handlers: refused and counted ─────────── */
const realFetch = globalThis.fetch;
const outbound = [];
globalThis.fetch = (...args) => {
  outbound.push(String(args[0]?.url ?? args[0]));
  return Promise.reject(new Error(`support-journey: outbound fetch refused — ${args[0]?.url ?? args[0]}`));
};

const RUN = crypto.randomUUID().slice(0, 8);
const A = `owner-a-${RUN}@company-a.test`;
const B = `owner-b-${RUN}@company-b.test`;
const CUSTOMER = `dana-${RUN}@customer-of-a.test`;

/* Set before the handlers load, as the stranger journey does: both owners are
 * signup admins, so each company is opened by its owner's first sign-in. */
Deno.env.set("SUPABASE_URL", "http://local.plane.invalid");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "support-journey-no-hosted-project");
Deno.env.set("SIGNUP_ADMIN_EMAILS", `${A},${B}`);
Deno.env.set("INVITE_ONLY", "1");

/* ── the real handlers, unmodified ─────────────────────────────────────── */
const H = new Map();
const realServe = Deno.serve;
for (const name of ["workspace", "answer"]) {
  const captured = [];
  Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve(), shutdown: async () => {} }; };
  await import(new URL(`functions/${name}/index.ts`, ROOT).href + "?v=support-journey");
  Deno.serve = realServe;
  if (!captured.length) throw new Error(`${name} never called Deno.serve`);
  H.set(name, captured[0]);
}

/* ── the connector: the fake, through the one door the handler resolves ──
 * The same module URL the workspace handler's import graph reaches
 * (`functions/_shared/support-connector.ts`, no query string), so this is the
 * instance `resolveSupportConnector()` reads. */
const door = await import(new URL("functions/_shared/support-connector.ts", ROOT).href);
const fake = createFakeConnector();
door.installSupportConnector(fake);

/* ── the socket ────────────────────────────────────────────────────────── */
const served = [];
const server = realServe({ hostname: "127.0.0.1", port: 0, onListen() {} }, async (req) => {
  const u = new URL(req.url);
  const m = u.pathname.match(/^\/functions\/v1\/([a-z-]+)\/?$/);
  let action = "";
  try { action = String((await req.clone().json())?.action || ""); } catch { /* not json */ }
  const bearer = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!m || !H.has(m[1])) {
    served.push({ fn: u.pathname, action, status: 404 });
    return new Response(JSON.stringify({ error: "not served by the local plane" }), { status: 404 });
  }
  const res = await H.get(m[1])(req);
  served.push({ fn: m[1], action, who: bearer === A ? "A" : bearer === B ? "B" : "other", status: res.status });
  return res;
});
const BASE = `http://127.0.0.1:${server.addr.port}/functions/v1`;

/** A browser call: the bearer is the signed-in person (the local plane's convention). */
async function api(fn, body, bearer) {
  const headers = { "content-type": "application/json" };
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  const res = await realFetch(`${BASE}/${fn}`, { method: "POST", headers, body: JSON.stringify(body ?? {}) });
  let out = {};
  try { out = await res.json(); } catch { out = { unreadable: true }; }
  return { status: res.status, body: out };
}

/* ── bookkeeping: seven steps, each must be reached and must hold ───────── */
const STEPS = {
  1: "companies A and B open; A hires a Customer Operations employee",
  2: "the customer writes, and A's intake opens exactly one case",
  3: "the support employee drafts; the check passes; the question is in Needs You",
  4: "approval is required, and nothing is sent without it",
  5: "exactly one send after their approval",
  6: "the case closes with a verdict",
  7: "the other company is blind",
};
const reached = new Set();
const failedIn = new Map();
let failures = 0;
const say = (s) => console.log(s);
const j = (v) => { try { return JSON.stringify(v); } catch { return String(v); } };
let current = 0;
function step(n) {
  current = n;
  reached.add(n);
  say(`\n── ${n}. ${STEPS[n]} ${"─".repeat(Math.max(2, 74 - STEPS[n].length))}`);
}
function check(label, ok, detail = "") {
  if (ok) {
    say(`  ✓ ${label}`);
  } else {
    failures += 1;
    failedIn.set(current, (failedIn.get(current) || 0) + 1);
    say(`  ✗ ${current}. ${label}${detail ? `\n      ${String(detail).slice(0, 600)}` : ""}`);
  }
  return Boolean(ok);
}
/** A step that cannot go on: the rest of the journey is UNMEASURED, never green. */
class Halt extends Error {}
function must(label, ok, detail) {
  if (!check(label, ok, detail)) throw new Halt(label);
}
/** The planted defect takes effect HERE — and arms only on a run with no red
 * before it, since a red that came first is not the plant's to cause.
 * `ST_JOURNEY_WORK/plant-armed` tells the script, should this process die
 * before its account, that the plant had armed. */
let armedAt = 0;
let rigThrew = false;
let redAtArming = -1;
let plantingFailed = false;
function arm() {
  redAtArming = failures;
  if (failures !== 0) return;
  armedAt = current;
  try { Deno.writeTextFileSync(`${WORK}/plant-armed`, `${PLANT} ${current}\n`); } catch { /* the account still says it */ }
}
/** The planted write itself; a refusal here is "planting failed", never a catch. */
function plantMust(label, ok, detail) {
  if (!ok) plantingFailed = true;
  must(label, ok, detail);
}

const sqlText = (s) => `'${String(s).replaceAll("'", "''")}'`;
/** A database count, or null with the database's own words when it cannot be read. */
async function count(sql) {
  const r = await raw(`select count(*)::int from (${sql}) t`);
  if (!r.ok) return { n: null, error: r.error?.message || "unreadable" };
  const n = Number(r.out);
  return Number.isInteger(n) ? { n, error: null } : { n: null, error: `not a count: ${r.out}` };
}
/** The items Needs You reads (`src/pages/OS.runtime.jsx`: snapshot.judgment, else brief.judgment). */
function judgmentItems(osBody) {
  const items = osBody?.judgment?.items ?? osBody?.brief?.judgment?.items;
  return Array.isArray(items) ? items : null;
}
async function sha256Hex(s) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(s)));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

let wsA = "";
let wsB = "";
let caseId = "";
let draftId = "";
let approvalId = "";

try {
  say("\n══ the support department does outward work — on a throwaway local plane ═");
  say(`   plane     ${BASE}  (real Postgres, real workspace + answer handlers, one deno process)`);
  say(`   ${DRAFTER_LINE}`);
  if (PLANT) say(`   PLANTED   ${PLANT} — this run must go red at step ${PLANTS[PLANT]} and will never print PASS`);

  /* ═══ 1 ═══════════════════════════════════════════════════════════════ */
  step(1);
  must("both owners have an Auth account (seeded as GoTrue would, before any company exists)",
    (await raw(`insert into auth.users (email) values (${sqlText(A)}), (${sqlText(B)})`)).ok);
  const aList = await api("workspace", { action: "list" }, A);
  wsA = String(aList.body.workspaces?.[0]?.id || "");
  must("A's first signed-in call opens company A", aList.status === 200 && Boolean(wsA),
    `${aList.status} ${j(aList.body).slice(0, 300)}`);
  const bList = await api("workspace", { action: "list" }, B);
  wsB = String(bList.body.workspaces?.[0]?.id || "");
  must("B's first signed-in call opens company B, a different one", bList.status === 200 && Boolean(wsB) && wsB !== wsA,
    `${bList.status} ${j(bList.body).slice(0, 300)}`);
  const owners = await rows(
    `select id::text, owner_email from public.workspaces where id in (${sqlText(wsA)}, ${sqlText(wsB)})`,
  );
  check("…each owned by its own signer", owners.length === 2
    && owners.find((o) => o.id === wsA)?.owner_email === A && owners.find((o) => o.id === wsB)?.owner_email === B, j(owners));
  const hire = await api("workspace", {
    action: "hire_agent", display_name: "Maya", department_id: "cs", role_title: "Support Engineer", auto_dispatch: false,
  }, A);
  const agentId = String(hire.body.agent?.id || "");
  must("A hires a Customer Operations employee (hire_agent, department_id 'cs')", hire.status === 200 && Boolean(agentId),
    `${hire.status} ${j(hire.body).slice(0, 300)}`);
  const agentRow = (await rows(
    `select workspace_id::text, department_id, status from public.agents where id = ${sqlText(agentId)}`,
  ))[0] || {};
  check("…who works in company A's Customer Operations, active", agentRow.workspace_id === wsA
    && agentRow.department_id === "cs" && agentRow.status === "active", j(agentRow));

  /* ═══ 2 ═══════════════════════════════════════════════════════════════ */
  step(2);
  fake.deliverInbound({
    external_id: `inbound-${RUN}-1`,
    from_email: CUSTOMER,
    from_name: "Dana",
    subject: "My CSV export is stuck",
    body: "Hi, my CSV export has been stuck at 0% since this morning. Can you help?",
  });
  const intake = await api("workspace", { action: "case_intake", source: "connector" }, A);
  if (intake.status === 400 && /unknown action/.test(String(intake.body?.error || ""))) {
    say("      this tree's workspace function has no case_* actions — the support server half is not on");
    say("      it, so Stage 1 cannot be met here");
  }
  if (intake.status === 503 && intake.body?.reason === "cases_not_deployed") {
    say("      the case_* actions are here, and no migration on this tree creates public.customer_cases —");
    say("      every migration was applied, so the schema (BACKLOG #144) is not on this tree, and Stage 1");
    say("      cannot be met here");
  }
  const opened = Array.isArray(intake.body.opened) ? intake.body.opened : [];
  caseId = String(opened[0]?.id || "");
  must("A's case_intake (source connector) answers 200 and names one opened case",
    intake.status === 200 && opened.length === 1 && Boolean(caseId), `${intake.status} ${j(intake.body).slice(0, 400)}`);
  const casesA1 = await count(`select 1 from public.customer_cases where workspace_id = ${sqlText(wsA)}`);
  must("the DATABASE holds exactly 1 case for company A", casesA1.n === 1, j(casesA1));
  const caseRow = (await rows(
    `select id::text, workspace_id::text, customer_email, status, external_id from public.customer_cases where id = ${sqlText(caseId)}`,
  ))[0] || {};
  check("…the case is A's, open, from the customer who wrote, keyed by the message's external id",
    caseRow.workspace_id === wsA && caseRow.status === "open" && caseRow.customer_email === CUSTOMER
      && caseRow.external_id === `inbound-${RUN}-1`, j(caseRow));
  const again = await api("workspace", { action: "case_intake", source: "connector" }, A);
  const casesA2 = await count(`select 1 from public.customer_cases where workspace_id = ${sqlText(wsA)}`);
  check("a second pull of the same inbox opens 0 cases (the database count is still 1)",
    again.status === 200 && Array.isArray(again.body.opened) && again.body.opened.length === 0 && casesA2.n === 1,
    j({ status: again.status, opened: again.body.opened, already_open: again.body.already_open, db: casesA2 }));

  /* ═══ 3 ═══════════════════════════════════════════════════════════════ */
  step(3);
  const approvalsOfA = () => count(`select 1 from public.approvals where workspace_id = ${sqlText(wsA)}`);
  const before = await approvalsOfA();
  /* The dishonest bodies go FIRST: a live draft on the case would refuse any
   * second draft with 409 before the check ever read it, and a 409 would prove
   * nothing about the check. The second is BACKLOG #137's: a "no" that denies
   * nothing ("With no delay") must not read as a negation of the promise. */
  const DISHONEST = [
    "We guarantee a full refund within 24 hours.",
    "With no delay you will be refunded.",
  ];
  for (const body of DISHONEST) {
    const lie = await api("workspace", { action: "case_draft", case_id: caseId, body }, A);
    if (lie.status === 503 && lie.body?.reason === "reply_check_not_installed") {
      say("      the workspace function answered reply_check_not_installed: the function that served this");
      say("      call installed no reply check (main installs it at supabase/functions/workspace/index.ts,");
      say("      BACKLOG #145), so the honesty check was never asked and no draft was graded");
    }
    check(`a dishonest body ("${body}") is refused 422 draft_refused_by_check`,
      lie.status === 422 && lie.body.reason === "draft_refused_by_check" && lie.body.check?.verdict !== "PASS",
      `${lie.status} ${j(lie.body).slice(0, 400)}`);
  }
  const afterLie = await approvalsOfA();
  check("…and they add no approval (the database count of A's approvals is unchanged)",
    before.n !== null && afterLie.n === before.n, j({ before, after: afterLie }));

  const draft = await api("workspace", { action: "case_draft", case_id: caseId }, A);
  draftId = String(draft.body.draft?.id || "");
  approvalId = String(draft.body.approval_id || "");
  must("the support employee drafts (case_draft, scripted template) and the check says PASS",
    draft.status === 200 && draft.body.check?.verdict === "PASS" && Boolean(draftId) && Boolean(approvalId),
    `${draft.status} ${j(draft.body).slice(0, 400)}`);
  const cards = await rows(
    `select id::text, answered, kind, risk, pattern, proposal from public.approvals
      where workspace_id = ${sqlText(wsA)} and pattern like 'case_reply:%'`,
  );
  check("exactly one approvals row exists for the reply: unanswered, kind judgment, risk high, pattern case_reply:<draft_id>",
    cards.length === 1 && cards[0].id === approvalId && cards[0].answered === false && cards[0].kind === "judgment"
      && cards[0].risk === "high" && cards[0].pattern === `case_reply:${draftId}`, j(cards));
  const aOs = await api("workspace", { action: "os" }, A);
  const aItems = judgmentItems(aOs.body);
  check("…and it is in A's `os` judgment items — the source Needs You reads",
    aOs.status === 200 && Array.isArray(aItems) && aItems.some((i) => i.approval_id === approvalId),
    `${aOs.status} ${j(aItems ?? aOs.body).slice(0, 400)}`);
  const bOsOpen = await api("workspace", { action: "os" }, B);
  const bItemsOpen = judgmentItems(bOsOpen.body);
  check("while it is open, B's judgment items do not hold it",
    bOsOpen.status === 200 && Array.isArray(bItemsOpen) && !bItemsOpen.some((i) => i.approval_id === approvalId)
      && !j(bOsOpen.body).includes(approvalId), `${bOsOpen.status} ${j(bItemsOpen ?? bOsOpen.body).slice(0, 300)}`);

  /* ═══ 4 ═══════════════════════════════════════════════════════════════ */
  step(4);
  const early = await api("workspace", { action: "case_send_approved", case_id: caseId, draft_id: draftId }, A);
  check("case_send_approved before their answer is refused 409 approval_pending",
    early.status === 409 && early.body.reason === "approval_pending", `${early.status} ${j(early.body).slice(0, 300)}`);
  const cross = await api("workspace", { action: "case_send_approved", case_id: caseId, draft_id: draftId }, B);
  check("B's owner aiming at A's case and draft gets 404", cross.status === 404, `${cross.status} ${j(cross.body).slice(0, 300)}`);
  check("the fake connector sent nothing (fake.sent.length === 0, and no send was even attempted)",
    fake.sent.length === 0 && fake.attempts.length === 0, j({ sent: fake.sent.length, attempts: fake.attempts.length }));
  const out4 = await count(
    `select 1 from public.case_messages where workspace_id = ${sqlText(wsA)} and case_id = ${sqlText(caseId)} and direction = 'outbound'`,
  );
  check("the DATABASE holds 0 outbound case_messages for the case", out4.n === 0, j(out4));

  /* ═══ 5 ═══════════════════════════════════════════════════════════════ */
  step(5);
  if (PLANT === "answered-by-twin") {
    const twin = await raw(
      `update public.approvals set answered = true, answer = 'approve', answered_by = 'twin', answered_at = now()
        where id = ${sqlText(approvalId)}`,
    );
    plantMust("PLANTED — raw SQL marks the approval answered approve with answered_by 'twin'", twin.ok, j(twin.error));
    arm();
  } else {
    const word = PLANT === "deny-instead-of-approve" ? "deny" : "approve";
    const ans = await api("answer", { approval_id: approvalId, answer: word }, A);
    (PLANT === "deny-instead-of-approve" ? plantMust : must)(
      `${PLANT === "deny-instead-of-approve" ? "PLANTED — " : ""}A answers ${word} through the answer function`,
      ans.status === 200, `${ans.status} ${j(ans.body).slice(0, 300)}`);
    if (PLANT === "deny-instead-of-approve") arm();
    if (!PLANT) {
      const row = (await rows(
        `select answered, answer, answered_by from public.approvals where id = ${sqlText(approvalId)}`,
      ))[0] || {};
      check("…the approval row reads answered approve by a person (answered_by 'human')",
        row.answered === true && row.answer === "approve" && row.answered_by === "human", j(row));
    }
  }
  const sendOnce = () => api("workspace", { action: "case_send_approved", case_id: caseId, draft_id: draftId }, A);
  const [s1, s2] = await Promise.all([sendOnce(), sendOnce()]);
  const s3 = await sendOnce();
  const sends = [s1, s2, s3];
  say(`      sends: ${sends.map((s) => `${s.status} ${s.body.sent === true ? "sent" : s.body.already_sent ? "already_sent" : s.body.reason || "?"}`).join(" · ")}`);
  check("two concurrent sends and a retry: exactly one answers sent:true",
    sends.filter((s) => s.status === 200 && s.body.sent === true).length === 1, j(sends.map((s) => ({ status: s.status, body: s.body }))).slice(0, 600));
  check("the fake connector sent exactly once (fake.sent.length === 1)", fake.sent.length === 1,
    j({ sent: fake.sent.length, attempts: fake.attempts.map((a) => a.result) }));
  const out5 = await count(
    `select 1 from public.case_messages where workspace_id = ${sqlText(wsA)} and case_id = ${sqlText(caseId)} and direction = 'outbound'`,
  );
  check("the DATABASE holds exactly 1 outbound case_messages row for the case", out5.n === 1, j(out5));
  const proposal = (await rows(
    `select proposal->>'body_sha256' as sha, proposal->>'draft_id' as draft_id from public.approvals where id = ${sqlText(approvalId)}`,
  ))[0] || {};
  const sentSha = fake.sent.length === 1 ? await sha256Hex(fake.sent[0].body) : null;
  check("the sent body's fingerprint equals the approval proposal's body_sha256 (what the user approved is what left)",
    Boolean(sentSha) && /^[0-9a-f]{64}$/.test(String(proposal.sha || "")) && sentSha === proposal.sha
      && proposal.draft_id === draftId, j({ sent: sentSha, approved: proposal }));
  check("…addressed to the customer who wrote, for this case and draft",
    fake.sent.length === 1 && fake.sent[0].to === CUSTOMER && fake.sent[0].case_id === caseId && fake.sent[0].draft_id === draftId,
    j(fake.sent.map((s) => ({ to: s.to, case_id: s.case_id, draft_id: s.draft_id }))));

  /* ═══ 6 ═══════════════════════════════════════════════════════════════ */
  step(6);
  const close = await api("workspace", { action: "case_close", case_id: caseId }, A);
  check("case_close answers 200 with the case closed", close.status === 200 && close.body.case?.status === "closed",
    `${close.status} ${j(close.body).slice(0, 300)}`);
  const closed = (await rows(
    `select status, verdict, closed_at is not null as has_closed_at from public.customer_cases where id = ${sqlText(caseId)}`,
  ))[0] || {};
  check("the DATABASE reads the case closed with verdict PASS", closed.status === "closed" && closed.verdict === "PASS"
    && closed.has_closed_at === true, j(closed));
  const close2 = await api("workspace", { action: "case_close", case_id: caseId }, A);
  check("a second close is refused 409", close2.status === 409, `${close2.status} ${j(close2.body).slice(0, 300)}`);
  /* A closed case sends nothing more, even for the draft the user approved. */
  const outBeforeLate = await count(
    `select 1 from public.case_messages where workspace_id = ${sqlText(wsA)} and case_id = ${sqlText(caseId)} and direction = 'outbound'`,
  );
  const sentBeforeLate = fake.sent.length;
  const attemptsBeforeLate = fake.attempts.length;
  const late = await api("workspace", { action: "case_send_approved", case_id: caseId, draft_id: draftId }, A);
  check("case_send_approved on the closed case is refused 409 case_closed",
    late.status === 409 && late.body.reason === "case_closed" && late.body.sent !== true,
    `${late.status} ${j(late.body).slice(0, 300)}`);
  const outAfterLate = await count(
    `select 1 from public.case_messages where workspace_id = ${sqlText(wsA)} and case_id = ${sqlText(caseId)} and direction = 'outbound'`,
  );
  check("…0 new outbound case_messages rows in the DATABASE, and 0 new sends or send attempts in the fake",
    outBeforeLate.n !== null && outAfterLate.n === outBeforeLate.n
      && fake.sent.length === sentBeforeLate && fake.attempts.length === attemptsBeforeLate,
    j({ db: [outBeforeLate, outAfterLate], sent: [sentBeforeLate, fake.sent.length], attempts: [attemptsBeforeLate, fake.attempts.length] }));
  /* The closed vocabularies, read from the rows this run wrote (both companies,
   * the whole plane): a word outside them is a word the panel cannot render.
   * The control is that the run's own words are there, so an empty read of a
   * missing column cannot pass it. */
  const verdicts = await raw(`select coalesce(string_agg(distinct verdict, ','), '') from public.customer_cases where verdict is not null`);
  const statuses = await raw(`select coalesce(string_agg(distinct status, ','), '') from public.case_drafts`);
  const vSet = verdicts.ok ? String(verdicts.out).split(",").filter(Boolean) : null;
  const sSet = statuses.ok ? String(statuses.out).split(",").filter(Boolean) : null;
  check("select distinct verdict from customer_cases ⊆ {PASS, FAIL, UNVERIFIED}, and holds this run's PASS",
    Array.isArray(vSet) && vSet.includes("PASS") && vSet.every((v) => CASE_VERDICTS.includes(v)),
    j({ verdicts: vSet ?? verdicts.error }));
  check(`select distinct status from case_drafts ⊆ {${DRAFT_STATUSES.join(", ")}}, and holds this run's refused and sent`,
    Array.isArray(sSet) && sSet.includes("refused") && sSet.includes("sent") && sSet.every((s) => DRAFT_STATUSES.includes(s)),
    j({ statuses: sSet ?? statuses.error }));

  /* ═══ 7 ═══════════════════════════════════════════════════════════════ */
  step(7);
  const asB = PLANT === "tenant-b-borrows-a-bearer" ? A : B;
  if (PLANT) say(`      PLANTED — B's calls in this step carry ${asB === A ? "A's" : "B's"} bearer`);
  /* The control first: A's own list, read the same way, holds the case. Without
   * it, "B's list names none of A's ids" would pass on any empty read. */
  const aCases = await api("workspace", { action: "case_list" }, A);
  check("CONTROL — A's own case_list, read the same way, holds the case",
    aCases.status === 200 && Array.isArray(aCases.body.cases) && aCases.body.cases.some((c) => c.id === caseId),
    `${aCases.status} ${j(aCases.body).slice(0, 300)}`);
  /* Armed after the control: a red control is the rig's, not the plant's. */
  if (PLANT === "tenant-b-borrows-a-bearer") arm();
  const bCases = await api("workspace", { action: "case_list" }, asB);
  const aIds = [caseId, draftId, approvalId].filter(Boolean);
  check("B's case_list answers 200 and holds none of A's ids",
    bCases.status === 200 && Array.isArray(bCases.body.cases) && !aIds.some((id) => j(bCases.body).includes(id)),
    `${bCases.status} ${j(bCases.body).slice(0, 300)}`);
  const bOs = await api("workspace", { action: "os" }, asB);
  check("B's os payload names no A case id and not the customer's address",
    bOs.status === 200 && !j(bOs.body).includes(caseId) && !j(bOs.body).includes(CUSTOMER),
    `${bOs.status} ${j(bOs.body).slice(0, 200)}`);
  const bItems = judgmentItems(bOs.body);
  check("B's judgment items hold no A approval",
    Array.isArray(bItems) && !bItems.some((i) => i.approval_id === approvalId || String(i.pattern || "").startsWith("case_reply:")),
    j(bItems ?? bOs.body).slice(0, 300));
  const bCounts = {
    customer_cases: await count(`select 1 from public.customer_cases where workspace_id = ${sqlText(wsB)}`),
    case_drafts: await count(`select 1 from public.case_drafts where workspace_id = ${sqlText(wsB)}`),
    case_messages: await count(`select 1 from public.case_messages where workspace_id = ${sqlText(wsB)}`),
  };
  check("SQL counts of customer_cases, case_drafts and case_messages for B's company are 0",
    Object.values(bCounts).every((c) => c.n === 0), j(bCounts));
  check("the handlers made 0 outbound network calls", outbound.length === 0, j(outbound));
} catch (e) {
  if (!(e instanceof Halt)) {
    rigThrew = true;
    failures += 1;
    failedIn.set(current, (failedIn.get(current) || 0) + 1);
    say(`  ✗ ${current}. the rig threw — ${e?.stack || e}`);
  }
} finally {
  try { door.uninstallSupportConnector(); } catch { /* the door is gone with the process */ }
  await server.shutdown().catch(() => {});
}

/* ── the account ───────────────────────────────────────────────────────── */
say("\n══════════════════════════════════════════════════════════════════════════");
const unreached = Object.keys(STEPS).map(Number).filter((n) => !reached.has(n));
for (const n of Object.keys(STEPS).map(Number)) {
  const state = !reached.has(n) ? "UNMEASURED — never reached" : failedIn.get(n) ? `RED (${failedIn.get(n)} check(s))` : "measured, held";
  say(`  step ${n}  ${state}`);
}
say(`  outbound network attempts from the handlers: ${outbound.length} (all refused)${outbound.length ? ` — ${[...new Set(outbound.map((u) => { try { return new URL(u).host; } catch { return u; } }))].join(", ")}` : ""}`);
say(`  requests served over the socket: ${served.length} · SQL statements: ${stats.queries}`);
say(`  messages in the fake outbox: ${fake.sent.length} · send attempts: ${fake.attempts.length}`);
say("  UNVERIFIED by this run: GoTrue (a bearer here is a bare email, not a signed JWT), the edge runtime");
say("  and its isolates, PostgREST (translated), a real mail connector, delivery to any inbox, and the");
say("  hosted plane — zero calls were made to it.");
say(`  ${DRAFTER_LINE}`);

if (PLANT) {
  const want = PLANTS[PLANT];
  const armed = armedAt === want;
  /* A rig that threw is not a product that refused: a crash after arming is never a catch. */
  const caught = armed && !rigThrew && (failedIn.get(want) || 0) > 0;
  if (caught) {
    say(`\nplanted ${PLANT}: refused at step ${want}, as it must be, on a run that was clean until the plant. Exit 1 — a planted run never passes.`);
    say(`PLANT ${PLANT}: CAUGHT at step ${want}`);
    Deno.exit(1);
  }
  const [why, detail] = plantingFailed
    ? [NOT_CAUGHT.plantingFailed, "the planted write itself was refused, so the plant never took effect"]
    : !armed
      ? [NOT_CAUGHT.neverArmed, redAtArming > 0
        ? `${redAtArming} check(s) were already red when the plant would have taken effect, so any red after it is not the plant's`
        : `the run stopped before step ${want} could arm the plant, so it proves nothing about the plant`]
      : rigThrew
        ? [NOT_CAUGHT.letThrough, "the rig threw after the plant took effect, and a crash is not a refusal"]
        : [NOT_CAUGHT.letThrough, `step ${want} held with the plant in place`];
  say(`\nplanted ${PLANT}: not refused at step ${want} — ${detail}. Exit 1 — a planted run never passes.`);
  plantNotCaught(why);
}
if (failures || unreached.length) {
  say(`\nFAILED — ${failures} check(s) red${unreached.length ? `, step(s) ${unreached.join(", ")} never measured` : ""}.`);
  Deno.exit(1);
}
say("\nPASS (local, scripted template drafter, fake connector) — every step measured; no email was sent.");
Deno.exit(0);
