/**
 * SALES DRAFTS ARE PROPOSED, NEVER SENT — AND THE DRAFTER NEVER SEES AN ADDRESS.
 *
 * The Sales employee's drafting runs on their Mac through their own Claude
 * (lib/sales-draft.js), on an idle cycle (lib/sales-draft-tick.js), or once
 * from `morning sales-draft --once [--demo]`. It asks the plane for work,
 * drafts, and submits the batch for them yes in Needs You. Nothing here sends
 * an email, and nothing here reaches the network: every plane is a fake
 * `fetch`, the CLI's `fetch` is replaced by a preloaded stub, and the only
 * `claude` on the CLI's PATH is a recorder that proves it was never run.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import {
  draftingPrompt, parseDrafts, proposeSalesDrafts, salesWorkForDrafting, SUBJECT_MAX, BODY_MAX,
} from "../lib/sales-draft.js";
import {
  salesDraftTick, salesDraftTickLine, salesTickEnabled,
  SALES_TICK_MIN_INTERVAL_MS, SALES_OBJECTIVE_WINDOW_MS,
} from "../lib/sales-draft-tick.js";
import { scriptedSalesDrafts, runScriptedSalesDrafter } from "../demo/sales-drafter.js";

process.env.MORNING_CREDENTIAL_STORE = "file";

const EMAIL_SHAPE = /[^\s<>()[\]"'`,;:@]+@[^\s<>()[\]"'`,;:@]+\.[a-z]{2,}/i;
const UNSUB = "If you'd rather not hear from me, reply \"unsubscribe\" and I won't write again.";
const PAY = "https://buy.stripe.com/test_00abc";

const WORK = Object.freeze({
  objective_id: "obj_sales",
  step: "first",
  offer: { title: "Onboarding audit", description: "A one-week review of how you onboard customers", price_cents: 120000, currency: "ILS", payment_url: PAY },
  sender: { name: "Tamar Levi", company: "Northwind" },
  unsubscribe_line: UNSUB,
  leads: [
    { lead_id: "lead_a", name: "Dana Cohen", company: "Acme", why: "runs onboarding at Acme and asked about audits", email: "dana@acme.example" },
    { lead_id: "lead_b", name: "Yossi Bar", company: "Globex", why: "their co-founder, reachable at yossi.bar@globex.example" },
  ],
});

const made = [];
function tempDir(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  made.push(d);
  return d;
}
after(() => { for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe("the drafter never sees an email address", () => {
  it("the prompt carries no email address — not the lead's, not one quoted in their note", () => {
    const prompt = draftingPrompt({
      offer: WORK.offer, sender: WORK.sender, step: "first", unsubscribeLine: UNSUB, leads: WORK.leads,
    });
    assert.doesNotMatch(prompt, EMAIL_SHAPE, "an address reached the prompt");
    assert.ok(!prompt.includes("dana@acme.example"));
    assert.ok(!prompt.includes("yossi.bar@globex.example"));
    // CONTROL: it is the address that is gone, not the lead.
    assert.ok(prompt.includes("lead_a") && prompt.includes("Dana Cohen") && prompt.includes("runs onboarding at Acme"));
    assert.ok(prompt.includes(PAY), "the payment link must be in the prompt exactly");
    assert.ok(prompt.includes(UNSUB), "the unsubscribe line must be in the prompt verbatim");
    assert.match(prompt, /JSON array/);
  });

  it("an address anywhere the user typed — a lead's name or company, their name, their company, the offer — never reaches the prompt", () => {
    const leaky = {
      offer: { ...WORK.offer, title: "Audit (ask audit@northwind.example)", description: "Write to sales@northwind.example for details" },
      sender: { name: "Tamar tamar@northwind.example Levi", company: "Northwind <billing@northwind.example>" },
      leads: [{ lead_id: "lead_n", name: "Dana dana.c@acme.example Cohen", company: "Acme (ops@acme.example)", why: "met at a meetup" }],
    };
    const prompt = draftingPrompt({ ...leaky, step: "first", unsubscribeLine: UNSUB });
    for (const addr of ["audit@northwind.example", "sales@northwind.example", "tamar@northwind.example",
      "billing@northwind.example", "dana.c@acme.example", "ops@acme.example"]) {
      assert.ok(!prompt.includes(addr), `${addr} reached the prompt`);
    }
    assert.doesNotMatch(prompt, EMAIL_SHAPE);
    // CONTROL: the words around each address survive — the address is what went.
    for (const kept of ["Dana", "Cohen", "Acme", "Tamar", "Levi", "Northwind", "Audit", "Write to"]) {
      assert.ok(prompt.includes(kept), `${kept} was lost with the address`);
    }
    // And the scripted drafter, which reads the same reduced work, writes none either.
    for (const d of scriptedSalesDrafts({ ...leaky, objective_id: "obj_sales", step: "first", unsubscribe_line: UNSUB })) {
      assert.doesNotMatch(`${d.subject}\n${d.body}`, EMAIL_SHAPE);
    }
  });

  it("the reduced work keeps only lead_id, name, company and why", () => {
    const w = salesWorkForDrafting(WORK);
    assert.deepEqual(Object.keys(w.leads[0]).sort(), ["company", "lead_id", "name", "why"]);
    assert.doesNotMatch(JSON.stringify(w), EMAIL_SHAPE);
  });

  it("the scripted drafter sees the same reduced work and writes no address", () => {
    const drafts = scriptedSalesDrafts(WORK);
    assert.deepEqual(drafts.map((d) => d.lead_id), ["lead_a", "lead_b"]);
    for (const d of drafts) {
      assert.doesNotMatch(`${d.subject}\n${d.body}`, EMAIL_SHAPE);
      assert.ok(d.body.includes(PAY));
      assert.ok(d.body.endsWith(UNSUB), "the unsubscribe line closes the body");
      assert.ok(d.body.includes("Tamar Levi") && d.body.includes("Northwind"));
      assert.ok(d.body.includes("₪1,200"), "the price, in the plane's one display form");
      assert.ok(!d.body.includes("runs onboarding"), "their private note is never pasted into the email (the plane's rule)");
    }
  });
});

describe("parseDrafts keeps only what was asked", () => {
  const asked = [{ lead_id: "lead_a" }, { lead_id: "lead_b" }];
  const ok = (id, extra = {}) => ({ lead_id: id, subject: "A short note", body: `Hi.\n\n${UNSUB}`, ...extra });

  it("drops a lead that was not asked for", () => {
    const out = parseDrafts(JSON.stringify([ok("lead_a"), ok("lead_stranger")]), asked);
    assert.deepEqual(out.map((d) => d.lead_id), ["lead_a"]);
  });

  it("CONTROL: both asked leads survive, from a fenced answer with chatter around it", () => {
    const out = parseDrafts(`Here you go:\n\`\`\`json\n${JSON.stringify([ok("lead_a"), ok("lead_b")])}\n\`\`\``, asked);
    assert.deepEqual(out.map((d) => d.lead_id), ["lead_a", "lead_b"]);
  });

  it("drops duplicates (the first stands) and anything past the bounds", () => {
    const out = parseDrafts([
      ok("lead_a", { subject: "first" }),
      ok("lead_a", { subject: "second" }),
      ok("lead_b", { subject: "x".repeat(SUBJECT_MAX + 1) }),
    ], asked);
    assert.deepEqual(out.map((d) => [d.lead_id, d.subject]), [["lead_a", "first"]]);
    assert.deepEqual(parseDrafts([ok("lead_a", { body: "y".repeat(BODY_MAX + 1) })], asked), []);
    assert.deepEqual(parseDrafts([ok("lead_a", { subject: "two\nlines" })], asked), []);
    assert.equal(parseDrafts([ok("lead_a", { subject: "s".repeat(SUBJECT_MAX), body: "b".repeat(BODY_MAX) })], asked).length, 1,
      "the bounds are inclusive");
    assert.deepEqual(parseDrafts("not json at all", asked), []);
  });

  /* Listed here, not imported: the plane refuses a subject broken by any of
   * these (S5, and the database's sales_drafts_subject_check), so a draft
   * carrying one is spent on nothing. */
  const LINE_TERMINATORS = [
    ["LF", "\n"], ["CR", "\r"], ["CRLF", "\r\n"], ["VT", "\u000B"], ["FF", "\u000C"],
    ["NEL", "\u0085"], ["LS", " "], ["PS", " "],
  ];

  it("drops a subject broken by ANY Unicode line terminator, as the plane refuses it", () => {
    assert.equal(parseDrafts([ok("lead_a", { subject: "A short note" })], asked).length, 1, "CONTROL: one line is kept");
    for (const [name, t] of LINE_TERMINATORS) {
      assert.deepEqual(parseDrafts(JSON.stringify([ok("lead_a", { subject: `A short${t}note` })]), asked), [], name);
    }
  });
});

