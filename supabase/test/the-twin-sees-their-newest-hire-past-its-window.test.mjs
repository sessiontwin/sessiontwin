/**
 * THE TWIN SEES THEIR NEWEST HIRE, HOWEVER MANY EMPLOYEES CAME BEFORE (register W8).
 *
 * `advance` fed the Twin fold an unordered `.limit(80)` of `agents`, with a
 * literal 80 beside `TWIN_FOLD_CAPS.agents`, while its comments said the fold
 * "reads every row". Measured 2026-09-29 through the real handler: eighty
 * older, retired employees, then one new hire — the next tick's snapshot did
 * not name them, `delta_kinds` was `[]`, and `employee_hired` never fired.
 *
 * The window is now ordered newest first and sized by `TWIN_FOLD_CAPS.agents`,
 * so a new hire is always inside it. What falls outside is the OLDEST rows,
 * and the fold says so (`people.truncated`), never "every row".
 *
 * EXECUTED: `test/harness/supabase-plane/twin-fold-agents-window-probe.mjs`.
 * `denoAvailable: false` is NOT_MEASURED, said in every assertion.
 */
import { it } from "node:test";
import assert from "node:assert/strict";
import { planeProbeResults } from "./lib/plane-probe.mjs";

const NOT_MEASURED = "NOT_MEASURED: deno is not installed, so the workspace handler was never executed — this is not a pass";
const probe = () => planeProbeResults("twin-fold-agents-window");

it("HARNESS: both ticks folded, and the window really was full", () => {
  const { denoAvailable, results: R } = probe();
  assert.ok(denoAvailable, NOT_MEASURED);
  assert.equal(R.t1.status, 200);
  assert.equal(R.t1.error, null, `the first fold failed: ${R.t1.error}`);
  assert.equal(R.t2.error, null, `the second fold failed: ${R.t2.error}`);
  assert.equal(R.employees_in_state, R.cap, "the fixture did not fill the fold's window");
});

it("the new hire is in the Twin's state, past a full window of older employees", () => {
  const { denoAvailable, results: R } = probe();
  assert.ok(denoAvailable, NOT_MEASURED);
  assert.equal(R.hired_in_state, true, JSON.stringify(R));
});

it("and their hire is a delta, so a subscription on employee_hired can hear it", () => {
  const { denoAvailable, results: R } = probe();
  assert.ok(denoAvailable, NOT_MEASURED);
  assert.ok((R.t2.delta_kinds || []).includes("employee_hired"), JSON.stringify(R.t2));
});

it("a full window says it is a window — people.truncated, never 'every row'", () => {
  const { denoAvailable, results: R } = probe();
  assert.ok(denoAvailable, NOT_MEASURED);
  assert.equal(R.people_truncated, true);
});
