/**
 * A POST THE USER JUST SCHEDULED IS ON THEIR CALENDAR.
 *
 * `social_post_list` read `order("scheduled_at", ascending).limit(500)` — the
 * 500 OLDEST posts. A company posting three times a day passes 500 in about
 * five and a half months, and from then on every post the user schedules is cut:
 * create answers 200, the SPA reloads the list, and the post the user just wrote is
 * not in it, because the list is the 500 oldest and nearly all of them are
 * already live. Nothing said the list was cut, and the post still publishes —
 * work going out under the company's name that their calendar does not show.
 *
 * The cap stays (an unbounded read is its own defect), but it may never cut
 * the posts that are still ahead of them: every post that has not finished is
 * read first, the finished ones fill what is left newest-first, and a cut is
 * said out loud with `truncated` and `total`.
 *
 * EXECUTED: `test/harness/supabase-plane/social-calendar-probe.mjs` (scenario
 * `listCap`) drives the real handler with 500 live posts and one scheduled for
 * tomorrow. `denoAvailable: false` is NOT_MEASURED, never a quiet pass.
 */
import { it } from "node:test";
import assert from "node:assert/strict";
import { planeProbeResults } from "./lib/plane-probe.mjs";

const NOT_MEASURED = "NOT_MEASURED: deno is not installed, so the workspace handler was never executed — this is not a pass";

it("control: 500 older posts are stored and the new one was saved", () => {
  const { denoAvailable, results } = planeProbeResults("social-calendar");
  assert.ok(denoAvailable, NOT_MEASURED);
  const R = results.listCap;
  assert.equal(R.createStatus, 200, JSON.stringify(R));
  assert.equal(R.listStatus, 200, JSON.stringify(R));
  assert.equal(R.stored, 501);
});

it("the post the user just scheduled is in the list once the workspace has 500 older posts", () => {
  const { denoAvailable, results } = planeProbeResults("social-calendar");
  assert.ok(denoAvailable, NOT_MEASURED);
  const R = results.listCap;
  assert.equal(R.newPostListed, true,
    `listed ${R.listed} of ${R.stored} stored; the upcoming post is not among them`);
});

it("a list the cap cut says so, with the total it was cut from", () => {
  const { denoAvailable, results } = planeProbeResults("social-calendar");
  assert.ok(denoAvailable, NOT_MEASURED);
  const R = results.listCap;
  assert.equal(R.truncated, true, JSON.stringify(R));
  assert.equal(R.total, 501, JSON.stringify(R));
});

it("the finished posts that remain are the newest, and the list is still oldest-first", () => {
  const { denoAvailable, results } = planeProbeResults("social-calendar");
  assert.ok(denoAvailable, NOT_MEASURED);
  const R = results.listCap;
  assert.equal(R.newestLiveListed, true, "the cut dropped the most recent live post, not the oldest");
  assert.equal(R.ascending, true, "the calendar reads posts oldest scheduled first");
});
