/**
 * NAMING SUCCESS DOES NOT SAY "NOTHING HAS RUN YET" WHEN WORK HAS.
 *
 * `clarify_objective` answered every call with the fixed sentence "Target
 * recorded. Nothing has run yet — the next tick picks this up…". It never
 * read the objective's missions, so an objective that was executing with a
 * finished mission — or blocked after a failed one — was told nothing had run
 * (§38: a fact about work the handler did not check). ChatRail copied the
 * same sentence for a brand-new objective, where it is true.
 *
 * The sentence is now counted from rows: no missions keeps it; missions say
 * that work already started stays as it is and the new target is checked on
 * the next tick; a missions read that failed says nothing about history at
 * all rather than guess. The write it describes is unchanged.
 *
 * EXECUTED: `test/harness/supabase-plane/clarify-objective-probe.mjs` drives
 * the real handler. `denoAvailable: false` is NOT_MEASURED, never a quiet pass.
 */
import { it } from "node:test";
import assert from "node:assert/strict";
import { planeProbeResults } from "./lib/plane-probe.mjs";

const NOT_MEASURED = "NOT_MEASURED: deno is not installed, so the workspace handler was never executed — this is not a pass";

function clarify() {
  const { denoAvailable, results } = planeProbeResults("clarify-objective");
  assert.ok(denoAvailable, NOT_MEASURED);
  return results;
}

it("control: every target was recorded", () => {
  for (const [name, r] of Object.entries(clarify())) assert.equal(r.status, 200, `${name}: ${JSON.stringify(r)}`);
});

it("an objective nothing has run for is still told so", () => {
  assert.match(String(clarify().neverStarted.next), /^Target recorded\. Nothing has run yet/);
});

it("an executing objective with a finished mission is not told 'Nothing has run yet'", () => {
  const r = clarify().executingWithFinished;
  assert.doesNotMatch(String(r.next), /Nothing has run yet/, r.next);
  assert.match(String(r.next), /already started/i, r.next);
});

it("nor is an objective blocked after a failed mission", () => {
  const r = clarify().blockedAfterAFailure;
  assert.doesNotMatch(String(r.next), /Nothing has run yet/, r.next);
});

it("a missions read that failed says nothing about what has run", () => {
  const r = clarify().missionsUnread;
  assert.doesNotMatch(String(r.next), /Nothing has run yet|already started/i, r.next);
  assert.match(String(r.next), /^Target recorded\./, r.next);
});
