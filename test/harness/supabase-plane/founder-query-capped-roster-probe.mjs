/**
 * WHAT founder_query SAYS ABOUT HEADCOUNT WHEN THE ROSTER READ WAS CUT —
 * driven through the REAL `workspace/index.ts` with `Deno.serve` intercepted.
 *
 * WHY THIS EXISTS (audit F244, 2026-09-29). The live roster is read with a
 * cap + 1 probe (OS_BRIEF_CAPS.agents = 80), and `data_limits.agents_truncated`
 * measures the cut. The headcount and department arms of founder_query never
 * read it: with 81 live employees — 80 engineers hired first, then Legal — it
 * answered "80 hired" and listed Legal as not staffed.
 *
 *   deno run -A test/harness/supabase-plane/founder-query-capped-roster-probe.mjs
 */
import { resetSupabaseFake, seedAgent, seedWorkspace } from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);

globalThis.fetch = (...args) => { throw new Error(`founder-query-capped-roster-probe: unexpected real fetch — ${args[0]}`); };

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=founder-query-capped-roster-probe");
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

/** `engineers` live engineers hired first, then `legal` live Legal hires. */
async function company(engineers, legal) {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  const t0 = Date.parse("2026-09-01T00:00:00.000Z");
  let i = 0;
  const hire = (department_id) => {
    const at = new Date(t0 + (i++) * 60_000).toISOString();
    seedAgent(ws.id, { department_id, display_name: `${department_id}-${i}`, created_at: at, updated_at: at });
  };
  for (let n = 0; n < engineers; n++) hire("engineering");
  for (let n = 0; n < legal; n++) hire("legal");
  const ask = async (query) => {
    const r = await call({ action: "founder_query", workspace_id: ws.id, query });
    return { status: r.status, answer: r.body.answer ?? null, agents_truncated: r.body.data_limits?.agents_truncated ?? null };
  };
  return {
    headcount: await ask("headcount"),
    departments: await ask("which departments are not staffed"),
  };
}

const results = {
  exact80: await company(80, 0),
  cut81: await company(80, 1),
};
console.log(JSON.stringify(results));
