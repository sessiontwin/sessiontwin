/**
 * A CAPPED ROSTER IS NOT A HEADCOUNT.
 *
 * Audit F244 (2026-09-29), measured through the real workspace handler: the
 * live roster read is capped (OS_BRIEF_CAPS.agents, a cap + 1 probe) and the
 * handler MEASURES the cut as `data_limits.agents_truncated` — but the
 * founder_query headcount and department arms never read it. With 81 live
 * employees (80 engineers hired first, then Legal) it answered "80 hired" and
 * "1 of 18 departments staffed. Not staffed: … " with Legal unstaffed.
 *
 * Asserted on the answers the handler returned, through
 * `test/harness/supabase-plane/founder-query-capped-roster-probe.mjs`.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PROBE = join(REPO, "test", "harness", "supabase-plane", "founder-query-capped-roster-probe.mjs");

/* Computed at module top level, never inside describe(): on Node 22 a throw
 * inside a describe body prints `not ok` and still exits 0. */
let denoAvailable = true;
let r = null;
try {
  const out = execFileSync("deno", ["run", "-A", PROBE], {
    cwd: REPO, encoding: "utf8", timeout: 180_000, stdio: ["ignore", "pipe", "pipe"],
  });
  r = JSON.parse(out.trim().split("\n").pop());
} catch (err) {
  if (/ENOENT|not found/i.test(String(err?.message))) denoAvailable = false;
  else throw err; // a throw inside the probe is a HARNESS defect, not a pass
}

describe("founder_query — headcount and departments over a capped roster", () => {
  it("deno is installed, or this file proves nothing and says so", () => {
    assert.ok(denoAvailable, "deno is not installed — every assertion below is NOT_MEASURED");
    assert.ok(r, "the probe printed nothing");
  });

  it("CONTROL — 80 live employees fit the read: the count is exact", () => {
    assert.equal(r.exact80.headcount.agents_truncated, false);
    assert.equal(r.exact80.headcount.answer, "80 hired (hiredEmployees).");
    assert.match(r.exact80.departments.answer, /^1 of 18 departments staffed\. Not staffed: /);
  });

  it("81 live employees: the read was cut, so the headcount is a floor, never an exact 80", () => {
    const h = r.cut81.headcount;
    assert.equal(h.agents_truncated, true, "the fixture did not cut the roster");
    assert.equal(h.status, 200);
    assert.doesNotMatch(h.answer, /^80 hired/, `a capped read answered as the whole roster: ${h.answer}`);
    assert.match(h.answer, /at least 80/i);
  });

  it("81 live employees: no department is named unstaffed off a cut roster", () => {
    const d = r.cut81.departments;
    assert.equal(d.status, 200);
    assert.doesNotMatch(d.answer, /Not staffed:/, `a department was called unstaffed off a capped read: ${d.answer}`);
    assert.doesNotMatch(d.answer, /^1 of 18 departments staffed\./);
    assert.match(d.answer, /Unknown/);
  });
});
