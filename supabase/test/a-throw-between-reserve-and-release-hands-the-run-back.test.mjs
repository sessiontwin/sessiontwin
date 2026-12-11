/**
 * A THROW BETWEEN THE RESERVE AND THE RELEASE HANDS THE RUN BACK (register W2,
 * the `withReservedRun` half).
 *
 * `reserve_mission_run` spends one of their runs before any mission row exists.
 * Every door handed it back by a hand-written `release_mission_run` on each
 * failure branch — with no `finally`, so a throw between the two kept the run
 * (a third of a free month, for work that never started), and with the
 * release's answer never read, so a release that failed told no one.
 *
 * `_shared/reserved-run.ts` `withReservedRun` owns the pair: it reserves, runs
 * the door's body, and hands the run back in `finally` unless the body called
 * `spend()` — which a door does the moment its mission row exists, because
 * that run was used. A release that errors or throws is written to the log by
 * `logInternalError`, never dropped, and never replaces the error that caused
 * it.
 *
 * EXECUTED: `test/harness/supabase-plane/reserved-run-probe.mjs` drives the
 * helper with a counting client and the REAL `workspace/index.ts` doors
 * `founder_instruct` and `hire_agent` (first work) on the supabase-fake.
 * `denoAvailable: false` is NOT_MEASURED, never a pass.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { planeProbeResults } from "./lib/plane-probe.mjs";

const NOT_MEASURED = "NOT_MEASURED: deno is not installed, so nothing was executed — this is not a pass";
const probe = () => {
  const p = planeProbeResults("reserved-run");
  assert.ok(p.denoAvailable, NOT_MEASURED);
  return p.results;
};
const helper = () => {
  const H = probe().helper;
  assert.ok(H, "_shared/reserved-run.ts does not exist — there is no withReservedRun to hand a run back");
  return H;
};

describe("withReservedRun: the run comes back unless a mission spent it", () => {
  it("a body that spent the run keeps it — one reserve, no release", () => {
    const r = helper().spent;
    assert.deepEqual(
      { status: r.status, value: r.value, reserve: r.reserve_calls, release: r.release_calls },
      { status: "ran", value: "mission-1", reserve: 1, release: 0 },
    );
  });

  it("a body that returned without spending (an idempotent answer) hands it back once", () => {
    const r = helper().returned_unspent;
    assert.equal(r.status, "ran");
    assert.equal(r.value, "idempotent");
    assert.equal(r.release_calls, 1);
  });

  it("a body that THREW hands it back once, and the original error still reaches the caller", () => {
    const r = helper().thrown;
    assert.equal(r.release_calls, 1, "a throw between reserve and release kept their run");
    assert.equal(r.thrown, "probe: thrown between reserve and release");
  });

  it("a throw AFTER the mission row exists does not refund a run the mission is using", () => {
    const r = helper().thrown_after_spend;
    assert.equal(r.release_calls, 0);
    assert.equal(r.thrown, "probe: thrown after the mission row");
  });

  it("a reserve that errored runs nothing and is not the cap; a row of nulls is the cap", () => {
    const H = helper();
    assert.deepEqual(
      { status: H.reserve_error.status, ran: H.reserve_error.ran, release: H.reserve_error.release_calls },
      { status: "reserve_failed", ran: false, release: 0 },
    );
    assert.deepEqual(
      { status: H.reserve_row_of_nulls.status, ran: H.reserve_row_of_nulls.ran, release: H.reserve_row_of_nulls.release_calls },
      { status: "capped", ran: false, release: 0 },
    );
  });

  it("a release that answered an error is written to the log, not dropped", () => {
    const r = helper().release_error;
    assert.equal(r.release_calls, 1);
    assert.equal(r.release_logged, true, "the failed release left no line in the log");
    assert.equal(r.status, "ran", "a failed hand-back does not turn the door's own answer into a fault");
  });

  it("a release that THREW is logged and does not replace the fault that caused it", () => {
    const r = helper().release_throws;
    assert.equal(r.release_logged, true);
    assert.equal(r.thrown, "probe: the original fault");
  });
});

describe("the real doors: a throw between reserve and release leaks no run", () => {
  for (const door of ["founder_instruct", "hire_agent"]) {
    it(`${door}: control — the mission is created and the run stays spent`, () => {
      const r = probe()[door].control;
      assert.equal(r.status, 200, JSON.stringify(r));
      assert.equal(r.missions_created, 1);
      assert.equal(r.reserve_calls, 1);
      assert.equal(r.release_calls, 0, "a created mission's run was handed back");
      assert.equal(r.runs_used, 1);
    });

    it(`${door}: a missions insert that throws hands the run back`, () => {
      const r = probe()[door].insert_throws;
      assert.equal(r.status, 500, JSON.stringify(r));
      assert.equal(r.missions_created, 0);
      assert.equal(r.reserve_calls, 1);
      assert.equal(r.release_calls, 1, "the throw skipped the hand-written release");
      assert.equal(r.runs_used, 0, "a run was spent on work that never started");
    });
  }

  it("founder_instruct: an insert that failed while the release also failed says so in the log", () => {
    const r = probe().founder_instruct.insert_fails_release_fails;
    assert.equal(r.status, 500, JSON.stringify(r));
    assert.equal(r.release_calls, 1);
    assert.equal(r.release_logged, true, "the release's error was read by no one");
  });
});
