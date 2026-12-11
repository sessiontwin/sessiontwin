/**
 * THE SHARED HALF OF A WORKSPACE PROBE — the real `workspace/index.ts` behind
 * an intercepted `Deno.serve`, the fake client from `supabase-fake.js`, and a
 * way to make ONE named call fail the way postgrest-js fails: resolved as
 * `{ data: null, error }`, never thrown.
 *
 * Every probe beside this file repeats these forty lines; the probes added for
 * the 2026-09-29 audit (wave 2, hire / skills / calendar) share them instead.
 * Nothing in the product is edited, and nothing in `supabase-fake.js` is.
 *
 * A fault names a table (or an rpc) and an operation, and optionally a
 * `when(ctx)` that sees the insert/update payload, so one read can fail while
 * its siblings answer — the shape of a real outage is one relation, one
 * moment, not the whole database. `times` bounds how often it fires.
 *
 * A HOLD is the other half of a real database: two requests that interleave.
 * `hold({ table, op, when })` parks the first matching statement just before
 * it executes; `reached` resolves when it is parked and `release()` lets it
 * run. A probe can then put another request between one handler's read and
 * its write, which is the only way a read-then-write race is ever executed
 * here rather than argued about.
 */
import { createClient } from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);

export async function loadWorkspaceHandler(tag) {
  globalThis.fetch = (...args) => { throw new Error(`${tag}: unexpected real fetch — ${args[0]}`); };
  let handler = null;
  const realServe = Deno.serve;
  Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
  await import(new URL("functions/workspace/index.ts", ROOT).href + `?v=${tag}`);
  Deno.serve = realServe;
  if (!handler) throw new Error("workspace never called Deno.serve");
  Deno.env.set("SUPABASE_URL", "http://fake.local");
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");
  return handler;
}

/** Wraps the fake's singleton client; returns the client and a fault switch. */
export function faultableClient() {
  const sr = createClient();
  const realFrom = sr.from;
  const realRpc = sr.rpc;
  let faults = [];
  let holds = [];
  /* The parked promise for the first unused hold this statement matches, or null. */
  const parkFor = (match) => {
    const h = holds.find((x) => !x.used && match(x));
    if (!h) return null;
    h.used = true;
    h.arrive();
    return h.gate;
  };
  const fire = (match) => {
    const f = faults.find((x) => (x.times ?? Infinity) > 0 && match(x));
    if (!f) return null;
    if (f.times != null) f.times -= 1;
    f.fired = (f.fired || 0) + 1;
    return { data: null, error: { code: f.code || "XX000", message: f.message || "probe: connection reset by peer" } };
  };
  sr.from = (name) => {
    const b = realFrom(name);
    let op = "select";
    let payload = null;
    /* The column list the caller selected, so a fault can name a read by what
     * it asks for (a column a plane may not have yet). */
    let columns = null;
    for (const m of ["insert", "update", "upsert", "delete"]) {
      const real = b[m];
      b[m] = (...args) => { op = m; payload = args[0]; return real.apply(b, args); };
    }
    const realSelect = b.select;
    b.select = (...args) => {
      if (columns === null && typeof args[0] === "string") columns = args[0];
      return realSelect.apply(b, args);
    };
    const matches = (f) => f.table === name && (f.op || "select") === op
      && (!f.when || f.when({ payload, columns }));
    const check = () => fire(matches);
    const realThen = b.then;
    const realMaybe = b.maybeSingle;
    b.then = (ok, ko) => {
      const parked = parkFor(matches);
      if (parked) return parked.then(() => b.then(ok, ko));
      const bad = check();
      if (bad) return Promise.resolve(bad).then(ok, ko);
      return realThen.call(b, ok, ko);
    };
    b.maybeSingle = async () => {
      const parked = parkFor(matches);
      if (parked) await parked;
      const bad = check();
      if (bad) return bad;
      return realMaybe.call(b);
    };
    return b;
  };
  sr.rpc = async (name, params) => {
    const bad = fire((f) => f.rpc === name);
    if (bad) return bad;
    return realRpc(name, params);
  };
  return {
    sr,
    setFaults(list) { faults = (list || []).map((f) => ({ ...f })); return faults; },
    fired() { return faults.map((f) => ({ table: f.table || f.rpc, fired: f.fired || 0 })); },
    /** Park the first statement matching `{ table, op, when }`; see the header. */
    hold(spec) {
      let arrive, release;
      const reached = new Promise((r) => { arrive = r; });
      const gate = new Promise((r) => { release = r; });
      holds.push({ ...spec, used: false, arrive, gate });
      return { reached, release };
    },
    clearHolds() { holds = []; },
  };
}

/** One POST to the handler; the function log is captured, never printed. */
export function workspaceCaller(handler) {
  return async (body, bearer) => {
    const log = [];
    const realError = console.error;
    const realLog = console.log;
    console.error = (...a) => { log.push(a.map(String).join(" ")); };
    console.log = (...a) => { log.push(a.map(String).join(" ")); };
    let res;
    try {
      res = await handler(new Request("http://fn/workspace", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
        body: JSON.stringify(body),
      }));
    } finally {
      console.error = realError;
      console.log = realLog;
    }
    const text = await res.text();
    let parsed = null;
    try { parsed = JSON.parse(text); } catch { parsed = { unparsed: text.slice(0, 200) }; }
    return { status: res.status, body: parsed, text, log };
  };
}
