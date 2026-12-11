/**
 * A REFUSED CLAIM-CAP TRANSITION IS NOT A LOST RACE — driven through the
 * REAL `workspace/index.ts` `advance` tick, `Deno.serve` intercepted exactly
 * as `stale-mission-probe.mjs` does.
 *
 * A PROBE: prints one JSON object of named results and exits 0 when every
 * call completed; a throw is a harness failure (exit 1), which the calling
 * test reads as NOT_MEASURED, never as a quiet pass.
 *
 *   deno run -A test/harness/supabase-plane/claim-cap-refused-probe.mjs
 *
 * One objective, one mission at the claim cap with its lease expired 20
 * minutes ago — the row `failClaimCapExhausted` exists to end. The missions
 * UPDATE is made to fail the way Postgres fails it under load (57014,
 * statement timeout, planted MARKER in the sentence); every READ of missions
 * still answers. Then the SAME row, with nothing failing, as the control.
 *
 *   refused  — the advance tick's skipped / blocked entries for the objective,
 *              the mission row read back, the stderr lines, the body text
 *   lostRace — the UPDATE answers no row and no error (another caller moved
 *              the row first): the one arm where "a worker got there first"
 *              is the true sentence
 *   control  — the same tick with nothing failing
 */
import {
  createClient, resetSupabaseFake, seedWorkspace, seedRepository, seedAgent, seedObjective, seedMission, dump,
} from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);
const MARKER = "tbl_secret_marker_capfail";

globalThis.fetch = (...args) => { throw new Error(`claim-cap-refused-probe: unexpected real fetch — ${args[0]}`); };

const realServe = Deno.serve;
const captured = [];
Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=claim-cap-refused-probe");
Deno.serve = realServe;
if (!captured.length) throw new Error("workspace never called Deno.serve");
const workspace = captured[0];

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const logged = [];
const realError = console.error;
const realLog = console.log;
console.error = (...args) => { logged.push(args.map(String).join(" ")); };

/* Only the missions UPDATE is touched; every read answers. "refuse" fails it,
 * "race" makes it match nothing, the way a caller that lost the race sees it. */
const client = createClient();
const realFrom = client.from;
let failUpdates = null; // null | "refuse" | "race"
const timeout = {
  code: "57014",
  message: `canceling statement due to statement timeout on relation "public.missions" ${MARKER}`,
  details: null,
  hint: null,
};
client.from = (name) => {
  const b = realFrom(name);
  if (name !== "missions" || !failUpdates) return b;
  const realUpdate = b.update;
  b.update = (patch) => {
    realUpdate(patch);
    const answer = { data: null, error: failUpdates === "refuse" ? timeout : null };
    b.maybeSingle = async () => answer;
    b.then = (ok, ko) => Promise.resolve(answer).then(ok, ko);
    return b;
  };
  return b;
};

const OWNER = "founder@example.com";
const MIN = 60 * 1000;
const ago = (ms) => new Date(Date.now() - ms).toISOString();

async function run(failing) {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  seedRepository(ws.id, "acme/billing");
  const agent = seedAgent(ws.id, { display_name: "Ada", executor_uri: "cli://claude-code", repo: "acme/billing" });
  const objective = seedObjective(ws.id, { statement: "Case capped", status: "executing" });
  const mission = seedMission(ws.id, {
    objective_id: objective.id, agent_id: agent.id,
    claim_count: 3, lease_holder: "claimdig:" + "a".repeat(64), leased_at: ago(20 * MIN), created_at: ago(75 * MIN),
  });
  const before = logged.length;
  failUpdates = failing;
  const res = await workspace(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${OWNER}` },
    body: JSON.stringify({ action: "advance" }),
  }));
  failUpdates = null;
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* the text is kept */ }
  const mine = (list) => (body?.[list] || []).filter((e) => e.objective_id === objective.id);
  const row = dump("missions").find((m) => m.id === mission.id) || null;
  return {
    status: res.status,
    text,
    skipped: mine("skipped"),
    blocked: mine("blocked"),
    mission_status: row?.status ?? null,
    outcomes: dump("mission_outcomes").filter((o) => o.mission_id === mission.id).length,
    log: logged.slice(before),
  };
}

const results = { marker: MARKER };
results.refused = await run("refuse");
results.lostRace = await run("race");
results.control = await run(null);

console.error = realError;
realLog(JSON.stringify(results));
