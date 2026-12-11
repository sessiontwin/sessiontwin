/**
 * DOES EVERY FINISHED MISSION LEAVE AN OUTCOME ROW — INCLUDING THE ONES NO
 * VERIFIER WILL EVER GRADE?
 *
 * `mission_outcomes` promises one row per finished mission. Its only
 * non-ABANDONED writer was `verify`, and only after `decideVerdictRow` passed.
 * So a machine mission that closed with no verifier step (verify answers 409),
 * and every scan (report relabels a scan's `verify` step, and no scan worker
 * calls verify), finished with no row — and the next brief's "how the earlier
 * missions on this repository ended" listed only the survivors.
 *
 * Real report + verify handlers on the fake plane. Prints one JSON object and
 * exits 0. A throw is a HARNESS failure.
 *
 *   deno run -A test/harness/supabase-plane/ungraded-outcome-probe.mjs
 */
import { resetSupabaseFake, seedWorkspace, seedRepository, seedMission, dump } from "./supabase-fake.js";
import { hashCliToken } from "../../../supabase/functions/_shared/cli-token.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);
globalThis.fetch = (...a) => { throw new Error(`ungraded-outcome-probe: unexpected fetch ${a[0]}`); };

const H = new Map();
const realServe = Deno.serve;
for (const name of ["report", "verify"]) {
  let captured = null;
  Deno.serve = (h) => { captured = h; return { finished: Promise.resolve() }; };
  await import(new URL(`functions/${name}/index.ts`, ROOT).href + "?v=ungraded-outcome-probe");
  if (!captured) throw new Error(`${name} never called Deno.serve`);
  H.set(name, captured);
}
Deno.serve = realServe;
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const call = async (fn, body, bearer) => {
  const res = await H.get(fn)(new Request(`http://fn/${fn}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
    body: JSON.stringify(body ?? {}),
  }));
  return { status: res.status, body: await res.json().catch(() => null) };
};

resetSupabaseFake();
const OWNER = "founder@example.com";
const CLI = "stwin_ungraded_outcome_probe";
const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder", cli_token_hash: await hashCliToken(CLI) });
seedRepository(ws.id, "acme/billing");
const HEAD = { keyed: true, head_hmac: "c".repeat(32), hash: "d".repeat(64), seq: 3, chain_length: 3, chain_ok: true };

async function runToClose(kind, steps, status, { verify = true } = {}) {
  const m = seedMission(ws.id, { kind, status: "running", claim_count: 0 });
  const c = await call("report", { action: "claim", mission_id: m.id, machine_id: "mac-one", repo: "acme/billing", tools: ["cli://claude-code"], scan: kind === "scan_queue" }, CLI);
  const tok = c.body?.claim_token;
  const s = await call("report", { action: "steps", mission_id: m.id, claim_token: tok, steps }, CLI);
  const cl = await call("report", { action: "close", mission_id: m.id, claim_token: tok, status, local_head: HEAD }, CLI);
  const v = verify ? await call("verify", { mission_id: m.id, local_head: HEAD }, CLI) : null;
  return {
    claim: c.status,
    steps: s.status,
    close: cl.status,
    closeOutcome: cl.body?.mission_outcome ?? null,
    verify: v ? { status: v.status, reason: v.body?.reason ?? null, outcome: v.body?.outcome_status ?? null } : null,
    outcomeRows: dump("mission_outcomes").filter((r) => r.mission_id === m.id).map((r) => r.verdict),
    missionStatus: dump("missions").find((x) => x.id === m.id)?.status ?? null,
  };
}

const results = {};
/* A machine mission whose run died before the verifier ran: closed "failed". */
results.machineFailedNoVerdict = await runToClose("machine_queue", [
  { kind: "plan", title: "run started" },
  { kind: "refuse", title: "Participant died · exit 1", payload: { stwin_type: "ParticipantDied" } },
], "failed");
/* A scan that finished. Scan workers do not call verify (morning run.js is
 * cloudVerify's only caller), so the probe does not either. */
results.scanCompleted = await runToClose("scan_queue", [
  { kind: "note", title: "mapped the repository" },
], "completed", { verify: false });
/* Control: a machine mission WITH a verifier step records the verifier's word. */
results.machineControlWithVerdict = await runToClose("machine_queue", [
  {
    kind: "verify", title: "Local verification failed",
    payload: {
      stwin_type: "VerificationVerdict", verifier: "independent-verifier", verdict: "FAIL",
      results: [{ id: "predicate:tests", status: "FAIL", judged: "deterministic" }],
    },
  },
], "failed");
results.allOutcomeRows = dump("mission_outcomes").length;
results.closedMissions = dump("missions").filter((m) => m.status !== "running").length;
console.log(JSON.stringify(results));
