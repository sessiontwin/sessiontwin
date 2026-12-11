/**
 * WHO MAY ANSWER, AND WHAT APPROVING THE MONEY CARD DOES — driven through the
 * REAL `answer/index.ts` and `workspace/index.ts` handlers with `Deno.serve`
 * intercepted, the way every probe beside this one works.
 *
 * WHY THIS EXISTS (docs/open/DECISIONS-2026-09-06.md #8, measured 2026-09-17).
 *
 *   · `answer` admitted every `member_emails` entry and every machine mode.
 *     A member's answer was written `answered_by: "human"` and folded by
 *     `twin-edge.ts:precedent` into the pattern the Twin offers to auto-answer
 *     from: a teammate's judgement accumulating into the founder's model.
 *   · The runs-exhausted payment card: `answer` acted only on
 *     `kind === "operational" && mission_id`, so Approve flipped
 *     `answered = true` and changed nothing — and `advance`'s dedupe read
 *     (`.eq("answered", false)`) wrote a fresh identical card on the next
 *     tick. Measured below as `flood.before`: two ticks after one Approve,
 *     TWO cards with the same pattern.
 *
 * WHAT IS ASSERTED. Status and body as the handlers returned them, and the
 * rows they left behind — never the handler source. The calling suite reads
 * `results` and asserts; a thrown error here is a HARNESS failure (exit 1),
 * which that suite must treat as NOT_MEASURED rather than as a pass.
 *
 *   deno run -A test/harness/supabase-plane/answer-probe.mjs
 */
import {
  resetSupabaseFake, seedWorkspace, seedObjective, seedApproval, dump, createClient,
} from "./supabase-fake.js";
import { hashServiceToken } from "../../../supabase/functions/_shared/service-token.ts";
import { hashCliToken } from "../../../supabase/functions/_shared/cli-token.ts";
import { BILLING_EXHAUSTED_PATTERN } from "../../../supabase/functions/_shared/judgment.ts";
import { monthKey } from "../../../supabase/functions/_shared/plan-limits.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);

const realFetch = globalThis.fetch;
globalThis.fetch = (...args) => {
  throw new Error(`answer-probe: unexpected real fetch — ${args[0]}`);
};

const H = new Map();
const realServe = Deno.serve;
for (const name of ["answer", "workspace"]) {
  const captured = [];
  Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
  await import(new URL(`functions/${name}/index.ts`, ROOT).href + "?v=answer-probe");
  Deno.serve = realServe;
  if (!captured.length) throw new Error(`${name} never called Deno.serve`);
  H.set(name, captured[0]);
}

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const OWNER = "founder@example.com";
const MEMBER = "teammate@example.com";
const RAW_CLI_TOKEN = "stwin_answer_probe_0001";
const RAW_SCOPED_SERVICE_TOKEN = "stsa_answer_probe_scoped_0001";
const RAW_BARE_SERVICE_TOKEN = "stsa_answer_probe_bare_0001";

const sr = createClient();

const call = async (fn, body, bearer) => {
  const headers = { "content-type": "application/json" };
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  const res = await H.get(fn)(new Request(`http://fn/${fn}`, {
    method: "POST", headers, body: JSON.stringify(body ?? {}),
  }));
  let parsed = null;
  try { parsed = await res.json(); } catch { parsed = null; }
  return { status: res.status, body: parsed || {} };
};

async function company(overrides = {}) {
  resetSupabaseFake();
  const ws = seedWorkspace({
    owner_email: OWNER,
    member_emails: [OWNER, MEMBER],
    plan: "founder",
    cli_token_hash: await hashCliToken(RAW_CLI_TOKEN),
    ...overrides,
  });
  await sr.from("service_tokens").insert({
    workspace_id: ws.id,
    token_hash: await hashServiceToken(RAW_SCOPED_SERVICE_TOKEN),
    scopes: ["mission:answer"],
    expires_at: null,
  });
  await sr.from("service_tokens").insert({
    workspace_id: ws.id,
    token_hash: await hashServiceToken(RAW_BARE_SERVICE_TOKEN),
    scopes: ["mission:enqueue"],
    expires_at: null,
  });
  return ws;
}

const rowOf = (id) => dump("approvals").find((a) => a.id === id) || null;

const results = { principals: {}, payment: {}, flood: {} };

/* ── 1. who may answer ──────────────────────────────────────────────────── */
{
  const ws = await company();
  const q = () => seedApproval(ws.id, { kind: "judgment", question: "Ship the release notes?" });

  let a = q();
  const member = await call("answer", { approval_id: a.id, answer: "approve" }, MEMBER);
  results.principals.member = { ...member, rowAfter: rowOf(a.id) };

  a = q();
  const cli = await call("answer", { approval_id: a.id, answer: "approve" }, RAW_CLI_TOKEN);
  results.principals.cliToken = { ...cli, rowAfter: rowOf(a.id) };

  a = q();
  const bare = await call("answer", { approval_id: a.id, answer: "approve" }, RAW_BARE_SERVICE_TOKEN);
  results.principals.serviceTokenWithoutScope = { ...bare, rowAfter: rowOf(a.id) };

  a = q();
  const scoped = await call("answer", { approval_id: a.id, answer: "approve" }, RAW_SCOPED_SERVICE_TOKEN);
  results.principals.serviceTokenWithScope = { ...scoped, rowAfter: rowOf(a.id) };

  a = q();
  const owner = await call("answer", { approval_id: a.id, answer: "approve" }, OWNER);
  results.principals.owner = { ...owner, rowAfter: rowOf(a.id) };

  /* The member is refused BEFORE the body is read: no approval_id at all
   * must still be 403, never 400 — or the user was inside the handler. */
  results.principals.memberNoBody = await call("answer", {}, MEMBER);
  results.principals.ownerNoBody = await call("answer", {}, OWNER);
}

