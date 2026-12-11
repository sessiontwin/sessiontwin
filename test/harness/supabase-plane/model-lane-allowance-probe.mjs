/**
 * THE FREE PLAN'S MODEL-CALL ALLOWANCE — the three model-lane actions
 * (`route_question`, `compose_command`, `label_company_map`) driven through the
 * REAL `workspace/index.ts` (`Deno.serve` intercepted, the way every probe
 * beside this one works), with Anthropic stubbed by replacing `fetch` for
 * api.anthropic.com only and every call counted.
 *
 * Audit F229: nothing read the meter before a call, so a free-plan owner could
 * drive unbounded paid calls on the platform key. CTO decision: a free-plan
 * workspace gets `FREE_PLAN_MODEL_CALLS_PER_DAY` calls, counted from
 * `model_lane_calls`, refused with a plan-limit sentence; paid plans unchanged.
 *
 * Prints one JSON object and exits 0 when every call completed; a throw is a
 * HARNESS failure (exit 1), which the calling suite treats as NOT_MEASURED.
 *
 *   deno run -A test/harness/supabase-plane/model-lane-allowance-probe.mjs
 */
import { createClient, dump, resetSupabaseFake, seedTenantRow, seedWorkspace } from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);

let anthropicCalls = 0;
globalThis.fetch = async (url) => {
  const u = String(url);
  if (!u.startsWith("https://api.anthropic.com/")) throw new Error(`model-lane-allowance-probe: unexpected real fetch — ${u}`);
  anthropicCalls += 1;
  return new Response(JSON.stringify({
    model: "claude-haiku-4-5-20251001",
    stop_reason: "end_turn",
    usage: { input_tokens: 210, output_tokens: 9 },
    content: [{ type: "text", text: "none" }],
  }), { status: 200, headers: { "content-type": "application/json" } });
};

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=model-lane-allowance-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");
Deno.env.set("SESSIONTWIN_ANTHROPIC_KEY", "sk-fake-probe");

/* A meter read that fails, on demand — the one table this gate reads. */
const sr = createClient();
const realFrom = sr.from.bind(sr);
let meterReadFails = false;
const DB_DETAIL = "XX000 relation model_lane_calls: could not open file base/16384/2619";
sr.from = (table) => {
  if (!(meterReadFails && table === "model_lane_calls")) return realFrom(table);
  const failing = new Proxy({}, {
    get(_, prop) {
      if (prop === "then") {
        return (resolve) => resolve({ data: null, count: null, error: { message: DB_DETAIL, code: "XX000" } });
      }
      return () => failing;
    },
  });
  return failing;
};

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

const HOUR = 60 * 60 * 1000;
function company(plan, metered, ageMs = HOUR) {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan });
  const at = new Date(Date.now() - ageMs).toISOString();
  for (let i = 0; i < metered; i++) {
    seedTenantRow("model_lane_calls", ws.id, {
      lane_use: "routing", outcome: "ok", decision: "declined", input_tokens: 100, output_tokens: 2, created_at: at,
    });
  }
  return ws;
}

async function allThree(ws) {
  anthropicCalls = 0;
  const route = await call({ action: "route_question", workspace_id: ws.id, text: "why is it red" });
  const compose = await call({ action: "compose_command", workspace_id: ws.id, text: "grow signups" });
  const label = await call({ action: "label_company_map", workspace_id: ws.id, areas: [{ path: "src", files: 3 }] });
  const shape = (r) => ({ status: r.status, reason: r.body.reason ?? null, error: r.body.error ?? null, body_text: JSON.stringify(r.body) });
  return {
    route: shape(route),
    compose: shape(compose),
    label: shape(label),
    anthropic_calls: anthropicCalls,
    meter_rows: dump("model_lane_calls").filter((r) => r.workspace_id === ws.id).length,
  };
}

const out = {};
out.free_at_cap = await allThree(company("free", 200));
out.free_below_cap = await allThree(company("free", 197));
out.free_yesterday = await allThree(company("free", 200, 25 * HOUR));
out.pro_at_cap = await allThree(company("pro", 200));
meterReadFails = true;
out.free_unreadable = await allThree(company("free", 0));
out.pro_unreadable = await allThree(company("pro", 0));
meterReadFails = false;
out.db_detail = DB_DETAIL;

console.log(JSON.stringify(out));
