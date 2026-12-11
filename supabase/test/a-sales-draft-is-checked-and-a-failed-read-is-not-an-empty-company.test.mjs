/**
 * A SALES DRAFT IS CHECKED BY SOMETHING THAT IS NOT THE DRAFTER, AND A READ
 * THAT FAILED IS NOT AN EMPTY COMPANY.
 *
 * The unit half of the plane's `sales_draft_*` doors
 * (_shared/sales-draft-edge.ts, _shared/sales-draft-check.ts). The contract
 * with morning is driven end to end, under Deno, by
 * the-sales-drafter-has-a-plane-to-talk-to.test.mjs; this file asks the
 * questions that run cannot reach:
 *
 *   · each rule of `checkSalesDraft` fires on the defect it names, and stays
 *     quiet on morning's own scripted drafts (the controls) — including the
 *     two shapes the reply check alone lets through: a wrong price, and a link
 *     or an address, that their note about the lead happens to contain;
 *   · every read either door makes, when it FAILS, is a 500 that says so —
 *     never `work: null` with a reason that reads as a fact about their company;
 *     a missing relation is 503 `sales_not_deployed`;
 *   · every write that fails takes back what came before it, newest first;
 *   · only THEIR answer approves or denies, and the week a lead the user declined
 *     waits is measured, on both sides of its edge;
 *   · the card always holds the whole email, at the longest the bounds allow.
 *
 * The handlers run in node against test/harness/supabase-plane/supabase-fake.js
 * (no RLS, no CHECK, no trigger — the one partial unique index it models is
 * the batch race guard). A fault is injected by replacing one table's builder
 * with one that resolves `{ data: null, error }`.
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";
import { UNSUB, OFFER, SENDER, DANA, DANA_FULL, PROMISE_DESCRIPTION, DANA_PROMISE, NEUTRAL, PAY } from "./lib/morning-sales-fixtures.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const load = (rel) => import(pathToFileURL(join(ROOT, rel)).href);

let check;
let edge;
let fake;
before(async () => {
  check = await load("supabase/functions/_shared/sales-draft-check.ts");
  edge = await load("supabase/functions/_shared/sales-draft-edge.ts");
  fake = await load("test/harness/supabase-plane/supabase-fake.js");
});

const facts = (over = {}) => ({
  offer: { ...OFFER, ...(over.offer || {}) },
  sender: { ...SENDER, ...(over.sender || {}) },
  lead: { name: DANA.name, company: DANA.company, why: DANA.why, ...(over.lead || {}) },
  unsubscribeLine: UNSUB,
});
const grade = (draft, over) => check.checkSalesDraft({ ...draft, facts: facts(over) });
const rules = (r) => r.findings.map((f) => f.rule);

/* ── the check ─────────────────────────────────────────────────────────── */

describe("the check passes morning's own drafts", () => {
  it("CONTROL: the scripted draft, and the neutral one, are PASS with no finding", () => {
    assert.deepEqual(grade(DANA_FULL), { verdict: "PASS", findings: [] });
    assert.deepEqual(grade(NEUTRAL), { verdict: "PASS", findings: [] });
    assert.deepEqual(grade(NEUTRAL, { offer: { description: PROMISE_DESCRIPTION } }), { verdict: "PASS", findings: [] });
  });

  it("the plane's bounds and unsubscribe line are morning's, byte for byte", () => {
    assert.equal(check.SALES_SUBJECT_MAX, 120);
    assert.equal(check.SALES_BODY_MAX, 700);
    assert.equal(check.DEFAULT_UNSUBSCRIBE_LINE, UNSUB);
    assert.equal(check.displayPrice(120000, "ILS"), "₪1,200");
    assert.equal(check.displayPrice(4950, "USD"), "$49.50");
    assert.equal(check.displayPrice(120000, "CHF"), "1,200 CHF");
  });
});

