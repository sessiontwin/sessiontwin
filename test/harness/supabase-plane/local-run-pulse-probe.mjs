/**
 * A RUN STARTED ON THEIR MAC IS JUDGED BY ITS STEPS, NOT BY A LEASE IT NEVER
 * REFRESHES.
 *
 * `report` action `start` (`sessiontwin run` / `morning run` on their Mac)
 * inserts its mission with `kind: null`, `status: "running"`, a lease digest
 * and `leased_at` — and nothing ever moves that `leased_at` again:
 * `claim_mission_heartbeat` is called from `step`/`steps` only for
 * machine_queue, fleet and scan, and `claim` refuses kind null. What such a
 * run DOES write, on every step it reports, is a `mission_steps` row. That is
 * its pulse.
 *
 * Measured on the live plane 2026-09-30 (select-only): 37 kind-null `cli`
 * missions, 0 with `leased_at` later than `created_at`; the longest gap
 * between two consecutive steps of any of them is 16 min 9 s, p99 2 min, 0
 * gaps over 60 min. Mission 580f2006 — kind null, source cli, created and
 * leased 2026-09-02 14:45:29Z, 149 steps, the last at 15:09:43Z (24 min
 * after its start) — has been `running` for 27 days since.
 *
 * Every scenario drives the REAL `report/index.ts` for the run (a `start`,
 * then `step` and `steps` calls with the claim token the start handed back)
 * and the REAL `workspace/index.ts` for the `advance` tick, both with
 * `Deno.serve` intercepted, against one fake plane. History is produced by
 * moving the rows those handlers wrote back in time — the only thing a probe
 * cannot do through a handler — never by seeding a pulse by hand.
 *
 *   alive         — started 3 h ago, steps written NOW through report: no card,
 *                   and `leased_at` provably never moved.
 *   quiet_59m     — last step 59 min ago: no card (inside MISSION_STALLED_MS).
 *   silent        — the same run with every step 2 h old: a card IS raised.
 *   live_580f2006 — the live shape: 149 steps over 24 min, 27 days ago: a card
 *                   is raised; with their approval the next tick ends it
 *                   `failed` with the reason, an ABANDONED outcome row, and a
 *                   summary that does not say "No work was recorded".
 *   unreadable    — the step read fails: nothing is asked or stopped, and the
 *                   tick says so (`unmeasured`), never a guess.
 *   finished      — a local run that completed: untouched.
 *
 * Prints one JSON object and exits 0. A throw is a HARNESS failure (exit 1),
 * which the calling suite reads as NOT_MEASURED, never a quiet pass.
 *
 *   deno run -A test/harness/supabase-plane/local-run-pulse-probe.mjs
 */
import { createClient, resetSupabaseFake, seedWorkspace, dump } from "./supabase-fake.js";
import { hashCliToken } from "../../../supabase/functions/_shared/cli-token.ts";
import { stalledPattern } from "../../../supabase/functions/_shared/super-agent-observe-edge.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);

globalThis.fetch = (...args) => { throw new Error(`local-run-pulse-probe: unexpected real fetch — ${args[0]}`); };
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

async function handlerOf(fn) {
  let h = null;
  const realServe = Deno.serve;
  Deno.serve = (x) => { h = x; return { finished: Promise.resolve() }; };
  await import(new URL(`functions/${fn}/index.ts`, ROOT).href + "?v=local-run-pulse-probe");
  Deno.serve = realServe;
  if (!h) throw new Error(`${fn} never called Deno.serve`);
  return h;
}
const report = await handlerOf("report");
const workspace = await handlerOf("workspace");

const client = createClient();
const realFrom = client.from;

const OWNER = "founder@example.com";
const TOKEN = "stwin_local_run_pulse_probe_0001";
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const iso = (ms) => new Date(ms).toISOString();

async function post(h, path, auth, body) {
  const res = await h(new Request(`http://fn/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${auth}` },
    body: JSON.stringify(body),
  }));
  return { status: res.status, body: await res.json() };
}
const rep = (body) => post(report, "report", TOKEN, body);

