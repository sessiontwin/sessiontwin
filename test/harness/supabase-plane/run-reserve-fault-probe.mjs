/**
 * A RUN RESERVE THAT FAILED IS NOT A RUN CAP — driven through the REAL
 * `report/index.ts` and `workspace/index.ts` handlers, `Deno.serve`
 * intercepted exactly as `cancel-mission-probe.mjs` does. Audit F113.
 *
 * `reserve_mission_run` answering an ERROR (a statement timeout, a reset
 * connection, a plane without the function) is a server fault. It used to be
 * answered with the same 402 "Started-run limit reached … upgrade" as a
 * workspace that really had used its runs — on the unlimited founder plan too.
 *
 * A PROBE, not a pass/fail harness: prints one JSON object of named results
 * and exits 0 whenever every call completed. A thrown error is a HARNESS
 * failure and exits 1.
 *
 *   deno run -A test/harness/supabase-plane/run-reserve-fault-probe.mjs
 *
 *   reportStartFault     — `report start`, founder plan, reserve RPC errors
 *   reportStartControl   — the same call with the RPC answering: 200
 *   reportStartCapped    — a free workspace that used its 3 runs: still 402
 *   machineStartFault    — `workspace start_machine_mission`, reserve errors
 *   machineStartCapped   — the same on a capped free workspace: still 402
 *   fleetStartCapped     — `workspace start_fleet_mission`, a free workspace
 *                          at 3/3 runs, registered repo, 2 valid streams: 402
 *                          run_cap_reached, and nothing was written
 *   fleetStartFault      — the same fleet, reserve errors: 503
 *   fleetStartControl    — the same fleet at 2/3 runs: queued
 *   fetchCalls           — real network calls made (must be 0)
 */
import {
  createClient, dump, resetSupabaseFake, seedRepository, seedWorkspace,
} from "./supabase-fake.js";
import { hashCliToken } from "../../../supabase/functions/_shared/cli-token.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);

let fetchCalls = 0;
globalThis.fetch = (...args) => {
  fetchCalls++;
  throw new Error(`run-reserve-fault-probe: unexpected real fetch — ${args[0]}`);
};

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const H = new Map();
const realServe = Deno.serve;
for (const name of ["workspace", "report"]) {
  const captured = [];
  Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
  await import(new URL(`functions/${name}/index.ts`, ROOT).href + "?v=run-reserve-fault-probe");
  Deno.serve = realServe;
  if (!captured.length) throw new Error(`${name} never called Deno.serve`);
  H.set(name, captured[0]);
}

const client = createClient();
const realRpc = client.rpc;

const OWNER = "founder@example.com";
const TOKEN = "stwin_run_reserve_fault_probe_0001";
const TIMEOUT = { code: "57014", message: "canceling statement due to statement timeout" };

// Keep the handlers' own fault log out of stdout's last line.
console.error = () => {};

const call = async (fn, body, bearer) => {
  const res = await H.get(fn)(new Request(`http://fn/${fn}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
    body: JSON.stringify(body ?? {}),
  }));
  return { status: res.status, body: await res.json() };
};

async function fresh(overrides = {}) {
  resetSupabaseFake();
  client.rpc = realRpc;
  const ws = seedWorkspace({
    owner_email: OWNER, member_emails: [OWNER], plan: "founder",
    cli_token_hash: await hashCliToken(TOKEN), ...overrides,
  });
  seedRepository(ws.id, "acme/app");
  return ws;
}

function reserveFails() {
  client.rpc = async (name, params) => {
    if (name === "reserve_mission_run") return { data: null, error: { ...TIMEOUT } };
    return realRpc(name, params);
  };
}

const CAPPED = { plan: "free", runs_limit: 3, runs_used: 3, runs_month_key: new Date().toISOString().slice(0, 7) };
const out = {};

await fresh();
reserveFails();
out.reportStartFault = await call("report", { action: "start", goal: "ship it" }, TOKEN);
client.rpc = realRpc;
out.reportStartControl = await call("report", { action: "start", goal: "ship it" }, TOKEN);

await fresh(CAPPED);
out.reportStartCapped = await call("report", { action: "start", goal: "ship it" }, TOKEN);

await fresh();
reserveFails();
out.machineStartFault = await call("workspace", {
  action: "start_machine_mission", goal: "Fix the tax rounding", repo: "acme/app",
}, OWNER);

await fresh(CAPPED);
out.machineStartCapped = await call("workspace", {
  action: "start_machine_mission", goal: "Fix the tax rounding", repo: "acme/app",
}, OWNER);

/* start_fleet_mission — the same split on the fleet door. Two valid
 * streams on a registered repository, so every refusal before the reserve
 * passes and the reserve is the only thing that can say no. */
const FLEET = {
  action: "start_fleet_mission", goal: "Add a health check", repo: "acme/app", done_when: "npm-test",
  streams: [
    { stream_key: "a", goal: "Do the first half", path_prefix: "src/a/", done_when: "npm-test" },
    { stream_key: "b", goal: "Do the second half", path_prefix: "src/b/", done_when: "npm-test" },
  ],
};
const fleetState = (wsId) => ({
  fleetQueueMissions: dump("missions").filter((m) => m.workspace_id === wsId && m.kind === "fleet_queue").length,
  missions: dump("missions").filter((m) => m.workspace_id === wsId).length,
  fleetStreams: dump("fleet_streams").filter((r) => r.workspace_id === wsId).length,
  runsUsed: dump("workspaces").find((w) => w.id === wsId)?.runs_used ?? null,
});

{
  const ws = await fresh(CAPPED);
  const res = await call("workspace", { ...FLEET, workspace_id: ws.id }, OWNER);
  out.fleetStartCapped = { ...res, ...fleetState(ws.id) };
}

{
  const ws = await fresh();
  reserveFails();
  const res = await call("workspace", { ...FLEET, workspace_id: ws.id }, OWNER);
  client.rpc = realRpc;
  out.fleetStartFault = { ...res, ...fleetState(ws.id) };
}

{
  /* Control: the same fleet on a workspace with runs left is queued, so the
   * payload above is one the door accepts and the 402 is the reserve's. */
  const ws = await fresh({ plan: "free", runs_limit: 3, runs_used: 2, runs_month_key: CAPPED.runs_month_key });
  const res = await call("workspace", { ...FLEET, workspace_id: ws.id }, OWNER);
  out.fleetStartControl = { status: res.status, ok: res.body?.ok ?? null, ...fleetState(ws.id) };
}

out.fetchCalls = fetchCalls;
console.log(JSON.stringify(out));