/* ── 2. the payment card: Approve records, raises nothing, names the door ── */
{
  const ws = await company({ plan: "free", runs_limit: 3, runs_used: 3, runs_month_key: monthKey() });
  const card = seedApproval(ws.id, {
    kind: "payment", risk: "high", pattern: BILLING_EXHAUSTED_PATTERN,
    question: "Your company has used every run on its plan … Raise the limit to let them continue, or leave it stopped?",
  });
  const approve = await call("answer", { approval_id: card.id, answer: "approve" }, OWNER);
  const wsAfter = dump("workspaces").find((w) => w.id === ws.id);
  results.payment.approve = {
    ...approve,
    rowAfter: rowOf(card.id),
    planAfter: wsAfter?.plan ?? null,
    runsLimitAfter: wsAfter?.runs_limit ?? null,
  };

  const ws2 = await company({ plan: "free", runs_limit: 3, runs_used: 3, runs_month_key: monthKey() });
  const card2 = seedApproval(ws2.id, { kind: "payment", risk: "high", pattern: BILLING_EXHAUSTED_PATTERN });
  const deny = await call("answer", { approval_id: card2.id, answer: "deny" }, OWNER);
  results.payment.deny = { ...deny, rowAfter: rowOf(card2.id) };

  /* Control: an ordinary judgment card carries no billing block. */
  const ws3 = await company();
  const plain = seedApproval(ws3.id, { kind: "judgment" });
  results.payment.control = await call("answer", { approval_id: plain.id, answer: "approve" }, OWNER);
}

/* ── 3. the flood: answered once, asked once per period ────────────────── */
async function floodRun() {
  const ws = await company({ plan: "free", runs_limit: 3, runs_used: 3, runs_month_key: monthKey() });
  seedObjective(ws.id, { statement: "Ship the billing rewrite", status: "open" });
  const cards = () => dump("approvals").filter((a) => String(a.pattern) === BILLING_EXHAUSTED_PATTERN);

  const tick1 = await call("workspace", { action: "advance", workspace_id: ws.id }, OWNER);
  const afterTick1 = cards();
  const first = afterTick1[0] || null;
  const answered = first
    ? await call("answer", { approval_id: first.id, answer: "approve" }, OWNER)
    : { status: null, body: {} };
  const tick2 = await call("workspace", { action: "advance", workspace_id: ws.id }, OWNER);
  const tick3 = await call("workspace", { action: "advance", workspace_id: ws.id }, OWNER);
  return {
    tick1: { status: tick1.status, escalated: tick1.body.escalated ?? null, blocked: tick1.body.blocked ?? null },
    cardsAfterTick1: afterTick1.length,
    answered: { status: answered.status, reason: answered.body.reason ?? null },
    tick2: { status: tick2.status, escalated: tick2.body.escalated ?? null },
    tick3: { status: tick3.status },
    cardsAfterThreeTicks: cards().length,
    answeredCards: cards().filter((c) => c.answered === true).length,
    unansweredCards: cards().filter((c) => c.answered === false).length,
  };
}
results.flood.oneAnswer = await floodRun();

/* A card answered in a PREVIOUS period is not this period's answer: the
 * company that ran out again is told again, once. Seeded as history — the
 * card sits at last period's timestamp, answered. */
{
  const ws = await company({ plan: "free", runs_limit: 3, runs_used: 3, runs_month_key: monthKey() });
  seedObjective(ws.id, { statement: "Ship the billing rewrite", status: "open" });
  const lastPeriod = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - 1, 15)).toISOString();
  seedApproval(ws.id, {
    kind: "payment", pattern: BILLING_EXHAUSTED_PATTERN, answered: true, answer: "deny",
    answered_by: "human", created_at: lastPeriod, answered_at: lastPeriod,
  });
  const tick = await call("workspace", { action: "advance", workspace_id: ws.id }, OWNER);
  const cards = dump("approvals").filter((a) => String(a.pattern) === BILLING_EXHAUSTED_PATTERN);
  results.flood.newPeriod = {
    status: tick.status,
    cards: cards.length,
    unanswered: cards.filter((c) => c.answered === false).length,
  };
}

/* An UNANSWERED card from any time still holds the tick back (unchanged). */
{
  const ws = await company({ plan: "free", runs_limit: 3, runs_used: 3, runs_month_key: monthKey() });
  seedObjective(ws.id, { statement: "Ship the billing rewrite", status: "open" });
  const longAgo = new Date(Date.now() - 90 * 24 * 3600 * 1000).toISOString();
  seedApproval(ws.id, { kind: "payment", pattern: BILLING_EXHAUSTED_PATTERN, answered: false, created_at: longAgo });
  await call("workspace", { action: "advance", workspace_id: ws.id }, OWNER);
  results.flood.openCardHolds = {
    cards: dump("approvals").filter((a) => String(a.pattern) === BILLING_EXHAUSTED_PATTERN).length,
  };
}

globalThis.fetch = realFetch;
console.log(JSON.stringify(results));