describe("proposeSalesDrafts", () => {
  it("the scripted drafter's batch meets the floor", async () => {
    const r = await proposeSalesDrafts({ work: WORK, run: runScriptedSalesDrafter });
    assert.equal(r.ok, true, r.reason);
    assert.equal(r.drafts.length, 2);
    assert.deepEqual(r.dropped, []);
  });

  it("a draft without the unsubscribe line, or with an address, is left out and named", async () => {
    const run = () => ({
      ok: true,
      output: JSON.stringify([
        { lead_id: "lead_a", subject: "Hi", body: `Pay here: ${PAY}\nTamar Levi\nNorthwind` },
        { lead_id: "lead_b", subject: "Hi", body: `Write to me at me@northwind.example ${PAY}\nTamar Levi\nNorthwind\n${UNSUB}` },
      ]),
    });
    const r = await proposeSalesDrafts({ work: WORK, run });
    assert.equal(r.ok, false);
    assert.match(r.reason, /no draft met the floor/);
  });

  it("a draft without the payment link exactly as given is left out and named; the one with it stands", async () => {
    const tail = `Tamar Levi\nNorthwind\n${UNSUB}`;
    const run = () => ({
      ok: true,
      output: JSON.stringify([
        { lead_id: "lead_a", subject: "Hi", body: `Pay here: ${PAY}\n${tail}` },
        { lead_id: "lead_b", subject: "Hi", body: `Pay here: https://buy.stripe.com/test_00abd\n${tail}` },
      ]),
    });
    const r = await proposeSalesDrafts({ work: WORK, run });
    assert.equal(r.ok, true, r.reason);
    assert.deepEqual(r.drafts.map((d) => d.lead_id), ["lead_a"]);
    assert.deepEqual(r.dropped, [{ lead_id: "lead_b", reason: "the payment link is not in it exactly as given" }]);
  });

  it("a drafter that fails is a refusal with its reason, not a throw", async () => {
    const r = await proposeSalesDrafts({ work: WORK, run: () => ({ ok: false, error: "claude is not on PATH — sales drafting skipped" }) });
    assert.deepEqual(r, { ok: false, reason: "claude is not on PATH — sales drafting skipped" });
  });
});

