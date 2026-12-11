/**
 * THE SALES DRAFTER HAS A PLANE TO TALK TO — AND THE PLANE SENDS NOTHING.
 *
 * morning `7b4544d` (lib/sales-draft-tick.js:147, :181) asks this plane for
 * `sales_draft_work` on every idle minute and answers with
 * `sales_draft_submit`. Neither action existed here: every call was HTTP 400
 * `unknown action: sales_draft_work` (SESSIONTWIN_AUDIT-v2-2026-10-20 §3/§4,
 * "Sales plane half (`sales_draft_*`) NOT IMPLEMENTED"). This file drives the
 * REAL `workspace` and `answer` handlers under Deno, `Deno.serve`
 * intercepted, against `test/harness/supabase-plane/supabase-fake.js`, with
 * the exact bodies morning posts.
 *
 * THE FIXTURES ARE COPIED, NOT IMPORTED. morning is a sibling repository, so
 * the work and the drafts below are morning's own: the offer, sender, lead and
 * unsubscribe line of `WORK` in morning test/sales-drafts-are-proposed-never-
 * sent.test.js, and the subject and body its scripted drafter
 * (demo/sales-drafter.js `scriptedSalesDrafts`, full and `{ neutral: true }`)
 * writes for that work, captured from morning `7b4544d`. The request shape is
 * lib/sales-draft-tick.js `post()`: `{ workspace_id, action, ...body }`,
 * `Authorization: Bearer <the linked token>`. When a checkout of morning sits
 * beside this repository the copies are compared to its code
 * (mornings-own-sales-tick-against-the-planes-doors.test.mjs); a copy nothing compares would
 * be drift.
 *
 * What a pass does NOT prove: Postgres (the fake simulates no RLS, CHECK or
 * trigger; the one partial unique index it models is the batch race guard),
 * a real `claude` draft, or any browser. And it proves no email was sent only
 * in the sense that no code path here can send one: the probe's `fetch`
 * throws, and nothing it calls writes a send record.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { UNSUB, OFFER, SENDER, DANA, DANA_FULL, PROMISE_DESCRIPTION, DANA_PROMISE, NEUTRAL, PAY } from "./lib/morning-sales-fixtures.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..");
const BASE = pathToFileURL(REPO_ROOT + "/").href;
const CONFIG = join(REPO_ROOT, "test", "harness", "supabase-plane", "deno.json");

const EMAIL_SHAPE = /[^\s<>()[\]"'`,;:@]+@[^\s<>()[\]"'`,;:@]+\.[a-z]{2,}/i;

const PROBE = `
const BASE = ${JSON.stringify(BASE)};
const F = ${JSON.stringify({ UNSUB, PAY, OFFER, SENDER, DANA, DANA_FULL, PROMISE_DESCRIPTION, DANA_PROMISE, NEUTRAL })};
const fake = await import(BASE + "test/harness/supabase-plane/supabase-fake.js");
const { resetSupabaseFake, seedWorkspace, seedObjective, seedAgent, seedTenantRow, seedApproval, dump } = fake;
const { hashCliToken } = await import(BASE + "supabase/functions/_shared/cli-token.ts");
const { hashServiceToken } = await import(BASE + "supabase/functions/_shared/service-token.ts");
let fetchCalls = 0;
globalThis.fetch = (...a) => { fetchCalls++; throw new Error("unexpected fetch " + a[0]); };
const H = new Map();
const realServe = Deno.serve;
for (const name of ["workspace", "answer"]) {
  let handler = null;
  Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
  await import(BASE + "supabase/functions/" + name + "/index.ts");
  Deno.serve = realServe;
  H.set(name, handler);
}
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake");
console.error = () => {};

/* lib/sales-draft-tick.js post(): { workspace_id, ...body }, Bearer token. */
const post = async (fn, bearer, workspaceId, body) => {
  const res = await H.get(fn)(new Request("http://fn/" + fn, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + bearer },
    body: JSON.stringify({ workspace_id: workspaceId, ...body }),
  }));
  let j = null; try { j = JSON.parse(await res.text()); } catch {}
  return { status: res.status, body: j };
};
const work = (tok, ws) => post("workspace", tok, ws, { action: "sales_draft_work" });
const submit = (tok, ws, extra) => post("workspace", tok, ws, { action: "sales_draft_submit", step: "first", drafter: "script", ...extra });

