// The founder's silence must not spend the mission's budget.
//
// MEASURED on a live self-build mission, 2026-08-10. It queued four decisions —
// `grep`, a module load, and its own test suite twice — at 15:45:00, and the
// last was answered at 15:59:07. **14 of its 60 wall-clock minutes**, 23% of
// its life, spent blocked on a person, with someone answering within minutes.
// It then died at the wall budget with the work written and uncommitted, and
// the ledger recorded "budget exhausted".
//
// Nothing in that record was false and all of it was misleading. The wall-clock
// budget is a bound on how long the RUNTIME may work unattended; charging it for
// a human's response latency makes the founder the dispatcher by way of the
// stopwatch. A founder who walks away for eight hours — which is the entire
// product — would lose every mission that asks anything, and the reason on the
// ledger would name the budget rather than their absence.
//
// THE DISTINGUISHING OBSERVABLE (rule 4): two missions with identical ledgers
// except that one waited ten minutes for an answer. Their consumed wall-clock
// must differ by that ten minutes. Asserting only "waiting is subtracted" would
// pass against a version that subtracts the same interval twice — which runs the
// budget backwards, so the over-subtraction cases are pinned too.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { fold } from "../../src/state.js";
import { consumed, fmt, declareBudget } from "../../src/budget.js";
import { Supervisor } from "../../src/supervise.js";

const T0 = Date.parse("2026-08-10T15:00:00.000Z");
const at = (min) => new Date(T0 + min * 60000).toISOString();

/** A ledger with a start, then whatever decision traffic the case needs. */
function ledger(events) {
  return [
    { seq: 1, ts: at(0), type: "MissionCreated", payload: { id: "mi_1", goal: "g" } },
    ...events.map((e, i) => ({ seq: i + 2, ...e })),
  ];
}

const queued = (min, id) => ({ ts: at(min), type: "DecisionQueued", payload: { id, effectId: `ef_${id}` } });
const resolved = (min, id) => ({ ts: at(min), type: "DecisionResolved", payload: { id, decision: "approve" } });

/** Wall-clock the fold reports, in whole minutes, with `now` pinned. */
function wallMinutes(events, nowMin) {
  const s = fold(ledger(events));
  s.budget = declareBudget({ wallClock: "1h" });
  const real = Date.now;
  Date.now = () => T0 + nowMin * 60000;
  try { return Math.round(consumed(s).wallClockMs / 60000); }
  finally { Date.now = real; }
}