/* ── the tick ──────────────────────────────────────────────────────────── */

const CRED = { token: "stwin_fake_sales", workspaceId: "ws_sales", url: "https://plane.invalid/functions/v1/workspace" };

function plane({ work = WORK, workStatus = 200, workBody = null, submitStatus = 200, submitBody = null } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, auth: init.headers.Authorization, body });
    const reply = (status, data) => ({ ok: status >= 200 && status < 300, status, json: async () => data });
    if (body.action === "sales_draft_work") return reply(workStatus, workBody || { ok: true, work });
    if (body.action === "sales_draft_submit") {
      return reply(submitStatus, submitBody || { ok: true, approval_id: "apr_sales_1", batch_id: "sb_1", drafts: body.drafts.length });
    }
    return reply(400, { error: `unknown action ${body.action}` });
  };
  return { calls, fetchImpl };
}

describe("the tick posts exactly the contract", () => {
  it("work, then ONE submit naming the objective, the step, the drafter and the drafts — nothing else", async () => {
    const dir = tempDir("sales-tick-");
    const p = plane();
    const r = await salesDraftTick({
      idle: true, env: {}, credential: CRED, fetchImpl: p.fetchImpl, run: runScriptedSalesDrafter,
      journalPath: join(dir, "sales-drafts.json"), nowMs: 5_000_000,
    });
    assert.equal(p.calls.length, 2);
    for (const c of p.calls) {
      assert.equal(c.url, CRED.url);
      assert.equal(c.auth, `Bearer ${CRED.token}`);
    }
    assert.deepEqual(p.calls[0].body, { workspace_id: "ws_sales", action: "sales_draft_work" });
    const expected = scriptedSalesDrafts(WORK);
    assert.deepEqual(p.calls[1].body, {
      workspace_id: "ws_sales",
      action: "sales_draft_submit",
      objective_id: "obj_sales",
      step: "first",
      drafter: "claude",
      drafts: expected,
    });
    assert.doesNotMatch(JSON.stringify(p.calls[1].body), EMAIL_SHAPE, "an address went back over the wire");
    assert.deepEqual(r.submitted, {
      objective_id: "obj_sales", step: "first", drafter: "claude", drafts: 2,
      approval_id: "apr_sales_1", batch_id: "sb_1", dropped: [], plane_refused: [],
    });
    assert.match(salesDraftTickLine(r), /waiting for them in Needs You \(approval apr_sales_1\); nothing was sent/);
  });

  it("under demo the drafter is 'script', and a follow_up step and work_id are echoed", async () => {
    const dir = tempDir("sales-tick-");
    const p = plane({ work: { ...WORK, step: "follow_up", work_id: "w_7" } });
    const r = await salesDraftTick({
      idle: true, demo: true, env: {}, credential: CRED, fetchImpl: p.fetchImpl,
      journalPath: join(dir, "sales-drafts.json"), nowMs: 5_000_000,
    });
    assert.equal(r.submitted?.drafter, "script");
    assert.equal(p.calls[1].body.drafter, "script");
    assert.equal(p.calls[1].body.step, "follow_up");
    assert.equal(p.calls[1].body.work_id, "w_7");
    assert.ok(p.calls[1].body.drafts.every((d) => d.subject.startsWith("Re: ")));
  });

  it("nothing to draft is one call and no submit, and the user is told the plane's reason — not one made up here", async () => {
    const dir = tempDir("sales-tick-");
    const p = plane({ workBody: { ok: true, work: null, reason: "no_offer", why: "The founder has not written their offer yet." } });
    const r = await salesDraftTick({ idle: true, env: {}, credential: CRED, fetchImpl: p.fetchImpl, journalPath: join(dir, "j.json"), nowMs: 5_000_000 });
    assert.deepEqual(p.calls.map((c) => c.body.action), ["sales_draft_work"]);
    assert.equal(r.why, "The founder has not written their offer yet.");
    assert.equal(r.reason, "no_offer");
    assert.doesNotMatch(r.why, /no lead needs a draft/, "a founder with leads and no offer is told no lead needs a draft");
    assert.equal(salesDraftTickLine(r), null);
  });

  it("a work:null with only a reason, or with nothing, says exactly that much", async () => {
    const dir = tempDir("sales-tick-");
    const onlyReason = plane({ workBody: { ok: true, work: null, reason: "batch_awaiting_approval" } });
    const r1 = await salesDraftTick({ idle: true, env: {}, credential: CRED, fetchImpl: onlyReason.fetchImpl, journalPath: join(dir, "a.json"), nowMs: 5_000_000 });
    assert.deepEqual([r1.why, r1.reason], ["the plane named no work (batch_awaiting_approval)", "batch_awaiting_approval"]);
    const bare = plane({ work: null });
    const r2 = await salesDraftTick({ idle: true, env: {}, credential: CRED, fetchImpl: bare.fetchImpl, journalPath: join(dir, "b.json"), nowMs: 5_000_000 });
    assert.deepEqual([r2.why, r2.reason], ["the plane named no work and gave no reason", null]);
  });

  it("the count on their card is what the plane ACCEPTED, and the drafts it refused are named", async () => {
    const dir = tempDir("sales-tick-");
    const p = plane({ submitBody: {
      ok: true, approval_id: "apr_2", batch_id: "sb_2",
      accepted: [{ lead_id: "lead_a", draft_id: "d_a" }],
      refused: [{ lead_id: "lead_b", reason: "lead_unsubscribed" }],
    } });
    const r = await salesDraftTick({ idle: true, env: {}, credential: CRED, fetchImpl: p.fetchImpl, run: runScriptedSalesDrafter, journalPath: join(dir, "j.json"), nowMs: 5_000_000 });
    assert.equal(p.calls[1].body.drafts.length, 2, "CONTROL: two were submitted");
    assert.equal(r.submitted.drafts, 1);
    assert.deepEqual(r.submitted.plane_refused, [{ lead_id: "lead_b", reason: "lead_unsubscribed" }]);
    assert.match(salesDraftTickLine(r), /1 first email draft\(s\).*1 draft\(s\) refused by the plane's check/);
  });
});

describe("--demo falls back to the plane's neutral draft when the plane's check refuses the full one", () => {
  const PROMISE = { ...WORK, offer: { ...WORK.offer, description: "Guaranteed 3x results in 30 days" } };
  /** A plane whose check refuses a body that repeats the offer's promise, the way H1/S7 do. */
  function promisePlane() {
    const calls = [];
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push(body);
      const reply = (status, data) => ({ ok: status >= 200 && status < 300, status, json: async () => data });
      if (body.action === "sales_draft_work") return reply(200, { ok: true, work: PROMISE });
      const bad = body.drafts.filter((d) => /guaranteed/i.test(d.body));
      if (bad.length === body.drafts.length) {
        return reply(422, { ok: false, reason: "draft_refused_by_check", error: "The check refused every draft. Nothing was stored.",
          refused: bad.map((d) => ({ lead_id: d.lead_id, reason: "draft_refused_by_check" })) });
      }
      return reply(200, { ok: true, approval_id: "apr_n", batch_id: "sb_n", accepted: body.drafts.map((d) => ({ lead_id: d.lead_id })), refused: [] });
    };
    return { calls, fetchImpl };
  }

  it("the full form first, then once in the neutral form — no title, no description, no greeting, price and link kept", async () => {
    const dir = tempDir("sales-tick-");
    const p = promisePlane();
    const r = await salesDraftTick({ idle: true, demo: true, env: {}, credential: CRED, fetchImpl: p.fetchImpl, journalPath: join(dir, "j.json"), nowMs: 5_000_000 });
    assert.deepEqual(p.calls.map((c) => c.action), ["sales_draft_work", "sales_draft_submit", "sales_draft_submit"]);
    assert.ok(p.calls[1].drafts.every((d) => d.body.includes("Guaranteed")), "CONTROL: the full form went first");
    assert.deepEqual(p.calls[2].drafts, scriptedSalesDrafts(PROMISE, { neutral: true }));
    for (const d of p.calls[2].drafts) {
      assert.ok(!d.body.includes("Guaranteed") && !d.body.includes("Onboarding audit") && !d.body.includes("Dana"));
      assert.ok(d.body.includes(PAY) && d.body.includes("₪1,200") && d.body.endsWith(UNSUB));
    }
    assert.equal(p.calls[2].drafter, "script");
    assert.equal(r.submitted?.neutral, true);
    assert.equal(r.submitted?.approval_id, "apr_n");
    assert.match(salesDraftTickLine(r), /in the neutral form/);
  });

  it("never for their Claude's drafts: a refused model batch is reported, not rewritten by a script", async () => {
    const dir = tempDir("sales-tick-");
    const p = promisePlane();
    const r = await salesDraftTick({ idle: true, env: {}, credential: CRED, fetchImpl: p.fetchImpl, run: runScriptedSalesDrafter, journalPath: join(dir, "j.json"), nowMs: 5_000_000 });
    assert.deepEqual(p.calls.map((c) => c.action), ["sales_draft_work", "sales_draft_submit"]);
    assert.equal(r.refused?.status, 422);
    assert.match(r.refused.reason, /The check refused every draft/);
  });
});

