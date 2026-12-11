/**
 * A REPLAYED CLOSE IS NOT A LOST LEASE — driven through the REAL
 * `report/index.ts` (start / close) and `workspace/index.ts` (cancel_mission),
 * `Deno.serve` intercepted the way every probe beside this one works.
 *
 * `close_mission` nulls `lease_holder` when it commits. If the response to that
 * close is lost on the wire, morning retries the SAME close with the SAME
 * claim token — and `report` answered 409 "lost lease or already closed",
 * which `morning/lib/run.js isDefinitiveClaimLoss` reads as a definitive loss:
 * verify is skipped and the mission has no Verdict, for good.
 *
 * Scenarios, each on its own fresh workspace:
 *   replay        start → close completed (local_head cited) → the same close again
 *   mismatch      start → close completed → close "failed" with the same token
 *   otherHolder   a running mission another lease holds → close with our token
 *   unheld        a running mission nobody holds (back on the queue) → close
 *   foreign       a mission closed "completed" in ANOTHER workspace → close from ours
 *   founderStop   start → their stop (cancel_mission, status failed) → worker closes "failed"
 *   rereadFails   start → close → the replay's re-read of the mission fails: 503, not 200, not 409
 *
 * Prints one JSON object and exits 0. A throw is a HARNESS failure (exit 1),
 * which the calling suite treats as NOT_MEASURED, never a quiet pass.
 *
 *   deno run -A test/harness/supabase-plane/replayed-close-probe.mjs
 */
import { resetSupabaseFake, seedWorkspace, seedMission, dump, createClient } from "./supabase-fake.js";
import { hashCliToken } from "../../../supabase/functions/_shared/cli-token.ts";
import { digestClaimToken } from "../../../supabase/functions/_shared/claim.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);

globalThis.fetch = (...args) => {
  throw new Error(`replayed-close-probe: unexpected real fetch — ${args[0]}`);
};

