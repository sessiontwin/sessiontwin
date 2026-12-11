/**
 * A THROW BETWEEN THE RESERVE AND THE RELEASE HANDS THE RUN BACK (register W2).
 *
 * `reserve_mission_run` spends one of their runs before a mission row exists;
 * every door handed it back with a hand-written `release_mission_run` on each
 * failure branch, whose answer nobody read, and with no `finally` — so a throw
 * between the two kept the run for good (a third of a free month), and a
 * release that failed said nothing to anyone.
 *
 * Two layers, both executed:
 *
 *   helper   — `_shared/reserved-run.ts` imported directly and driven with a
 *              counting fake `sr`: a spent run is kept, a throw releases once
 *              and rethrows the original error, a failed or unanswered reserve
 *              runs nothing, and a release that errors or throws is written to
 *              the log. `null` when the module does not exist.
 *   doors    — the REAL `workspace/index.ts` (`Deno.serve` intercepted) on the
 *              supabase-fake, `founder_instruct` and `hire_agent` first work:
 *              control (the mission is created and the run stays spent), a
 *              missions insert that THROWS (the run must come back), and for
 *              founder_instruct an insert that fails while the release also
 *              fails (the failed release must reach the log).
 *
 * Prints one JSON object and exits 0 when every call completed; a throw is a
 * harness failure, which the calling test reads as NOT_MEASURED.
 *
 *   deno run -A test/harness/supabase-plane/reserved-run-probe.mjs
 */
import {
  createClient, resetSupabaseFake, seedWorkspace, seedRepository, seedAgent, dump,
} from "./supabase-fake.js";
import { hashCliToken } from "../../../supabase/functions/_shared/cli-token.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);
globalThis.fetch = (...args) => { throw new Error(`reserved-run-probe: unexpected real fetch — ${args[0]}`); };

/* ── helper layer ───────────────────────────────────────────────────────── */

let helperModule = null;
try {
  helperModule = await import(new URL("functions/_shared/reserved-run.ts", ROOT).href);
} catch (e) {
  if (!/Module not found|Cannot find module|No such file/i.test(String(e?.message))) throw e;
}

function countingClient({ reserve = "row", release = "row" } = {}) {
  const calls = { reserve: 0, release: 0 };
  return {
    calls,
    rpc: async (name) => {
      if (name === "reserve_mission_run") {
        calls.reserve += 1;
        if (reserve === "error") return { data: null, error: { code: "57014", message: "probe: statement timeout" } };
        if (reserve === "nulls") return { data: { id: null, plan: null }, error: null };
        return { data: { id: "ws-1", plan: "free", runs_used: 1 }, error: null };
      }
      if (name === "release_mission_run") {
        calls.release += 1;
        if (release === "error") return { data: null, error: { code: "08006", message: "probe: connection reset" } };
        if (release === "throw") throw new Error("probe: release threw");
        return { data: { id: "ws-1", runs_used: 0 }, error: null };
      }
      throw new Error(`reserved-run-probe: unexpected rpc ${name}`);
    },
  };
}

async function helperCase(opts, body) {
  const client = countingClient(opts);
  const log = [];
  const realError = console.error;
  console.error = (...a) => { log.push(a.map(String).join(" ")); };
  let outcome = null;
  let thrown = null;
  let ran = false;
  try {
    outcome = await helperModule.withReservedRun(client, "ws-1", "probe_site", async (run) => {
      ran = true;
      return await body(run);
    });
  } catch (e) {
    thrown = String(e?.message ?? e);
  } finally {
    console.error = realError;
  }
  return {
    status: outcome?.status ?? null,
    value: outcome?.status === "ran" ? outcome.value : null,
    ran,
    thrown,
    reserve_calls: client.calls.reserve,
    release_calls: client.calls.release,
    release_logged: log.some((l) => /probe_site/.test(l) && /release_mission_run/.test(l)),
  };
}

const helper = helperModule
  ? {
    spent: await helperCase({}, async (run) => { run.spend(); return "mission-1"; }),
    returned_unspent: await helperCase({}, async () => "idempotent"),
    thrown: await helperCase({}, async () => { throw new Error("probe: thrown between reserve and release"); }),
    thrown_after_spend: await helperCase({}, async (run) => { run.spend(); throw new Error("probe: thrown after the mission row"); }),
    reserve_error: await helperCase({ reserve: "error" }, async () => "never"),
    reserve_row_of_nulls: await helperCase({ reserve: "nulls" }, async () => "never"),
    release_error: await helperCase({ release: "error" }, async () => "unspent"),
    release_throws: await helperCase({ release: "throw" }, async () => { throw new Error("probe: the original fault"); }),
  }
  : null;

