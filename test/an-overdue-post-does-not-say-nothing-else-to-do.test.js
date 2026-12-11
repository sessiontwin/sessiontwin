/**
 * A POST THAT NEVER WENT OUT READ "SCHEDULED · 09:00 · NOTHING ELSE TO DO."
 *
 * `postHeadline` mapped status `scheduled` to "Scheduled. Nothing else to do."
 * and `STATUS_LABEL.scheduled` to "Scheduled" — neither looking at
 * `scheduled_at`. SocialView renders both directly over
 * `timeLabel(post.scheduled_at)`, so a card whose hour passed was
 * pixel-identical to one whose hour is still ahead.
 *
 * Nothing anywhere computed overdue. The predicate exists and is exported —
 * `isDue(post, nowIso)` in supabase/functions/_shared/social-post-edge.ts is
 * precisely "this post should have gone out by now" — and its only non-test
 * caller is `social_publish_due`, whose only caller in the whole tree is a
 * pg_cron migration whose own header says it is NOT APPLIED and DISARMED BY
 * DEFAULT. So on this plane nothing publishes, nothing notices, and the card
 * says there is nothing else to do.
 *
 * The user schedules the launch post for 09:00 under their company's brand. At 18:00
 * the card still reads Scheduled · 09:00 · Nothing else to do. It never went out
 * and it never will.
 *
 * WHAT IS CLAIMED HERE IS ONLY WHAT THE ROW SUPPORTS: this time has passed and
 * the status is still `scheduled`. Whether a publisher clock exists is a
 * deployment fact the browser cannot see, so it is not asserted — the user is told
 * what is true and left able to ask why. That is the difference between Blocked
 * and a beautiful lie.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  postHeadline,
  postStatusLabel,
  isOverdue,
  STATUS_LABEL,
} from "../src/lib/social-calendar.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const codeOf = (t) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/\/\/.*$/gm, "");

const NOW = Date.parse("2026-08-24T18:00:00.000Z");
const MORNING = "2026-08-24T09:00:00.000Z";
const TOMORROW = "2026-08-25T09:00:00.000Z";

const post = (over = {}) => ({ status: "scheduled", scheduled_at: TOMORROW, body: "hi", ...over });

describe("THE DEFECT — an hour that has passed is not 'nothing else to do'", () => {
  it("a scheduled post whose hour has gone is overdue", () => {
    assert.equal(isOverdue(post({ scheduled_at: MORNING }), NOW), true);
  });

  it("and it does not say there is nothing else to do", () => {
    const line = postHeadline(post({ scheduled_at: MORNING }), NOW);
    assert.doesNotMatch(line, /nothing else to do/i, "the card told them a post that never went out was fine");
    assert.match(line, /has passed/i);
    assert.match(line, /not gone out/i);
  });

  it("the pill stops reading the same as a post still ahead of its time", () => {
    const late = postStatusLabel(post({ scheduled_at: MORNING }), NOW);
    const ahead = postStatusLabel(post({ scheduled_at: TOMORROW }), NOW);
    assert.notEqual(late, ahead, "both cards read the same word beside two different truths");
    assert.equal(late, "Overdue");
    assert.equal(ahead, "Scheduled");
  });

  it("it claims only what the row supports — no assertion about a clock", () => {
    const line = postHeadline(post({ scheduled_at: MORNING }), NOW);
    assert.doesNotMatch(line, /clock|cron|publisher is|never will/i);
  });
});

describe("a post still ahead of its time is untouched", () => {
  it("reads exactly as it did", () => {
    assert.equal(postHeadline(post(), NOW), "Scheduled. Nothing else to do.");
    assert.equal(isOverdue(post(), NOW), false);
  });

  it("the boundary is the moment itself, not a fuzzy window", () => {
    assert.equal(isOverdue(post({ scheduled_at: new Date(NOW).toISOString() }), NOW), false);
    assert.equal(isOverdue(post({ scheduled_at: new Date(NOW - 1).toISOString() }), NOW), true);
  });
});

describe("only a scheduled post can be overdue", () => {
  const cases = [
    ["publishing", "Going out now."],
    ["live", null],
    ["failed", null],
    ["unknown", null],
    ["blocked", null],
  ];
  for (const [status] of cases) {
    it(`${status} is never called overdue — its own status already says what happened`, () => {
      assert.equal(isOverdue(post({ status, scheduled_at: MORNING }), NOW), false);
      assert.notEqual(postStatusLabel(post({ status, scheduled_at: MORNING }), NOW), "Overdue");
    });
  }

  it("a live post still reads live, with its link rule intact", () => {
    assert.match(postHeadline({ status: "live", permalink: "https://x/1" }, NOW), /open the post/);
    assert.match(postHeadline({ status: "live" }, NOW), /no link came back/);
  });

  it("a missing or unparseable time is NOT overdue — absent is absent", () => {
    for (const at of [undefined, null, "", "not-a-date", "   "]) {
      assert.equal(isOverdue(post({ scheduled_at: at }), NOW), false, String(at));
    }
    // And the row that really has no time already says so, by its own status.
    assert.match(
      postHeadline({ status: "blocked", blocked_reason: "missing_scheduled_at" }, NOW),
      /not on the calendar yet/,
    );
  });

  it("STATUS_LABEL itself is unchanged — the derivation is what moved", () => {
    assert.equal(STATUS_LABEL.scheduled, "Scheduled");
    assert.equal(STATUS_LABEL.live, "Live");
  });
});

describe("the card asks the derivation rather than the raw map", () => {
  it("SocialView reads postStatusLabel, not STATUS_LABEL[post.status]", () => {
    const code = codeOf(read("src/components/os/views/SocialView.jsx"));
    assert.match(code, /postStatusLabel\(post\)/);
    assert.doesNotMatch(
      code,
      /STATUS_LABEL\[post\.status\] \|\| post\.status/,
      "the pill is back on a map that cannot see the time beside it",
    );
  });

  it("and the headline is the one on the card", () => {
    assert.match(codeOf(read("src/components/os/views/SocialView.jsx")), /postHeadline\(post\)/);
  });
});
