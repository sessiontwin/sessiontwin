/**
 * `advance` STARTS ITS INDEPENDENT HEAD READS TOGETHER, AND SAYS WHERE ITS TIME
 * WENT (LOG-1).
 *
 * Measured live 2026-09-29 19:10Z: a 15.9 s tick whose PostgREST calls each
 * took ~50–160 ms of database time but arrived ~0.7–1.0 s apart, ~23 of them
 * one after another. The head of the tick — the objective ids, the fold's
 * employees, the live employees, the brain's missions, the billing card and
 * their rule set — are six reads that depend on nothing but the workspace id,
 * and each waited for the one before it. On a tick where every round trip
 * costs most of a second, six serial trips are six of those seconds.
 *
 * Each read of the fake client is delayed by one timer tick so that "in
 * flight at the same time" is observable, and every read's start and end is
 * recorded. `head_overlap` is how many of the head reads (agents, missions,
 * approvals, policies) STARTED before the objective-ids read FINISHED — 0 when
 * they are serial. `phase_line` is the tick's phase-timing log line, captured
 * from console.log.
 *
 * Prints one JSON object and exits 0; a throw is a harness failure, which the
 * calling test reads as NOT_MEASURED.
 *
 *   deno run -A test/harness/supabase-plane/advance-head-reads-probe.mjs
 */
import {
  createClient, resetSupabaseFake, seedWorkspace, seedRepository, seedAgent, seedObjective, dump,
} from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);
globalThis.fetch = (...args) => { throw new Error(`advance-head-reads-probe: unexpected real fetch — ${args[0]}`); };

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=advance-head-reads-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const events = [];
let seq = 0;
let recording = false;
const sr = createClient();
const realFrom = sr.from;
sr.from = (name) => {
  const b = realFrom(name);
  const realThen = b.then;
  b.then = (ok, ko) => {
    if (!recording) return realThen.call(b, ok, ko);
    const id = ++seq;
    events.push({ table: name, ev: "start", id });
    return new Promise((r) => setTimeout(r, 2))
      .then(() => realThen.call(b, (v) => { events.push({ table: name, ev: "end", id }); return v; }))
      .then(ok, ko);
  };
  return b;
};

const lines = [];
const realLog = console.log;
console.log = (...args) => { lines.push(args.map(String).join(" ")); };

const OWNER = "founder@example.com";
resetSupabaseFake();
const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder", runs_used: 0 });
seedRepository(ws.id, "acme/billing");
const agent = seedAgent(ws.id, { display_name: "Ada", executor_uri: "cli://claude-code", repo: "acme/billing" });
seedObjective(ws.id, { statement: "Ship the billing health check", status: "open", owner_agent_id: agent.id });

recording = true;
const res = await handler(new Request("http://fn/workspace", {
  method: "POST",
  headers: { "content-type": "application/json", authorization: `Bearer ${OWNER}` },
  body: JSON.stringify({ action: "advance", workspace_id: ws.id }),
}));
const body = await res.json();
recording = false;
console.log = realLog;

const firstObjectives = events.find((e) => e.table === "objectives" && e.ev === "start");
const firstObjectivesEnd = firstObjectives
  ? events.findIndex((e) => e.ev === "end" && e.id === firstObjectives.id)
  : -1;
const HEAD_TABLES = new Set(["agents", "missions", "approvals", "policies"]);
const startedBefore = firstObjectivesEnd < 0 ? [] : events.slice(0, firstObjectivesEnd)
  .filter((e) => e.ev === "start" && HEAD_TABLES.has(e.table)).map((e) => e.table);

const phaseLine = lines.map((l) => { try { return JSON.parse(l); } catch { return null; } })
  .find((o) => o && o.fn === "workspace" && o.timing === "advance") || null;

console.log(JSON.stringify({
  status: res.status,
  advanced: (body.advanced || []).length,
  missions_created: dump("missions").length,
  head_overlap: startedBefore.length,
  head_started_before_objectives_ended: startedBefore,
  phase_line: phaseLine,
}));
