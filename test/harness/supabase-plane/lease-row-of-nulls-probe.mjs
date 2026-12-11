/**
 * A LOST LEASE ANSWERED AS A ROW OF NULLS — driven through the REAL
 * `report/index.ts` handler, `Deno.serve` intercepted exactly as
 * `cancel-mission-probe.mjs` does, so a Node test can assert on EXECUTED
 * behaviour rather than source text. Audit F111.
 *
 * `claim_mission_heartbeat` is declared `returns public.missions`. Its latest
 * body answers NULL when no row matched, but through PostgREST's call shape
 * (`SELECT pgrst_call.* FROM fn() pgrst_call`) a NULL composite comes back as
 * ONE ALL-NULL ROW — an object, and truthy. This fake's RPC answers `null`,
 * which is the migration's hope and not the wire; the wrapper below answers
 * the wire shape whenever the fake matched nothing.
 *
 * A PROBE, not a pass/fail harness: prints one JSON object of named results
 * and exits 0 whenever every call completed. A thrown error is a HARNESS
 * failure and exits 1.
 *
 *   deno run -A test/harness/supabase-plane/lease-row-of-nulls-probe.mjs
 *
 *   stepsBeforeWrite — the lease is gone before the batch: must be 409
 *   stepsAfterWrite  — the mission is refused while the batch is written:
 *                      the post-write re-check must be 409
 *   scanResult       — the lease is gone before the map upload: must be 409,
 *                      and no company_maps row
 *   fetchCalls       — real network calls made (must be 0)
 */
import {
  createClient, resetSupabaseFake, seedMission, seedRepository, seedWorkspace, dump,
} from "./supabase-fake.js";
import { hashCliToken } from "../../../supabase/functions/_shared/cli-token.ts";
import { digestClaimToken } from "../../../supabase/functions/_shared/claim.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);

let fetchCalls = 0;
globalThis.fetch = (...args) => {
  fetchCalls++;
  throw new Error(`lease-row-of-nulls-probe: unexpected real fetch — ${args[0]}`);
};

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const captured = [];
const realServe = Deno.serve;
Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
await import(new URL("functions/report/index.ts", ROOT).href + "?v=lease-row-of-nulls-probe");
Deno.serve = realServe;
if (!captured.length) throw new Error("report never called Deno.serve");
const report = captured[0];

const client = createClient();
const realFrom = client.from;
const realRpc = client.rpc;

const TOKEN = "stwin_lease_row_of_nulls_probe_0001";
const OWNER = "founder@example.com";
const CLAIM = "claimtok_lease_row_of_nulls_1";
const ROW_OF_NULLS = { id: null, workspace_id: null, status: null, lease_holder: null, goal: null };

const call = async (body) => {
  const res = await report(new Request("http://fn/report", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify(body ?? {}),
  }));
  return { status: res.status, body: await res.json() };
};

async function fresh() {
  resetSupabaseFake();
  client.from = realFrom;
  client.rpc = realRpc;
  return seedWorkspace({
    owner_email: OWNER, member_emails: [OWNER], plan: "founder", cli_token_hash: await hashCliToken(TOKEN),
  });
}

/** Answer a heartbeat that matched nothing the way the wire does. */
function heartbeatOnTheWire() {
  client.rpc = async (name, params) => {
    const r = await realRpc(name, params);
    if (name === "claim_mission_heartbeat" && r && r.data == null && !r.error) {
      return { data: { ...ROW_OF_NULLS }, error: null };
    }
    return r;
  };
}

const out = {};

{
  const ws = await fresh();
  // A lease that is not this token's any more: the heartbeat matches nothing.
  const m = seedMission(ws.id, {
    source: "cli", kind: "machine_queue", status: "running",
    lease_holder: await digestClaimToken(CLAIM), leased_at: new Date().toISOString(), claim_count: 1,
  });
  heartbeatOnTheWire();
  client.rpc = ((wired) => async (name, params) => {
    // The lease moves to another machine between the token check and the
    // heartbeat — the heartbeat's WHERE clause no longer matches.
    if (name === "claim_mission_heartbeat") m.lease_holder = "claimdig:someone-else-entirely";
    return wired(name, params);
  })(client.rpc);
  const r = await call({ action: "steps", mission_id: m.id, claim_token: CLAIM, steps: [{ kind: "note", title: "one" }] });
  out.stepsBeforeWrite = { ...r, stepsWritten: dump("mission_steps").filter((s) => s.mission_id === m.id).length };
}

{
  const ws = await fresh();
  const m = seedMission(ws.id, {
    source: "cli", kind: "machine_queue", status: "running",
    lease_holder: await digestClaimToken(CLAIM), leased_at: new Date().toISOString(), claim_count: 1,
  });
  heartbeatOnTheWire();
  client.from = (name) => {
    const b = realFrom(name);
    if (name !== "mission_steps") return b;
    const realInsert = b.insert.bind(b);
    b.insert = (...args) => {
      // The founder refuses the mission while the batch is being written.
      m.status = "refused";
      return realInsert(...args);
    };
    return b;
  };
  out.stepsAfterWrite = await call({
    action: "steps", mission_id: m.id, claim_token: CLAIM,
    steps: [{ kind: "note", title: "one" }, { kind: "note", title: "two" }],
  });
}

{
  const ws = await fresh();
  seedRepository(ws.id, "acme/app");
  const m = seedMission(ws.id, {
    source: "cli", kind: "scan_queue", status: "running", repo: "acme/app",
    lease_holder: await digestClaimToken(CLAIM), leased_at: new Date().toISOString(), claim_count: 1,
  });
  heartbeatOnTheWire();
  client.rpc = ((wired) => async (name, params) => {
    if (name === "claim_mission_heartbeat") m.lease_holder = "claimdig:someone-else-entirely";
    return wired(name, params);
  })(client.rpc);
  const r = await call({
    action: "scan_result", mission_id: m.id, claim_token: CLAIM,
    map: { schema: "sessiontwin.company_map.v1", areas: [{ path: "src", files: 3 }] },
  });
  out.scanResult = { ...r, mapsWritten: dump("company_maps").length };
}

out.fetchCalls = fetchCalls;
console.log(JSON.stringify(out));
