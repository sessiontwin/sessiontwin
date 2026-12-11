/**
 * A run that carries nobody must not look like a run that carries somebody.
 *
 * REGRESSION SOURCE — 2026-08-27. `bin/morning.js:792` called `runMission`
 * without an `employee` key, `lib/run.js` defaulted it to null,
 * `materializeEmployee` answered `{ok:false, reason:"no_employee"}`, and
 * `employeeLine` rendered that as `null`. Every `morning run` therefore handed
 * the agent no role and no skills and printed NOT ONE CHARACTER about it. The
 * skills lane was built, tested and deployed against that silence for weeks,
 * and the first attempt at an A/B measured n=0 because both arms would have
 * been skill-less and the terminal would have said nothing either time.
 *
 * The defect is not the missing argument — the CLI genuinely has no employee to
 * pass. The defect is that the absence was invisible.
 *
 * These tests fail if the unbound path ever goes silent again, if the notice
 * appears when an employee IS present, if it nags through the demo, if it names
 * `morning watch` as the remedy from inside `morning watch`, or if the call
 * site in `run.js` is removed while the renderer stays.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { materializeEmployee, employeeLine, unboundRunLine } from "../lib/knowledge-pack.js";

const NOBODY = null;
const EMPLOYEE = { id: "ag_1", display_name: "Ada", role_title: "Senior Engineer" };

/** What run.js actually feeds the renderer, so the tests cannot drift from it. */
function outcome(employee, repo = "/tmp/does-not-need-to-exist-for-a-refusal") {
  return materializeEmployee(employee, repo);
}

test("a run with no employee says so — this is the silence that cost weeks", () => {
  const line = unboundRunLine(outcome(NOBODY), { demo: false, provenance: "local" });
  assert.ok(line, "an unbound `morning run` printed nothing at all — the original defect, exactly");
  assert.match(line, /unbound run/);
  assert.match(line, /no employee/);
});

test("the notice names the path that does carry an employee", () => {
  const line = unboundRunLine(outcome(NOBODY), { demo: false, provenance: "local" });
  assert.match(line, /morning watch/,
    "a fact the reader cannot act on is a warning, not a fact");
  assert.doesNotMatch(line, /WARN|ERROR|✗|⚠/,
    "running unbound is not an error — this is a statement of what this run is");
});

test("a claimed mission is never told to use the command it is already inside", () => {
  const line = unboundRunLine(outcome(NOBODY), { demo: false, provenance: "remote" });
  assert.ok(line, "an unhired workspace claiming work is unbound too, and equally invisible");
  assert.doesNotMatch(line, /morning watch/,
    "`morning watch` IS the caller here — naming it as the remedy is fiction");
  assert.match(line, /Mission Control/,
    "the remedy for a claim with no employee is hiring, and it must say where");
});

test("an employee who IS present produces no notice", () => {
  const applied = outcome(EMPLOYEE, "/tmp");
  // materializeEmployee may refuse on a read-only or odd path; only the ok
  // case is the one under test, and the shaped-but-unwritten case below covers
  // the rest.
  if (applied.ok) {
    assert.equal(unboundRunLine(applied, { demo: false, provenance: "local" }), null);
  }
  assert.equal(unboundRunLine({ ok: true, name: "employee", role: "Senior Engineer" },
    { demo: false, provenance: "local" }), null,
  "a bound run was told it was unbound");
});

test("the demo does not nag", () => {
  for (const provenance of ["local", "remote"]) {
    assert.equal(unboundRunLine(outcome(NOBODY), { demo: true, provenance }), null,
      "the demo has no company and no employee by construction; a notice there is noise");
  }
});

test("a refusal already spoken by employeeLine is not spoken twice", () => {
  for (const reason of ["write_failed", "escapes_repo"]) {
    const applied = { ok: false, reason, error: "boom" };
    assert.ok(employeeLine(applied), "precondition: employeeLine reports this one");
    assert.equal(unboundRunLine(applied, { demo: false, provenance: "local" }), null,
      `two lines for one event: ${reason}`);
  }
});

test("an employee carrying neither a name nor a role is its own fact", () => {
  const applied = outcome({ id: "ag_1", display_name: "", role_title: "" });
  assert.equal(applied.reason, "nothing_to_carry", "precondition");
  const line = unboundRunLine(applied, { demo: false, provenance: "remote" });
  assert.ok(line, "an employee who identifies nobody was silent too");
  assert.doesNotMatch(line, /no skills/,
    "skills ride in on the same claim and may well have been written — do not claim otherwise");
});

test("the renderer is actually called where the employee is materialized", () => {
  const run = readFileSync(new URL("../lib/run.js", import.meta.url), "utf8");
  assert.match(run, /unboundRunLine\(employeeContext, \{ demo, provenance \}\)/,
    "the notice exists and nothing invokes it — the defect this file exists to stop, one layer along");
  assert.match(run, /if \(unbound\) console\.error\(unbound\)/,
    "the line is computed and thrown away");
});