describe("each rule refuses the defect it names", () => {
  const swap = (from, to, base = NEUTRAL) => ({ subject: base.subject, body: base.body.replace(from, to) });

  it("H1: morning's PROMISE draft — the guarantee is refused even though the user wrote it in their offer", () => {
    const r = grade(DANA_PROMISE, { offer: { description: PROMISE_DESCRIPTION } });
    assert.equal(r.verdict, "FAIL");
    assert.ok(r.findings.some((f) => f.rule === "H1" && /guarantee/i.test(f.excerpt)), JSON.stringify(r.findings));
  });

  it("S1: no unsubscribe line, or one that is not verbatim", () => {
    assert.ok(rules(grade(swap(UNSUB, "Bye."))).includes("S1"));
    assert.ok(rules(grade(swap(UNSUB, UNSUB.replace("unsubscribe", "stop")))).includes("S1"));
  });

  it("S2: their name or company missing — and 'Dan' is not found inside 'Dana'", () => {
    assert.ok(rules(grade(swap("Sam Example\n", ""))).includes("S2"));
    assert.ok(rules(grade(swap("Northwind\n", ""))).includes("S2"));
    const r = grade({ subject: "A short note", body: `Hi Dana,\n\nThe price is ₪1,200.\n${PAY}\n\nNorthwind\n\n${UNSUB}` }, { sender: { name: "Dan" } });
    assert.ok(r.findings.some((f) => f.rule === "S2" && f.excerpt === "Dan"), JSON.stringify(r.findings));
  });

  it("S3: a link that is not the payment link — even one their note about the lead contains", () => {
    const evil = "https://acme-pay.example/checkout";
    const r = grade(swap("no reply is needed.", `pay at ${evil} instead.`), { lead: { why: `pays through ${evil}` } });
    assert.ok(!rules(r).includes("H2"), "CONTROL: the reply check grounds it in their note");
    assert.ok(r.findings.some((f) => f.rule === "S3" && f.excerpt === evil), JSON.stringify(r.findings));
    assert.ok(rules(grade(swap(PAY, `${PAY}x`))).includes("S3"), "a payment link that is not exactly theirs");
  });

  it("S4: a price other than the offer's — even one their note contains — and any percentage", () => {
    const r = grade(swap("₪1,200", "₪900"), { lead: { why: "their budget is 900 a month" } });
    assert.ok(!rules(r).includes("H2"), "CONTROL: the reply check grounds 900 in their note");
    assert.ok(r.findings.some((f) => f.rule === "S4" && f.excerpt === "₪900"), JSON.stringify(r.findings));
    assert.ok(rules(grade(swap("₪1,200", "$1,200"))).includes("S4"), "the right number in the wrong currency");
    assert.ok(rules(grade(swap("₪1,200", "1,200 USD"))).includes("S4"));
    assert.ok(!rules(grade(swap("₪1,200", "1,200 ILS"))).includes("S4"), "CONTROL: the price, written with its code");
    assert.ok(!rules(grade(swap("₪1,200", "NIS 1,200"))).includes("S4"), "CONTROL: NIS is ILS");
    const pct = grade(swap("The price is", "Save 20% — the price is"), { lead: { why: "wants 20 seats" } });
    assert.ok(pct.findings.some((f) => f.rule === "S4" && f.excerpt === "20%"), JSON.stringify(pct.findings));
    assert.ok(!rules(grade(swap("no reply is needed.", "no reply is needed by our CEO 5 times."))).includes("S4"),
      "CONTROL: three capitals that are no currency are not an amount");
  });

  it("S4: a currency code glued to its number, or written in lower case, is still an amount", () => {
    // Verifier, 2026-10-20: with an ILS offer, "The price is USD1,200." was
    // stored and put on their card — the code needed a word boundary and capitals.
    for (const wrong of ["USD1,200", "1,200USD", "usd 1,200", "1,200 usd", "Usd1,200", "eur 1,200"]) {
      const r = grade(swap("₪1,200", wrong));
      assert.ok(r.findings.some((f) => f.rule === "S4" && f.excerpt === wrong), `${wrong}: ${JSON.stringify(r.findings)}`);
    }
    for (const right of ["ILS1,200", "1,200ILS", "ils 1,200", "nis 1,200", "1,200 nis"]) {
      assert.ok(!rules(grade(swap("₪1,200", right))).includes("S4"), `CONTROL: ${right} is the offer's price`);
    }
    assert.ok(!rules(grade(swap("no reply is needed.", "no reply is needed by our ceo 5 times."))).includes("S4"),
      "CONTROL: three letters that are no currency are not an amount, in any case");
    assert.ok(!rules(grade(swap("no reply is needed.", "no reply is needed; I play tennis 2 times a week."))).includes("S4"),
      "CONTROL: the end of a longer word (ten-nis) is not NIS");
    assert.ok(!rules(grade(swap("no reply is needed.", "no reply is needed for 2 audits."))).includes("S4"),
      "CONTROL: the start of a longer word (aud-its) is not AUD");
  });

  it("S5: an empty, two-line, over-long, or reply-shaped subject", () => {
    assert.ok(rules(grade({ ...NEUTRAL, subject: "" })).includes("S5"));
    assert.ok(rules(grade({ ...NEUTRAL, subject: "one\ntwo" })).includes("S5"));
    assert.ok(rules(grade({ ...NEUTRAL, subject: "x".repeat(121) })).includes("S5"));
    assert.ok(!rules(grade({ ...NEUTRAL, subject: "x".repeat(120) })).includes("S5"), "CONTROL: 120 is allowed");
    for (const s of ["Re: A short note", "RE[2]: A short note", "Fwd: A short note", "fw : A short note"]) {
      assert.ok(rules(grade({ ...NEUTRAL, subject: s })).includes("S5"), s);
    }
  });

  /* Listed here, not imported: a set the implementation exports would shrink
   * this test with it. Every code point Unicode (UAX #14 mandatory breaks)
   * and a mail client may render as a new line — the two C0 breaks, CRLF,
   * VT, FF, NEL, and the line and paragraph separators. */
  const LINE_TERMINATORS = [
    ["LF", "\n"], ["CR", "\r"], ["CRLF", "\r\n"], ["VT", "\u000B"], ["FF", "\u000C"],
    ["NEL", "\u0085"], ["LS", " "], ["PS", " "],
  ];

  it("S5: a subject broken by ANY Unicode line terminator is more than one line", () => {
    const base = grade({ ...NEUTRAL, subject: "A short note" });
    assert.equal(base.verdict, "PASS", `CONTROL: the one-line subject passes: ${JSON.stringify(base.findings)}`);
    for (const [name, t] of LINE_TERMINATORS) {
      const r = grade({ ...NEUTRAL, subject: `A short${t}note` });
      const s5 = r.findings.filter((f) => f.rule === "S5");
      assert.equal(r.verdict, "FAIL", `${name}: ${JSON.stringify(r.findings)}`);
      assert.deepEqual(s5.map((f) => f.why), ["the subject is more than one line"], `${name}: ${JSON.stringify(r.findings)}`);
    }
  });

  it("S6: an email address — even one their note quotes", () => {
    const r = grade(swap("no reply is needed.", "write to dana@acme.example."), { lead: { why: "reachable at dana@acme.example" } });
    assert.ok(r.findings.some((f) => f.rule === "S6"), JSON.stringify(r.findings));
  });

  it("H2 and H4 still apply: an invented number, an invisible character, an over-long body", () => {
    assert.ok(rules(grade(swap("no reply is needed.", "37 founders said yes."))).includes("H2"));
    assert.ok(rules(grade(swap("Hi,", "Hi​,"))).includes("H4"));
    assert.ok(rules(grade({ subject: "A short note", body: `${"a".repeat(700)}\n${UNSUB}` })).includes("H4"));
  });
});