async function fresh() {
  resetSupabaseFake();
  client.from = realFrom;
  return seedWorkspace({
    owner_email: OWNER, member_emails: [OWNER], plan: "founder", cli_token_hash: await hashCliToken(TOKEN),
  });
}

/** `sessiontwin run` on their Mac: the real start, as its CLI sends it. */
async function localStart() {
  const r = await rep({ action: "start", goal: "Make the failing suite pass", executor: "cli://claude-code" });
  if (r.status !== 200 || !r.body?.mission_id) throw new Error(`start refused: ${JSON.stringify(r)}`);
  return { missionId: String(r.body.mission_id), claimToken: String(r.body.claim_token) };
}

/** Move the mission's own clock (created, leased) back — history, not a pulse. */
async function startedAt(missionId, ms) {
  await client.from("missions").update({ created_at: iso(ms), leased_at: iso(ms), updated_at: iso(ms) })
    .eq("id", missionId);
}

/** Re-stamp every step the handlers wrote, in seq order, from `firstMs` every `everyMs`. */
async function stepsAt(missionId, firstMs, everyMs) {
  const steps = dump("mission_steps").filter((s) => s.mission_id === missionId).sort((a, b) => a.seq - b.seq);
  for (let i = 0; i < steps.length; i++) {
    await client.from("mission_steps").update({ created_at: iso(firstMs + i * everyMs) }).eq("id", steps[i].id);
  }
  return steps.length;
}

async function advance(wsId) {
  return post(workspace, "workspace", OWNER, { action: "advance", workspace_id: wsId });
}

function readBack(missionId, tick) {
  const row = dump("missions").find((r) => r.id === missionId) || {};
  const pattern = stalledPattern(missionId);
  const entry = (tick.body?.stalled || []).find((s) => s.mission_id === missionId) || null;
  const card = dump("approvals").find((a) => a.mission_id === missionId && a.pattern === pattern && a.answered === false);
  return {
    http: tick.status,
    card_raised: !!card,
    card_question: card ? String(card.question) : null,
    stalled_action: entry ? entry.action : null,
    stalled_why: entry ? String(entry.why || "") : null,
    unmeasured_whys: (tick.body?.stalled || []).filter((s) => s.action === "unmeasured").map((s) => String(s.why || "")),
    status_after: row.status ?? null,
    summary_after: row.summary ?? null,
    kind: row.kind === undefined ? "(absent)" : row.kind,
    leased_at: row.leased_at ?? null,
    created_at: row.created_at ?? null,
    steps: dump("mission_steps").filter((s) => s.mission_id === missionId).length,
    outcome_verdicts: dump("mission_outcomes").filter((o) => o.mission_id === missionId).map((o) => o.verdict),
  };
}

const out = {};

/* alive — a long run that is still stepping. */
{
  const ws = await fresh();
  const { missionId, claimToken } = await localStart();
  const t0 = Date.now() - 3 * 60 * MIN;
  await startedAt(missionId, t0);
  await stepsAt(missionId, t0, 1000);
  const leasedBefore = dump("missions").find((r) => r.id === missionId).leased_at;
  const calls = [];
  for (const title of ["Phase → EXECUTING", "Proposed: effect", "Resolved: effect"]) {
    calls.push((await rep({ action: "step", mission_id: missionId, claim_token: claimToken, kind: "note", title })).status);
  }
  calls.push((await rep({
    action: "steps", mission_id: missionId, claim_token: claimToken,
    steps: [{ kind: "note", title: "EffectPolicyEvaluated" }, { kind: "command", title: "Proposed: effect" }],
  })).status);
  const tick = await advance(ws.id);
  out.alive = {
    ...readBack(missionId, tick),
    step_calls: calls,
    leased_at_moved: dump("missions").find((r) => r.id === missionId).leased_at !== leasedBefore,
  };
}