describe("time spent waiting for a human is not charged to the mission", () => {
  test("a mission that waited ten minutes is charged ten minutes less", () => {
    // The pair. Identical ledgers, identical `now`; the only difference is the
    // wait, and the whole difference must show up in the number.
    const withoutWait = wallMinutes([], 60);
    const withWait = wallMinutes([queued(10, "d1"), resolved(20, "d1")], 60);

    assert.equal(withoutWait, 60);
    assert.equal(withWait, 50,
      `ten minutes of waiting were charged to the mission: ${withWait} vs ${withoutWait}`);
  });

  test("four questions asked together are ONE wait, not four", () => {
    // The over-subtraction that would run the budget backwards. This is the
    // exact shape of the live incident: four decisions queued at once and
    // answered over the following fourteen minutes.
    const events = [
      queued(10, "a"), queued(10, "b"), queued(10, "c"), queued(10, "d"),
      resolved(15, "a"), resolved(20, "b"), resolved(22, "c"), resolved(24, "d"),
    ];
    assert.equal(wallMinutes(events, 60), 46,
      "overlapping waits were summed — the mission was only ever blocked once");
  });

  test("two separate waits are both subtracted", () => {
    const events = [queued(5, "a"), resolved(10, "a"), queued(30, "b"), resolved(40, "b")];
    assert.equal(wallMinutes(events, 60), 45);
  });

  test("a wait that is still OPEN is subtracted live", () => {
    // Otherwise a mission sitting on an unanswered question looks like it is
    // working, and the founder returns to a budget spent on their own silence.
    assert.equal(wallMinutes([queued(10, "a")], 60), 10,
      "an unanswered question kept charging the mission while nothing ran");
  });

  test("a duplicate or replayed resolution cannot credit time twice", () => {
    // Rule 11: what input makes this stop being a measurement? A second
    // `DecisionResolved` for an id already closed would drive the counter
    // negative and start crediting waits that never happened.
    const events = [queued(10, "a"), resolved(20, "a"), resolved(25, "a"), resolved(40, "a")];
    assert.equal(wallMinutes(events, 60), 50);
  });

  test("a resolution for a decision that was never queued changes nothing", () => {
    assert.equal(wallMinutes([resolved(20, "ghost")], 60), 60);
  });

  test("a clock that ran backwards is skipped, never applied", () => {
    // Not clamped to something plausible — skipped. A negative interval is not
    // evidence of anything, and inventing a value from it would be the
    // failed-measurement-reads-as-a-measurement shape.
    assert.equal(wallMinutes([queued(30, "a"), resolved(10, "a")], 60), 60);
  });

  test("it can never make the mission look like it ran for less than zero", () => {
    const events = [queued(1, "a"), resolved(59, "a")];
    const v = wallMinutes(events, 5);
    assert.ok(v >= 0, `wall clock went negative: ${v}`);
  });

  test("a ledger with no decisions at all behaves exactly as before", () => {
    // Backward compatibility. A state folded before these counters existed
    // knows of no waiting, and 0 reproduces what it was written against.
    const s = fold(ledger([]));
    delete s.awaitedHumanMs; delete s.awaitSince; delete s.awaitOpen;
    s.budget = declareBudget({ wallClock: "1h" });
    const real = Date.now;
    Date.now = () => T0 + 30 * 60000;
    try { assert.equal(Math.round(consumed(s).wallClockMs / 60000), 30); }
    finally { Date.now = real; }
  });

  test("the status line SHOWS the time it did not charge", () => {
    // A budget that quietly runs slower than the wall clock is a number nobody
    // can check, and the first person to notice would conclude the meter was
    // broken. Verified at the layer the founder actually reads (rule 6).
    const s = fold(ledger([queued(10, "a"), resolved(24, "a")]));
    s.budget = declareBudget({ wallClock: "1h" });
    const real = Date.now;
    Date.now = () => T0 + 60 * 60000;
    try {
      const line = fmt(s);
      assert.match(line, /46m\/60m/, line);
      assert.match(line, /14m awaiting you, not charged/, line);
    } finally { Date.now = real; }
  });

  test("a mission that never waited says nothing about waiting", () => {
    // A note that appears when nothing happened trains its reader to skim.
    const s = fold(ledger([]));
    s.budget = declareBudget({ wallClock: "1h" });
    assert.doesNotMatch(fmt(s), /awaiting you/);
  });
});

describe("the supervisor's wait ceiling uses execution time, not raw wall clock", () => {
  // `remainingWallClockMs` feeds `settleDecisions`'s `min()`. If it still
  // subtracts `now - startedAt`, a mission sitting on Judgment looks out of
  // budget and the supervisor defaults the question — waiting killed the
  // mission by another door than `consumed()`.
  const remainingOf = (events, nowMin) => {
    const sup = Object.create(Supervisor.prototype);
    sup.state = () => {
      const s = fold(ledger(events));
      s.budget = declareBudget({ wallClock: "1h" });
      return s;
    };
    const real = Date.now;
    Date.now = () => T0 + nowMin * 60000;
    try { return sup.remainingWallClockMs(); }
    finally { Date.now = real; }
  };

  test("ten minutes of waiting leave ten extra minutes of budget", () => {
    const withoutWait = remainingOf([], 60);
    const withWait = remainingOf([queued(10, "d1"), resolved(20, "d1")], 60);
    assert.equal(withoutWait, 0);
    assert.equal(withWait, 10 * 60000,
      `waiting shrank the wait ceiling: ${withWait} vs ${withoutWait}`);
  });

  test("an unanswered question does not expire the wait ceiling", () => {
    // 60m elapsed, queued at 10m and still open → 10m of execution, 50m left.
    const left = remainingOf([queued(10, "a")], 60);
    assert.equal(left, 50 * 60000,
      `an open Judgment was charged as work: remaining ${left}`);
  });
});