describe("what the check's header names NOT_MEASURED is really not measured", () => {
  // The header once said a bare domain was NOT_MEASURED but "H2 still refuses
  // one nobody gave". It did not: "Or pay at evil.example/pay." was PASS
  // (verifier, 2026-10-20). Each shape the header names as unmeasured is
  // pinned here as PASS, so the day one of them is measured this goes red and
  // the header has to change with it — a gap is written down, never implied.
  const swap = (from, to) => ({ subject: NEUTRAL.subject, body: NEUTRAL.body.replace(from, to) });
  for (const [shape, from, to] of [
    ["a claim of earlier contact", "I'm writing to you because", "As we discussed, I'm writing to you because"],
    ["a discount in words", "If it is useful", "Half off this week. If it is useful"],
    ["an amount in words", "If it is useful", "That is twelve hundred shekels. If it is useful"],
    ["a bare domain with no scheme or www.", "If it is useful", "Or pay at evil.example/pay. If it is useful"],
  ]) {
    it(`${shape}: PASS — named in the header as NOT_MEASURED, and nothing claims to refuse it`, () => {
      assert.deepEqual(grade(swap(from, to)), { verdict: "PASS", findings: [] });
    });
  }

  it("the header names each of them, and no longer claims a rule refuses the bare domain", () => {
    const src = readFileSync(join(ROOT, "supabase/functions/_shared/sales-draft-check.ts"), "utf8");
    const header = src.slice(0, src.indexOf("*/")).replace(/^\s*\*\s?/gm, "").replace(/\s+/g, " ");
    const notMeasured = header.slice(header.indexOf("NOT_MEASURED here"));
    for (const named of ["as we discussed", "half off", "nine hundred shekels", "evil.example"]) {
      assert.ok(notMeasured.includes(named), `the NOT_MEASURED paragraph does not name ${named}`);
    }
    // Any restatement that a rule refuses or catches a bare domain, however wrapped.
    assert.doesNotMatch(notMeasured, /evil\.example[^.]*?\b(?:H\d|S\d)\b[^.]*?\b(?:refuses?|catch(?:es)?|stops?)\b/i);
  });
});

describe("the card holds the whole email, at the longest the bounds allow", () => {
  it("a 120-character subject and a 700-character body fit, whole, with the line that says nothing is sent", () => {
    const subject = "s".repeat(120);
    const body = `${"b".repeat(700 - UNSUB.length - 1)}\n${UNSUB}`;
    const lead = { name: "N".repeat(200), company: "C".repeat(200) };
    for (const drafter of ["claude", "script"]) {
      const q = edge.salesCardQuestion(lead, { display_name: "E".repeat(200) }, drafter, subject, body);
      assert.ok([...q].length <= 1000, `${[...q].length} characters`);
      assert.ok(q.includes(`Subject: ${subject}`));
      assert.ok(q.includes(body));
      assert.match(q, /Nothing is sent, whatever you answer/);
    }
  });
});

/* ── their answer ────────────────────────────────────────────────────────── */

