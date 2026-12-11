/**
 * MORNING'S OWN REQUESTS, OVER HTTP, TO THE REAL WORKSPACE HANDLER — AND A
 * SUBJECT IS ONE LINE ON BOTH SIDES OF THE WIRE.
 *
 * mornings-own-sales-tick-against-the-planes-doors.test.mjs runs morning's
 * tick against `salesDraftWork` / `salesDraftSubmit` called directly; who may
 * call, and how the body is read off the wire, is the `workspace` handler's
 * business, and that file says so. the-sales-drafter-has-a-plane-to-talk-to
 * drives the handler, but with requests this repository builds. Neither is
 * morning's request reaching the handler. This file is:
 *
 *   · the REAL `workspace` handler (supabase/functions/workspace/index.ts)
 *     serves HTTP on 127.0.0.1 under Deno — as on the plane — over
 *     test/harness/supabase-plane/supabase-fake.js;
 *   · morning's REAL `salesDraftTick` (lib/sales-draft-tick.js: its `post()`,
 *     its headers, its body, its reading of the plane's answer) runs in node
 *     — as on their Mac — with node's own `fetch`, imported from the morning
 *     checkout at MORNING_REPO, or beside this repository as ../morning.
 *
 * AND THE ONE-LINE RULE, END TO END. The plane's S5 (sales-draft-check.ts,
 * SALES_SUBJECT_LINE_BREAK) and the database's sales_drafts_subject_check
 * refuse a subject broken by ANY Unicode line terminator — LF, CR, VT, FF,
 * NEL, U+2028, U+2029 — not only CR and LF. Here, for each one:
 *
 *   · a draft that reaches the door anyway (morning's `propose` stood in for,
 *     as a morning older than the rule would send it) is refused 422 by the
 *     check, named S5, and nothing is stored;
 *   · morning's own `parseDrafts`, through its own tick, drops that draft
 *     before it is sent, so the two sides agree on what one line is.
 *
 * WHAT A PASS DOES NOT PROVE. Postgres (the fake simulates no CHECK — the
 * database half is a-sales-draft-is-one-companys-on-a-real-cluster.test.mjs),
 * TLS, the hosted plane, or a real `claude` draft. With no morning checkout,
 * or no deno, every case SKIPS with that reason: NOT_MEASURED, never a pass.
 */
import { it, before, after } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { UNSUB, OFFER, SENDER, DANA, DANA_FULL } from "./lib/morning-sales-fixtures.mjs";
import { packageDir } from "../../bin/packages.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CONFIG = join(ROOT, "test", "harness", "supabase-plane", "deno.json");
const MORNING = resolve(process.env.MORNING_REPO || packageDir("morning", ROOT));
const NEEDED = ["lib/sales-draft-tick.js", "lib/sales-draft.js", "demo/sales-drafter.js", "node_modules/stwin/package.json"];
const missing = NEEDED.filter((f) => !existsSync(join(MORNING, f)));
const denoOk = spawnSync("deno", ["--version"], { encoding: "utf8" }).status === 0;
const SKIP = missing.length
  ? `NOT_MEASURED — no morning checkout with its dependencies at ${MORNING} (missing ${missing.join(", ")}); set MORNING_REPO`
  : !denoOk
    ? "NOT_MEASURED — deno is not installed, so the workspace handler cannot be served"
    : false;

/* Listed here, not imported: a set the implementation exports would shrink
 * this test with it. */
const LINE_TERMINATORS = [
  ["LF", "\n"], ["CR", "\r"], ["CRLF", "\r\n"], ["VT", "\u000B"], ["FF", "\u000C"],
  ["NEL", "\u0085"], ["LS", " "], ["PS", " "],
];
const brokenSubject = (t) => `Onboarding audit,${t}for Acme`;

/* The plane, served. Seeding and reading state are this file's own routes on
 * the same server; the workspace path is the handler and nothing else. */
