// A question asked twice is still one question, and answering it once ends the wait.
//
// The fold stops the wall clock while a mission waits for a person: every
// `DecisionQueued` increments `awaitOpen`, and the wait closes when the LAST
// open decision resolves. But `decisions_pending` is keyed by decision id, and
// the id is a hash of (effectId, question) — so two concurrent proposals of the
// same effect queue the SAME id twice. Before this guard the counter went to 2,
// the single `DecisionResolved` took it to 1, and nothing could ever take it to
// 0: `awaitSince` never cleared, `consumed()` subtracted an open wait that grew
// exactly as fast as the clock, and the mission's wall-clock budget stopped
// advancing for good. The runtime's own bound on an unattended mission silently
// disappeared.
//
// The fixture is written through the real `Log` and the real `queue()` /
// `resolve()` in a temp directory, so the duplicate is the shape the runtime
// itself appends, not a hand-built event list. `hmacKey: null` keeps this test
// away from any HOME key file.
//
// THE DISTINGUISHING OBSERVABLES: after the one answer, `awaitOpen` is 0,
// `awaitSince` is null, the duplicate is counted, and `wallClockMs` moves across
// a real sleep. The control cases pin that the guard did not over-reach: two
// DIFFERENT open questions still hold the clock until both are answered, and
// the same question asked again AFTER it was answered still opens a new wait.

import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Log } from "../src/log.js";
import { fold } from "../src/state.js";
import { consumed, declareBudget } from "../src/budget.js";
import { queue, resolve } from "../src/decisions.js";

const dirs = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

function freshLog() {
  const dir = mkdtempSync(join(tmpdir(), "stwin-dup-queue-"));
  dirs.push(dir);
  const log = new Log(dir, { hmacKey: null });
  log.append("MissionCreated", { id: "mi_dup", goal: "g" });
  return log;
}

const ask = (log, effectId, question = "run it?") =>
  queue(log, { effectId, question, byDefault: "deny", deadlineMs: 60_000, reason: "test" });

const answer = (log, id) => resolve(log, id, { choice: "approve", author: "founder" });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Two `consumed()` readings either side of a real sleep. */
async function clockAcross(state, ms) {
  state.budget = declareBudget({ wallClock: "1h" });
  const before = consumed(state).wallClockMs;
  await sleep(ms);
  const afterMs = consumed(state).wallClockMs;
  return afterMs - before;
}

describe("a duplicate queued decision does not freeze the mission's clock", () => {
  test("one question queued twice and answered once closes the wait", async () => {
    const log = freshLog();
    const first = ask(log, "ef_same");
    const second = ask(log, "ef_same");
    assert.equal(first.id, second.id, "fixture: the two queues must share one decision id");
    answer(log, first.id);

    const events = log.read();
    assert.equal(events.filter((e) => e.type === "DecisionQueued").length, 2,
      "fixture: the ledger must carry the duplicate DecisionQueued");

    const s = fold(events);
    assert.equal(s.decisions_pending.size, 0, "the only question was answered");
    assert.equal(s.awaitOpen, 0,
      `awaitOpen is ${s.awaitOpen} after the only open question was answered — the wait can never close`);
    assert.equal(s.awaitSince, null, "awaitSince did not clear — consumed() will subtract a wait that never ends");
    assert.equal(s.decisionsQueuedDuplicate, 1, "the duplicate DecisionQueued was not recorded");

    const moved = await clockAcross(s, 80);
    assert.ok(moved >= 40,
      `wallClockMs advanced ${moved}ms across an 80ms sleep — the mission's wall-clock budget is frozen`);
  });

  test("the clock stays stopped while the duplicated question is still open", async () => {
    // The guard must not close a wait that is genuinely still open.
    const log = freshLog();
    ask(log, "ef_same");
    ask(log, "ef_same");
    const s = fold(log.read());
    assert.equal(s.awaitOpen, 1);
    assert.notEqual(s.awaitSince, null);
    assert.equal(s.decisionsQueuedDuplicate, 1);
    const moved = await clockAcross(s, 80);
    assert.ok(moved <= 20, `the clock ran ${moved}ms while the mission waited on an open question`);
  });

  test("two different open questions still hold the clock until both are answered", async () => {
    const log = freshLog();
    const a = ask(log, "ef_a");
    const b = ask(log, "ef_b");
    assert.notEqual(a.id, b.id);
    answer(log, a.id);

    const s = fold(log.read());
    assert.equal(s.awaitOpen, 1, "a distinct question was counted as a duplicate");
    assert.notEqual(s.awaitSince, null, "the wait closed while a different question was still open");
    assert.equal(s.decisionsQueuedDuplicate, 0);

    answer(log, b.id);
    const done = fold(log.read());
    assert.equal(done.awaitOpen, 0);
    assert.equal(done.awaitSince, null);
  });

  test("the same question asked again after it was answered opens a new wait", async () => {
    // A guard keyed on "ever seen" instead of "currently pending" would swallow
    // this and let a mission work through a real second wait on the clock.
    const log = freshLog();
    const first = ask(log, "ef_same");
    answer(log, first.id);
    ask(log, "ef_same");

    const s = fold(log.read());
    assert.equal(s.awaitOpen, 1);
    assert.notEqual(s.awaitSince, null);
    assert.equal(s.decisionsQueuedDuplicate, 0, "a re-ask after an answer is not a duplicate");
  });
});
