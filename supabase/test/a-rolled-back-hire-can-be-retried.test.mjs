/**
 * A ROLLED-BACK HIRE CAN BE RETRIED, AS ITS OWN REFUSAL SAYS.
 *
 * Audit F3 (2026-09-29), measured through the real workspace handler: a
 * transient fault at employee_create's commit flip rolled the hire back — and
 * the compensating pass RETIRED the `engineer-standard` skill the call had
 * just created. The 500's `next` said "Fix the cause and call employee_create
 * again"; doing exactly that answered 409 `skill_retired`, and every later
 * hire from the same template would carry 0 of its standard.
 *
 * A skill created by the failed call is granted only to the archived, failed
 * employee — inert — so it is left active and reported in `left_in_place`,
 * and the retry reuses it. Through
 * `test/harness/supabase-plane/employee-create-rollback-retry-probe.mjs`.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PROBE = join(REPO, "test", "harness", "supabase-plane", "employee-create-rollback-retry-probe.mjs");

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

describe("employee_create — rolled back at the commit, then retried", () => {
  it("deno is installed, or this file proves nothing and says so", () => {
    assert.ok(denoAvailable, "deno is not installed — every assertion below is NOT_MEASURED");
    assert.ok(r, "the probe printed nothing");
  });

  it("CONTROL — the fault rolled the hire back and told them to call employee_create again", () => {
    assert.equal(r.first.status, 500);
    assert.equal(r.first.reason, "employee_create_rolled_back");
    assert.match(r.first.next, /call employee_create again/);
  });

  it("the rollback leaves the skill it created usable, and says it left it", () => {
    assert.deepEqual(r.skillsAfterRollback, [{ slug: "engineer-standard", status: "active" }],
      `the rollback retired the skill its own retry needs: ${JSON.stringify(r.skillsAfterRollback)}`);
    assert.ok((r.first.left_in_place || []).some((l) => l.table === "skills"),
      `a row left standing is named: ${JSON.stringify(r.first.left_in_place)}`);
  });

  it("the retry their refusal prescribed succeeds", () => {
    assert.equal(r.retry.status, 200, `retry answered ${r.retry.status} ${r.retry.reason}: ${r.retry.error}`);
    assert.ok(r.agentsAfter.some((a) => a.status === "active" && a.hire_phase === "ready"));
  });
});
