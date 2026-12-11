/**
 * WHAT DOES THE TWIN SAY ABOUT MODEL CALLS IT READ THROUGH A CAPPED WINDOW?
 *
 * `advance` folds `model_lane_calls` into `state.inference` — the numbers
 * TwinView prints through `inferenceLine`. The read is capped at
 * TWIN_INFERENCE_CAP rows, so past the cap the count is a window, not a
 * total, and the snapshot must say so (audit F231). And a row whose tokens
 * are null (a timeout, a 5xx — NOT_MEASURED) is not a free call: `Number(null)`
 * is 0, so coercing before checking turned "unmeasured" into "0 tokens"
 * (audit F230).
 *
 * Driven through the REAL `workspace/index.ts` with `Deno.serve` intercepted,
 * the same way `workspace-handler-admit-past-declined-probe.mjs` beside it is.
 *
 * Scenarios, each one advance tick on a fresh workspace:
 *
 *   control — 3 measured rows. Under the cap: an exact count.
 *   capped  — TWIN_INFERENCE_CAP + 100 measured rows. The 100 OLDEST carry
 *     1000 input tokens each, the newest TWIN_INFERENCE_CAP carry 100 each, so
 *     the token sum shows which rows the window held.
 *   unmeasured — 3 rows that timed out or answered 5xx, tokens null.
 *   mixed      — 2 measured rows (100 in / 2 out each) and 1 unmeasured one.
 *
 * Prints one JSON object and exits 0. A throw is a HARNESS failure (exit 1),
 * which the calling Node suite must treat as NOT_MEASURED, never a pass.
 *
 *   deno run -A test/harness/supabase-plane/workspace-handler-twin-inference-probe.mjs
 */
import { resetSupabaseFake, seedWorkspace, seedTenantRow, dump } from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);

globalThis.fetch = (...args) => {
  throw new Error(`twin-inference-probe: unexpected real fetch — ${args[0]}`);
};

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=twin-inference-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

/** Bound to the handler's own constant, so moving the cap moves the fixture. */
const SRC = await Deno.readTextFile(new URL("functions/workspace/index.ts", ROOT));
const CAP = Number(SRC.match(/const TWIN_INFERENCE_CAP = (\d+);/)?.[1] ?? NaN);
if (!Number.isFinite(CAP) || CAP < 1) throw new Error(`could not read TWIN_INFERENCE_CAP (got ${CAP})`);

const OWNER = "founder@example.com";

const call = async (body) => {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${OWNER}` },
    body: JSON.stringify(body ?? {}),
  }));
  let parsed = null;
  try { parsed = await res.json(); } catch { parsed = null; }
  return { status: res.status, body: parsed };
};

/** `rows` is a list of { input_tokens, output_tokens, outcome }, OLDEST first. */
async function scenario(rows) {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  const t0 = Date.now() - 24 * 60 * 60 * 1000;
  rows.forEach((r, i) => {
    const at = new Date(t0 + i * 1000).toISOString();
    seedTenantRow("model_lane_calls", ws.id, {
      lane_use: "routing",
      outcome: r.outcome || "ok",
      decision: null,
      input_tokens: r.input_tokens,
      output_tokens: r.output_tokens,
      created_at: at,
      updated_at: at,
    });
  });
  const adv = await call({ action: "advance", workspace_id: ws.id });
  const snaps = dump("twin_snapshots").filter((s) => s.workspace_id === ws.id);
  return {
    rows_in_table: rows.length,
    advance_status: adv.status,
    twin_error: adv.body?.twin?.error ?? null,
    inference_status: adv.body?.twin?.inference_status ?? null,
    inference: snaps[snaps.length - 1]?.state?.inference ?? null,
  };
}

const measured = (n, input_tokens) =>
  Array.from({ length: n }, () => ({ input_tokens, output_tokens: 2 }));

const out = {
  cap: CAP,
  control: await scenario(measured(3, 100)),
  capped: await scenario([...measured(100, 1000), ...measured(CAP, 100)]),
  unmeasured: await scenario([
    { input_tokens: null, output_tokens: null, outcome: "timed_out" },
    { input_tokens: null, output_tokens: null, outcome: "http_error" },
    { input_tokens: null, output_tokens: null, outcome: "http_error" },
  ]),
  mixed: await scenario([
    ...measured(2, 100),
    { input_tokens: null, output_tokens: null, outcome: "timed_out" },
  ]),
};
console.log(JSON.stringify(out));
