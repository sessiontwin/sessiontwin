/**
 * NO CREDENTIAL, A FORGED ONE, OR A BODY OF THE WRONG SHAPE, AT EVERY DOOR.
 *
 * `verify_jwt = false` for all eight functions (supabase/config.toml, P2), so
 * the gateway checks nothing and every handler is its own gate. The probe
 * (test/harness/supabase-plane/no-credential-every-door-probe.mjs) drives the
 * REAL handlers on the supabase-fake and sends every action named in each
 * function's source with no bearer, a garbage bearer, and a well-formed `stwin_`
 * and `stsa_` token nobody minted; then, with no bearer, seven bodies of the
 * wrong shape.
 *
 * Two observables, each of which differs between a healthy and a broken plane:
 *
 *   answered — a non-public door that replied 2xx to a caller holding no real
 *              credential. Healthy: empty. Broken gate: the door's key.
 *   threw    — a handler that THREW, before any credential was looked at, on a
 *              body a stranger chose. Healthy: empty. Today: four functions
 *              throw on the JSON body `null` (`body.action` read on null), so
 *              the runtime answers its own 500 with no CORS header. That is
 *              the red this file was committed with (COS-SECURITY-2026-10-29).
 *
 * NOT MEASURED HERE: GoTrue. The fake's auth.getUser refuses a bearer that is not
 * an address; whether the real Auth refuses an expired or re-signed JWT is the
 * platform's, and no Auth server runs in this suite.
 */
import { test } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PROBE = join(ROOT, "test", "harness", "supabase-plane", "no-credential-every-door-probe.mjs");
const FUNCTIONS_NAMED = ["answer", "billing", "health", "notify", "report", "stripe-webhook", "verify", "workspace"];
const CALL_FLOOR = 500;

let denoAvailable = true;
let r = null;
try {
  const out = execFileSync("deno", ["run", "-A", PROBE], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 300_000,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  r = JSON.parse(out.trim().split("\n").pop());
} catch (err) {
  if (err?.code === "ENOENT") denoAvailable = false;
  else throw err; // a throw inside the probe is a HARNESS failure, never a pass
}

describe("the probe ran, over every function on disk", () => {
  test("deno is installed and the probe printed a result — otherwise NOT_MEASURED", () => {
    assert.ok(denoAvailable, "NOT_MEASURED: deno is not installed, so no function was called — this file proved nothing");
    assert.ok(r && Array.isArray(r.answered) && Array.isArray(r.shapes), "HARNESS: the probe printed no result");
  });

  test("every function the plane deploys was loaded", () => {
    for (const fn of FUNCTIONS_NAMED) assert.ok(r?.functions?.includes(fn), `the probe lost ${fn}: ${r?.functions}`);
  });

  test(`at least ${CALL_FLOOR} calls were made, and most were refused 401`, () => {
    assert.ok(r?.tally?.calls >= CALL_FLOOR, `only ${r?.tally?.calls} calls (floor ${CALL_FLOOR})`);
    /* The refusals are the observable that the doors were reached at all: a
     * probe that never got a reply would have 0 here, not an empty `answered`. */
    assert.ok(r.tally.refused401 >= r.tally.calls / 2, `only ${r.tally.refused401} of ${r.tally.calls} calls were refused 401`);
  });
});

describe("a caller with no real credential is answered by no private door", () => {
  test("no non-public door replies 2xx to no bearer, a garbage bearer, or an unminted stwin_/stsa_ token", () => {
    assert.deepEqual(r?.answered, [], `answered without a credential: ${JSON.stringify(r?.answered)}`);
  });

  test("no door answers 5xx to a credential-less call with a well-formed body", () => {
    assert.deepEqual(r?.crashed, [], `crashed: ${JSON.stringify(r?.crashed)}`);
  });
});

describe("a body of the wrong shape is refused, not thrown on", () => {
  test("no handler throws on null, [], a string, a number, a non-string action, or non-JSON", () => {
    const threw = (r?.shapes || []).filter((s) => s.status === "THREW").map((s) => `${s.fn}:${s.shape} — ${s.text}`);
    assert.deepEqual(threw, [], `a stranger's body made a handler throw before any credential was read:\n  ${threw.join("\n  ")}`);
  });
});
