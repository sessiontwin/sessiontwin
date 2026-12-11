/**
 * MISSIONS THE USER CHOSE TO LEAVE RUNNING DO NOT BLIND THE STALL SWEEP.
 *
 * Measured 2026-09-29 (audit F203): the sweep read the 20 OLDEST open leased
 * missions. "Deny" on a stall card means "leave it running" — the mission
 * stays open and keeps its place among the oldest. Behind 20 of those, a
 * newer mission whose Mac went silent three hours ago got no card and no
 * `stalled` entry, on every tick; behind 19 it was escalated.
 *
 * What is true now: the sweep reads past the missions that are already
 * decided (a wider read, examined a page at a time, still at most
 * STALL_SWEEP_CAP questions or stops per tick), and whatever it did not
 * examine is named in `stalled` as unmeasured — never a quiet absence.
 *
 * EXECUTED: `test/harness/supabase-plane/stall-sweep-window-probe.mjs`.
 * `denoAvailable: false` is NOT_MEASURED, never a pass.
 */
import { it } from "node:test";
import assert from "node:assert/strict";
import { planeProbeResults } from "./lib/plane-probe.mjs";

const NOT_MEASURED = "NOT_MEASURED: deno is not installed, so the workspace handler was never executed — this is not a pass";
const probe = () => planeProbeResults("stall-sweep-window");

it("HARNESS: behind 19 missions the user left running, the new silent one is asked about", () => {
  const { denoAvailable, results: R } = probe();
  assert.ok(denoAvailable, NOT_MEASURED);
  assert.equal(R.denied_19.new_silent_mission_card, true);
  assert.deepEqual(R.denied_19.unexamined_notes, []);
});

it("behind 20 missions the user left running, the new silent one is still asked about", () => {
  const { denoAvailable, results: R } = probe();
  assert.ok(denoAvailable, NOT_MEASURED);
  assert.equal(R.denied_20.new_silent_mission_card, true, "the sweep is blind to every newer silent mission");
  assert.equal(R.denied_20.stalled_mentions_new, true);
});

it("more open missions than one tick reads: the rest are named as not examined, not silently absent", () => {
  const { denoAvailable, results: R } = probe();
  assert.ok(denoAvailable, NOT_MEASURED);
  assert.equal(R.denied_250.status, 200);
  assert.equal(R.denied_250.unexamined_notes.length, 1, JSON.stringify(R.denied_250));
});

it("a tick still raises at most 20 stall questions, and says the others wait", () => {
  const { denoAvailable, results: R } = probe();
  assert.ok(denoAvailable, NOT_MEASURED);
  assert.equal(R.silent_30.cards_raised, 20, "the per-tick bound on questions is kept");
  assert.equal(R.silent_30.unexamined_notes.length, 1, JSON.stringify(R.silent_30));
});
