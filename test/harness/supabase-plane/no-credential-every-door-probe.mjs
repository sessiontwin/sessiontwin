/**
 * NO CREDENTIAL, A FORGED ONE, OR A BODY OF THE WRONG SHAPE — AT EVERY DOOR.
 *
 * `verify_jwt = false` for all eight functions (supabase/config.toml), so the
 * gateway checks nothing and each handler is its own gate. This drives the REAL
 * handlers on the supabase-fake (Deno.serve intercepted, as every probe beside
 * it does) and sends, for EVERY action named in each function's source:
 *
 *   none     — no Authorization header
 *   garbage  — `Bearer not-a-token` (the fake's auth.getUser refuses it, as
 *              GoTrue refuses a forged or expired JWT; GoTrue itself is NOT
 *              simulated here)
 *   cli      — a well-formed `stwin_` token nobody minted
 *   svc      — a well-formed `stsa_` token nobody minted
 *
 * and, with no credential, the bodies `null`, `[]`, `"x"`, `1`,
 * `{"action":123}`, `{"action":["get"]}` and a non-JSON body.
 *
 * Prints one JSON object and exits 0 when the sweep completed; the calling
 * test judges it. A throw is a HARNESS failure (exit 1).
 *
 *   deno run -A test/harness/supabase-plane/no-credential-every-door-probe.mjs
 */
import { resetSupabaseFake, seedWorkspace } from "./supabase-fake.js";
import { blankComments } from "../../tests-source-block.js";

const FUNCTIONS_DIR = new URL("../../../supabase/functions/", import.meta.url);
const realLog = console.log;
globalThis.fetch = (u) => { throw new Error(`no-credential probe: unexpected real fetch ${u}`); };

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");
Deno.env.set("SITE_URL", "https://office.example.com");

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
  await import(new URL(`${fn}/index.ts`, FUNCTIONS_DIR).href + "?v=no-credential");
  Deno.serve = realServe;
  if (!captured.length) throw new Error(`HARNESS: ${fn} never called Deno.serve`);
  H.set(fn, captured[0]);
}

/* Doors that are public by design, each with the reason it is public. A door
 * that answers 2xx with no credential and is NOT here is a finding. */
const PUBLIC = {
  "health:(none)": "liveness — aggregate signals only",
  "workspace:signup_status": "before sign-in — says whether signup is invite-only",
  "workspace:device_code_start": "before sign-in — mints a pending pairing code",
  "workspace:device_code_poll": "capability = the device code",
  "workspace:complete_device_pair": "capability = the exchange token",
};

const actionsOf = (fn) => {
  const src = blankComments(Deno.readTextFileSync(new URL(`${fn}/index.ts`, FUNCTIONS_DIR)));
  const names = [...new Set([...src.matchAll(/(^|[^\w.])action\s*===\s*"([a-z0-9_]+)"/g)].map((m) => m[2]))];
  return names.length ? names : ["(none)"];
};

const send = async (fn, rawBody, bearer) => {
  resetSupabaseFake();
  seedWorkspace({ id: "aaaaaaaa-0000-4000-8000-000000000001", owner_email: "alice@a.example", member_emails: ["alice@a.example"], name: "A" });
  const headers = { "content-type": "application/json" };
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  try {
    const res = await H.get(fn)(new Request(`http://fn/${fn}`, { method: "POST", headers, body: rawBody }));
    const text = await res.text();
    return { status: res.status, text: text.slice(0, 300) };
  } catch (e) {
    return { status: "THREW", text: String(e?.message || e).slice(0, 200) };
  }
};

const BEARERS = {
  none: null,
  garbage: "not-a-token",
  cli: "stwin_" + "0".repeat(48),
  svc: "stsa_" + "0".repeat(48),
};
const answered = [];   // 2xx with a credential that is no credential, at a non-public door
const crashed = [];    // 5xx / throw before any credential
const tally = { calls: 0, refused401: 0, publicDoors: 0 };
for (const fn of FUNCTIONS) {
  for (const action of actionsOf(fn)) {
    const key = `${fn}:${action}`;
    for (const [kind, bearer] of Object.entries(BEARERS)) {
      const body = JSON.stringify(action === "(none)" ? {} : { action });
      const r = await send(fn, body, bearer);
      tally.calls++;
      if (r.status === 401) tally.refused401++;
      if (PUBLIC[key]) { tally.publicDoors++; continue; }
      if (typeof r.status === "number" && r.status < 300) answered.push({ key, kind, status: r.status, text: r.text });
      if (r.status === "THREW" || (typeof r.status === "number" && r.status >= 500 && fn !== "stripe-webhook")) {
        crashed.push({ key, kind, status: r.status, text: r.text });
      }
    }
  }
}

const SHAPES = { null: "null", array: "[]", string: '"x"', number: "1", actionNumber: '{"action":123}', actionArray: '{"action":["get"]}', notJson: "{" };
const shapes = [];
for (const fn of FUNCTIONS) {
  for (const [name, raw] of Object.entries(SHAPES)) {
    const r = await send(fn, raw, null);
    tally.calls++;
    shapes.push({ fn, shape: name, status: r.status, text: r.status === "THREW" || r.status >= 500 ? r.text : undefined });
  }
}

console.log = realLog;
console.log(JSON.stringify({ functions: FUNCTIONS, tally, answered, crashed, shapes }));
Deno.exit(0);
