/**
 * MORNING'S OWN SALES TICK, AGAINST THE PLANE'S OWN DOORS.
 *
 * The plane's `sales_draft_*` tests are pinned to COPIES of morning's payloads
 * (lib/morning-sales-fixtures.mjs), because morning is a sibling repository.
 * A copy nothing compares is drift. This file is the comparison, run when a
 * checkout of morning with its dependencies installed is at MORNING_REPO, or
 * beside this repository as ../morning:
 *
 *   · the copied drafts are what morning's scripted drafter writes today, and
 *     the plane's bounds, unsubscribe line and price form are morning's;
 *   · morning's REAL `salesDraftTick` — its request shape, its parsing of the
 *     plane's answers, its --demo neutral fallback — runs against the plane's
 *     REAL `salesDraftWork` / `salesDraftSubmit` and the plane's check, over
 *     test/harness/supabase-plane/supabase-fake.js. The `fetch` it is given
 *     routes each POST to the door its `action` names; who may call is the
 *     workspace handler's business and is driven under Deno by
 *     the-sales-drafter-has-a-plane-to-talk-to.test.mjs, not here.
 *
 * With no such checkout every case SKIPS and says so: NOT_MEASURED, never a
 * quiet pass.
 */
import { it, before, after } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { UNSUB, OFFER, SENDER, DANA, DANA_FULL, PROMISE_DESCRIPTION, DANA_PROMISE, NEUTRAL } from "./lib/morning-sales-fixtures.mjs";
import { packageDir } from "../../bin/packages.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const MORNING = resolve(process.env.MORNING_REPO || packageDir("morning", ROOT));
const NEEDED = ["lib/sales-draft-tick.js", "lib/sales-draft.js", "demo/sales-drafter.js", "node_modules/stwin/package.json"];
const missing = NEEDED.filter((f) => !existsSync(join(MORNING, f)));
const SKIP = missing.length
  ? `NOT_MEASURED — no morning checkout with its dependencies at ${MORNING} (missing ${missing.join(", ")}); set MORNING_REPO`
  : false;

let m;
let edge;
let check;
let fake;
let dir;
before(async () => {
  if (SKIP) return;
  const mod = (rel) => import(pathToFileURL(join(MORNING, rel)).href);
  m = {
    tick: await mod("lib/sales-draft-tick.js"),
    draft: await mod("lib/sales-draft.js"),
    scripted: await mod("demo/sales-drafter.js"),
  };
  const load = (rel) => import(pathToFileURL(join(ROOT, rel)).href);
  edge = await load("supabase/functions/_shared/sales-draft-edge.ts");
  check = await load("supabase/functions/_shared/sales-draft-check.ts");
  fake = await load("test/harness/supabase-plane/supabase-fake.js");
  dir = mkdtempSync(join(tmpdir(), "morning-sales-tick-"));
});
after(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

const WORK = (description = OFFER.description) => ({
  objective_id: "obj_sales",
  step: "first",
  offer: { ...OFFER, description },
  sender: { ...SENDER },
  unsubscribe_line: UNSUB,
  leads: [{ lead_id: "lead_a", ...DANA }],
});

describe("the copied payloads are morning's", { skip: SKIP }, () => {
  it("the scripted drafter writes, today, exactly the drafts the plane's tests were pinned to", () => {
    const pick = (d) => ({ subject: d.subject, body: d.body });
    assert.deepEqual(pick(m.scripted.scriptedSalesDrafts(WORK())[0]), DANA_FULL);
    assert.deepEqual(pick(m.scripted.scriptedSalesDrafts(WORK(PROMISE_DESCRIPTION))[0]), DANA_PROMISE);
    assert.deepEqual(pick(m.scripted.scriptedSalesDrafts(WORK(PROMISE_DESCRIPTION), { neutral: true })[0]), NEUTRAL);
  });

  it("the bounds, the unsubscribe line and the price form are one value on both sides", () => {
    assert.equal(check.SALES_SUBJECT_MAX, m.draft.SUBJECT_MAX);
    assert.equal(check.SALES_BODY_MAX, m.draft.BODY_MAX);
    assert.equal(check.DEFAULT_UNSUBSCRIBE_LINE, m.draft.DEFAULT_UNSUBSCRIBE_LINE);
    assert.equal(UNSUB, m.draft.DEFAULT_UNSUBSCRIBE_LINE);
    for (const [c, cur] of [[120000, "ILS"], [4950, "USD"], [120000, "CHF"], [1, "EUR"], [100, "NIS"], [0, "ILS"]]) {
      assert.equal(check.displayPrice(c, cur), m.draft.displayPrice(c, cur), `${c} ${cur}`);
    }
    assert.ok(edge.SALES_LEADS_PER_BATCH <= m.draft.MAX_LEADS_PER_BATCH, "the plane hands out more leads than morning drafts");
  });
});

/* ── morning's tick, the plane's doors ─────────────────────────────────── */

const NOW = Date.parse("2026-10-20T12:00:00.000Z");
const TOKEN = "stwin_morning_tick_contract_0001";

function world({ description = OFFER.description } = {}) {
  fake.resetSupabaseFake();
  const ws = fake.seedWorkspace({ owner_email: "founder@example.com", member_emails: ["founder@example.com"] });
  const agent = fake.seedAgent(ws.id, { display_name: "Elena", department_id: "sales" });
  const objective = fake.seedObjective(ws.id, { department_id: "sales", owner_agent_id: agent.id });
  fake.seedTenantRow("sales_offers", ws.id, { ...OFFER, description, sender_name: SENDER.name, sender_company: SENDER.company });
  const dana = fake.seedTenantRow("sales_leads", ws.id, {
    ...DANA, consent_basis: "opted_in", consent_attested_by_email: "founder@example.com",
    consent_attested_at: new Date(NOW - 86_400_000).toISOString(), source: "paste",
  });
  const ctx = {
    workspaceId: ws.id, ownerEmail: "founder@example.com", memberEmails: ["founder@example.com"], aclEpoch: 0,
    openObjectiveStatuses: ["open", "planning", "executing", "blocked"], nowMs: NOW,
  };
  const calls = [];
  /* morning's post(): fetch(url, { method, headers, body, signal }), then res.json(). */
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, auth: init.headers.Authorization, body });
    assert.equal(init.method, "POST");
    assert.equal(init.headers.Authorization, `Bearer ${TOKEN}`);
    assert.equal(body.workspace_id, ws.id, "morning named another company");
    const sr = fake.createClient();
    const out = body.action === "sales_draft_work"
      ? await edge.salesDraftWork(sr, ctx)
      : body.action === "sales_draft_submit"
        ? await edge.salesDraftSubmit(sr, ctx, body)
        : { status: 400, body: { error: `unknown action: ${body.action}` } };
    return { ok: out.status >= 200 && out.status < 300, status: out.status, json: async () => JSON.parse(JSON.stringify(out.body)) };
  };
  const credential = { token: TOKEN, workspaceId: ws.id, url: "https://plane.invalid/functions/v1/workspace" };
  return { ws, dana, calls, fetchImpl, credential };
}