/* ── door layer: the real workspace handler ─────────────────────────────── */

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=reserved-run-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const sr = createClient();
const realFrom = sr.from;
const realRpc = sr.rpc;
let insertFault = null; // null | "throw" | "error"
let releaseFails = false;
const calls = { reserve: 0, release: 0 };
sr.from = (name) => {
  const b = realFrom(name);
  if (name !== "missions" || !insertFault) return b;
  const realInsert = b.insert.bind(b);
  b.insert = (...args) => {
    if (insertFault === "throw") throw new Error("probe: thrown between reserve and release");
    const q = realInsert(...args);
    const fail = { data: null, error: { code: "XX000", message: "probe: missions insert failed" } };
    q.select = () => q;
    q.maybeSingle = async () => fail;
    q.single = async () => fail;
    q.then = (ok, ko) => Promise.resolve(fail).then(ok, ko);
    return q;
  };
  return b;
};
sr.rpc = (name, params) => {
  if (name === "reserve_mission_run") calls.reserve += 1;
  if (name === "release_mission_run") {
    calls.release += 1;
    if (releaseFails) return Promise.resolve({ data: null, error: { code: "08006", message: "probe: connection reset" } });
  }
  return realRpc(name, params);
};

const OWNER = "founder@example.com";
const REPO = "acme/billing";

let ws, agent;
/* A free company with three runs: the one a leak keeps is a third of them
 * month. hire_agent is driven with no employee yet, so the free seat is open
 * and the first work reaches the reserve. */
async function fresh({ employee = true } = {}) {
  resetSupabaseFake();
  ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "free", runs_limit: 3, runs_used: 0,
    runs_month_key: new Date().toISOString().slice(0, 7),
    // A linked Mac: hire's first work is queued only for a CLI that exists.
    cli_token_hash: await hashCliToken("stwin_reserved_run_probe_0001"),
  });
  seedRepository(ws.id, REPO);
  agent = employee ? seedAgent(ws.id, { display_name: "Ada", executor_uri: "cli://claude-code", repo: REPO }) : null;
  await sr.from("environments").insert({
    workspace_id: ws.id, label: "mac", tools: ["claude-code"],
    last_seen_at: new Date().toISOString(), machine_fingerprint: "f".repeat(32),
  });
}

const DOORS = {
  founder_instruct: () => ({ action: "founder_instruct", instruction: "Add a health check to the billing service", agent_id: agent.id }),
  hire_agent: () => ({
    action: "hire_agent", display_name: "Bob", repo: REPO,
    enqueue_first_work: true, first_work_goal: "Add a health check to the billing service",
  }),
};

async function door(name, { fault = null, release = false } = {}) {
  await fresh({ employee: name !== "hire_agent" });
  calls.reserve = 0;
  calls.release = 0;
  const missionsBefore = dump("missions").length;
  const log = [];
  const realError = console.error;
  console.error = (...a) => { log.push(a.map(String).join(" ")); };
  insertFault = fault;
  releaseFails = release;
  let res;
  try {
    res = await handler(new Request("http://fn/workspace", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${OWNER}` },
      body: JSON.stringify({ workspace_id: ws.id, ...DOORS[name]() }),
    }));
  } finally {
    insertFault = null;
    releaseFails = false;
    console.error = realError;
  }
  const body = await res.json().catch(() => null);
  return {
    status: res.status,
    reserve_calls: calls.reserve,
    release_calls: calls.release,
    runs_used: Number(dump("workspaces").find((w) => w.id === ws.id)?.runs_used ?? NaN),
    missions_created: dump("missions").length - missionsBefore,
    first_work: name === "hire_agent" ? Boolean(body?.first_work?.mission_id) : undefined,
    release_logged: log.some((l) => /release_mission_run/.test(l)),
  };
}

console.log(JSON.stringify({
  helper,
  founder_instruct: {
    control: await door("founder_instruct"),
    insert_throws: await door("founder_instruct", { fault: "throw" }),
    insert_fails_release_fails: await door("founder_instruct", { fault: "error", release: true }),
  },
  hire_agent: {
    control: await door("hire_agent"),
    insert_throws: await door("hire_agent", { fault: "throw" }),
  },
}));