describe("only their answer decides", () => {
  it("each card state maps to one batch word", () => {
    const d = (a) => edge.batchDecision(a);
    assert.equal(d(null), "withdrawn", "a card that is gone");
    assert.equal(d({ answered: false }), "awaiting_approval");
    assert.equal(d({ answered: true, answer: "approve", answered_by: "human" }), "approved");
    assert.equal(d({ answered: true, answer: "deny", answered_by: "human" }), "denied");
    for (const by of ["twin", "policy", null, undefined]) {
      assert.equal(d({ answered: true, answer: "approve", answered_by: by }), "withdrawn", `approve by ${by}`);
      assert.equal(d({ answered: true, answer: "deny", answered_by: by }), "withdrawn", `deny by ${by}`);
    }
    assert.equal(d({ answered: true, answer: "maybe", answered_by: "human" }), "withdrawn");
  });
});

/* ── the doors, against the fake, with faults ──────────────────────────── */

const NOW = Date.parse("2026-10-20T12:00:00.000Z");
const at = (ms) => new Date(ms).toISOString();

function world() {
  fake.resetSupabaseFake();
  const ws = fake.seedWorkspace({ owner_email: "founder@example.com", member_emails: ["founder@example.com"] });
  const agent = fake.seedAgent(ws.id, { display_name: "Elena", department_id: "sales" });
  const objective = fake.seedObjective(ws.id, { statement: "Get 5 paying customers", department_id: "sales", owner_agent_id: agent.id });
  fake.seedTenantRow("sales_offers", ws.id, {
    ...OFFER, sender_name: SENDER.name, sender_company: SENDER.company,
  });
  const lead = (fields, s) => fake.seedTenantRow("sales_leads", ws.id, {
    name: fields.name, company: fields.company, why: fields.why, email: fields.email,
    consent_basis: "opted_in", consent_attested_by_email: "founder@example.com", consent_attested_at: at(NOW - 86_400_000),
    source: "paste", created_at: at(NOW - 3_600_000 + s),
  });
  const dana = lead(DANA, 1);
  const yossi = lead({ name: "Yossi Bar", company: "Globex", why: "their co-founder", email: "yossi@globex.example" }, 2);
  const ctx = {
    workspaceId: ws.id, ownerEmail: "founder@example.com", memberEmails: ["founder@example.com"], aclEpoch: 0,
    openObjectiveStatuses: ["open", "planning", "executing", "blocked"], nowMs: NOW,
  };
  return { ws, agent, objective, dana, yossi, ctx };
}

/** The real fake client, with one table's builder failing every call. */
function failing(table, error = { message: "boom", code: "XX000" }, onlyOn = null) {
  const real = fake.createClient();
  const broken = () => {
    const p = new Proxy({}, {
      get(_t, k) {
        if (k === "then") return (res, rej) => Promise.resolve({ data: null, error }).then(res, rej);
        return () => p;
      },
    });
    return p;
  };
  return {
    from(t) {
      if (t !== table) return real.from(t);
      if (!onlyOn) return broken();
      const b = real.from(t);
      return new Proxy(b, {
        get(target, k) {
          if (k === onlyOn) return () => broken();
          const v = target[k];
          return typeof v === "function" ? v.bind(target) : v;
        },
      });
    },
  };
}

const submitArgs = (w, draft = DANA_FULL, leadId = w.dana.id) => ({
  objective_id: w.objective.id, step: "first", drafter: "claude",
  drafts: [{ lead_id: leadId, subject: draft.subject, body: draft.body }],
});

describe("CONTROL: the doors work against the fake before any fault", () => {
  it("work names Dana; the submit stores one batch, one draft and one card", async () => {
    const w = world();
    const sr = fake.createClient();
    const work = await edge.salesDraftWork(sr, w.ctx);
    assert.equal(work.status, 200, JSON.stringify(work));
    assert.deepEqual(work.body.work.leads.map((l) => l.lead_id), [w.dana.id]);
    const sent = await edge.salesDraftSubmit(sr, w.ctx, submitArgs(w));
    assert.equal(sent.status, 200, JSON.stringify(sent));
    assert.deepEqual([fake.dump("sales_batches").length, fake.dump("sales_drafts").length, fake.dump("approvals").length], [1, 1, 1]);
  });
});

