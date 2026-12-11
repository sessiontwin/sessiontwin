/**
 * IS `github_oauth_states` BOUNDED — AND IS EVERY GITHUB CODE EXCHANGE ONE
 * THE CAP ALLOWED?
 *
 * The retention migration (20260927150000) says of this table "Bounded by
 * construction — at most 5 open per company, expired rows reused rather than
 * deleted". The start cap counted only UNCONSUMED rows, and the callback
 * consumes the state before GitHub is asked, so a loop of start → callback
 * with any well-shaped junk code never met the cap: every cycle left a row
 * and spent one platform code exchange (audit F223). And the cap was
 * read-then-insert: starts fired together all read the count before any of
 * them wrote, so twelve concurrent starts left twelve live states against a
 * cap of five (audit F225).
 *
 * Drives the REAL `workspace/index.ts` (Deno.serve intercepted, the way
 * `workspace-handler-github-oauth-probe.mjs` beside it does). GitHub is a
 * fake that refuses every code and yields between calls, so concurrent
 * requests interleave the way network I/O does.
 *
 * Prints one JSON object and exits 0. A throw is a HARNESS failure (exit 1),
 * which the calling suite treats as NOT_MEASURED, never a quiet pass.
 *
 *   deno run -A test/harness/supabase-plane/workspace-handler-github-oauth-bound-probe.mjs
 */
import { resetSupabaseFake, seedWorkspace, dump } from "./supabase-fake.js";
import { GITHUB_OAUTH_MAX_LIVE_STATES } from "../../../supabase/functions/_shared/github-oauth-edge.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);

const CLIENT_ID = "Iv1.probeclientid";
const CLIENT_SECRET = "probe-client-secret-value";
let exchanges = 0;
globalThis.fetch = async (input, init = {}) => {
  const url = String(input);
  const method = String(init.method || "GET").toUpperCase();
  await new Promise((r) => setTimeout(r, 2));
  if (url === "https://github.com/login/oauth/access_token" && method === "POST") {
    exchanges += 1;
    return new Response(JSON.stringify({ error: "bad_verification_code" }), {
      status: 200, headers: { "content-type": "application/json" },
    });
  }
  throw new Error(`github-oauth-bound-probe: unexpected fetch — ${method} ${url}`);
};

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=github-oauth-bound-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");
Deno.env.set("SITE_URL", "https://sessiontwin.example/login");
Deno.env.set("GITHUB_CLIENT_ID", CLIENT_ID);
Deno.env.set("GITHUB_CLIENT_SECRET", CLIENT_SECRET);

const call = async (body, bearer) => {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
    body: JSON.stringify(body),
  }));
  let parsed = null;
  try { parsed = await res.json(); } catch { parsed = null; }
  return { status: res.status, reason: parsed?.reason ?? null, state: parsed?.state ?? null };
};
const start = (who, wsId) => call({ action: "github_oauth_start", workspace_id: wsId }, who);
const finish = (who, wsId, state, code) =>
  call({ action: "github_oauth_callback", workspace_id: wsId, state, code }, who);
const rowsOf = (wsId) => dump("github_oauth_states").filter((r) => r.workspace_id === wsId);

resetSupabaseFake();
const out = { cap: GITHUB_OAUTH_MAX_LIVE_STATES };

/* CYCLES — start then a callback with a junk (well-shaped) code, 40 times. */
{
  const OWNER = "cycles@example.com";
  const ws = seedWorkspace({ name: "Cycles", owner_email: OWNER, member_emails: [OWNER], plan: "free" });
  const before = exchanges;
  const outcomes = [];
  for (let i = 0; i < 40; i++) {
    const s = await start(OWNER, ws.id);
    if (s.status !== 200) { outcomes.push(`${s.status}:${s.reason}`); continue; }
    const f = await finish(OWNER, ws.id, s.state, `junkjunkjunk${String(i).padStart(4, "0")}`);
    outcomes.push(`200/${f.status}:${f.reason}`);
  }
  out.cycles = {
    attempts: 40,
    started: outcomes.filter((o) => o.startsWith("200/")).length,
    refused: outcomes.filter((o) => o.startsWith("429:")).map((o) => o.split(":")[1]),
    distinct: [...new Set(outcomes)],
    rows: rowsOf(ws.id).length,
    github_exchanges: exchanges - before,
  };
}

/* CONCURRENT — twelve starts by one owner at once, then one more after. */
{
  const OWNER = "burst@example.com";
  const ws = seedWorkspace({ name: "Burst", owner_email: OWNER, member_emails: [OWNER], plan: "free" });
  const burst = await Promise.all(Array.from({ length: 12 }, () => start(OWNER, ws.id)));
  const nowIso = new Date().toISOString();
  const live = rowsOf(ws.id).filter((r) => String(r.expires_at) >= nowIso);
  const okStates = burst.filter((r) => r.status === 200).map((r) => r.state);
  out.concurrent = {
    statuses: burst.map((r) => r.status),
    reasons: [...new Set(burst.filter((r) => r.status !== 200).map((r) => r.reason))],
    ok: okStates.length,
    live_rows: live.length,
    next_sequential: (await start(OWNER, ws.id)).status,
  };
}

console.log(JSON.stringify(out));
