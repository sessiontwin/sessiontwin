/**
 * A HIRE WHOSE EXECUTOR IS NOT A CLI — does the first work land on the Mac's
 * queue?
 *
 * The machine queue is claimed by `morning` on their Mac, and a Mac runs only
 * the cli:// tools it has on PATH (morning/lib/executor-ready.js). A Social
 * employee's executor is `social://publisher` precisely so that "their Mac posts
 * to LinkedIn" is never implied. Driven through the REAL `hire_agent`
 * (workspace-probe-kit.mjs) with the Mac online and one registered repo:
 *
 *   · social  — the /os Hire panel's Social payload (no executor_uri, so the
 *               department default applies), with a first goal.
 *   · cli     — the same company, an Engineering hire on cli://claude-code:
 *               the control, which must still queue its first work.
 *
 * Prints one JSON object; a throw is a harness failure (exit 1).
 *
 *   deno run -A test/harness/supabase-plane/hire-cloud-executor-first-work-probe.mjs
 */
import { dump, resetSupabaseFake, seedRepository, seedTenantRow, seedWorkspace } from "./supabase-fake.js";
import { hashCliToken } from "../../../supabase/functions/_shared/cli-token.ts";
import { faultableClient, loadWorkspaceHandler, workspaceCaller } from "./workspace-probe-kit.mjs";

const handler = await loadWorkspaceHandler("hire-cloud-executor-first-work-probe");
faultableClient();
const call = workspaceCaller(handler);
const OWNER = "founder@example.com";

async function company() {
  resetSupabaseFake();
  const ws = seedWorkspace({
    owner_email: OWNER, member_emails: [OWNER], plan: "founder",
    cli_token_hash: await hashCliToken("stwin_hire_cloud_exec_0001"), cli_token_prefix: "stwin_hir",
  });
  seedRepository(ws.id, "acme/billing");
  seedTenantRow("environments", ws.id, {
    machine_fingerprint: "fp-live", label: "Mac", tools: ["claude-code"],
    last_seen_at: new Date().toISOString(), archived_at: null,
  });
  return ws;
}

async function hire(payload) {
  const ws = await company();
  const res = await call({ action: "hire_agent", workspace_id: ws.id, ...payload }, OWNER);
  return {
    status: res.status,
    executor: res.body.agent?.executor_uri ?? null,
    first_work: res.body.first_work ?? null,
    first_work_decision: res.body.first_work_decision ?? null,
    missions: dump("missions").map((m) => ({ kind: m.kind, executor: m.executor, repo: m.repo, status: m.status })),
    runs_used: dump("workspaces")[0]?.runs_used ?? null,
  };
}

console.log(JSON.stringify({
  social: await hire({
    display_name: "Sam", role_title: "Social lead", department_id: "social",
    primary_mission_goal: "Own Social mission", outcome_owner: true, hire_request_id: "hire-social-1",
  }),
  cli: await hire({
    display_name: "Ada", role_title: "Engineer", department_id: "engineering",
    primary_mission_goal: "Own Engineering mission", executor_uri: "cli://claude-code", hire_request_id: "hire-eng-1",
  }),
}));