/* quiet_59m — last step inside the threshold. */
{
  const ws = await fresh();
  const { missionId, claimToken } = await localStart();
  for (let i = 0; i < 3; i++) await rep({ action: "step", mission_id: missionId, claim_token: claimToken, kind: "note", title: `s${i}` });
  const t0 = Date.now() - 4 * 60 * MIN;
  await startedAt(missionId, t0);
  const n = await stepsAt(missionId, t0, 1000);
  const last = dump("mission_steps").filter((s) => s.mission_id === missionId).sort((a, b) => b.seq - a.seq)[0];
  await client.from("mission_steps").update({ created_at: iso(Date.now() - 59 * MIN) }).eq("id", last.id);
  out.quiet_59m = { ...readBack(missionId, await advance(ws.id)), steps_written: n };
}

/* silent — the same shape, every step two hours old. */
{
  const ws = await fresh();
  const { missionId, claimToken } = await localStart();
  for (let i = 0; i < 3; i++) await rep({ action: "step", mission_id: missionId, claim_token: claimToken, kind: "note", title: `s${i}` });
  const t0 = Date.now() - 3 * 60 * MIN;
  await startedAt(missionId, t0);
  await stepsAt(missionId, t0, 20 * MIN); // 5 steps: last at t0 + 80 min = 100 min ago
  out.silent = readBack(missionId, await advance(ws.id));
}

/* live_580f2006 — 149 steps over 24 minutes, then 27 days of nothing. */
{
  const ws = await fresh();
  const { missionId, claimToken } = await localStart();
  const have = dump("mission_steps").filter((s) => s.mission_id === missionId).length;
  let need = 149 - have;
  while (need > 0) {
    const batch = Array.from({ length: Math.min(50, need) }, (_, i) => ({ kind: "note", title: `event ${have + i}` }));
    const r = await rep({ action: "steps", mission_id: missionId, claim_token: claimToken, steps: batch });
    if (r.status !== 200) throw new Error(`steps refused: ${JSON.stringify(r)}`);
    need -= batch.length;
  }
  const t0 = Date.now() - 27 * DAY;
  await startedAt(missionId, t0);
  const n = await stepsAt(missionId, t0, Math.floor((24 * MIN + 14_000) / 148));
  const asked = await advance(ws.id);
  out.live_580f2006 = { ...readBack(missionId, asked), steps_written: n };

  const card = dump("approvals").find((a) => a.mission_id === missionId && a.pattern === stalledPattern(missionId));
  if (card) {
    await client.from("approvals").update({ answered: true, answer: "approve", answered_at: iso(Date.now() - MIN) })
      .eq("id", card.id);
  }
  out.live_580f2006_approved = readBack(missionId, await advance(ws.id));
}

/* unreadable — the pulse cannot be read: no guess either way. */
{
  const ws = await fresh();
  const { missionId } = await localStart();
  const t0 = Date.now() - 27 * DAY;
  await startedAt(missionId, t0);
  await stepsAt(missionId, t0, 1000);
  client.from = (name) => {
    const b = realFrom(name);
    if (name !== "mission_steps") return b;
    const realSelect = b.select.bind(b);
    b.select = (...a) => {
      realSelect(...a);
      b.maybeSingle = async () => ({ data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } });
      b.then = (res, rej) => Promise.resolve({ data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } }).then(res, rej);
      return b;
    };
    return b;
  };
  const tick = await advance(ws.id);
  client.from = realFrom;
  out.unreadable = readBack(missionId, tick);
}

/* finished — a completed local run is not the sweep's business. */
{
  const ws = await fresh();
  const { missionId } = await localStart();
  const t0 = Date.now() - 27 * DAY;
  await startedAt(missionId, t0);
  await stepsAt(missionId, t0, 1000);
  await client.from("missions").update({ status: "completed" }).eq("id", missionId);
  out.finished = readBack(missionId, await advance(ws.id));
}

console.log(JSON.stringify(out));