describe("refusals are reported, not thrown", () => {
  it("a refused sales_draft_work comes back with the plane's own sentence", async () => {
    const dir = tempDir("sales-tick-");
    const p = plane({ workStatus: 403, workBody: { error: "this workspace has no Sales employee" } });
    const r = await salesDraftTick({ idle: true, env: {}, credential: CRED, fetchImpl: p.fetchImpl, journalPath: join(dir, "j.json"), nowMs: 5_000_000 });
    assert.deepEqual(r, { ran: true, refused: { action: "sales_draft_work", status: 403, reason: "this workspace has no Sales employee" } });
    assert.match(salesDraftTickLine(r), /refused sales_draft_work \(HTTP 403\): this workspace has no Sales employee/);
  });

  it("a refused submit is reported the same way, and nothing claims a card exists", async () => {
    const dir = tempDir("sales-tick-");
    const p = plane({ submitStatus: 422, submitBody: { error: "draft for lead_b fails S4: a price the offer does not state" } });
    const r = await salesDraftTick({ idle: true, env: {}, credential: CRED, fetchImpl: p.fetchImpl, run: runScriptedSalesDrafter, journalPath: join(dir, "j.json"), nowMs: 5_000_000 });
    assert.equal(r.submitted, undefined);
    assert.deepEqual(r.refused, { action: "sales_draft_submit", status: 422, reason: "draft for lead_b fails S4: a price the offer does not state" });
  });

  it("a plane that cannot be reached, and a drafter that throws, are lines too", async () => {
    const dir = tempDir("sales-tick-");
    const down = async () => { throw new Error("connect ECONNREFUSED"); };
    const r1 = await salesDraftTick({ idle: true, env: {}, credential: CRED, fetchImpl: down, journalPath: join(dir, "a.json"), nowMs: 5_000_000 });
    assert.equal(r1.error, "sales_draft_work: connect ECONNREFUSED");
    const p = plane();
    const r2 = await salesDraftTick({
      idle: true, env: {}, credential: CRED, fetchImpl: p.fetchImpl, journalPath: join(dir, "b.json"), nowMs: 5_000_000,
      run: () => { throw new Error("drafter exploded"); },
    });
    assert.equal(r2.declined?.reason, "the drafter failed: drafter exploded");
    assert.deepEqual(p.calls.map((c) => c.body.action), ["sales_draft_work"], "nothing was submitted");
  });
});