const H = new Map();
const realServe = Deno.serve;
for (const name of ["workspace", "report"]) {
  const captured = [];
  Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
  await import(new URL(`functions/${name}/index.ts`, ROOT).href + "?v=replayed-close-probe");
  Deno.serve = realServe;
  if (!captured.length) throw new Error(`${name} never called Deno.serve`);
  H.set(name, captured[0]);
}

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const call = async (fn, body, bearer) => {
  const res = await H.get(fn)(new Request(`http://fn/${fn}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
    body: JSON.stringify(body ?? {}),
  }));
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { parsed = { unparsed: text.slice(0, 300) }; }
  return { status: res.status, body: parsed };
};

const OWNER = "founder@example.com";
const CLI = "stwin_probe_replayed_close_0001";
const HEAD = { keyed: true, head_hmac: "c".repeat(32), hash: "d".repeat(64), seq: 7, chain_length: 7, chain_ok: true };

async function fresh() {
  resetSupabaseFake();
  const ws = seedWorkspace({ name: "Replay Co", owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  ws.cli_token_hash = await hashCliToken(CLI);
  return ws;
}

async function start() {
  const r = await call("report", { action: "start", goal: "Make the failing suite pass" }, CLI);
  if (r.status !== 200 || !r.body?.mission_id || !r.body?.claim_token) {
    throw new Error(`start refused: ${JSON.stringify(r)}`);
  }
  return { missionId: String(r.body.mission_id), claimToken: String(r.body.claim_token) };
}

const row = (id) => {
  const m = dump("missions").find((r) => r.id === id);
  return m ? { status: m.status, lease_holder: m.lease_holder ?? null, summary: m.summary ?? null } : null;
};
const headSteps = (id) => dump("mission_steps").filter((s) => s.mission_id === id && s.kind === "ledger_head").length;
const outcomes = (id) => dump("mission_outcomes").filter((o) => o.mission_id === id).length;

const brief = (r) => r && ({
  status: r.status,
  ok: r.body?.ok ?? null,
  already_closed: r.body?.already_closed ?? null,
  mission_status: r.body?.status ?? null,
  mission_id: r.body?.mission_id ?? null,
  verified: r.body?.verified ?? null,
  verdict: r.body?.verdict ?? null,
  error: r.body?.error ?? null,
});

const results = { scenarios: {} };

{
  await fresh();
  const { missionId, claimToken } = await start();
  const body = {
    action: "close", mission_id: missionId, claim_token: claimToken,
    status: "completed", summary: "done", local_head: HEAD,
  };
  const first = await call("report", body, CLI);
  const afterFirst = { row: row(missionId), headSteps: headSteps(missionId), outcomes: outcomes(missionId) };
  const second = await call("report", body, CLI);
  results.scenarios.replay = {
    missionId,
    first: brief(first),
    afterFirst,
    second: brief(second),
    afterSecond: { row: row(missionId), headSteps: headSteps(missionId), outcomes: outcomes(missionId) },
  };
}

{
  await fresh();
  const { missionId, claimToken } = await start();
  const first = await call("report", {
    action: "close", mission_id: missionId, claim_token: claimToken, status: "completed",
  }, CLI);
  const second = await call("report", {
    action: "close", mission_id: missionId, claim_token: claimToken, status: "failed",
  }, CLI);
  results.scenarios.mismatch = { first: brief(first), second: brief(second), rowAfter: row(missionId) };
}

{
  const ws = await fresh();
  const otherDigest = await digestClaimToken("stwin_someone_elses_claim_token");
  const m = seedMission(ws.id, {
    status: "running", lease_holder: otherDigest, leased_at: new Date().toISOString(), claim_count: 1,
  });
  const close = await call("report", {
    action: "close", mission_id: m.id, claim_token: "stwin_our_stale_claim_token", status: "completed",
  }, CLI);
  results.scenarios.otherHolder = {
    close: brief(close),
    rowAfter: row(m.id),
    holderUnchanged: row(m.id)?.lease_holder === otherDigest,
  };
}

{
  const ws = await fresh();
  const m = seedMission(ws.id, { status: "running", lease_holder: null, leased_at: null, claim_count: 1 });
  const close = await call("report", {
    action: "close", mission_id: m.id, claim_token: "stwin_our_stale_claim_token", status: "completed",
  }, CLI);
  results.scenarios.unheld = { close: brief(close), rowAfter: row(m.id) };
}

{
  await fresh();
  const other = seedWorkspace({ name: "Other Co", owner_email: "other@example.com", member_emails: ["other@example.com"] });
  const m = seedMission(other.id, { status: "completed", lease_holder: null, summary: "theirs" });
  const close = await call("report", {
    action: "close", mission_id: m.id, claim_token: "stwin_our_claim_token", status: "completed",
  }, CLI);
  results.scenarios.foreign = { close: brief(close), rowAfter: row(m.id) };
}

{
  await fresh();
  const { missionId, claimToken } = await start();
  const stop = await call("workspace", {
    action: "cancel_mission", mission_id: missionId, reason: "wrong repo",
  }, OWNER);
  const close = await call("report", {
    action: "close", mission_id: missionId, claim_token: claimToken, status: "failed",
  }, CLI);
  results.scenarios.founderStop = { stop: brief(stop), close: brief(close), rowAfter: row(missionId) };
}

{
  await fresh();
  const { missionId, claimToken } = await start();
  const body = { action: "close", mission_id: missionId, claim_token: claimToken, status: "completed" };
  const first = await call("report", body, CLI);
  /* After the first close, every read of `missions` fails — the replay's
   * re-read is the first missions read on the close path. */
  const client = createClient();
  const realFrom = client.from;
  client.from = (table) => {
    if (table !== "missions") return realFrom.call(client, table);
    const failing = {
      select: () => failing, eq: () => failing,
      maybeSingle: () => Promise.resolve({ data: null, error: { message: "probe: statement timeout", code: "57014" } }),
    };
    return failing;
  };
  let second;
  try { second = await call("report", body, CLI); } finally { client.from = realFrom; }
  results.scenarios.rereadFails = { first: brief(first), second: brief(second), rowAfter: row(missionId) };
}

console.log(JSON.stringify(results));
