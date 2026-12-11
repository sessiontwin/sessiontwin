/**
 * WHAT ONE `label_company_map` REQUEST CAN PUT ON THE PLATFORM'S KEY —
 * driven through the REAL `workspace/index.ts`, `Deno.serve` intercepted the
 * way every probe beside this one works, and `fetch` stubbed for
 * api.anthropic.com only, so every byte the lane sends is measured here and
 * nothing leaves the machine.
 *
 * The handler capped the COUNT of areas at 40 but not their strings, and
 * `callModelLane` sends whatever prompt it is handed: 40 caller-supplied
 * paths of 50 KB each put about 2 MB on the wire, billed to
 * SESSIONTWIN_ANTHROPIC_KEY (F192). A stored company map never carries an
 * area string longer than repo-scan's bound, so a longer one names no area
 * the user has.
 *
 * Prints one JSON object and exits 0. A throw is a HARNESS failure (exit 1),
 * which the calling suite treats as NOT_MEASURED, never a quiet pass.
 *
 *   deno run -A test/harness/supabase-plane/label-company-map-probe.mjs
 */
import { resetSupabaseFake, seedWorkspace } from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);

const wire = [];
globalThis.fetch = async (url, init) => {
  const u = String(url);
  if (!u.startsWith("https://api.anthropic.com/")) {
    throw new Error(`label-company-map-probe: unexpected real fetch — ${u}`);
  }
  const body = String(init?.body ?? "");
  wire.push(new TextEncoder().encode(body).length);
  let paths = [];
  try { paths = JSON.parse(JSON.parse(body).messages[0].content).map((a) => a.path); } catch { /* measured by bytes */ }
  return new Response(JSON.stringify({
    model: "claude-haiku-4-5-20251001",
    stop_reason: "end_turn",
    usage: { input_tokens: 100, output_tokens: 10 },
    content: [{ type: "text", text: JSON.stringify(paths.map((path) => ({ path, label: "Area" }))) }],
  }), { status: 200, headers: { "content-type": "application/json" } });
};

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=label-company-map-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");
Deno.env.set("SESSIONTWIN_ANTHROPIC_KEY", "sk-fake-probe");

resetSupabaseFake();
const OWNER = "founder@example.com";
const ws = seedWorkspace({ name: "Label Co", owner_email: OWNER, member_emails: [OWNER], plan: "founder" });

const call = async (body) => {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${OWNER}` },
    body: JSON.stringify(body ?? {}),
  }));
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { parsed = { unparsed: text.slice(0, 300) }; }
  return { status: res.status, body: parsed };
};

const measure = async (areas) => {
  const before = wire.length;
  const res = await call({ action: "label_company_map", workspace_id: ws.id, areas });
  const sent = wire.slice(before);
  return {
    status: res.status,
    ok: res.body?.ok ?? null,
    reason: res.body?.reason ?? null,
    error: typeof res.body?.error === "string" ? res.body.error.slice(0, 300) : null,
    labels: Array.isArray(res.body?.labels) ? res.body.labels.length : null,
    anthropic_calls: sent.length,
    bytes_on_wire: sent.reduce((a, b) => a + b, 0),
  };
};

const results = {};
results.hugePaths = await measure(Array.from({ length: 40 }, (_, i) => ({
  path: `${i}-` + "a".repeat(50_000), language: "ts", files: 1,
})));
results.hugeLanguage = await measure([{ path: "src", language: "x".repeat(50_000), files: 1 }]);
results.realMap = await measure([
  { path: "src", language: "TypeScript", files: 120 },
  { path: "supabase", language: "SQL", files: 40 },
  { path: "docs", language: null, files: 12 },
]);
results.fortyAtTheBound = await measure(Array.from({ length: 40 }, (_, i) => ({
  path: `${String(i).padStart(2, "0")}/` + "p".repeat(197), language: "l".repeat(200), files: 1,
})));

console.log(JSON.stringify(results));