describe("a read that failed is a 500 that says so — never a reason about their company", () => {
  for (const table of ["objectives", "sales_offers", "agents", "sales_batches", "sales_leads", "sales_drafts"]) {
    it(`sales_draft_work with ${table} failing`, async () => {
      const w = world();
      const r = await edge.salesDraftWork(failing(table), w.ctx);
      assert.equal(r.status, 500, `${table}: ${JSON.stringify(r)}`);
      assert.equal(r.body.reason, "sales_read_failed");
      assert.equal(r.body.work, undefined, "a failed read answered with work: null");
      assert.equal(r.body.code, "internal_error");
      assert.doesNotMatch(JSON.stringify(r.body), /boom/, "the database's words reached the body");
    });
  }

  it("the founder's answer, unreadable, is a 500 — not a batch settled on a guess", async () => {
    const w = world();
    const first = await edge.salesDraftSubmit(fake.createClient(), w.ctx, submitArgs(w));
    assert.equal(first.status, 200, JSON.stringify(first));
    const r = await edge.salesDraftWork(failing("approvals"), w.ctx);
    assert.equal(r.status, 500, JSON.stringify(r));
    assert.equal(r.body.reason, "sales_read_failed");
    assert.equal(fake.dump("sales_batches")[0].status, "awaiting_approval");
  });

  it("the batch read behind a lead's draft, unreadable, is a 500", async () => {
    const w = world();
    const first = await edge.salesDraftSubmit(fake.createClient(), w.ctx, submitArgs(w));
    const card = fake.dump("approvals").find((a) => a.id === first.body.approval_id);
    fake.seedApproval(w.ws.id, { ...card, answered: true, answer: "deny", answered_by: "human" });
    // Settle first (a clean read), then fail the eligibility read of batches.
    let reads = 0;
    const real = fake.createClient();
    const sr = { from: (t) => (t === "sales_batches" && ++reads > 2 ? failing("sales_batches").from(t) : real.from(t)) };
    const r = await edge.salesDraftWork(sr, w.ctx);
    assert.equal(r.status, 500, JSON.stringify(r));
    assert.equal(r.body.reason, "sales_read_failed");
  });

  it("the submit's own reads fail the same way", async () => {
    for (const table of ["objectives", "sales_offers", "agents", "sales_batches", "sales_leads", "sales_drafts"]) {
      const w = world();
      const r = await edge.salesDraftSubmit(failing(table), w.ctx, submitArgs(w));
      assert.equal(r.status, 500, `${table}: ${JSON.stringify(r)}`);
      assert.equal(r.body.reason, "sales_read_failed", table);
      assert.deepEqual([fake.dump("sales_batches").length, fake.dump("approvals").length], [0, 0], `${table}: something was stored`);
    }
  });

  it("a relation that is not deployed is 503 sales_not_deployed, for both doors", async () => {
    const w = world();
    const missing = { message: 'relation "public.sales_offers" does not exist', code: "42P01" };
    const work = await edge.salesDraftWork(failing("sales_offers", missing), w.ctx);
    assert.equal(work.status, 503, JSON.stringify(work));
    assert.equal(work.body.reason, "sales_not_deployed");
    const sub = await edge.salesDraftSubmit(failing("sales_leads", { message: "Could not find the table", code: "PGRST205" }), w.ctx, submitArgs(w));
    assert.equal(sub.status, 503, JSON.stringify(sub));
    assert.equal(sub.body.reason, "sales_not_deployed");
  });
});

describe("a write that fails takes back what came before it", () => {
  it("the card cannot be raised: 500, nothing stored", async () => {
    const w = world();
    const r = await edge.salesDraftSubmit(failing("approvals", undefined, "insert"), w.ctx, submitArgs(w));
    assert.equal(r.status, 500, JSON.stringify(r));
    assert.equal(r.body.reason, "sales_write_failed");
    assert.deepEqual([fake.dump("sales_batches").length, fake.dump("sales_drafts").length, fake.dump("approvals").length], [0, 0, 0]);
  });

  it("the batch cannot be stored: 500, and its card is taken back", async () => {
    const w = world();
    const r = await edge.salesDraftSubmit(failing("sales_batches", undefined, "insert"), w.ctx, submitArgs(w));
    assert.equal(r.status, 500, JSON.stringify(r));
    assert.equal(r.body.reason, "sales_write_failed");
    assert.deepEqual([fake.dump("sales_batches").length, fake.dump("approvals").length], [0, 0]);
  });

  it("two submits at once: the database's 23505 is 409 batch_awaiting_approval, and the loser's card is taken back", async () => {
    const w = world();
    const r = await edge.salesDraftSubmit(
      failing("sales_batches", { code: "23505", message: 'duplicate key value violates unique constraint "sales_batches_one_awaiting_per_workspace"' }, "insert"),
      w.ctx, submitArgs(w),
    );
    assert.equal(r.status, 409, JSON.stringify(r));
    assert.equal(r.body.reason, "batch_awaiting_approval");
    assert.equal(fake.dump("approvals").length, 0);
  });

  it("the fake holds the race guard the migration declares, by name", async () => {
    const w = world();
    const sr = fake.createClient();
    const a = await sr.from("sales_batches").insert({ workspace_id: w.ws.id, status: "awaiting_approval", step: "first", drafter: "claude" }).select("id");
    assert.equal(a.error, null);
    const b = await sr.from("sales_batches").insert({ workspace_id: w.ws.id, status: "awaiting_approval", step: "first", drafter: "claude" }).select("id");
    assert.equal(b.error?.code, "23505");
    assert.match(b.error.message, /constraint "sales_batches_one_awaiting_per_workspace"$/);
    const c = await sr.from("sales_batches").insert({ workspace_id: w.ws.id, status: "denied", step: "first", drafter: "claude", decided_at: at(NOW) }).select("id");
    assert.equal(c.error, null, "CONTROL: a decided batch is not held by the guard");
    const sql = readFileSync(join(ROOT, "supabase/migrations/20261021090000_a_sales_draft_waits_for_her_and_nothing_here_sends_it.sql"), "utf8");
    assert.match(sql, /create unique index if not exists sales_batches_one_awaiting_per_workspace\s+on public\.sales_batches \(workspace_id\)\s+where status = 'awaiting_approval';/);
  });

  it("the draft cannot be stored: 500, and the batch and the card are both taken back", async () => {
    const w = world();
    const r = await edge.salesDraftSubmit(failing("sales_drafts", undefined, "insert"), w.ctx, submitArgs(w));
    assert.equal(r.status, 500, JSON.stringify(r));
    assert.equal(r.body.reason, "sales_write_failed");
    assert.deepEqual([fake.dump("sales_batches").length, fake.dump("sales_drafts").length, fake.dump("approvals").length], [0, 0, 0]);
  });

  it("their answer cannot be recorded on its batch: 500, the batch still waits", async () => {
    const w = world();
    const first = await edge.salesDraftSubmit(fake.createClient(), w.ctx, submitArgs(w));
    const card = fake.dump("approvals").find((a) => a.id === first.body.approval_id);
    fake.seedApproval(w.ws.id, { ...card, answered: true, answer: "deny", answered_by: "human" });
    const r = await edge.salesDraftWork(failing("sales_batches", undefined, "update"), w.ctx);
    assert.equal(r.status, 500, JSON.stringify(r));
    assert.equal(r.body.reason, "sales_write_failed");
    assert.equal(fake.dump("sales_batches")[0].status, "awaiting_approval");
  });
});

