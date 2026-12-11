/**
 * ONE GITHUB REPOSITORY IS ONE NAME, WHATEVER ITS CASE — driven through the
 * REAL `workspace/index.ts` and `report/index.ts`, `Deno.serve` intercepted
 * the way every probe beside this one works.
 *
 * GitHub treats `Acme/WebApp` and `acme/webapp` as the same repository, and the
 * repository picker hands back GitHub's own spelling. Before this probe, three
 * readers disagreed about that: `register_repo` stored and looked up the name
 * as given, `company_map` and `report scan_result` lowercased only the side
 * they searched with, and `.eq` compared the two. So a repository registered
 * as `Acme/WebApp` was "not registered" to `company_map`, its scanned map was
 * refused 409 and thrown away, and registering `acme/webapp` later made a
 * second active row for the same repository — which `resolveMachineRepo`
 * then reads as "two repositories", and stops choosing one.
 *
 * The whole chain a founder walks, once, with a mixed-case name:
 *   register_repo "Acme/WebApp" → company_map → (the scan mission
 *   start_repo_scan would queue) → claim (scan: true) → scan_result
 *   → company_map → register_repo "acme/webapp".
 *
 * Prints one JSON object and exits 0. A throw is a HARNESS failure (exit 1),
 * which the calling suite treats as NOT_MEASURED, never a quiet pass.
 *
 *   deno run -A test/harness/supabase-plane/repo-name-case-probe.mjs
 */
import { resetSupabaseFake, seedWorkspace, createClient, dump } from "./supabase-fake.js";
import { hashCliToken } from "../../../supabase/functions/_shared/cli-token.ts";
import { COMPANY_MAP_SCHEMA } from "../../../supabase/functions/_shared/repo-scan.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);

globalThis.fetch = (...args) => {
  throw new Error(`repo-name-case-probe: unexpected real fetch — ${args[0]}`);
};

const H = new Map();
const realServe = Deno.serve;
for (const name of ["workspace", "report"]) {
  const captured = [];
  Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
  await import(new URL(`functions/${name}/index.ts`, ROOT).href + "?v=repo-name-case-probe");
  Deno.serve = realServe;
  if (!captured.length) throw new Error(`${name} never called Deno.serve`);
  H.set(name, captured[0]);
}

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

resetSupabaseFake();

const call = async (fn, body, bearer) => {
  const headers = { "content-type": "application/json" };
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  const res = await H.get(fn)(new Request(`http://fn/${fn}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body ?? {}),
  }));
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { parsed = { unparsed: text.slice(0, 300) }; }
  return { status: res.status, body: parsed };
};

const OWNER = "founder@example.com";
const ws = seedWorkspace({ name: "Case Co", owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
const CLI = "stwin_probe_repo_name_case";
ws.cli_token_hash = await hashCliToken(CLI);

const repoRows = () => dump("repositories")
  .filter((r) => r.workspace_id === ws.id)
  .map((r) => ({ full_name: r.full_name, status: r.status }));

const results = {};

results.register = await call("workspace", {
  action: "register_repo", workspace_id: ws.id, full_name: "Acme/WebApp",
}, OWNER);

results.mapBeforeScan = await call("workspace", {
  action: "company_map", workspace_id: ws.id, repo: "Acme/WebApp",
}, OWNER);

/* The scan mission is SEEDED, field for field the row `start_repo_scan`
 * inserts, not enqueued through it: that handler's same-day dedupe read is a
 * `.like()`, which `supabase-fake.js` does not implement (the gap
 * `a-read-that-failed-is-not-an-empty-company-executed.test.mjs` names). Its
 * `repo` is what `resolveMachineRepo` hands `start_repo_scan` for this
 * registration — the registered spelling — and the suite checks that
 * resolver directly. */
const SCAN_MISSION_ID = "11111111-2222-4333-8444-555555555555";
const scanRepo = results.register.body?.repository?.full_name || "Acme/WebApp";
await createClient().from("missions").insert({
  id: SCAN_MISSION_ID,
  workspace_id: ws.id,
  agent_id: null,
  environment_id: null,
  source: "cli",
  kind: "scan_queue",
  status: "running",
  title: `Scan ${scanRepo}`,
  goal: `Derive the company map of ${scanRepo} — deterministic local scan, no model`,
  repo: scanRepo,
  executor: "cli://scan",
  dedupe_key: `scan:${scanRepo}:probe`,
  done_when: null,
  summary: "Queued as repo scan",
});
const scanMissionId = dump("missions").some((m) => m.id === SCAN_MISSION_ID) ? SCAN_MISSION_ID : null;
results.scanMissionRepo = scanMissionId ? scanRepo : null;

results.claim = scanMissionId
  ? await call("report", {
    action: "claim", mission_id: scanMissionId, machine_id: "mac-one",
    repo: results.scanMissionRepo, scan: true, tools: ["cli://scan"],
  }, CLI)
  : null;
const claimToken = results.claim?.body?.claim_token || null;

results.scanResult = claimToken
  ? await call("report", {
    action: "scan_result", mission_id: scanMissionId, claim_token: claimToken,
    map: { schema: COMPANY_MAP_SCHEMA, areas: [{ path: "src", files: 3 }] },
  }, CLI)
  : null;
results.storedMaps = dump("company_maps").filter((m) => m.workspace_id === ws.id).length;

results.mapAfterScan = await call("workspace", {
  action: "company_map", workspace_id: ws.id, repo: "acme/webapp",
}, OWNER);

/* Only now the second spelling. Registered BEFORE the scan, a second row
 * spelled in lowercase is exactly what lets the lowercased scan_result lookup
 * find something — the duplicate would hide the refusal it is a symptom of. */
results.registerLowercase = await call("workspace", {
  action: "register_repo", workspace_id: ws.id, full_name: "acme/webapp",
}, OWNER);
results.rowsAfterBothSpellings = repoRows();

/* Keep the output small and structural: statuses and the fields asserted. */
const brief = (r) => r && ({
  status: r.status,
  error: r.body?.error ?? null,
  reason: r.body?.reason ?? null,
  ok: r.body?.ok ?? null,
  map_loaded: r.body?.map_loaded ?? null,
  already_registered: r.body?.already_registered ?? null,
  full_name: r.body?.repository?.full_name ?? null,
});

console.log(JSON.stringify({
  register: brief(results.register),
  mapBeforeScan: brief(results.mapBeforeScan),
  registerLowercase: brief(results.registerLowercase),
  rowsAfterBothSpellings: results.rowsAfterBothSpellings,
  scanSeeded: Boolean(scanMissionId),
  scanMissionRepo: results.scanMissionRepo,
  claim: brief(results.claim),
  claimed: Boolean(claimToken),
  scanResult: brief(results.scanResult),
  storedMaps: results.storedMaps,
  mapAfterScan: brief(results.mapAfterScan),
}));
