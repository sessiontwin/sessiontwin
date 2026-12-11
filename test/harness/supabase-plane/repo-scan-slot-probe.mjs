/**
 * "SCAN NOW" SCANS THE REPOSITORY IT NAMES — driven through the REAL
 * `workspace/index.ts`, `Deno.serve` intercepted the way every probe beside
 * this one works.
 *
 * `start_repo_scan` reads today's prior scans of a repository to decide
 * between "already queued" and a new slot. That read is a `.like()` on
 * `scan:<repo>:<day>%`, and `_` is a LIKE wildcard that a GitHub name may
 * carry (F92): with `acme/web-app` scanned today, "Scan now" on
 * `acme/web_app` matched the other repository's row and answered
 * idempotent with ITS mission id — `acme/web_app` was never scanned.
 *
 * And the answer "already queued" is only true of a scan that is still open
 * (F210): after today's scan FINISHED — completed, inconclusive, cancelled —
 * "Rescan" answered idempotent over it, the map screen said "already queued
 * today", and nothing was queued until UTC midnight.
 *
 * And that second press gives its run back: on a free workspace the
 * idempotent answer releases the run it reserved, so pressing twice spends
 * one run, not two (`release_mission_run` on the open-scan path).
 *
 * Prints one JSON object and exits 0. A throw is a HARNESS failure (exit 1),
 * which the calling suite treats as NOT_MEASURED, never a quiet pass.
 *
 *   deno run -A test/harness/supabase-plane/repo-scan-slot-probe.mjs
 */
import { resetSupabaseFake, seedWorkspace, createClient, dump } from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);

globalThis.fetch = (...args) => {
  throw new Error(`repo-scan-slot-probe: unexpected real fetch — ${args[0]}`);
};

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=repo-scan-slot-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

resetSupabaseFake();

const OWNER = "founder@example.com";
const call = async (body, owner = OWNER) => {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${owner}` },
    body: JSON.stringify(body ?? {}),
  }));
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { parsed = { unparsed: text.slice(0, 300) }; }
  return { status: res.status, body: parsed };
};

const missionsOf = (wsId) => dump("missions")
  .filter((m) => m.workspace_id === wsId)
  .map((m) => ({ id: m.id, repo: m.repo, status: m.status, dedupe_key: m.dedupe_key }));

const results = {};

/* F92 — two repositories whose names differ only where LIKE reads `_`. */
{
  const ws = seedWorkspace({ name: "Wildcard Co", owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  results.registerDash = await call({ action: "register_repo", workspace_id: ws.id, full_name: "acme/web-app" });
  results.registerUnderscore = await call({ action: "register_repo", workspace_id: ws.id, full_name: "acme/web_app" });
  results.scanDash = await call({ action: "start_repo_scan", workspace_id: ws.id, repo: "acme/web-app" });
  results.scanUnderscore = await call({ action: "start_repo_scan", workspace_id: ws.id, repo: "acme/web_app" });
  results.wildcardMissions = missionsOf(ws.id);
}

/* F210 — a second press while today's scan is open is one scan; a press
 * after it closed, whatever it closed as, is a new one. */
{
  /* Their own company: one owner email resolves to one workspace. */
  const owner = "rescan-founder@example.com";
  const ws = seedWorkspace({ name: "Rescan Co", owner_email: owner, member_emails: [owner], plan: "founder" });
  results.registerApi = await call({ action: "register_repo", workspace_id: ws.id, full_name: "acme/api" }, owner);
  results.scanOpen = await call({ action: "start_repo_scan", workspace_id: ws.id, repo: "acme/api" }, owner);
  results.scanWhileOpen = await call({ action: "start_repo_scan", workspace_id: ws.id, repo: "acme/api" }, owner);
  results.rescans = [];
  let previous = results.scanOpen.body?.mission_id;
  for (const closedAs of ["completed", "inconclusive", "cancelled"]) {
    await createClient().from("missions").update({ status: closedAs }).eq("id", previous);
    const rescan = await call({ action: "start_repo_scan", workspace_id: ws.id, repo: "acme/api" }, owner);
    const queued = missionsOf(ws.id).find((m) => m.id === rescan.body?.mission_id) || null;
    results.rescans.push({ closedAs, previous, rescan, queued });
    previous = rescan.body?.mission_id;
  }
  results.rescanMissions = missionsOf(ws.id);
}

/* The refund — a second press while today's scan is open answers
 * idempotent and gives back the run it reserved (`release_mission_run` on the
 * open-scan path). On a free workspace, where runs are counted against a cap
 * of three a month, a press that kept its reservation would spend a run on a
 * scan that was never queued. `runs_used` is read from the plane itself
 * before and after the second press. */
{
  const owner = "refund-founder@example.com";
  const ws = seedWorkspace({
    name: "Refund Co", owner_email: owner, member_emails: [owner],
    plan: "free", runs_limit: 3, runs_used: 0, runs_month_key: new Date().toISOString().slice(0, 7),
  });
  const runsUsed = () => dump("workspaces").find((w) => w.id === ws.id)?.runs_used ?? null;
  results.refundRegister = await call({ action: "register_repo", workspace_id: ws.id, full_name: "acme/refund" }, owner);
  results.refundRunsBeforeFirst = runsUsed();
  results.refundScanOpen = await call({ action: "start_repo_scan", workspace_id: ws.id, repo: "acme/refund" }, owner);
  results.refundRunsBeforeSecond = runsUsed();
  results.refundScanWhileOpen = await call({ action: "start_repo_scan", workspace_id: ws.id, repo: "acme/refund" }, owner);
  results.refundRunsAfterSecond = runsUsed();
  results.refundMissions = missionsOf(ws.id);
}

console.log(JSON.stringify(results));