resetSupabaseFake();
const R = {};
const at = (s) => new Date(Date.parse("2026-10-20T08:00:00.000Z") + s * 1000).toISOString();

/* A company with everything the drafter needs. */
const company = async (n, { offer = F.OFFER, agents = 1, ownerAgent = true, objective = true } = {}) => {
  const owner = "founder" + n + "@example.com";
  const tok = "stwin_sales_draft_probe_" + String(n).padStart(4, "0");
  const ws = seedWorkspace({ owner_email: owner, member_emails: [owner], plan: "founder", cli_token_hash: await hashCliToken(tok) });
  const team = [];
  for (let i = 0; i < agents; i++) team.push(seedAgent(ws.id, { display_name: "Elena " + i, department_id: "sales", role_title: "Account Executive" }));
  seedAgent(ws.id, { display_name: "Engineer", department_id: "engineering" });
  const obj = objective
    ? seedObjective(ws.id, { statement: "Get 5 paying customers", department_id: "sales", owner_agent_id: ownerAgent && team[0] ? team[0].id : null, created_at: at(0) })
    : null;
  if (offer) {
    seedTenantRow("sales_offers", ws.id, {
      title: offer.title, description: offer.description, price_cents: offer.price_cents, currency: offer.currency,
      payment_url: offer.payment_url, sender_name: F.SENDER.name, sender_company: F.SENDER.company,
    });
  }
  return { ws, tok, owner, obj, team };
};
const lead = (ws, fields, s) => seedTenantRow("sales_leads", ws.id, {
  ...fields, consent_basis: "existing_relationship", consent_attested_by_email: ws.owner_email,
  consent_attested_at: at(0), source: "paste", created_at: at(s),
});

/* ── the reasons there is no work ───────────────────────────────────── */
{
  const none = await company(1, { objective: false });
  R.no_objective = await work(none.tok, none.ws.id);
  const noOffer = await company(2, { offer: null });
  R.no_offer = await work(noOffer.tok, noOffer.ws.id);
  const nobody = await company(3, { agents: 0, ownerAgent: false });
  R.no_employee = await work(nobody.tok, nobody.ws.id);
  const two = await company(4, { agents: 2, ownerAgent: false });
  lead(two.ws, F.DANA, 1);
  R.ambiguous = await work(two.tok, two.ws.id);
  const oneUnowned = await company(5, { agents: 1, ownerAgent: false });
  R.no_leads = await work(oneUnowned.tok, oneUnowned.ws.id);
  R.jwt = await work(oneUnowned.owner, oneUnowned.ws.id);
  /* A service token is asked for the scope each door names. */
  const svc = async (raw, scopes) => {
    seedTenantRow("service_tokens", oneUnowned.ws.id, { token_hash: await hashServiceToken(raw), scopes, expires_at: null, revoked_at: null });
    return raw;
  };
  const bare = await svc("stsa_sales_draft_probe_bare_0001", []);
  const readOnly = await svc("stsa_sales_draft_probe_read_0001", ["workspace:read"]);
  const readEnqueue = await svc("stsa_sales_draft_probe_rdeq_0001", ["workspace:read", "mission:enqueue"]);
  R.svc_bare_work = await work(bare, oneUnowned.ws.id);
  R.svc_read_work = await work(readOnly, oneUnowned.ws.id);
  R.svc_read_enqueue_work = await work(readEnqueue, oneUnowned.ws.id);
  R.svc_read_submit = await submit(readOnly, oneUnowned.ws.id, { objective_id: oneUnowned.obj.id, drafts: [] });
}

/* ── the whole loop on one company ──────────────────────────────────── */
const A = await company(10);
const danaA = lead(A.ws, F.DANA, 1);
const yossiA = lead(A.ws, { name: "Yossi Bar", company: "Globex", why: "their co-founder", email: "yossi.bar@globex.example" }, 2);
const noaA = lead(A.ws, { name: "Noa Peretz", company: "Initech", why: "asked for a price", email: "noa@initech.example" }, 3);
R.ids = { objective: A.obj.id, agent: A.team[0].id, dana: danaA.id, yossi: yossiA.id, noa: noaA.id };
R.work1 = await work(A.tok, A.ws.id);
const objA = R.work1.body?.work?.objective_id;

