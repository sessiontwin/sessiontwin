/**
 * WHAT A HIRE SAYS IT CARRIES — `hire_agent` and `employee_create` driven with
 * a shipped department template through the REAL `workspace/index.ts`
 * (`Deno.serve` intercepted, the way every probe beside this one works).
 *
 * Audit F35: the worker writes the role standard and only the task skills that
 * fit its own budget, and the hire answered "skills_granted: 5" for an employee
 * that carried two. This prints what each action answered about the bundle.
 *
 * Prints one JSON object and exits 0 when every call completed; a throw is a
 * HARNESS failure (exit 1), which the calling suite treats as NOT_MEASURED.
 *
 *   deno run -A test/harness/supabase-plane/hire-skills-carried-probe.mjs
 */
import { resetSupabaseFake, seedWorkspace } from "./supabase-fake.js";
import { DEPARTMENT_TEMPLATES } from "../../../src/lib/department-templates.js";

const ROOT = new URL("../../../supabase/", import.meta.url);

globalThis.fetch = (...args) => { throw new Error(`hire-skills-carried-probe: unexpected real fetch — ${args[0]}`); };

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=hire-skills-carried-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const OWNER = "founder@example.com";
const call = async (body) => {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${OWNER}` },
    body: JSON.stringify(body),
  }));
  let parsed = null;
  try { parsed = await res.json(); } catch { parsed = null; }
  return { status: res.status, body: parsed || {} };
};

const template = DEPARTMENT_TEMPLATES.engineering;
const bundle = [`${template.role}-standard`, ...template.skills.map((s) => s.slug)];
const out = { bundle };

resetSupabaseFake();
const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
const hired = await call({
  action: "hire_agent", workspace_id: ws.id, display_name: "Ada", department_id: "engineering",
  executor_uri: "cli://claude-code", template,
});
out.hire_agent = {
  status: hired.status,
  skills_granted: hired.body.skills_granted ?? null,
  skills_failed: hired.body.skills_failed ?? null,
};

resetSupabaseFake();
const ws2 = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
const created = await call({
  action: "employee_create", workspace_id: ws2.id, display_name: "Ada", department_id: "engineering",
  executor_uri: "cli://claude-code", template,
});
out.employee_create = {
  status: created.status,
  error: created.body.error ?? null,
  bundle: created.body.bundle ?? null,
};

console.log(JSON.stringify(out));
