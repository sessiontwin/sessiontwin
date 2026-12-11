/**
 * A REPOSITORY REGISTERED 41ST IS STILL REGISTERED — driven through the REAL
 * `workspace/index.ts`, `Deno.serve` intercepted the way every probe beside
 * this one works.
 *
 * The "is this repository registered" read was an unordered `.limit(40)`
 * (`loadActiveRepositories`, and its copy in `schedules_due`), and every
 * consumer decided ABSENCE from it. With 41 active repositories the 41st was
 * "repository not registered for this workspace" to start_machine_mission,
 * and schedules_due spent their standing instruction on it as
 * `schedule_repo_unregistered` (F199).
 *
 * Seeds N active repositories and asks for work on the LAST one registered.
 * Prints one JSON line and exits 0. A throw is a HARNESS failure (exit 1).
 *
 *   deno run -A test/harness/supabase-plane/registered-repo-past-forty-probe.mjs
 */
import {
  resetSupabaseFake, seedWorkspace, seedRepository, seedAgent, dump, createClient,
} from "./supabase-fake.js";
import { hashCliToken } from "../../../supabase/functions/_shared/cli-token.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);
globalThis.fetch = (...args) => {
  throw new Error(`registered-repo-past-forty-probe: unexpected real fetch — ${args[0]}`);
};

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=registered-repo-past-forty-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const OWNER = "founder@example.com";
const CLI = "stwin_probe_registered_repo_past_forty";
const call = async (body, bearer) => {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
    body: JSON.stringify(body),
  }));
  return { status: res.status, body: await res.json() };
};

async function scenario(nRepos) {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  ws.cli_token_hash = await hashCliToken(CLI);
  for (let i = 0; i < nRepos; i++) seedRepository(ws.id, `acme/r${String(i).padStart(2, "0")}`);
  const newest = `acme/r${String(nRepos - 1).padStart(2, "0")}`;
  const agent = seedAgent(ws.id, { display_name: "Ada", executor_uri: "cli://claude-code", repo: newest });

  const start = await call({
    action: "start_machine_mission", workspace_id: ws.id, goal: "Fix the build", repo: newest, agent_id: agent.id,
  }, OWNER);

  /* A standing instruction on the same repo, due one minute ago. */
  const dueIso = new Date(Date.now() - 60_000).toISOString();
  const sched = {
    id: crypto.randomUUID(), workspace_id: ws.id, active: true, goal: "Morning dependency check",
    repo: newest, agent_id: null, executor: "cli://claude-code", done_when: null,
    hour: 9, minute: 0, weekday: null, timezone: "UTC", next_due_at: dueIso,
    created_at: dueIso, updated_at: dueIso,
  };
  const sr = createClient();
  await sr.from("scheduled_instructions").insert(sched);
  const due = await call({ action: "schedules_due", workspace_id: ws.id }, CLI);
  const schedAfter = dump("scheduled_instructions").find((r) => r.id === sched.id);

  return {
    repos: nRepos,
    repo_asked: newest,
    start_machine_mission: { status: start.status, error: start.body?.error ?? null, mission_id: start.body?.mission_id ?? null },
    schedules_due: {
      status: due.status,
      results: due.body?.results ?? due.body,
      next_due_at_before: dueIso,
      next_due_at_after: schedAfter?.next_due_at ?? null,
      occurrence_spent: schedAfter?.next_due_at !== dueIso,
      missions_created: dump("missions").filter((m) => String(m.goal).includes("dependency")).length,
    },
  };
}

console.log(JSON.stringify({ control_40: await scenario(40), repos_41: await scenario(41) }));