let journals = 0;
const tickOf = (w, extra) => m.tick.salesDraftTick({
  idle: true, env: {}, credential: w.credential, fetchImpl: w.fetchImpl,
  journalPath: join(dir, `j${++journals}.json`), nowMs: NOW, ...extra,
});

describe("morning's tick against the plane's doors", { skip: SKIP }, () => {
  it("--demo: work, one submit, and the card morning reports is the card the plane raised", async () => {
    const w = world();
    const r = await tickOf(w, { demo: true });
    assert.deepEqual(w.calls.map((c) => c.body.action), ["sales_draft_work", "sales_draft_submit"]);
    assert.ok(r.submitted, JSON.stringify(r));
    const [card] = fake.dump("approvals");
    const [batch] = fake.dump("sales_batches");
    assert.deepEqual(r.submitted, {
      objective_id: batch.objective_id, step: "first", drafter: "script", drafts: 1,
      approval_id: card.id, batch_id: batch.id, dropped: [], plane_refused: [],
    });
    assert.deepEqual(fake.dump("sales_drafts").map((d) => [d.lead_id, d.subject, d.body]), [[w.dana.id, DANA_FULL.subject, DANA_FULL.body]]);
    assert.match(m.tick.salesDraftTickLine(r), /waiting for them in Needs You \(approval [0-9a-f-]{36}\); nothing was sent/);
  });

  it("--demo with a promise in the offer: the plane's check refuses the full draft, morning's neutral retry is accepted", async () => {
    const w = world({ description: PROMISE_DESCRIPTION });
    const r = await tickOf(w, { demo: true });
    assert.deepEqual(w.calls.map((c) => c.body.action), ["sales_draft_work", "sales_draft_submit", "sales_draft_submit"]);
    assert.equal(r.submitted?.neutral, true, JSON.stringify(r));
    assert.deepEqual(fake.dump("sales_drafts").map((d) => d.subject), [NEUTRAL.subject]);
    assert.match(m.tick.salesDraftTickLine(r), /in the neutral form/);
  });

  it("their Claude's drafts (here the script stands in as `run`): a refused draft is reported with the plane's sentence, never rewritten", async () => {
    const w = world({ description: PROMISE_DESCRIPTION });
    const r = await tickOf(w, { run: m.scripted.runScriptedSalesDrafter });
    assert.deepEqual(w.calls.map((c) => c.body.action), ["sales_draft_work", "sales_draft_submit"]);
    assert.equal(r.refused?.status, 422, JSON.stringify(r));
    assert.match(r.refused.reason, /The check refused the draft/);
    assert.equal(fake.dump("approvals").length, 0);
  });

  it("while their card waits, morning is told the plane's own reason and submits nothing", async () => {
    const w = world();
    await tickOf(w, { demo: true });
    w.calls.length = 0;
    const r = await tickOf(w, { demo: true });
    assert.deepEqual(w.calls.map((c) => c.body.action), ["sales_draft_work"]);
    assert.equal(r.reason, "batch_awaiting_approval");
    assert.equal(r.why, "A sales email is waiting for the founder's answer in Needs You.");
  });
});