/* refusals before anything is stored */
R.bad_step = await submit(A.tok, A.ws.id, { objective_id: objA, step: "follow_up", drafts: [{ lead_id: danaA.id, ...F.DANA_FULL }] });
R.bad_drafter = await submit(A.tok, A.ws.id, { objective_id: objA, drafter: "robot", drafts: [{ lead_id: danaA.id, ...F.DANA_FULL }] });
R.two_drafts = await submit(A.tok, A.ws.id, { objective_id: objA, drafts: [{ lead_id: danaA.id, ...F.DANA_FULL }, { lead_id: yossiA.id, ...F.NEUTRAL }] });
R.jwt_submit = await submit(A.owner, A.ws.id, { objective_id: objA, drafts: [{ lead_id: danaA.id, ...F.DANA_FULL }] });
/* A body past morning's BODY_MAX, through the real door, timed: the check must never see it. */
{
  const t0 = performance.now();
  R.too_long = await submit(A.tok, A.ws.id, { objective_id: objA, drafts: [{ lead_id: danaA.id, subject: F.DANA_FULL.subject, body: "1".repeat(40000) }] });
  R.too_long_ms = performance.now() - t0;
}

/* another company's lead and objective */
const B = await company(11);
const danaB = lead(B.ws, F.DANA, 1);
R.other_lead = await submit(A.tok, A.ws.id, { objective_id: objA, drafts: [{ lead_id: danaB.id, ...F.DANA_FULL }] });
R.other_objective = await submit(A.tok, A.ws.id, { objective_id: B.obj.id, drafts: [{ lead_id: danaA.id, ...F.DANA_FULL }] });
R.stored_before = { batches: dump("sales_batches").length, drafts: dump("sales_drafts").length, approvals: dump("approvals").length };

/* morning's submit, exactly: lib/sales-draft-tick.js:180-187 */
R.submit1 = await submit(A.tok, A.ws.id, { objective_id: objA, drafts: [{ lead_id: danaA.id, subject: F.DANA_FULL.subject, body: F.DANA_FULL.body }] });
R.after1 = { batches: dump("sales_batches"), drafts: dump("sales_drafts"), approvals: dump("approvals") };
R.work_pending = await work(A.tok, A.ws.id);
R.submit_pending = await submit(A.tok, A.ws.id, { objective_id: objA, drafts: [{ lead_id: yossiA.id, ...F.NEUTRAL }] });

/* them no, through the real answer door */
R.deny = await post("answer", A.owner, A.ws.id, { approval_id: R.submit1.body?.approval_id, answer: "deny" });
R.work2 = await work(A.tok, A.ws.id);
R.denied_again = await submit(A.tok, A.ws.id, { objective_id: objA, drafts: [{ lead_id: danaA.id, ...F.DANA_FULL }] });
R.submit2 = await submit(A.tok, A.ws.id, { objective_id: objA, drafts: [{ lead_id: yossiA.id, ...F.NEUTRAL }] });

/* an answer that is not theirs is not them yes */
const card2 = dump("approvals").find((a) => a.id === R.submit2.body?.approval_id);
seedApproval(A.ws.id, { ...card2, answered: true, answer: "approve", answered_by: "twin", answered_at: at(60) });
R.work3 = await work(A.tok, A.ws.id);
R.batch2_after_twin = dump("sales_batches").find((b) => b.id === R.submit2.body?.batch_id);
R.submit3 = await submit(A.tok, A.ws.id, { objective_id: objA, drafts: [{ lead_id: yossiA.id, ...F.NEUTRAL }] });