const SERVER = (base) => `
const BASE = ${JSON.stringify(base)};
const F = ${JSON.stringify({ OFFER, SENDER, DANA })};
const fake = await import(BASE + "test/harness/supabase-plane/supabase-fake.js");
const { resetSupabaseFake, seedWorkspace, seedObjective, seedAgent, seedTenantRow, dump } = fake;
const { hashCliToken } = await import(BASE + "supabase/functions/_shared/cli-token.ts");
let fetchCalls = 0;
globalThis.fetch = (...a) => { fetchCalls++; throw new Error("unexpected fetch " + a[0]); };
let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(BASE + "supabase/functions/workspace/index.ts");
Deno.serve = realServe;
if (typeof handler !== "function") throw new Error("the workspace function registered no handler");
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake");
console.error = () => {};
resetSupabaseFake();

const requests = [];
let n = 0;
const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
const onWorkspace = async (req) => {
  const sent = await req.clone().text();
  let body = null; try { body = JSON.parse(sent); } catch {}
  const res = await handler(req);
  let answer = null; try { answer = JSON.parse(await res.clone().text()); } catch {}
  requests.push({
    workspace_id: body?.workspace_id ?? null, action: body?.action ?? null, method: req.method,
    authorization: req.headers.get("authorization"), content_type: req.headers.get("content-type"),
    sent: body, status: res.status, answer,
  });
  return res;
};
const seed = async () => {
  n++;
  const owner = "founder" + n + "@example.com";
  const tok = "stwin_morning_wire_probe_" + String(n).padStart(4, "0");
  const ws = seedWorkspace({ owner_email: owner, member_emails: [owner], plan: "founder", cli_token_hash: await hashCliToken(tok) });
  const agent = seedAgent(ws.id, { display_name: "Elena", department_id: "sales", role_title: "Account Executive" });
  const obj = seedObjective(ws.id, { statement: "Get 5 paying customers", department_id: "sales", owner_agent_id: agent.id, created_at: "2026-10-20T08:00:00.000Z" });
  seedTenantRow("sales_offers", ws.id, { ...F.OFFER, sender_name: F.SENDER.name, sender_company: F.SENDER.company });
  const lead = seedTenantRow("sales_leads", ws.id, {
    ...F.DANA, consent_basis: "opted_in", consent_attested_by_email: owner,
    consent_attested_at: "2026-10-20T08:00:00.000Z", source: "paste", created_at: "2026-10-20T08:00:01.000Z",
  });
  return { workspace_id: ws.id, token: tok, objective_id: obj.id, lead_id: lead.id };
};
const state = (ws) => ({
  requests: requests.filter((r) => r.workspace_id === ws),
  drafts: dump("sales_drafts").filter((d) => d.workspace_id === ws).map((d) => ({ lead_id: d.lead_id, subject: d.subject, body: d.body })),
  batches: dump("sales_batches").filter((b) => b.workspace_id === ws).map((b) => b.id),
  approvals: dump("approvals").filter((a) => a.workspace_id === ws).map((a) => a.id),
  fetchCalls,
});
Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: ({ port }) => console.log("READY " + port) }, async (req) => {
  const url = new URL(req.url);
  if (url.pathname === "/functions/v1/workspace") return onWorkspace(req);
  if (url.pathname === "/__seed" && req.method === "POST") return json(await seed());
  if (url.pathname === "/__state") return json(state(url.searchParams.get("ws")));
  return json({ error: "no such route" }, 404);
});
`;

let m;
let check;
let dir;
let child;
let base;
let journals = 0;