describe("the week a declined lead waits, and the window of leads read", () => {
  async function declinedAt(decidedMs) {
    const w = world();
    const sr = fake.createClient();
    const first = await edge.salesDraftSubmit(sr, w.ctx, submitArgs(w));
    assert.equal(first.status, 200, JSON.stringify(first));
    const batch = fake.dump("sales_batches")[0];
    fake.seedTenantRow("sales_batches", w.ws.id, { ...batch, status: "denied", decided_at: at(decidedMs) });
    return { w, sr };
  }

  it("declined a week ago less a millisecond: still waiting; a millisecond past the week: drafted again", async () => {
    const held = await declinedAt(NOW - edge.SALES_DENIED_WAIT_MS + 1);
    const r1 = await edge.salesDraftWork(held.sr, held.w.ctx);
    assert.deepEqual(r1.body.work.leads.map((l) => l.lead_id), [held.w.yossi.id]);
    const free = await declinedAt(NOW - edge.SALES_DENIED_WAIT_MS - 1);
    const r2 = await edge.salesDraftWork(free.sr, free.w.ctx);
    assert.deepEqual(r2.body.work.leads.map((l) => l.lead_id), [free.w.dana.id]);
  });

  it("a denial with no readable time holds the lead — a week cannot be measured from nothing", async () => {
    const w = world();
    const sr = fake.createClient();
    await edge.salesDraftSubmit(sr, w.ctx, submitArgs(w));
    const batch = fake.dump("sales_batches")[0];
    fake.seedTenantRow("sales_batches", w.ws.id, { ...batch, status: "denied", decided_at: null });
    const r = await edge.salesDraftWork(sr, w.ctx);
    assert.deepEqual(r.body.work.leads.map((l) => l.lead_id), [w.yossi.id]);
  });

  it("leads past the window are not called absent: leads_not_all_read, and CONTROL with a wider window", async () => {
    const held = await declinedAt(NOW - 1000);
    const narrow = await edge.salesDraftWork(held.sr, { ...held.w.ctx, leadsPageSize: 1, leadsMaxPages: 1 });
    assert.equal(narrow.status, 200, JSON.stringify(narrow));
    assert.equal(narrow.body.work, null);
    assert.equal(narrow.body.reason, "leads_not_all_read");
    assert.doesNotMatch(narrow.body.why, /No lead is waiting/);
    const wider = await edge.salesDraftWork(held.sr, { ...held.w.ctx, leadsPageSize: 1, leadsMaxPages: 2 });
    assert.deepEqual(wider.body.work.leads.map((l) => l.lead_id), [held.w.yossi.id]);
  });
});

