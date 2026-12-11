/**
 * A POST THE USER MOVED IS NOT PUBLISHED AT THE OLD TIME — AND A POST THAT WENT OUT
 * IS NOT PUT BACK ON THE CALENDAR.
 *
 * Two halves of one race between `social_publish_due` and
 * `social_post_reschedule`, both measured through the real handler:
 *
 *   1. The tick selects the due posts once, then works them in order; for the
 *      Nth post, every network publish for posts 1..N-1 sits between that
 *      select and the claim. The claim was a compare-and-set on
 *      `status = 'scheduled'` ONLY. The user dragged post 2 to next week while post
 *      1 was with the network: reschedule answered 200 and wrote next week
 *      with the status still `scheduled`, the claim matched, and post 2 went
 *      out now from the stale row — then their calendar showed a live post
 *      dated next week. The claim now also requires the post to still be due.
 *
 *   2. The reverse order: reschedule's write was unconditional. A reschedule
 *      that read the post while it was `scheduled`, with a tick claiming and
 *      publishing it before the write landed, wrote `scheduled` back onto a
 *      post that had gone out — and the next tick published it a second time.
 *      The write is now a compare-and-set on the status it read, and a lost
 *      one is refused as `in_flight`, the word reschedule already uses for a
 *      post that is going out.
 *
 * EXECUTED: `test/harness/supabase-plane/social-calendar-probe.mjs` (scenario
 * `moveRace`). `denoAvailable: false` is NOT_MEASURED, never a quiet pass.
 */
import { it } from "node:test";
import assert from "node:assert/strict";
import { planeProbeResults } from "./lib/plane-probe.mjs";

const NOT_MEASURED = "NOT_MEASURED: deno is not installed, so the workspace handler was never executed — this is not a pass";

function moveRace() {
  const { denoAvailable, results } = planeProbeResults("social-calendar");
  assert.ok(denoAvailable, NOT_MEASURED);
  return results.moveRace;
}

it("control: without a move, both due posts go out", () => {
  const R = moveRace().control;
  assert.equal(R.tickStatus, 200, JSON.stringify(R));
  assert.equal(R.publishedBodies.length, 2, JSON.stringify(R));
});

it("the move made while the tick was mid-batch was accepted", () => {
  const R = moveRace().moved;
  assert.equal(R.moveStatus, 200, JSON.stringify(R));
  assert.equal(R.moveOk, true);
  assert.equal(R.post2MovedToNextWeek, true);
});

it("the post the user moved was not sent now, and waits for its new time", () => {
  const R = moveRace().moved;
  assert.equal(R.publishedBodies.length, 1,
    "reschedule answered ok, then the tick published the moved post anyway: " + JSON.stringify(R.publishedBodies));
  assert.equal(R.post2Status, "scheduled", JSON.stringify(R));
  const skipped = (R.tickResults || []).find((r) => r.post_id === "post-2");
  assert.equal(skipped?.status, "skipped", "the tick's own report says nothing about the post it passed over");
});

it("a move whose read raced a tick does not put a post that went out back on the calendar", () => {
  const R = moveRace().afterClaim;
  assert.equal(R.post3Status, "live", "a post that went out is `scheduled` again and will be published twice: "
    + JSON.stringify(R));
  assert.equal(R.moveStatus, 409, JSON.stringify(R));
  assert.equal(R.moveReason, "in_flight");
});