async function startPlane() {
  writeFileSync(join(dir, "plane.mjs"), SERVER(pathToFileURL(ROOT + "/").href));
  child = spawn("deno", ["run", "-A", "--quiet", "--no-lock", "--config", CONFIG, join(dir, "plane.mjs")], {
    cwd: ROOT, stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  let err = "";
  child.stderr.on("data", (d) => { err += d; });
  const port = await new Promise((ok, fail) => {
    const t = setTimeout(() => fail(new Error(`HARNESS: the plane did not start in 90 s\n${out}\n${err}`)), 90_000);
    child.stdout.on("data", (d) => {
      out += d;
      const hit = out.match(/^READY (\d+)$/m);
      if (hit) { clearTimeout(t); ok(Number(hit[1])); }
    });
    child.on("exit", (code, signal) => {
      clearTimeout(t);
      fail(new Error(`HARNESS: the plane exited (${code ?? signal}) before it listened\n${out}\n${err}`));
    });
  });
  base = `http://127.0.0.1:${port}`;
}

before(async () => {
  if (SKIP) return;
  const mod = (rel) => import(pathToFileURL(join(MORNING, rel)).href);
  m = { tick: await mod("lib/sales-draft-tick.js"), draft: await mod("lib/sales-draft.js") };
  check = await import(pathToFileURL(join(ROOT, "supabase/functions/_shared/sales-draft-check.ts")).href);
  dir = mkdtempSync(join(tmpdir(), "morning-wire-"));
  await startPlane();
}, { timeout: 120_000 });

after(async () => {
  /* Our own child, by its handle — nothing outside this process tree. */
  if (child && child.exitCode === null && child.signalCode === null) {
    const gone = new Promise((ok) => child.once("exit", ok));
    child.kill("SIGKILL");
    await gone;
  }
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const seed = async () => (await fetch(`${base}/__seed`, { method: "POST" })).json();
const stateOf = async (ws) => (await fetch(`${base}/__state?ws=${encodeURIComponent(ws)}`)).json();
const tick = (c, extra) => m.tick.salesDraftTick({
  idle: true, env: {}, fetchImpl: globalThis.fetch,
  credential: { token: c.token, workspaceId: c.workspace_id, url: `${base}/functions/v1/workspace` },
  journalPath: join(dir, `journal-${++journals}.json`), nowMs: Date.now(), ...extra,
});
/** Morning's `propose`, stood in for: the draft it would hand the submit, unparsed. */
const handing = (subject) => async ({ work }) => ({
  ok: true, dropped: [], asked: 1,
  drafts: [{ lead_id: work.leads[0].lead_id, subject, body: DANA_FULL.body }],
});
/** Their Claude, stood in for: what it printed, read by morning's own parseDrafts. */
const printing = (subject) => async (_prompt, { work }) => ({
  ok: true, output: JSON.stringify([{ lead_id: work.leads[0].lead_id, subject, body: DANA_FULL.body }]),
});

describe("morning's tick, over HTTP, through the real workspace handler", { skip: SKIP }, () => {
  it("--demo: morning's work request and its submit are answered by the handler, and the card holds morning's draft", async () => {
    const c = await seed();
    const r = await tick(c, { demo: true });
    const s = await stateOf(c.workspace_id);
    assert.deepEqual(s.requests.map((q) => [q.method, q.action, q.status]), [["POST", "sales_draft_work", 200], ["POST", "sales_draft_submit", 200]],
      `HARNESS or product: the handler did not see morning's two requests: ${JSON.stringify(s.requests)} / ${JSON.stringify(r)}`);
    for (const q of s.requests) {
      assert.equal(q.authorization, `Bearer ${c.token}`);
      assert.match(q.content_type, /^application\/json/);
    }
    assert.deepEqual(s.requests[1].sent, {
      workspace_id: c.workspace_id, action: "sales_draft_submit", objective_id: c.objective_id, step: "first", drafter: "script",
      drafts: [{ lead_id: c.lead_id, subject: DANA_FULL.subject, body: DANA_FULL.body }],
    }, "morning's submit body, as it arrived");
    assert.deepEqual(r.submitted, {
      objective_id: c.objective_id, step: "first", drafter: "script", drafts: 1,
      approval_id: s.approvals[0], batch_id: s.batches[0], dropped: [], plane_refused: [],
    });
    assert.deepEqual(s.drafts, [{ lead_id: c.lead_id, subject: DANA_FULL.subject, body: DANA_FULL.body }]);
    assert.equal(s.fetchCalls, 0, "the plane fetched something");
  });

  it("CONTROL: the one-line subject, handed to morning's submit, is accepted and stored", async () => {
    const c = await seed();
    const r = await tick(c, { propose: handing(DANA_FULL.subject) });
    const s = await stateOf(c.workspace_id);
    assert.ok(r.submitted, JSON.stringify(r));
    assert.deepEqual(s.requests.map((q) => q.status), [200, 200]);
    assert.deepEqual(s.drafts.map((d) => d.subject), [DANA_FULL.subject]);
  });

  for (const [name, t] of LINE_TERMINATORS) {
    it(`a subject broken by ${name}, sent anyway, is refused at the handler by S5 — 422, named, nothing stored`, async () => {
      const c = await seed();
      const r = await tick(c, { propose: handing(brokenSubject(t)) });
      const s = await stateOf(c.workspace_id);
      assert.deepEqual(s.requests.map((q) => [q.action, q.status]), [["sales_draft_work", 200], ["sales_draft_submit", 422]],
        `${JSON.stringify(s.requests.map((q) => q.answer))} / ${JSON.stringify(r)}`);
      assert.equal(s.requests[1].sent.drafts[0].subject, brokenSubject(t), "HARNESS: the subject did not cross the wire as written");
      const answer = s.requests[1].answer;
      assert.equal(answer.reason, "draft_refused_by_check", JSON.stringify(answer));
      const s5 = answer.refused[0].findings.filter((f) => f.rule === "S5").map((f) => f.why);
      assert.deepEqual(s5, ["the subject is more than one line"], JSON.stringify(answer.refused));
      assert.equal(r.refused?.status, 422, JSON.stringify(r));
      assert.match(r.refused.reason, /The check refused the draft/);
      assert.deepEqual([s.drafts.length, s.batches.length, s.approvals.length], [0, 0, 0], "something was stored");
    });
  }
});

describe("one line is one line on both sides of the wire", { skip: SKIP }, () => {
  it("CONTROL: morning's parseDrafts keeps the one-line subject, its tick sends it, and the plane accepts it", async () => {
    const c = await seed();
    const r = await tick(c, { run: printing(DANA_FULL.subject) });
    const s = await stateOf(c.workspace_id);
    assert.ok(r.submitted, JSON.stringify(r));
    assert.deepEqual(s.requests.map((q) => [q.action, q.status]), [["sales_draft_work", 200], ["sales_draft_submit", 200]]);
  });

  for (const [name, t] of LINE_TERMINATORS) {
    it(`${name}: morning's parseDrafts drops what the plane's S5 refuses, so its tick sends nothing`, async () => {
      const subject = brokenSubject(t);
      const graded = check.checkSalesDraft({
        subject, body: DANA_FULL.body,
        facts: { offer: { ...OFFER }, sender: { ...SENDER }, lead: { name: DANA.name, company: DANA.company, why: DANA.why }, unsubscribeLine: UNSUB },
      });
      assert.ok(graded.findings.some((f) => f.rule === "S5"), `the plane's check lets ${name} through: ${JSON.stringify(graded.findings)}`);
      assert.deepEqual(m.draft.parseDrafts(JSON.stringify([{ lead_id: "l", subject, body: DANA_FULL.body }]), [{ lead_id: "l" }]), [],
        `morning's parseDrafts keeps a subject broken by ${name}, which the plane refuses`);
      const c = await seed();
      const r = await tick(c, { run: printing(subject) });
      const s = await stateOf(c.workspace_id);
      assert.deepEqual(s.requests.map((q) => q.action), ["sales_draft_work"], `${JSON.stringify(r)}`);
      assert.match(r.declined?.reason || "", /no draft met the floor/, JSON.stringify(r));
      assert.deepEqual([s.drafts.length, s.approvals.length], [0, 0]);
    });
  }
});