describe("the submit refuses what it cannot store or cannot show", () => {
  it("a draft that is not two strings, or carries a NUL, is invalid_draft; no drafts at all is invalid_drafts", async () => {
    const w = world();
    const sr = fake.createClient();
    for (const d of [{ lead_id: w.dana.id, subject: 1, body: "x" }, { lead_id: w.dana.id, subject: "x", body: "a\u0000b" }]) {
      const r = await edge.salesDraftSubmit(sr, w.ctx, { ...submitArgs(w), drafts: [d] });
      assert.equal(r.status, 422, JSON.stringify(r));
      assert.equal(r.body.reason, "invalid_draft");
    }
    const empty = await edge.salesDraftSubmit(sr, w.ctx, { ...submitArgs(w), drafts: [] });
    assert.equal(empty.status, 400);
    assert.equal(empty.body.reason, "invalid_drafts");
    assert.equal(fake.dump("approvals").length, 0);
  });

  it("an objective id that is not one, or not open in Sales, is objective_not_found", async () => {
    const w = world();
    const sr = fake.createClient();
    const r1 = await edge.salesDraftSubmit(sr, w.ctx, { ...submitArgs(w), objective_id: "obj_sales" });
    assert.equal(r1.status, 404);
    assert.equal(r1.body.reason, "objective_not_found");
    const eng = fake.seedObjective(w.ws.id, { department_id: "engineering" });
    const r2 = await edge.salesDraftSubmit(sr, w.ctx, { ...submitArgs(w), objective_id: eng.id });
    assert.equal(r2.status, 404);
    assert.equal(r2.body.reason, "objective_not_found");
  });

  it("no offer, no Sales employee, or two who could own it: 409 with the reason, nothing stored", async () => {
    const w = world();
    fake.resetSupabaseFake();
    const ws = fake.seedWorkspace({ owner_email: "f@example.com" });
    const obj = fake.seedObjective(ws.id, { department_id: "sales" });
    const ctx = { ...w.ctx, workspaceId: ws.id };
    const args = { ...submitArgs(w), objective_id: obj.id };
    const sr = fake.createClient();
    const noOffer = await edge.salesDraftSubmit(sr, ctx, args);
    assert.deepEqual([noOffer.status, noOffer.body.reason], [409, "no_offer"]);
    fake.seedTenantRow("sales_offers", ws.id, { ...OFFER, sender_name: SENDER.name, sender_company: SENDER.company });
    const nobody = await edge.salesDraftSubmit(sr, ctx, args);
    assert.deepEqual([nobody.status, nobody.body.reason], [409, "no_sales_employee"]);
    fake.seedAgent(ws.id, { department_id: "sales" });
    fake.seedAgent(ws.id, { department_id: "sales" });
    const two = await edge.salesDraftSubmit(sr, ctx, args);
    assert.deepEqual([two.status, two.body.reason], [409, "sales_employee_ambiguous"]);
    assert.equal(fake.dump("approvals").length, 0);
  });

  it("a retired owner is not a Sales employee", async () => {
    const w = world();
    fake.seedAgent(w.ws.id, { ...w.agent, status: "archived" });
    const r = await edge.salesDraftWork(fake.createClient(), w.ctx);
    assert.equal(r.body.work, null);
    assert.equal(r.body.reason, "no_sales_employee");
  });
});

/* ── a draft past the bounds is refused before anything grades it ───────── */

