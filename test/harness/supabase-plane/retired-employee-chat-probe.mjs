/**
 * A RETIRED EMPLOYEE'S CHAT — read through the REAL `workspace/index.ts`, and
 * the Verdict line written through the real `_shared/employee-chat.ts`, both
 * against the fake client.
 *
 * WHY THIS EXISTS (audit F14, 2026-09-29). `retire_agent` says "the row, its
 * missions, chat and grants stay on the record", but `resolveWorkspaceAgent`
 * refused every chat call for an archived agent with 400 "agent is not
 * active": their history became unreadable, and a mission that finished after
 * the retire lost its Verdict line (verify ignores the failure).
 *
 *   deno run -A test/harness/supabase-plane/retired-employee-chat-probe.mjs
 */
import { createClient, dump, resetSupabaseFake, seedAgent, seedMission, seedTenantRow, seedWorkspace } from "./supabase-fake.js";
import { appendStoredVerdictChat } from "../../../supabase/functions/_shared/employee-chat.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);

globalThis.fetch = (...args) => { throw new Error(`retired-employee-chat-probe: unexpected real fetch — ${args[0]}`); };

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=retired-employee-chat-probe");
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
  return { status: res.status, body: await res.json().catch(() => ({})) };
};

async function world(status) {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  const agent = seedAgent(ws.id, { display_name: "Dana", status });
  seedTenantRow("employee_chat_messages", ws.id, {
    agent_id: agent.id, role: "founder", text: "Ship the release notes", cite: "Chat · founder", status: "recorded",
  });
  const mission = seedMission(ws.id, { agent_id: agent.id, status: "completed" });
  const list = await call({ action: "employee_chat_list", workspace_id: ws.id, agent_id: agent.id });
  const append = await call({ action: "employee_chat_append", workspace_id: ws.id, agent_id: agent.id, text: "Are you there?" });
  const before = dump("employee_chat_messages").length;
  const verdictLine = await appendStoredVerdictChat(createClient(), {
    workspace: ws, mission, stored: { verdict: "PASS", passed: true },
  });
  const systemRows = dump("employee_chat_messages").filter((m) => m.role === "system");
  return {
    list: { status: list.status, error: list.body.error ?? null, messages: Array.isArray(list.body.messages) ? list.body.messages.length : null },
    append: { status: append.status, error: append.body.error ?? null },
    verdictLine: { ok: verdictLine.ok === true, error: verdictLine.error ?? null, rowsWritten: dump("employee_chat_messages").length - before, systemRows: systemRows.length },
  };
}

console.log(JSON.stringify({ active: await world("active"), archived: await world("archived") }));
