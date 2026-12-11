/**
 * AN UNREADABLE FIXED HOUR IS NOT "YOU HAVE NO FIXED HOURS".
 *
 * `social_post_create` with `use_next_slot` read their declared hours with
 * `const { data: slotRows } = …` — the error dropped. Its comment called that
 * "fails CLOSED": an unreadable slot list yields no slot, the 409 below it
 * fires, and no row is written. True of the write, and false of the sentence.
 * With a declared Tuesday 09:00 and the `social_slot` SELECT timing out, the user
 * was told "You have no fixed hours yet. Add one, or pick a time for this
 * post." If the user did as told and re-added 09:00, `social_slot_create` refused
 * with "That hour is already one of your fixed times". An employee holding
 * `social:fill_slot` got the same false sentence.
 *
 * A read that failed is said to have failed: 500, `slot_hours_unreadable`,
 * nothing scheduled — the answer its sibling (the booked-hours read) already
 * gives, now through the same `readRefusal` shape as the rest of this plane.
 *
 * EXECUTED: `test/harness/supabase-plane/social-calendar-probe.mjs` (scenario
 * `slotRead`) fails exactly one table's reads and drives the real handler.
 * `denoAvailable: false` is NOT_MEASURED, never a quiet pass.
 */
import { it } from "node:test";
import assert from "node:assert/strict";
import { planeProbeResults } from "./lib/plane-probe.mjs";

const NOT_MEASURED = "NOT_MEASURED: deno is not installed, so the workspace handler was never executed — this is not a pass";

function slotRead() {
  const { denoAvailable, results } = planeProbeResults("social-calendar");
  assert.ok(denoAvailable, NOT_MEASURED);
  return results.slotRead;
}

it("control: with their hours readable, the post takes the next one", () => {
  const R = slotRead();
  assert.equal(R.control.status, 200, JSON.stringify(R.control));
  assert.equal(R.control.posts, 1);
});

it("a failed read of their fixed hours is not 'You have no fixed hours yet'", () => {
  const R = slotRead().slotsFailed;
  assert.equal(R.slots_in_table, 7, "HARNESS: the hours the user declared are in the table");
  assert.doesNotMatch(String(R.error), /no fixed hours/i,
    `their declared hours could not be read and the user was told the user has none: ${JSON.stringify(R)}`);
  assert.notEqual(R.reason, "no_free_slot", JSON.stringify(R));
});

it("it is refused as a read failure, and nothing is scheduled", () => {
  const R = slotRead().slotsFailed;
  assert.equal(R.status, 500, JSON.stringify(R));
  assert.equal(R.reason, "slot_hours_unreadable");
  assert.match(String(R.error), /could not read your fixed hours/i);
  assert.equal(R.posts, 0, "a post was written from an unreadable calendar");
});

it("the booked-hours refusal beside it has the plane's refusal shape", () => {
  const R = slotRead().bookedFailed;
  assert.equal(R.status, 500, JSON.stringify(R));
  assert.equal(R.reason, "slot_bookings_unreadable");
  /* Register E1: the plane's refusal shape now carries `code: "internal_error"`
   * beside an explicit `detail: null` — the database's words go to the log. */
  assert.deepEqual(R.keys, ["code", "detail", "error", "reason"], JSON.stringify(R));
  assert.equal(R.posts, 0);
});