/* them yes */
R.approve = await post("answer", A.owner, A.ws.id, { approval_id: R.submit3.body?.approval_id, answer: "approve" });
R.work4 = await work(A.tok, A.ws.id);
R.submit4 = await submit(A.tok, A.ws.id, { objective_id: objA, drafts: [{ lead_id: noaA.id, ...F.NEUTRAL }] });
R.approve4 = await post("answer", A.owner, A.ws.id, { approval_id: R.submit4.body?.approval_id, answer: "approve" });
R.work5 = await work(A.tok, A.ws.id);
R.final = { batches: dump("sales_batches").filter((b) => b.workspace_id === A.ws.id), drafts: dump("sales_drafts").filter((d) => d.workspace_id === A.ws.id) };

/* ── morning's --demo fallback: the check refuses the promise, the neutral form stands ── */
const C = await company(12, { offer: { ...F.OFFER, description: F.PROMISE_DESCRIPTION } });
const danaC = lead(C.ws, F.DANA, 1);
R.workC = await work(C.tok, C.ws.id);
R.promise = await submit(C.tok, C.ws.id, { objective_id: C.obj.id, drafts: [{ lead_id: danaC.id, ...F.DANA_PROMISE }] });
R.promise_stored = { batches: dump("sales_batches").filter((b) => b.workspace_id === C.ws.id).length, approvals: dump("approvals").filter((a) => a.workspace_id === C.ws.id).length };
R.neutral = await submit(C.tok, C.ws.id, { objective_id: C.obj.id, drafts: [{ lead_id: danaC.id, ...F.NEUTRAL }] });

/* Padding the bound does not measure, through the real door, timed: 40k leading
 * spaces and then morning's neutral draft (verifier, 2026-10-20: 200 after 4 s). */
{
  const P = await company(13);
  const danaP = lead(P.ws, F.DANA, 1);
  const t0 = performance.now();
  R.padded = await submit(P.tok, P.ws.id, { objective_id: P.obj.id, drafts: [{ lead_id: danaP.id, subject: F.NEUTRAL.subject, body: " ".repeat(40000) + F.NEUTRAL.body }] });
  R.padded_ms = performance.now() - t0;
  R.padded_stored = dump("sales_drafts").filter((d) => d.workspace_id === P.ws.id).map((d) => d.body);
}

R.fetchCalls = fetchCalls;
R.tables = [...new Set(["sales_offers", "sales_leads", "sales_batches", "sales_drafts", "approvals"])].map((t) => [t, dump(t).length]);
console.log(JSON.stringify(R));
`;

const dir = mkdtempSync(join(tmpdir(), "sales-draft-plane-"));
writeFileSync(join(dir, "probe.mjs"), PROBE);
let denoAvailable = true;
let R = null;
try {
  const out = execFileSync(
    "deno",
    ["run", "-A", "--quiet", "--no-lock", "--config", CONFIG, join(dir, "probe.mjs")],
    { cwd: REPO_ROOT, encoding: "utf8", timeout: 170_000, stdio: ["ignore", "pipe", "pipe"], maxBuffer: 32 * 1024 * 1024 },
  );
  R = JSON.parse(out.trim().split("\n").pop());
} catch (err) {
  if (/ENOENT|not found/i.test(String(err?.message)) && !err?.stderr) denoAvailable = false;
  else throw new Error(`${err?.message}\n--- probe stderr ---\n${err?.stderr || ""}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

describe("the probe ran at all", () => {
  it("deno is installed, or every assertion below is NOT_MEASURED", () => {
    assert.ok(denoAvailable, "deno is not installed — this file proved nothing");
    assert.ok(R, "the probe reported nothing");
  });
});

