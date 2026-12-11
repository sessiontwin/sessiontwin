/**
 * A ROLLED-BACK employee_create, AND THE RETRY IT PRESCRIBES — driven through
 * the REAL `workspace/index.ts` with `Deno.serve` intercepted and ONE write
 * made to fail: the commit flip (`agents` → active/ready).
 *
 * WHY THIS EXISTS (audit F3, 2026-09-29). The compensating pass retired every
 * skill the call had created, and the rollback's `next` said "Fix the cause
 * and call employee_create again" — which then answered 409 `skill_retired`
 * for the very skill the rollback retired. One transient fault stripped that
 * department's standard of work from every later hire.
 *
 *   deno run -A test/harness/supabase-plane/employee-create-rollback-retry-probe.mjs
 */
import { createClient, dump, resetSupabaseFake, seedWorkspace } from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);

globalThis.fetch = (...args) => { throw new Error(`employee-create-rollback-retry-probe: unexpected real fetch — ${args[0]}`); };

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=employee-create-rollback-retry-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const logged = [];
const realError = console.error;
const realLog = console.log;
console.error = (...args) => { logged.push(args.map(String).join(" ")); };

/* Fail the next `agents` UPDATE that sets `status: "active"` — the commit flip. */
const client = createClient();
const realFrom = client.from;
let failCommit = false;
client.from = (name) => {
  const b = realFrom(name);
  if (name !== "agents") return b;
  const update = b.update;
  b.update = (patch) => {
    const out = update.call(b, patch);
    if (failCommit && patch?.status === "active") {
      failCommit = false;
      b.maybeSingle = async () => ({ data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } });
    }
    return out;
  };
  return b;
};

const OWNER = "founder@example.com";
const call = async (body) => {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${OWNER}` },
    body: JSON.stringify(body),
  }));
  return { status: res.status, body: await res.json().catch(() => ({})) };
};

const template = {
  role: "engineer",
  standard: {
    title: "The engineer's standard of work",
    trigger: "before declaring any coding mission done",
    body: "Read the law first. Every claim is either measured or says NOT_MEASURED.",
  },
  skills: [],
};

resetSupabaseFake();
const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
const create = (name) => call({
  action: "employee_create", workspace_id: ws.id, display_name: name, department_id: "engineering", template,
});

failCommit = true;
const first = await create("Dana");
const skillsAfterRollback = dump("skills").map((s) => ({ slug: s.slug, status: s.status }));
const retry = await create("Dana");
const agentsAfter = dump("agents").map((a) => ({ display_name: a.display_name, status: a.status, hire_phase: a.hire_phase }));

console.error = realError;
realLog(JSON.stringify({
  first: { status: first.status, reason: first.body.reason ?? null, next: first.body.next ?? null, left_in_place: first.body.left_in_place ?? null },
  skillsAfterRollback,
  retry: { status: retry.status, reason: retry.body.reason ?? null, error: retry.body.error ?? null },
  agentsAfter,
}));
