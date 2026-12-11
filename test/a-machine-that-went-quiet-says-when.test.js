/**
 * FOUR OF SIX MACHINES WERE GHOSTS, AND THE LIST COULD NOT SAY SO.
 *
 * Measured in production: six Environment rows. Two laptops online, seen
 * seconds ago, each advertising `cli://claude-code` and `cli://cursor`. The
 * other four — `probe`, `probe-rate-limit`, `claimdig-probe` (last heard from
 * two days earlier) and a `sessiontwin-e2e/calc-total` leftover — were test
 * artefacts that will never speak again. Every one of the six carried the same
 * vocabulary: `status`, one of online / stale / offline. So the founder's
 * machine list read "2 online of 6", which is the sentence a fleet with four
 * problems produces, and not the sentence two laptops and four dead probes
 * should produce.
 *
 * The rule these tests hold: an environment that has not reported in days is
 * DORMANT, the row is never deleted, and the report always carries the date —
 * because the entire reason for not deleting the row is that a deleted row
 * cannot say when it went quiet.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  environmentDormancy,
  environmentPresence,
  publicEnvironment,
  ENV_DORMANT_MS,
  ENV_STALE_MS,
} from "../base44/shared/execution-environment.js";

const NOW = Date.parse("2026-08-11T22:00:00.000Z");
const ago = (ms) => new Date(NOW - ms).toISOString();
const DAY = 24 * 60 * 60 * 1000;

/** The two real laptops, as production reported them. */
const laptop = (id) => ({
  id,
  workspace_id: "ws-live",
  label: id,
  machine_fingerprint: `fp:${id}`,
  tools: ["cli://claude-code", "cli://cursor"],
  last_seen_at: ago(20 * 1000),
});

/** The ghosts, as production reported them. */
const ghost = (id, quietMs) => ({
  id,
  workspace_id: "ws-live",
  label: id,
  machine_fingerprint: `fp:${id}`,
  tools: ["cli://claude-code"],
  last_seen_at: ago(quietMs),
});

describe("dormancy is a second dimension, not a fourth status", () => {
  /**
   * THE DISTINGUISHING PAIR. Both are offline. Only one is a ghost, and before
   * this the snapshot had no field in which they could differ.
   */
  it("THE PAIR: a lid closed 20 minutes ago and a probe silent two days are both offline — only one is dormant", () => {
    const closedLid = environmentDormancy(ghost("laptop", 20 * 60 * 1000), NOW);
    const deadProbe = environmentDormancy(ghost("probe", 2 * DAY), NOW);

    // Identical on the axis that already existed…
    assert.equal(environmentPresence(ghost("laptop", 20 * 60 * 1000), NOW).status, "offline");
    assert.equal(environmentPresence(ghost("probe", 2 * DAY), NOW).status, "offline");

    // …and different on the axis that answers the founder's actual question.
    assert.equal(closedLid.dormant, false);
    assert.equal(deadProbe.dormant, true);
  });

  it("status is NOT rewritten — every existing caller keeps the answer it asked for", () => {
    const deadProbe = ghost("claimdig-probe", 2 * DAY);
    // If dormancy had been spelled as a status, this would read "dormant" and
    // `connection-health`, `ops-snapshot` and `hireRunState` would each have
    // silently changed their answer to a question none of them asked.
    assert.equal(environmentPresence(deadProbe, NOW).status, "offline");
    assert.equal(publicEnvironment(deadProbe, NOW).status, "offline");
    assert.equal(publicEnvironment(deadProbe, NOW).status_label, "Offline");
  });

  it("a dormant row carries the DATE it went quiet — the fact a deleted row could not keep", () => {
    const quietSince = ago(2 * DAY);
    const pub = publicEnvironment({ ...ghost("probe-rate-limit", 2 * DAY), last_seen_at: quietSince }, NOW);

    assert.equal(pub.dormant, true);
    assert.equal(pub.quiet_since, quietSince);
    assert.equal(pub.quiet_for_days, 2);
    assert.match(pub.dormancy_label, /Dormant/);
    // The claim names the row field it was derived from, not merely that
    // something derived it.
    assert.equal(pub.dormancy_source, `environment.last_seen_at:${quietSince}`);
  });

  it("nothing is deleted — the ghost is still in the list, still identifiable", () => {
    const rows = [laptop("mac-1"), laptop("mac-2"),
      ghost("probe", 2 * DAY), ghost("probe-rate-limit", 2 * DAY),
      ghost("claimdig-probe", 2 * DAY), ghost("sessiontwin-e2e/calc-total", 3 * DAY)];
    const pub = rows.map((e) => publicEnvironment(e, NOW));

    assert.equal(pub.length, 6, "no row was dropped");
    assert.equal(pub.filter((e) => e.status === "online").length, 2);
    assert.equal(pub.filter((e) => e.dormant).length, 4);
    // "2 online of 6" is now sayable as "2 online, 4 dormant" from the same rows.
    for (const g of pub.filter((e) => e.dormant)) {
      assert.ok(g.quiet_since, `${g.id} must say when it went quiet`);
      assert.ok(g.id && g.label, `${g.id} is still a row, not a hole`);
    }
  });
});

describe("dormancy refuses to invent the numbers it does not have (§38)", () => {
  it("NEVER REPORTED is not dormant — there is no date, so no duration is printed", () => {
    const unborn = { id: "e-new", label: "never linked", last_seen_at: null };
    const d = environmentDormancy(unborn, NOW);

    assert.equal(d.never_seen, true);
    // Calling this dormant would mean deriving "quiet for N days" from a
    // timestamp that does not exist.
    assert.equal(d.dormant, false);
    assert.equal(d.quiet_since, null);
    assert.equal(d.quiet_for_ms, null);
    assert.equal(d.quiet_for_days, null);
    assert.equal(d.label, "Never reported");
    assert.equal(d.source, "environment.last_seen_at:absent");
  });

  it("an unparseable heartbeat is the same absence, not a very old machine", () => {
    const d = environmentDormancy({ id: "e", last_seen_at: "not a date" }, NOW);
    assert.equal(d.never_seen, true);
    assert.equal(d.dormant, false);
    assert.equal(d.quiet_for_days, null);
  });

  it("a heartbeat from the FUTURE yields no duration — an untrusted clock cannot measure silence", () => {
    const future = new Date(NOW + 60 * 60 * 1000).toISOString();
    const d = environmentDormancy({ id: "e", last_seen_at: future }, NOW);

    assert.equal(d.dormant, false);
    assert.equal(d.never_seen, false, "it did report — the clock is the problem, not the silence");
    assert.equal(d.quiet_since, future);
    assert.equal(d.quiet_for_ms, null);
    assert.equal(d.quiet_for_days, null);
    assert.match(d.label, /clock/i);
  });

  it("the boundary is the constant, and it is checked on both sides", () => {
    assert.equal(environmentDormancy({ last_seen_at: ago(ENV_DORMANT_MS - 1000) }, NOW).dormant, false);
    assert.equal(environmentDormancy({ last_seen_at: ago(ENV_DORMANT_MS) }, NOW).dormant, true);
    // And dormancy starts long after offline does — they are not the same line.
    assert.ok(ENV_DORMANT_MS > ENV_STALE_MS);
  });
});
