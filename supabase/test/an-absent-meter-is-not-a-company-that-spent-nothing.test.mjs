/**
 * `model_lane_usage` ANSWERS WITH ZEROS OR WITH A REASON, AND THE DIFFERENCE IS
 * THE WHOLE POINT.
 *
 * `model_lane_calls` is written by a migration that is on disk and NOT applied
 * — pushing it is the founder's act. So the live state today is: the meter
 * table does not exist. The handler's own comment says what that must produce:
 *
 *     "`measured: false` with a named reason, never an empty summary: absent is
 *      not empty, and a caller handed zeros here would render '0 calls' for a
 *      lane that has been armed and answering all week."
 *
 * That branch shipped with nothing asserting it was right.
 * `every-refusal-this-plane-can-emit-is-named-somewhere` caught it —
 * `model_lane_meter_absent` could be returned to a caller and no test named it.
 *
 * NAMING IT WOULD NOT BE ENOUGH. That enumerator is satisfied by the string
 * appearing anywhere in any test file, so a suite that merely mentions the code
 * would close the debt and prove nothing. What follows executes the detector
 * instead, and the assertion that matters most is the NEGATIVE one: a real
 * database failure must NOT be reported as an absent meter. Reporting an outage
 * as "the table was never created" is worse than reporting nothing — it is a
 * §38 fiction that also tells the reader not to worry.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const meter = await import(pathToFileURL(join(ROOT, "functions/_shared/model-lane-meter.ts")).href);
const { isMissingModelLaneCallsRelation, summarizeModelLaneCalls, MODEL_LANE_CALLS_TABLE } = meter;

describe("the detector fires on the signals a missing relation really produces", () => {
  it("PostgREST and Postgres both, by code and by message", () => {
    // 42P01 is Postgres's own undefined_table; PGRST205 is PostgREST failing to
    // find it in the schema cache. Both are what a fresh deployment returns.
    assert.equal(isMissingModelLaneCallsRelation({ code: "42P01" }), true);
    assert.equal(isMissingModelLaneCallsRelation({ code: "PGRST205" }), true);
    assert.equal(
      isMissingModelLaneCallsRelation({ message: "Could not find the table in the schema cache" }),
      true,
    );
    assert.equal(
      isMissingModelLaneCallsRelation({ message: `relation "${MODEL_LANE_CALLS_TABLE}" does not exist` }),
      true,
    );
  });

  it("and NOT on a database that is present and failing", () => {
    /* THE ASSERTION THIS FILE EXISTS FOR. Every error below is a real outage:
     * the table is there and the read did not work. If any of them read as
     * "meter absent", the handler answers `ok: true` and the founder is told
     * their company has no model spend to show — while the plane is on fire. */
    for (const err of [
      { code: "57014", message: "canceling statement due to statement timeout" },
      { code: "53300", message: "too many connections for role" },
      { code: "42501", message: "permission denied for table model_lane_calls" },
      { code: "08006", message: "connection failure" },
      { message: "TypeError: fetch failed" },
      { code: "PGRST301", message: "JWT expired" },
    ]) {
      assert.equal(
        isMissingModelLaneCallsRelation(err),
        false,
        `a real failure (${err.code || err.message}) is being reported as an absent meter`,
      );
    }
  });

  it("no error at all is not a missing table either", () => {
    assert.equal(isMissingModelLaneCallsRelation(null), false);
    assert.equal(isMissingModelLaneCallsRelation(undefined), false);
  });
});

describe("the absent branch answers with a reason and no numbers", () => {
  const SRC = read("functions/workspace/index.ts");
  /* The handler is a Deno edge function with a live Supabase client at the top
   * of its module scope; it cannot be imported here. So this reads the branch
   * as text — and says so, rather than implying it executed it. What IS
   * executed is the detector above, which is the part that decides. */
  const branch = (() => {
    const at = SRC.indexOf('reason: "model_lane_meter_absent"');
    assert.ok(at > 0, "HARNESS: the absent branch is gone or renamed");
    const open = SRC.lastIndexOf("if (isMissingModelLaneCallsRelation", at);
    assert.ok(open > 0 && open < at, "HARNESS: the branch is no longer guarded by the detector");
    // END AT THIS BRANCH'S OWN CLOSE, not a fixed number of characters. The
    // first draft took `+400` and swept in the NEXT return — the measured one,
    // which legitimately calls summarizeModelLaneCalls — so the assertion below
    // failed against code that was correct. A slice wider than its subject is
    // the same defect the migration-gate suite was just repaired for.
    const close = SRC.indexOf("});", at);
    assert.ok(close > at, "HARNESS: the absent branch does not close");
    return SRC.slice(open, close + 3);
  })();

  it("it says measured: false", () => {
    assert.match(branch, /measured:\s*false/);
  });

  it("and emits no summary — not one zero", () => {
    // `summarizeModelLaneCalls` is what produces `calls`, `by_use` and the
    // token tallies. If it is ever spread into this branch, the caller gets a
    // fully-shaped zero report carrying `measured: false` beside it, and every
    // reader that checks the numbers before the flag prints "0 calls".
    assert.doesNotMatch(branch, /summarizeModelLaneCalls/);
    assert.doesNotMatch(branch, /\bcalls:\s*0\b/);
    assert.doesNotMatch(branch, /rows_counted/);
  });

  it("and a database error that is NOT a missing table falls through to a 500", () => {
    const after = SRC.slice(SRC.indexOf('reason: "model_lane_meter_absent"'));
    assert.match(
      after.slice(0, 400),
      /return json\(\{\s*ok:\s*false,\s*measured:\s*false,\s*\.\.\.internalError\(action,\s*usageErr\)\s*\},\s*500\)/,
      "a real read failure must surface as a failure, not as an absent meter",
    );
  });
});

describe("and a measured answer over no rows is still a measured answer", () => {
  it("zero calls with the table present says measured, and counts zero honestly", () => {
    // The mirror case, and the reason the reason-code exists: when the table IS
    // there and genuinely holds nothing, zeros are the truth and must be sent.
    const s = summarizeModelLaneCalls([], { windowHours: 24, since: null });
    assert.equal(s.rows_counted, 0);
    assert.equal(s.rows_capped, false);
    assert.equal(s.window_hours, 24);
    assert.equal(s.totals.calls, 0);
  });

  it("a row the constraints should have made impossible is counted as unattributed, not half-counted", () => {
    const s = summarizeModelLaneCalls([
      { lane_use: "not_a_use", outcome: "not_an_outcome" },
    ]);
    assert.equal(s.rows_unattributed, 1);
    assert.equal(s.totals.calls, 0, "an unreadable row must not inflate the total");
  });
});