describe("sales_draft_work answers morning, and never with an email address", () => {
  it("the work for the oldest open sales objective names one lead, the offer, their name and the unsubscribe line", () => {
    assert.equal(R.work1.status, 200, JSON.stringify(R.work1));
    assert.deepEqual(R.work1.body, {
      ok: true,
      work: {
        objective_id: R.ids.objective,
        step: "first",
        offer: { ...OFFER },
        sender: { ...SENDER },
        unsubscribe_line: UNSUB,
        leads: [{ lead_id: R.ids.dana, name: DANA.name, company: DANA.company, why: DANA.why }],
      },
    });
  });

  it("no lead's address leaves the plane", () => {
    // A refusal carries no address either; this asks about a work that names a lead.
    assert.equal(R.work1.body?.work?.leads?.length, 1, JSON.stringify(R.work1));
    assert.doesNotMatch(JSON.stringify(R.work1.body), EMAIL_SHAPE);
    // CONTROL: the address is on the lead row — it is the work that omits it.
    assert.match(JSON.stringify(DANA), EMAIL_SHAPE);
  });

  it("each reason there is no work is the plane's own, with a sentence morning shows as is", () => {
    const want = {
      no_objective: "no_open_sales_objective",
      no_offer: "no_offer",
      no_employee: "no_sales_employee",
      ambiguous: "sales_employee_ambiguous",
      no_leads: "no_leads_to_draft",
    };
    for (const [k, reason] of Object.entries(want)) {
      const r = R[k];
      assert.equal(r.status, 200, `${k}: ${JSON.stringify(r)}`);
      assert.equal(r.body.ok, true, k);
      assert.equal(r.body.work, null, k);
      assert.equal(r.body.reason, reason, `${k}: ${JSON.stringify(r.body)}`);
      assert.ok(typeof r.body.why === "string" && r.body.why.length > 10, `${k} has no sentence`);
    }
  });

  it("a service token is asked for workspace:read and mission:enqueue to take work, and mission:enqueue to hand drafts back", () => {
    assert.equal(R.svc_bare_work.status, 403, JSON.stringify(R.svc_bare_work));
    assert.equal(R.svc_bare_work.body.reason, "scope_not_granted");
    assert.match(String(R.svc_bare_work.body.error), /missing scope workspace:read/);
    // The work door writes: it settles a batch their card was answered on
    // (sales_batches.status / decided_at), the same write the submit makes.
    // A read-scoped token does not cause writes (verifier, 2026-10-20).
    assert.equal(R.svc_read_work.status, 403, `a read-only token took work — ${JSON.stringify(R.svc_read_work)}`);
    assert.equal(R.svc_read_work.body.reason, "scope_not_granted");
    assert.match(String(R.svc_read_work.body.error), /missing scope mission:enqueue/);
    assert.equal(R.svc_read_enqueue_work.status, 200, `CONTROL: read and enqueue take work — ${JSON.stringify(R.svc_read_enqueue_work)}`);
    assert.equal(R.svc_read_enqueue_work.body.reason, "no_leads_to_draft", JSON.stringify(R.svc_read_enqueue_work));
    assert.equal(R.svc_read_submit.status, 403, JSON.stringify(R.svc_read_submit));
    assert.equal(R.svc_read_submit.body.reason, "scope_not_granted");
    assert.match(String(R.svc_read_submit.body.error), /missing scope mission:enqueue/);
  });

  it("a browser session is not the worker", () => {
    assert.equal(R.jwt.status, 403, JSON.stringify(R.jwt));
    assert.equal(R.jwt.body.reason, "jwt_forbidden_for_machine");
    assert.equal(R.jwt_submit.status, 403, JSON.stringify(R.jwt_submit));
  });
});