describe("when it runs, and what it will not spend", () => {
  it("never while a mission is running, never with MORNING_SALES=0, on by default", async () => {
    const dir = tempDir("sales-tick-");
    assert.equal(salesTickEnabled({ MORNING_SALES: "0" }), false);
    assert.equal(salesTickEnabled({}), true);
    const p = plane();
    const busy = await salesDraftTick({ idle: false, env: {}, credential: CRED, fetchImpl: p.fetchImpl, journalPath: join(dir, "j.json") });
    const off = await salesDraftTick({ idle: true, env: { MORNING_SALES: "0" }, credential: CRED, fetchImpl: p.fetchImpl, journalPath: join(dir, "j.json") });
    assert.equal(busy.ran, false);
    assert.equal(off.ran, false);
    assert.equal(p.calls.length, 0);
  });

  it("at most once a minute; the journal is written where it was told", async () => {
    const dir = tempDir("sales-tick-");
    const journalPath = join(dir, "sales-drafts.json");
    const p = plane({ work: null });
    await salesDraftTick({ idle: true, env: {}, credential: CRED, fetchImpl: p.fetchImpl, journalPath, nowMs: 1_000_000 });
    const r = await salesDraftTick({ idle: true, env: {}, credential: CRED, fetchImpl: p.fetchImpl, journalPath, nowMs: 1_000_000 + SALES_TICK_MIN_INTERVAL_MS - 1 });
    assert.equal(r.why, "cooldown");
    assert.equal(p.calls.length, 1);
    assert.equal(JSON.parse(readFileSync(journalPath, "utf8")).last_tick_ms, 1_000_000);
  });

  it("at most twice an hour per objective, then again after the hour", async () => {
    const dir = tempDir("sales-tick-");
    const journalPath = join(dir, "sales-drafts.json");
    const p = plane();
    let drafted = 0;
    const run = (prompt, o) => { drafted += 1; return runScriptedSalesDrafter(prompt, o); };
    let t = 10_000_000;
    const tick = () => salesDraftTick({ idle: true, env: {}, credential: CRED, fetchImpl: p.fetchImpl, run, journalPath, nowMs: t });
    await tick();
    t += SALES_TICK_MIN_INTERVAL_MS;
    await tick();
    t += SALES_TICK_MIN_INTERVAL_MS;
    const third = await tick();
    assert.equal(drafted, 2, "drafted a third time inside the hour");
    assert.match(third.why, /already drafted for twice in the last hour/);
    t += SALES_OBJECTIVE_WINDOW_MS;
    await tick();
    assert.equal(drafted, 3, "an objective is not capped forever");
  });
});

