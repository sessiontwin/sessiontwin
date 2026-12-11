/**
 * A BODY PAST THE CAP, AT EVERY DOOR — the real handlers, as `Deno.serve` gets them.
 *
 * Drives every `supabase/functions/<fn>/index.ts` on the supabase-fake with
 * `Deno.serve` intercepted (the same seam as `no-credential-every-door-probe.mjs`),
 * with NO credential, three ways:
 *
 *   declared — a JSON body one byte past the cap, Content-Length set
 *   streamed — a stream four times the cap with no Content-Length; the probe
 *              counts how many bytes the handler PULLED
 *   at_cap   — a JSON body of exactly the cap: must reach the handler's own
 *              gate (a 401, or health's 200), never 413
 *
 * Prints one JSON object and exits 0 when the sweep completed; the calling
 * test judges it. A throw is a HARNESS failure (exit 1).
 *
 *   deno run -A test/harness/supabase-plane/body-cap-every-door-probe.mjs
 */
import { resetSupabaseFake } from "./supabase-fake.js";
import * as rb from "../../../supabase/functions/_shared/request-body.ts";

const FUNCTIONS_DIR = new URL("../../../supabase/functions/", import.meta.url);
const realLog = console.log;
globalThis.fetch = (u) => { throw new Error(`body-cap probe: unexpected real fetch ${u}`); };
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");
Deno.env.set("SITE_URL", "https://office.example.com");

const declaredCap = rb.MAX_REQUEST_BODY_BYTES;
/* A missing constant must not turn every size into NaN (CLAUDE.md rule 11):
 * the sweep still runs at 2 MiB so the statuses still say what happened. */
const CAP = Number.isInteger(declaredCap) && declaredCap > 0 ? declaredCap : 2 * 1024 * 1024;
const CHUNK = 64 * 1024;

const FUNCTIONS = [];
for (const e of Deno.readDirSync(FUNCTIONS_DIR)) {
  if (!e.isDirectory || e.name.startsWith("_")) continue;
  try { Deno.statSync(new URL(`${e.name}/index.ts`, FUNCTIONS_DIR)); FUNCTIONS.push(e.name); } catch { /* not a function */ }
}
FUNCTIONS.sort();
if (FUNCTIONS.length < 8) throw new Error(`HARNESS: only ${FUNCTIONS.length} functions found`);

const H = new Map();
const realServe = Deno.serve;
console.log = () => {};
console.error = () => {};
console.warn = () => {};
for (const fn of FUNCTIONS) {
  const captured = [];
  Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
  await import(new URL(`${fn}/index.ts`, FUNCTIONS_DIR).href + "?v=body-cap");
  Deno.serve = realServe;
  if (!captured.length) throw new Error(`HARNESS: ${fn} never called Deno.serve`);
  H.set(fn, captured[0]);
}

const pad = (n) => {
  const head = '{"action":"get","pad":"';
  const tail = '"}';
  return head + "x".repeat(Math.max(0, n - head.length - tail.length)) + tail;
};

const answer = async (fn, req, state) => {
  resetSupabaseFake();
  try {
    const res = await H.get(fn)(req);
    const text = await res.text();
    let reason = null;
    try { reason = JSON.parse(text)?.reason ?? null; } catch { /* not JSON */ }
    return { status: res.status, cors: res.headers.get("access-control-allow-origin"), reason, pulled: state?.pulled ?? null };
  } catch (e) {
    return { status: "THREW", text: String(e?.message || e).slice(0, 200), pulled: state?.pulled ?? null };
  }
};

const results = [];
for (const fn of FUNCTIONS) {
  const over = pad(CAP + 1);
  const declared = await answer(fn, new Request(`http://fn/${fn}`, {
    method: "POST",
    headers: { "content-type": "application/json", "content-length": String(over.length) },
    body: over,
  }));

  const state = { pulled: 0 };
  const total = CAP * 4;
  const stream = new ReadableStream({
    pull(c) {
      if (state.pulled >= total) { c.close(); return; }
      const n = Math.min(CHUNK, total - state.pulled);
      state.pulled += n;
      c.enqueue(new Uint8Array(n).fill(0x20));
    },
  });
  const streamed = await answer(fn, new Request(`http://fn/${fn}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: stream,
  }), state);

  const at = pad(CAP);
  const atCap = await answer(fn, new Request(`http://fn/${fn}`, {
    method: "POST",
    headers: { "content-type": "application/json", "content-length": String(at.length) },
    body: at,
  }));

  results.push({ fn, declared, streamed, at_cap: atCap });
}

console.log = realLog;
console.log(JSON.stringify({ functions: FUNCTIONS, cap: CAP, cap_declared: Number.isInteger(declaredCap), chunk: CHUNK, results }));
Deno.exit(0);
