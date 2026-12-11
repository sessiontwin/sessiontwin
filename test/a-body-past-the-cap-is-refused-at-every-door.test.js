/**
 * A BODY PAST THE CAP IS REFUSED AT EVERY DOOR (D3, COS-SECURITY-2026-10-29).
 *
 * The real handlers of all eight functions, driven by
 * `test/harness/supabase-plane/body-cap-every-door-probe.mjs` exactly as
 * `Deno.serve` hands them a request, with no credential. The wrapper itself is
 * asked by `supabase/test/a-body-past-the-cap-is-refused-before-it-is-read.test.mjs`;
 * this file asks whether every function is actually behind it.
 *
 * Observables, each different between a capped and an uncapped plane:
 *   · declared / streamed past the cap → 413, CORS `*`, reason `body_too_large`
 *     (uncapped: the handler's own 401, or health's 200, or a throw);
 *   · streamed → bytes pulled at most cap + one chunk (uncapped: the whole stream);
 *   · exactly the cap → NOT 413 (a cap that cut legitimate bodies would be a
 *     different defect, and this is the control that the 413s are the cap's).
 */
import { test } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PROBE = join(ROOT, "test", "harness", "supabase-plane", "body-cap-every-door-probe.mjs");
const FUNCTIONS_NAMED = ["answer", "billing", "health", "notify", "report", "stripe-webhook", "verify", "workspace"];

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
    assert.ok(r && Array.isArray(r.results), "HARNESS: the probe printed no result");
  });
  test("every function the plane deploys was driven, against a declared cap", () => {
    for (const fn of FUNCTIONS_NAMED) assert.ok(r?.functions?.includes(fn), `the probe lost ${fn}`);
    assert.equal(r?.cap_declared, true, "_shared/request-body.ts exports no MAX_REQUEST_BODY_BYTES");
  });
});

const row = (fn) => r?.results?.find((x) => x.fn === fn);

describe("past the cap: 413 with CORS, before any credential is read", () => {
  for (const fn of FUNCTIONS_NAMED) {
    test(`${fn}: a declared body past the cap is refused 413 body_too_large with CORS`, () => {
      const d = row(fn)?.declared;
      assert.equal(d?.status, 413, `${fn} answered ${JSON.stringify(d)}`);
      assert.equal(d.cors, "*");
      assert.equal(d.reason, "body_too_large");
    });
    test(`${fn}: a stream past the cap with no Content-Length is cut at the cap`, () => {
      const s = row(fn)?.streamed;
      assert.equal(s?.status, 413, `${fn} answered ${JSON.stringify(s)}`);
      assert.equal(s.cors, "*");
      assert.ok(s.pulled <= r.cap + r.chunk, `${fn} pulled ${s.pulled} bytes; the cap is ${r.cap}`);
    });
    test(`${fn}: a body of exactly the cap reaches the function's own gate`, () => {
      const a = row(fn)?.at_cap;
      assert.notEqual(a?.status, 413, `${fn} refused a body inside the cap`);
      assert.notEqual(a?.status, "THREW", `${fn} threw: ${a?.text}`);
    });
  }
});
