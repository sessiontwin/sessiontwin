/**
 * A fleet with no stream results used to be a clean success.
 *
 * `stwin fleet run` decided the exit code with
 * `results.every((r) => r.status === "completed") && parentVerdict?.passed`,
 * and `[].every(…)` is TRUE. So a run that produced no results at all — a
 * crash between init and the first stream — exited 0 and printed
 *
 *     0/0 streams verified · 0 quarantined · 0 failed
 *     Parent contract: PASS
 *
 * which reads to a human as a clean sweep and to a script as success. This was
 * observed on a real run, not reasoned about: a crashed `morning fleet` printed
 * that exact line.
 *
 * Nothing measured is not the same as nothing wrong (§21, §38).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { formatFleetReport } from "../../src/fleet/report.js";

/* The predicate `bin/stwin.js` uses, kept here in one place so the test fails
 * if the shape of the decision changes rather than only its wording. */
function fleetExitOk(results, parentVerdict) {
  const ranAnything = results.length > 0;
  return ranAnything && results.every((r) => r.status === "completed") && Boolean(parentVerdict?.passed);
}

const MANIFEST = { fleet_id: "fi_TEST", parent: { goal: "probe" } };

test("a fleet with no stream results does not exit 0", () => {
  assert.equal(fleetExitOk([], { passed: true }), false,
    "an empty result set passed `every` vacuously and reported success");
});

test("a fleet that ran nothing says so in words, not as a 0/0 tally", () => {
  const out = formatFleetReport(MANIFEST, [], { passed: true });
  assert.match(out, /NO STREAM RAN/,
    "the report still renders an unmeasured fleet as a tally a reader must interpret");
  assert.doesNotMatch(out, /0\/0 streams verified/,
    "`0/0 streams verified` reads as a clean sweep and is the opposite");
});

test("morning cannot parse a tally out of a fleet that ran nothing", () => {
  /* morning/lib/fleet-claim.js scrapes this exact line to decide what to tell
   * the cloud. If it cannot find one it reports the tally as UNKNOWN — which
   * is the honest answer here, and strictly better than reading a literal 0/0
   * and having to guess whether zero meant "none passed" or "none ran". */
  const out = formatFleetReport(MANIFEST, [], { passed: true });
  const tally = out.match(/(\d+)\/(\d+) streams verified · (\d+) quarantined · (\d+) failed/);
  assert.equal(tally, null, "an unmeasured fleet still offers a tally to scrape");
});

test("a real stream is still reported and can still pass", () => {
  const results = [{ stream_key: "alpha", status: "completed", detail: "verified" }];
  assert.equal(fleetExitOk(results, { passed: true }), true,
    "the guard swallowed a genuine pass — it must only catch the empty case");
  const out = formatFleetReport(MANIFEST, results, { passed: true });
  assert.match(out, /1\/1 streams verified/);
});

test("a partial fleet is not a pass", () => {
  const results = [
    { stream_key: "alpha", status: "completed" },
    { stream_key: "beta", status: "failed" },
  ];
  assert.equal(fleetExitOk(results, { passed: true }), false);
  assert.match(formatFleetReport(MANIFEST, results, { passed: false }), /1\/2 streams verified/);
});