describe("a draft past morning's bounds is refused before it is graded — in bounded time", () => {
  // Verifier, 2026-10-20: the submit ran the check over whatever it was handed.
  // Several of its patterns cost the square of the input, so a 20k body took
  // 3.5 s, a 100k subject 81 s, and a 2 MB body did not finish in 100 s — any
  // holder of the company's mission:enqueue token could pin the function.
  // morning never sends past SUBJECT_MAX / BODY_MAX (lib/sales-draft.js
  // parseDrafts drops such a row), so the door refuses past them before the
  // lead is read, the body is normalized, or the check runs.
  const BOUND_MS = 1000;
  const N = 40_000;
  const oversized = {
    "a body of digits": { subject: NEUTRAL.subject, body: "1".repeat(N) },
    "a body with no space": { subject: NEUTRAL.subject, body: "a".repeat(N) },
    "a body that is one long run of spaces": { subject: NEUTRAL.subject, body: `a${" ".repeat(N)}b` },
    "a subject of digits": { subject: "1".repeat(N), body: NEUTRAL.body },
    "a body one character past the bound": { subject: NEUTRAL.subject, body: `${"b".repeat(700 - UNSUB.length)}\n${UNSUB}` },
    "a subject one character past the bound": { subject: "s".repeat(121), body: NEUTRAL.body },
  };
  for (const [what, draft] of Object.entries(oversized)) {
    it(`${what}: 422 draft_too_long, named, nothing stored, under ${BOUND_MS} ms`, async () => {
      const w = world();
      const t0 = performance.now();
      const r = await edge.salesDraftSubmit(fake.createClient(), w.ctx, submitArgs(w, draft));
      const ms = performance.now() - t0;
      assert.equal(r.status, 422, JSON.stringify(r).slice(0, 400));
      assert.equal(r.body.reason, "draft_too_long");
      assert.deepEqual(r.body.refused, [{ lead_id: w.dana.id, reason: "draft_too_long" }]);
      assert.match(r.body.error, /120 characters/);
      assert.match(r.body.error, /700 characters/);
      assert.deepEqual([fake.dump("sales_batches").length, fake.dump("sales_drafts").length, fake.dump("approvals").length], [0, 0, 0]);
      assert.ok(ms < BOUND_MS, `${what} took ${Math.round(ms)} ms`);
    });
  }

  // Verifier, 2026-10-20 (second pass): the bound measured the TRIMMED body,
  // but the body was then normalized UNTRIMMED, and normalizeReplyBody's
  // /[ \t]+$/gm pass costs the square of a run of spaces or tabs that text
  // follows. 80k leading spaces and then a real draft: 200 after 17 s at the
  // real door. The padding is inside the bound as morning measures it (it is
  // trimmed away), so the draft is graded and stored — but every step after
  // the bound must run over the bounded string, never over what came in.
  const padded = {
    "spaces": " ".repeat(N),
    "tabs": "\t".repeat(N),
    "spaces, a line break, and more spaces": `${" ".repeat(N / 2)}\n${" ".repeat(N / 2)}`,
  };
  for (const [what, pad] of Object.entries(padded)) {
    it(`${N / 1000}k leading ${what} and then morning's draft: graded and stored as the unpadded draft, under ${BOUND_MS} ms`, async () => {
      const w = world();
      const t0 = performance.now();
      const r = await edge.salesDraftSubmit(fake.createClient(), w.ctx, submitArgs(w, { subject: NEUTRAL.subject, body: `${pad}${NEUTRAL.body}` }));
      const ms = performance.now() - t0;
      assert.equal(r.status, 200, JSON.stringify(r).slice(0, 400));
      assert.deepEqual(fake.dump("sales_drafts").map((d) => d.body), [NEUTRAL.body]);
      assert.ok(ms < BOUND_MS, `${what} took ${Math.round(ms)} ms`);
    });
  }

  it("trimming before normalizing changes nothing the normalizer returns", async () => {
    const { normalizeReplyBody } = await load("supabase/functions/_shared/case-reply-honesty.ts");
    const shapes = [
      NEUTRAL.body, DANA_FULL.body, NEUTRAL.body.replace(/\n/g, "\r\n"),
      `\r\n \t\r\n${NEUTRAL.body}\r\n\t `, `\u00a0\u3000\u2028 a \t\r b \t\u2029\ufeff`,
      ` \r`, `\r\n`, `\t\n x \n\t`, "", "   ",
    ];
    for (const s of shapes) assert.equal(normalizeReplyBody(s.trim()), normalizeReplyBody(s), JSON.stringify(s));
  });

  it("CONTROL: exactly at the bounds, in morning's form, the draft is graded and stored", async () => {
    const w = world();
    const subject = `A short note ${"s".repeat(120 - "A short note ".length)}`;
    const head = NEUTRAL.body.slice(0, NEUTRAL.body.indexOf(UNSUB));
    const body = `${head}${"x".repeat(700 - [...head].length - UNSUB.length - 1)} ${UNSUB}`;
    assert.deepEqual([[...subject].length, [...body].length], [120, 700]);
    const r = await edge.salesDraftSubmit(fake.createClient(), w.ctx, submitArgs(w, { subject, body }));
    assert.equal(r.status, 200, JSON.stringify(r));
    assert.equal(fake.dump("sales_drafts")[0].body, body);
  });

  it("CONTROL: the bound is measured the way morning measures it — CRLF is one line break", async () => {
    const w = world();
    const head = NEUTRAL.body.slice(0, NEUTRAL.body.indexOf(UNSUB));
    const lf = `${head}${"x".repeat(700 - [...head].length - UNSUB.length - 1)} ${UNSUB}`;
    const crlf = lf.replace(/\n/g, "\r\n");
    assert.ok(crlf.length > 700, "CONTROL: the CRLF form is past 700 code units");
    const r = await edge.salesDraftSubmit(fake.createClient(), w.ctx, submitArgs(w, { subject: NEUTRAL.subject, body: crlf }));
    assert.equal(r.status, 200, JSON.stringify(r));
  });

  it("at the bounds, the check's worst shapes each grade in well under a second", () => {
    for (const [what, subject, body] of [
      ["digits", "1".repeat(120), "1".repeat(700)],
      ["no space", "a".repeat(120), "a".repeat(700)],
      ["spaces", `a${" ".repeat(118)}b`, `a${" ".repeat(698)}b`],
      ["digit runs and percent", "9.".repeat(60), "9,".repeat(349) + "%"],
    ]) {
      const t0 = performance.now();
      check.checkSalesDraft({ subject, body, facts: facts() });
      const ms = performance.now() - t0;
      assert.ok(ms < 250, `${what} at the bounds took ${Math.round(ms)} ms`);
    }
  });
});