describe("sales_draft_submit stores the draft for them and raises one card — whole", () => {
  it("morning's scripted draft is accepted: approval_id, batch_id, accepted, refused", () => {
    assert.equal(R.submit1.status, 200, JSON.stringify(R.submit1));
    const b = R.submit1.body;
    assert.equal(b.ok, true);
    assert.match(String(b.approval_id), /^[0-9a-f-]{36}$/);
    assert.match(String(b.batch_id), /^[0-9a-f-]{36}$/);
    assert.equal(b.step, "first");
    assert.deepEqual(b.accepted.map((a) => a.lead_id), [R.ids.dana]);
    assert.match(String(b.accepted[0].draft_id), /^[0-9a-f-]{36}$/);
    assert.deepEqual(b.refused, []);
  });

  it("the draft is stored as written, in a batch awaiting their answer, owned by the Sales employee", () => {
    const { batches, drafts } = R.after1;
    assert.equal(batches.length, 1);
    assert.equal(drafts.length, 1);
    const [batch] = batches;
    const [draft] = drafts;
    assert.equal(batch.id, R.submit1.body.batch_id);
    assert.equal(batch.status, "awaiting_approval");
    assert.equal(batch.objective_id, R.ids.objective);
    assert.equal(batch.agent_id, R.ids.agent);
    assert.equal(batch.drafter, "script");
    assert.equal(batch.approval_id, R.submit1.body.approval_id);
    assert.equal(draft.id, R.submit1.body.accepted[0].draft_id);
    assert.equal(draft.batch_id, batch.id);
    assert.equal(draft.lead_id, R.ids.dana);
    assert.equal(draft.subject, DANA_FULL.subject);
    assert.equal(draft.body, DANA_FULL.body);
  });

  it("the card in Needs You carries the WHOLE email — the user approves what the user can read", () => {
    const card = R.after1.approvals.find((a) => a.id === R.submit1.body.approval_id);
    assert.ok(card, "no approvals row for the returned approval_id");
    assert.equal(card.answered, false);
    assert.deepEqual(card.options, ["approve", "deny"]);
    assert.equal(card.pattern, `sales_batch:${R.submit1.body.batch_id}`);
    assert.equal(card.raised_by, "sales_worker");
    assert.equal(card.mission_id, null);
    assert.equal(card.objective_id, null);
    assert.equal(card.owner_email, "founder10@example.com");
    assert.ok(card.question.includes(DANA_FULL.subject), "the subject is not on the card");
    assert.ok(card.question.includes(DANA_FULL.body), "the body is not on the card whole");
    assert.ok([...card.question].length <= 1000, "the card overflows the question column");
    assert.match(card.question, /nothing is sent/i, "the card does not say that nothing is sent");
  });

  it("nothing was stored by any refusal before it", () => {
    // Each was a named refusal of this door, not an unknown action that stored nothing either.
    for (const k of ["bad_step", "bad_drafter", "two_drafts", "too_long", "other_lead", "other_objective"]) {
      assert.ok(typeof R[k].body?.reason === "string" && R[k].body.reason.length > 0, `${k}: ${JSON.stringify(R[k])}`);
    }
    assert.deepEqual(R.stored_before, { batches: 0, drafts: 0, approvals: 0 });
  });

  it("while their card waits there is no more work and no second card", () => {
    assert.equal(R.work_pending.status, 200);
    assert.equal(R.work_pending.body.work, null);
    assert.equal(R.work_pending.body.reason, "batch_awaiting_approval");
    assert.equal(R.submit_pending.status, 409, JSON.stringify(R.submit_pending));
    assert.equal(R.submit_pending.body.reason, "batch_awaiting_approval");
    // The door saw their card waiting — not a race lost at the database, whose
    // sentence ("at the same moment") would be false here: nothing raced.
    assert.match(String(R.submit_pending.body.error), /already waiting for the founder's answer/, "morning reports `error` as the plane's sentence");
  });

  it("nothing reached the network, ever", () => {
    assert.equal(R.submit1.status, 200, "the loop never ran, so this would hold vacuously");
    assert.equal(R.fetchCalls, 0);
  });
});

describe("what the plane refuses, with the reason and nothing stored", () => {
  it("a follow-up, an unknown drafter, and two drafts on one card are 400", () => {
    assert.equal(R.bad_step.status, 400, JSON.stringify(R.bad_step));
    assert.equal(R.bad_step.body.reason, "invalid_step");
    assert.equal(R.bad_drafter.status, 400, JSON.stringify(R.bad_drafter));
    assert.equal(R.bad_drafter.body.reason, "invalid_drafter");
    assert.equal(R.two_drafts.status, 400, JSON.stringify(R.two_drafts));
    assert.equal(R.two_drafts.body.reason, "too_many_drafts");
  });

  it("a body past morning's bound is 422 draft_too_long at the real door, in bounded time — the check never sees it", () => {
    assert.equal(R.too_long.status, 422, JSON.stringify(R.too_long).slice(0, 400));
    assert.equal(R.too_long.body.reason, "draft_too_long");
    assert.deepEqual(R.too_long.body.refused, [{ lead_id: R.ids.dana, reason: "draft_too_long" }]);
    assert.ok(R.too_long_ms < 2000, `the refusal took ${Math.round(R.too_long_ms)} ms`);
  });

  it("leading padding inside morning's bound is graded at the real door in bounded time, and stored trimmed", () => {
    assert.equal(R.padded.status, 200, JSON.stringify(R.padded).slice(0, 400));
    assert.deepEqual(R.padded_stored, [NEUTRAL.body]);
    assert.ok(R.padded_ms < 2000, `the padded submit took ${Math.round(R.padded_ms)} ms`);
  });

  it("a lead the user said no to this week is refused by name, at the submit door too", () => {
    assert.equal(R.denied_again.status, 422, JSON.stringify(R.denied_again));
    assert.equal(R.denied_again.body.reason, "lead_not_eligible");
    assert.deepEqual(R.denied_again.body.refused, [{ lead_id: R.ids.dana, reason: "lead_not_eligible" }]);
  });

  it("another company's lead reads as absent; another company's objective is not found", () => {
    assert.equal(R.other_lead.status, 422, JSON.stringify(R.other_lead));
    assert.equal(R.other_lead.body.refused[0].reason, "lead_not_found");
    assert.equal(R.other_objective.status, 404, JSON.stringify(R.other_objective));
    assert.equal(R.other_objective.body.reason, "objective_not_found");
  });

  it("morning's --demo fallback: the promise is refused by the check (422, draft_refused_by_check), the neutral form is accepted", () => {
    assert.equal(R.workC.status, 200);
    assert.equal(R.workC.body.work.offer.description, PROMISE_DESCRIPTION);
    assert.equal(R.promise.status, 422, JSON.stringify(R.promise));
    assert.equal(R.promise.body.reason, "draft_refused_by_check");
    assert.equal(typeof R.promise.body.error, "string");
    const [r] = R.promise.body.refused;
    assert.equal(r.reason, "draft_refused_by_check");
    assert.ok(r.findings.some((f) => f.rule === "H1" && /guarantee/i.test(f.excerpt)), JSON.stringify(r.findings));
    assert.deepEqual(R.promise_stored, { batches: 0, approvals: 0 });
    assert.equal(R.neutral.status, 200, JSON.stringify(R.neutral));
    assert.equal(R.neutral.body.accepted.length, 1);
  });
});

describe("their answer decides what happens to the draft — and no answer sends it", () => {
  it("them no closes the batch; that lead waits a week, and the next lead is drafted", () => {
    assert.equal(R.deny.status, 200, JSON.stringify(R.deny));
    assert.equal(R.work2.status, 200);
    assert.deepEqual(R.work2.body.work?.leads?.map((l) => l.lead_id), [R.ids.yossi], JSON.stringify(R.work2.body));
    assert.equal(R.submit2.status, 200, JSON.stringify(R.submit2));
  });

  it("an answer that is not theirs (the Twin's approve) is not them yes: the batch is withdrawn and the lead is drafted again", () => {
    assert.equal(R.batch2_after_twin.status, "withdrawn");
    assert.deepEqual(R.work3.body.work?.leads?.map((l) => l.lead_id), [R.ids.yossi], JSON.stringify(R.work3.body));
    assert.equal(R.submit3.status, 200, JSON.stringify(R.submit3));
  });

  it("them yes approves the draft — it is not drafted again, and it is not sent", () => {
    assert.equal(R.approve.status, 200, JSON.stringify(R.approve));
    assert.deepEqual(R.work4.body.work?.leads?.map((l) => l.lead_id), [R.ids.noa], JSON.stringify(R.work4.body));
    assert.equal(R.approve4.status, 200, JSON.stringify(R.approve4));
    assert.equal(R.work5.body.work, null);
    assert.equal(R.work5.body.reason, "no_leads_to_draft", JSON.stringify(R.work5.body));
    const byId = new Map(R.final.batches.map((b) => [b.id, b.status]));
    assert.equal(byId.get(R.submit1.body.batch_id), "denied");
    assert.equal(byId.get(R.submit2.body.batch_id), "withdrawn");
    assert.equal(byId.get(R.submit3.body.batch_id), "approved");
    assert.equal(byId.get(R.submit4.body.batch_id), "approved");
    assert.equal(R.final.drafts.length, 4);
    assert.equal(R.fetchCalls, 0);
  });
});