/* ── the CLI ───────────────────────────────────────────────────────────── */

describe("`morning sales-draft --once --demo` against a stubbed plane", () => {
  // fileURLToPath, not .pathname: a URL pathname keeps a space as %20, and the CLI is then "not found".
  const BIN = fileURLToPath(new URL("../bin/morning.js", import.meta.url));
  let root;

  before(() => {
    root = tempDir("morning-sales-cli-");
  });

  /**
   * One scratch world: HOME, MORNING_HOME, a recorder `claude` first on PATH,
   * and a preloaded module that replaces `fetch` with a fake plane writing every
   * request to a file. Nothing leaves the process.
   */
  function world(name, { linked = true, submit = null, work = WORK, workBody = null } = {}) {
    const dir = join(root, name);
    const home = join(dir, "home");
    const mhome = join(dir, "mhome");
    const bin = join(dir, "bin");
    const calls = join(dir, "calls.jsonl");
    const spawned = join(dir, "claude-ran");
    for (const d of [home, mhome, bin]) mkdirSync(d, { recursive: true, mode: 0o700 });
    writeFileSync(join(bin, "claude"), `#!/bin/sh\necho ran > ${JSON.stringify(spawned)}\necho '[]'\n`);
    chmodSync(join(bin, "claude"), 0o755);
    const stub = join(dir, "fetch-stub.mjs");
    writeFileSync(stub, `import { appendFileSync } from "node:fs";
const WORK = ${JSON.stringify(work)};
const SUBMIT = ${JSON.stringify(submit)};
const WORK_BODY = ${JSON.stringify(workBody)};
globalThis.fetch = async (url, init = {}) => {
  const body = JSON.parse(init.body || "{}");
  appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ url: String(url), auth: init.headers?.Authorization || null, body }) + "\\n");
  const reply = (status, data) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
  if (String(url).endsWith("/report") && body.action === "status") return reply(200, { ok: true, workspace_id: "ws_hosted", plan: "pro" });
  if (body.action === "sales_draft_work") return reply(200, WORK_BODY || { ok: true, work: WORK });
  if (body.action === "sales_draft_submit") return SUBMIT ? reply(SUBMIT.status, SUBMIT.body) : reply(200, { ok: true, approval_id: "apr_cli", batch_id: "sb_cli" });
  return reply(400, { error: "unknown action " + body.action });
};
`);
    if (linked) {
      writeFileSync(join(mhome, "cloud.json"), `${JSON.stringify({
        workspace_id: "ws_cli",
        api_base: "https://plane.invalid/functions/v1",
        credential_store: "file",
        linked_at: new Date(Date.now() - 86_400_000).toISOString(),
        token_expires_at: new Date(Date.now() + 10 * 86_400_000).toISOString(),
      }, null, 2)}\n`, { mode: 0o600 });
      writeFileSync(join(mhome, "cli.token.ws_cli"), "stwin_cli_sales_test\n", { mode: 0o600 });
    }
    const env = { ...process.env, HOME: home, MORNING_HOME: mhome, MORNING_CREDENTIAL_STORE: "file", PATH: `${bin}:${process.env.PATH}`, NODE_TEST_CONTEXT: "" };
    for (const k of ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "MORNING_HOSTED", "SESSIONTWIN_WORKER_TOKEN", "MORNING_API_BASE", "MORNING_SALES"]) delete env[k];
    const cli = (args, extraEnv = {}) => spawnSync(process.execPath, ["--import", pathToFileURL(stub).href, BIN, ...args], {
      encoding: "utf8", timeout: 60_000, env: { ...env, ...extraEnv },
    });
    const read = () => (existsSync(calls) ? readFileSync(calls, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
    return { cli, read, claudeRan: () => existsSync(spawned) };
  }

  it("submits one batch from the scripted drafter, exits 0, and spawns no claude", () => {
    const w = world("linked");
    const r = w.cli(["sales-draft", "--once", "--demo"]);
    assert.equal(r.status, 0, `exit ${r.status}\n${r.stdout}\n${r.stderr}`);
    const calls = w.read();
    assert.deepEqual(calls.map((c) => c.body.action), ["sales_draft_work", "sales_draft_submit"]);
    assert.equal(calls[1].body.drafter, "script");
    assert.equal(calls[1].body.workspace_id, "ws_cli");
    assert.equal(calls[1].auth, "Bearer stwin_cli_sales_test");
    assert.deepEqual(calls[1].body.drafts, scriptedSalesDrafts(WORK));
    assert.match(r.stdout, /2 first email draft\(s\) for objective obj_sales/);
    assert.match(r.stdout, /nothing was sent/);
    assert.equal(w.claudeRan(), false, "a demo drafting run spawned claude");
  });

  it("hosted: the env token and MORNING_API_BASE, no ANTHROPIC_API_KEY needed under --demo", () => {
    const w = world("hosted", { linked: false });
    const r = w.cli(["sales-draft", "--once", "--demo", "--hosted"], {
      SESSIONTWIN_WORKER_TOKEN: "stsa_hosted_sales_test", MORNING_API_BASE: "https://hosted.invalid/functions/v1",
    });
    assert.equal(r.status, 0, `exit ${r.status}\n${r.stdout}\n${r.stderr}`);
    const calls = w.read();
    assert.deepEqual(calls.map((c) => c.body.action), ["status", "sales_draft_work", "sales_draft_submit"]);
    assert.equal(calls[2].url, "https://hosted.invalid/functions/v1/workspace");
    assert.equal(calls[2].body.workspace_id, "ws_hosted");
    assert.equal(w.claudeRan(), false);
  });

  it("a plane refusal exits 1 with the plane's own sentence", () => {
    const w = world("refused", { submit: { status: 409, body: { error: "a batch for this objective is already waiting for them" } } });
    const r = w.cli(["sales-draft", "--once", "--demo"]);
    assert.equal(r.status, 1, `exit ${r.status}\n${r.stdout}\n${r.stderr}`);
    assert.match(r.stderr, /a batch for this objective is already waiting for them/);
    assert.equal(w.claudeRan(), false);
  });

  it("nothing to draft exits 0, submits nothing, and prints the plane's own reason", () => {
    const w = world("empty", { workBody: { ok: true, work: null, reason: "no_offer", why: "The founder has not written their offer yet." } });
    const r = w.cli(["sales-draft", "--once", "--demo"]);
    assert.equal(r.status, 0, `exit ${r.status}\n${r.stdout}\n${r.stderr}`);
    assert.deepEqual(w.read().map((c) => c.body.action), ["sales_draft_work"]);
    assert.match(r.stdout, /nothing drafted: The founder has not written their offer yet\. \[no_offer\]/);
    assert.doesNotMatch(r.stdout, /no lead needs a draft/);
    assert.match(r.stdout, /nothing was submitted and nothing was sent/);
  });

  it("hosted without --demo and with no Claude credential refuses before asking the plane for work, and spawns no claude", () => {
    const hostedEnv = { SESSIONTWIN_WORKER_TOKEN: "stsa_hosted_sales_test", MORNING_API_BASE: "https://hosted.invalid/functions/v1" };
    const w = world("hosted-nokey", { linked: false });
    const r = w.cli(["sales-draft", "--once", "--hosted"], hostedEnv);
    assert.notEqual(r.status, 0, `exit ${r.status}\n${r.stdout}\n${r.stderr}`);
    assert.match(r.stderr, /neither ANTHROPIC_API_KEY nor CLAUDE_CODE_OAUTH_TOKEN is set — nothing was drafted/);
    assert.ok(!w.read().some((c) => String(c.body.action).startsWith("sales_draft")), "it asked the plane for sales work anyway");
    assert.equal(w.claudeRan(), false);
    // CONTROL: the same run with an API key set gets past the refusal and drafts with claude.
    // (Until 2026-11-13 this control used CLAUDE_CODE_OAUTH_TOKEN with no opt-in — a
    // consumer subscription token running an always-on worker, legal audit L-17.)
    const w2 = world("hosted-key", { linked: false });
    const r2 = w2.cli(["sales-draft", "--once", "--hosted"], { ...hostedEnv, ANTHROPIC_API_KEY: "sk-ant-fake-for-test" });
    assert.doesNotMatch(r2.stderr, /neither ANTHROPIC_API_KEY/);
    assert.ok(w2.read().some((c) => c.body.action === "sales_draft_work"), `${r2.stdout}\n${r2.stderr}`);
    assert.equal(w2.claudeRan(), true, "CONTROL: the recorder claude was the drafter");
  });

  it("hosted: a subscription token alone is not an executor credential unless the operator opts in, and the opt-in prints the plan-limits notice", () => {
    const hostedEnv = { SESSIONTWIN_WORKER_TOKEN: "stsa_hosted_sales_test", MORNING_API_BASE: "https://hosted.invalid/functions/v1" };
    const w = world("hosted-oauth-no-optin", { linked: false });
    const r = w.cli(["sales-draft", "--once", "--hosted"], { ...hostedEnv, CLAUDE_CODE_OAUTH_TOKEN: "fake-oauth-for-test" });
    assert.notEqual(r.status, 0, `a subscription token with no opt-in ran the hosted drafter\n${r.stdout}\n${r.stderr}`);
    assert.match(r.stderr, /CLAUDE_CODE_OAUTH_TOKEN is set, but a hosted worker does not run on a consumer subscription token unless MORNING_HOSTED_ALLOW_SUBSCRIPTION_TOKEN=1/);
    assert.ok(!w.read().some((c) => String(c.body.action).startsWith("sales_draft")), "it asked the plane for sales work anyway");
    assert.equal(w.claudeRan(), false);

    const w2 = world("hosted-oauth-optin", { linked: false });
    const r2 = w2.cli(["sales-draft", "--once", "--hosted"],
      { ...hostedEnv, CLAUDE_CODE_OAUTH_TOKEN: "fake-oauth-for-test", MORNING_HOSTED_ALLOW_SUBSCRIPTION_TOKEN: "1" });
    assert.match(r2.stderr, /consumer plan limits assume ordinary, individual usage/);
    assert.ok(w2.read().some((c) => c.body.action === "sales_draft_work"), `${r2.stdout}\n${r2.stderr}`);
    assert.equal(w2.claudeRan(), true, "CONTROL: with the opt-in the recorder claude was the drafter");
  });
});
