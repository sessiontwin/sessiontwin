/**
 * A TEMPLATED HIRE WHOSE SKILLS READ FAILS — what the founder is told.
 *
 * `hire_agent` with a `template` reads the company's existing skills before it
 * grants the bundle. When that read fails the employee is still hired and
 * `skills_failed` names why nothing was granted. That line is printed to them
 * on /formation ("· Not carried — …"), so it may carry this repository's
 * sentence and never the database's.
 *
 * Driven through the REAL handler (workspace-probe-kit.mjs); the skills read
 * fails in PostgREST's shape with a planted marker. Prints one JSON object;
 * a throw is a harness failure (exit 1), never a pass.
 *
 *   deno run -A test/harness/supabase-plane/hire-bundle-read-failure-probe.mjs
 */
import { resetSupabaseFake, seedWorkspace } from "./supabase-fake.js";
import { faultableClient, loadWorkspaceHandler, workspaceCaller } from "./workspace-probe-kit.mjs";

const handler = await loadWorkspaceHandler("hire-bundle-read-failure-probe");
const { setFaults } = faultableClient();
const call = workspaceCaller(handler);

const OWNER = "founder@example.com";
const MARKER = "permission denied for table skills (public.skills, role authenticator)";
const TEMPLATE = {
  role: "engineer",
  standard: {
    title: "The engineer's standard of work",
    trigger: "before declaring any coding mission done",
    body: "Read the law first. Every claim is either measured or says NOT_MEASURED.",
  },
  skills: [{ slug: "a-task-skill", title: "t", trigger: "when asked", body: "do the thing" }],
};

async function hire(failing) {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  setFaults(failing ? [{ table: "skills", op: "select", message: MARKER, times: 1 }] : []);
  const res = await call({
    action: "hire_agent", workspace_id: ws.id, display_name: "Ada",
    department_id: "engineering", auto_dispatch: false, template: TEMPLATE,
  }, OWNER);
  setFaults([]);
  return {
    status: res.status,
    hired: Boolean(res.body.agent?.id),
    skills_granted: res.body.skills_granted ?? null,
    skills_failed: res.body.skills_failed ?? null,
    marker_in_body: res.text.includes("public.skills") || res.text.includes("role authenticator"),
    marker_in_log: res.log.some((l) => l.includes("public.skills")),
  };
}

console.log(JSON.stringify({ control: await hire(false), failed: await hire(true) }));
