/**
 * S1 — the week grid, the drag, and the words on the cards.
 * docs/SOCIAL-SUPER-AGENT.md §5.1 · §5.2 · §11.
 *
 * `now` is injected everywhere, so none of this depends on the hour the suite
 * runs at — a calendar test that passes only on Tuesdays measures nothing.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildWeek,
  defaultSlot,
  dropOnDay,
  postHeadline,
  shiftWeek,
  STATUS_LABEL,
  weekStart,
} from "../src/lib/social-calendar.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const view = readFileSync(join(ROOT, "src/components/os/views/SocialView.jsx"), "utf8");

// Tue 2026-08-25 10:00Z. The week it belongs to starts Mon 2026-08-24.
const NOW = "2026-08-25T10:00:00.000Z";
const MONDAY = "2026-08-24T00:00:00.000Z";

describe("the week the founder is looking at", () => {
  it("starts on Monday, whatever day the user opened it", () => {
    assert.equal(weekStart(NOW), MONDAY);
    assert.equal(weekStart("2026-08-24T00:00:00Z"), MONDAY, "Monday itself");
    assert.equal(weekStart("2026-08-30T23:59:59Z"), MONDAY, "Sunday still this week");
    assert.equal(weekStart("2026-08-31T00:00:00Z"), "2026-08-31T00:00:00.000Z", "next Monday");
  });

  it("steps a week at a time in both directions", () => {
    assert.equal(shiftWeek(NOW, 1), "2026-08-31T00:00:00.000Z");
    assert.equal(shiftWeek(NOW, -1), "2026-08-17T00:00:00.000Z");
  });

  it("says nothing rather than guessing when the date is unreadable", () => {
    assert.equal(weekStart("whenever"), null);
    assert.deepEqual(buildWeek({ weekStartIso: "whenever" }), { days: [], undated: [], start: null });
  });
});

describe("cards land on the day they are scheduled for", () => {
  const posts = [
    { id: "b", body: "second", scheduled_at: "2026-08-25T14:00:00Z", status: "scheduled" },
    { id: "a", body: "first", scheduled_at: "2026-08-25T09:00:00Z", status: "scheduled" },
    { id: "c", body: "friday", scheduled_at: "2026-08-28T09:00:00Z", status: "scheduled" },
    { id: "x", body: "last week", scheduled_at: "2026-08-18T09:00:00Z", status: "live" },
    { id: "d", body: "no time", scheduled_at: null, status: "blocked" },
  ];
  const week = buildWeek({ posts, weekStartIso: NOW, now: NOW });

  it("builds exactly seven days", () => {
    assert.equal(week.days.length, 7);
    assert.equal(week.days[0].iso, MONDAY);
  });

  it("orders a day by time of day", () => {
    assert.deepEqual(week.days[1].posts.map((p) => p.id), ["a", "b"]);
    assert.deepEqual(week.days[4].posts.map((p) => p.id), ["c"]);
  });

  it("marks today, and only today", () => {
    assert.deepEqual(week.days.map((d) => d.isToday), [false, true, false, false, false, false, false]);
  });

  it("leaves another week's cards to that week", () => {
    const ids = week.days.flatMap((d) => d.posts.map((p) => p.id));
    assert.ok(!ids.includes("x"), "last week's post is not in this grid");
  });

  it("keeps an undated draft findable instead of dropping it", () => {
    assert.deepEqual(week.undated.map((p) => p.id), ["d"]);
    const ids = week.days.flatMap((d) => d.posts.map((p) => p.id));
    assert.ok(!ids.includes("d"), "a post with no time is on no day");
  });
});

describe("dragging keeps the time of day the user chose", () => {
  it("moves the day and not the hour", () => {
    const moved = dropOnDay(
      { scheduled_at: "2026-08-25T09:30:00Z" },
      "2026-08-27T00:00:00.000Z",
    );
    assert.equal(moved, "2026-08-27T09:30:00.000Z");
  });

  it("gives an undated draft the default slot hour when dropped", () => {
    assert.equal(dropOnDay({ scheduled_at: null }, "2026-08-27T00:00:00.000Z"), "2026-08-27T09:00:00.000Z");
  });

  it("refuses a day it cannot read", () => {
    assert.equal(dropOnDay({ scheduled_at: "2026-08-25T09:00:00Z" }, "someday"), null);
  });

  it("opens the sheet on tomorrow 09:00", () => {
    assert.equal(defaultSlot(NOW), "2026-08-26T09:00:00.000Z");
  });
});

describe("what a card says", () => {
  it("only sounds finished when there is a link to open", () => {
    assert.match(postHeadline({ status: "live", permalink: "https://x/1" }), /Live/);
    assert.doesNotMatch(postHeadline({ status: "live", permalink: null }), /^Live/);
    assert.match(postHeadline({ status: "live", permalink: null }), /no link came back/);
    // D4: only an https address is opened from the card, so only it is offered
    for (const bad of ["javascript:alert(1)", "http://x/1", "not a url", "https://"]) {
      const line = postHeadline({ status: "live", permalink: bad });
      assert.doesNotMatch(line, /open the post/i, `${bad}: offered a link the card will not draw`);
      assert.match(line, /^Live/, `${bad}: a live post stopped saying it is live`);
    }
  });

  it("does not round Unknown up", () => {
    assert.match(postHeadline({ status: "unknown" }), /not counted as live/i);
  });

  it("names why a post is not on the calendar", () => {
    assert.match(
      postHeadline({ status: "blocked", blocked_reason: "missing_scheduled_at" }),
      /No time set/,
    );
  });

  it("has no approval vocabulary in any status label", () => {
    const words = Object.values(STATUS_LABEL).join(" ").toLowerCase();
    for (const banned of ["approve", "approval", "review", "draft", "pending"]) {
      assert.ok(!words.includes(banned), `status labels must not say "${banned}"`);
    }
  });
});

describe("the compose sheet is not a review queue", () => {
  it("has one primary button, and it says Schedule", () => {
    assert.match(view, />\s*\{busy \? "Saving…" : "Schedule"\}/);
  });

  it("never says approve, pending, in review, or draft", () => {
    const copy = view.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, " ").toLowerCase();
    for (const banned of ["approve", "pending review", "in review", "submit for review"]) {
      assert.ok(!copy.includes(banned), `SocialView must not say "${banned}"`);
    }
  });

  it("tells their publishing needs a connected account before the user schedules", () => {
    assert.match(view, /Publishing needs a connected account/);
    assert.match(view, /Nothing here has gone out/);
  });

  it("says Not staffed rather than showing an empty green Social", () => {
    assert.match(view, /"Not staffed"/);
  });

  it("does not hide itself behind a second .view", () => {
    // Found in the browser, not by a test: `.view` is `display:none` unless it
    // also has `.active`, and the page shell already wraps every view in
    // `.view active`. A root of `className="view social-view"` therefore
    // rendered the entire surface into the DOM and showed a blank pane — every
    // unit test still passed, because the markup was all there.
    assert.doesNotMatch(view, /className="view /);
    assert.match(view, /className="social-view"/);
  });

  it("shows a blocked network as Blocked, never as Connect", () => {
    // §5.3 · §12.4 — a button that cannot finish must say why.
    assert.match(view, /!a\.configured\s*\n?\s*\? "Blocked"/);
    assert.match(view, /a\.blocked_reason/);
    /* RESTATED, NOT WEAKENED. The `disabled` assertion pinned that these pills
     * were BUTTONS. They were — and their onClick passed the network name to
     * `onConnect`, whose parameter is the publisher API key, so clicking
     * "linkedin · Connect" posted `api_key: "linkedin"` and the founder was told
     * the publisher rejected a key the user had never typed. There was never an
     * action for the control to perform: one key connects whatever accounts it
     * reaches, the field that takes it is directly below, and disconnecting has
     * its own row. They are status chips now, so `disabled` has nothing to mean
     * — and the rule this test is named for is stronger than before: the word
     * "Connect" is gone from them entirely. See
     * test/social-status-pills-are-not-a-connect-button.test.js. */
    const pills = view.slice(view.indexOf("{accounts.map((a) => ("));
    const oneRow = pills.slice(0, pills.indexOf("))}"));
    assert.doesNotMatch(oneRow, /<button/, "the status pills are controls again");
    assert.doesNotMatch(oneRow, /: "Connect"/, "a status pill reads as a verb again");
  });

  it("says Connected only from a row, never from a default", () => {
    assert.match(view, /a\.status === "connected"\s*\n?\s*\? "Connected"/);
    assert.doesNotMatch(view, /connected: true/);
  });

  it("stops warning about connections once one is connected", () => {
    assert.match(view, /\{!connectedCount && \(/);
  });

  it("only lets an unsent card be dragged", () => {
    assert.match(view, /draggable=\{post\.status === "scheduled" \|\| post\.status === "blocked"\}/);
  });

  it("opens a permalink only when there is one", () => {
    assert.match(view, /post\.status === "live" && post\.permalink &&/);
  });
});
