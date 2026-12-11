/**
 * The Brief rendered twenty-one identical rows: an empty name above the words
 * "Unknown — insufficient evidence."
 *
 * Every one of those rows had already passed a filter requiring
 * `verdict_source === "verdict"` and a PASS/FAIL verdict line — they are
 * precisely the missions the independent verifier DID grade. The builder
 * simply never carried `title`, `body` or `evidence_ok` off the card, and the
 * view reads `item.evidence_ok ? body : "Unknown — insufficient evidence."`,
 * so a missing field rendered as a claim about the world.
 *
 * This is the fake-green defect pointing the other way, and it is not the
 * safer direction it appears to be: a founder told the machine knows nothing
 * about twenty-one missions learns to stop reading the list. §38 forbids
 * reporting an unmeasured thing as measured; it equally forbids reporting a
 * measured thing as unknown.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { overnightItemsFromMissionCards, withinLastDay } from "../src/lib/brief-overnight.js";

const card = (over = {}) => ({
  id: "m1",
  goal: "Ship the invoice rounding fix",
  verdict_source: "verdict",
  verified_line: "PASS",
  verified: true,
  // "Handled in the last 24h" is a claim about time, so a card that means to
  // land there must carry a time. Fixtures that omit it now land under
  // "Verified earlier", which is the point — see the last test in this file.
  updated_at: new Date(Date.now() - 60_000).toISOString(),
  ...over,
});

describe("evidence that exists is not reported as missing", () => {
  it("a verdict-graded mission carries its name and its evidence", () => {
    const [item] = overnightItemsFromMissionCards([card()]);
    assert.equal(item.title, "Ship the invoice rounding fix");
    assert.equal(item.evidence_ok, true, "a graded verdict IS evidence");
    assert.match(item.body, /independent verifier/);
    assert.equal(item.tier, "handled");
  });

  it("a FAIL is named as clearly as a PASS", () => {
    const [item] = overnightItemsFromMissionCards([
      card({ verified_line: "FAIL", verified: false }),
    ]);
    assert.equal(item.evidence_ok, true);
    assert.match(item.body, /did not pass/);
    assert.equal(item.tier, "important");
  });

  it("no row is ever nameless", () => {
    const [item] = overnightItemsFromMissionCards([card({ goal: null })]);
    assert.ok(item.title, "an empty name renders as a blank row");
    assert.equal(item.title, "Untitled mission");
  });

  it("evidence_ok is never claimed for an ungraded card — it is filtered out", () => {
    // The honesty of `evidence_ok: true` rests entirely on this filter.
    const out = overnightItemsFromMissionCards([
      card({ verdict_source: null }),
      card({ verified_line: "UNVERIFIED" }),
      card({ verified_line: "" }),
    ]);
    assert.deepEqual(out, [], "only verdict-graded cards may claim evidence");
  });

  it("the body is a restatement, never a sentence for a line we did not get", () => {
    const [item] = overnightItemsFromMissionCards([card({ verified_line: "PASS · failed" })]);
    assert.match(item.body, /verifier passed it, but the mission itself ended failed/);
  });

  it("the 24h heading is only used when there is a timestamp to justify it", () => {
    // The heading claimed a window over data that carried no time at all, so
    // every verified card in the latest 80 rows — however old — read as last
    // night's work. Absent time is not recent time.
    const noStamp = overnightItemsFromMissionCards([card({ updated_at: null })])[0];
    assert.equal(noStamp.tier, "verified_earlier", "no timestamp may not claim the window");

    const old = overnightItemsFromMissionCards([
      card({ updated_at: new Date(Date.now() - 40 * 60 * 60 * 1000).toISOString() }),
    ])[0];
    assert.equal(old.tier, "verified_earlier", "40h ago is not the last 24h");

    const recent = overnightItemsFromMissionCards([card()])[0];
    assert.equal(recent.tier, "handled");

    // Still reported either way — this filters the heading, never the row.
    assert.ok(noStamp.title && old.title && recent.title);
  });

  it("withinLastDay refuses garbage rather than guessing", () => {
    assert.equal(withinLastDay(null), false);
    assert.equal(withinLastDay("not a date"), false);
    assert.equal(withinLastDay(""), false);
    // a future stamp is not "the last 24h" either
    assert.equal(withinLastDay(new Date(Date.now() + 60_000).toISOString()), false);
  });
});
