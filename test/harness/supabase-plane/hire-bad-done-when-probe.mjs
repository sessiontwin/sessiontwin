/**
 * A HIRE REFUSED FOR ITS done_when — was anybody hired?
 *
 * `hire_agent` answers a bad `done_when` with 400 and no agent in the body, so
 * the caller (an API or MCP client) believes nobody was hired. Driven through
 * the REAL handler (workspace-probe-kit.mjs) on a free-plan company with the
 * Mac online: the refused call, the rows it left, and the corrected retry.
 *
 * Prints one JSON object; a throw is a harness failure (exit 1).
 *
 *   deno run -A test/harness/supabase-plane/hire-bad-done-when-probe.mjs
 */
import { dump, resetSupabaseFake, seedRepository, seedTenantRow, seedWorkspace } from "./supabase-fake.js";
import { hashCliToken } from "../../../supabase/functions/_shared/cli-token.ts";
import { faultableClient, loadWorkspaceHandler, workspaceCaller } from "./workspace-probe-kit.mjs";

const handler = await loadWorkspaceHandler("hire-bad-done-when-probe");
faultableClient();
const call = workspaceCaller(handler);
const OWNER = "founder@example.com";

resetSupabaseFake();
const ws = seedWorkspace({
  owner_email: OWNER, member_emails: [OWNER], plan: "free", runs_limit: 3,
  cli_token_hash: await hashCliToken("stwin_hire_bad_done_when_0001"), cli_token_prefix: "stwin_hir",
});
seedRepository(ws.id, "acme/billing");
seedTenantRow("environments", ws.id, {
  machine_fingerprint: "fp-live", label: "Mac", tools: ["claude-code"],
  last_seen_at: new Date().toISOString(), archived_at: null,
});

const hire = (done_when) => call({
  action: "hire_agent", workspace_id: ws.id, display_name: "Ada", department_id: "engineering",
  executor_uri: "cli://claude-code", first_work_goal: "fix login", done_when,
  template: {
    role: "engineer",
    standard: { title: "The engineer's standard of work", trigger: "before done", body: "Measure it." },
    skills: [],
  },
}, OWNER);

const first = await hire("npm test && rm -rf /");
const afterRefusal = {
  agents: dump("agents").length,
  skills: dump("skills").length,
  grants: dump("employee_skills").length,
  missions: dump("missions").length,
};
const retry = await hire("npm-test");

console.log(JSON.stringify({
  first_status: first.status,
  first_has_agent: Boolean(first.body.agent),
  first_error: typeof first.body.error === "string" ? first.body.error.slice(0, 120) : null,
  after_refusal: afterRefusal,
  retry_status: retry.status,
  retry_reason: retry.body.reason ?? null,
  retry_first_work: Boolean(retry.body.first_work?.mission_id),
  agents_after_retry: dump("agents").length,
}));
