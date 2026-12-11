/**
 * REPORT `start` FINDS THE REPOSITORY, WHATEVER ITS CASE — driven through the
 * REAL `workspace/index.ts` (register_repo) and `report/index.ts` (start),
 * `Deno.serve` intercepted the way every probe beside this one works.
 *
 * `morning run` lowercases the repository it sends (`morning/lib/repo.js`),
 * while `register_repo` keeps GitHub's own spelling. `start` compared the two
 * with `.eq("full_name", repo)`, so a repository registered as `Acme/WebApp`
 * was "not registered" to the very first mission a founder ran on it.
 *
 * Scenarios, each on its own fresh workspace:
 *   lower      register "Acme/WebApp", start repo "acme/webapp" over the CLI token
 *   exact      register "Acme/WebApp", start repo "Acme/WebApp"
 *   unknown    register "Acme/WebApp", start repo "acme/other" — still refused
 *   archived   only an archived "Beta/Thing" row, start "beta/thing" — still refused
 *   both       archived "Gamma/Lib" + active "gamma/lib", start "Gamma/Lib" — the active row
 *   foreign    "Other/Repo" registered in ANOTHER workspace, start "other/repo" — refused
 *
 * Prints one JSON object and exits 0. A throw is a HARNESS failure (exit 1),
 * which the calling suite treats as NOT_MEASURED, never a quiet pass.
 *
 *   deno run -A test/harness/supabase-plane/report-start-repo-case-probe.mjs
 */
import { resetSupabaseFake, seedWorkspace, seedRepository, dump } from "./supabase-fake.js";
import { hashCliToken } from "../../../supabase/functions/_shared/cli-token.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);

let fetchCalls = 0;
globalThis.fetch = (...args) => {
  fetchCalls += 1;
  throw new Error(`report-start-repo-case-probe: unexpected real fetch — ${args[0]}`);
};

const H = new Map();
const realServe = Deno.serve;
for (const name of ["workspace", "report"]) {
  const captured = [];
  Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
  await import(new URL(`functions/${name}/index.ts`, ROOT).href + "?v=report-start-repo-case-probe");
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
const CLI = "stwin_probe_report_start_repo_case";

async function fresh() {
  resetSupabaseFake();
  const ws = seedWorkspace({ name: "Case Co", owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  ws.cli_token_hash = await hashCliToken(CLI);
  return ws;
}

const missionRow = (id) => {
  const m = dump("missions").find((r) => r.id === id);
  return m ? { repo: m.repo, status: m.status, workspace_id: m.workspace_id } : null;
};

const brief = (r) => r && ({
  status: r.status,
  ok: r.body?.ok ?? null,
  error: r.body?.error ?? null,
  reason: r.body?.reason ?? null,
  repo_allowed: r.body?.repo_allowed ?? null,
  mission_id: r.body?.mission_id ?? null,
  route_repo: r.body?.route?.repo ?? null,
});

async function startOn(ws, repo) {
  const res = await call("report", { action: "start", goal: "Make the failing suite pass", repo }, CLI);
  return {
    ...brief(res),
    mission: res.body?.mission_id ? missionRow(res.body.mission_id) : null,
    missionsInWorkspace: dump("missions").filter((m) => m.workspace_id === ws.id).length,
    runsUsed: dump("workspaces").find((w) => w.id === ws.id)?.runs_used ?? null,
  };
}

const results = { scenarios: {} };

{
  const ws = await fresh();
  const register = await call("workspace", {
    action: "register_repo", workspace_id: ws.id, full_name: "Acme/WebApp",
  }, OWNER);
  results.scenarios.lower = {
    register: { status: register.status, full_name: register.body?.repository?.full_name ?? null },
    start: await startOn(ws, "acme/webapp"),
  };
}

{
  const ws = await fresh();
  const register = await call("workspace", {
    action: "register_repo", workspace_id: ws.id, full_name: "Acme/WebApp",
  }, OWNER);
  results.scenarios.exact = {
    register: { status: register.status, full_name: register.body?.repository?.full_name ?? null },
    start: await startOn(ws, "Acme/WebApp"),
  };
}

{
  const ws = await fresh();
  const register = await call("workspace", {
    action: "register_repo", workspace_id: ws.id, full_name: "Acme/WebApp",
  }, OWNER);
  results.scenarios.unknown = {
    register: { status: register.status, full_name: register.body?.repository?.full_name ?? null },
    start: await startOn(ws, "acme/other"),
  };
}

{
  const ws = await fresh();
  seedRepository(ws.id, "Beta/Thing", { status: "archived" });
  results.scenarios.archived = { start: await startOn(ws, "beta/thing") };
}

{
  const ws = await fresh();
  seedRepository(ws.id, "Gamma/Lib", { status: "archived" });
  seedRepository(ws.id, "gamma/lib", { status: "active" });
  results.scenarios.both = { start: await startOn(ws, "Gamma/Lib") };
}

{
  const ws = await fresh();
  const other = seedWorkspace({ name: "Other Co", owner_email: "other@example.com", member_emails: ["other@example.com"] });
  seedRepository(other.id, "Other/Repo", { status: "active" });
  results.scenarios.foreign = { start: await startOn(ws, "other/repo") };
}

results.fetchCalls = fetchCalls;
console.log(JSON.stringify(results));
