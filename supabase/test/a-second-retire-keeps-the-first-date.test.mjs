/**
 * A SECOND RETIRE KEEPS THE FIRST DATE. Audit 2026-09-29, wave 2 (F155).
 *
 * `skill_retire` and `retire_policy` updated `retired_at` with no condition
 * on status, so a double click, a retry or a second tab rewrote it: a skill
 * retired at t1 read as retired at t2, and every verdict written between the
 * two now looked like work done while the instruction was in force — the one
 * question the row is kept to answer ("a verdict written last Tuesday has to
 * stay able to answer which instructions were in force").
 * `department_subscription_retire` already said "CAS on status, like every
 * other retire on this plane"; these two now make that true.
 *
 * Executed through the real handler
 * (test/harness/supabase-plane/retire-twice-probe.mjs).
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = join(ROOT, "..");
const PROBE = join(REPO, "test/harness/supabase-plane/retire-twice-probe.mjs");

let probe = null;
let denoAvailable = true;
before(() => {
  try {
    const out = execFileSync("deno", ["run", "-A", PROBE], {
      cwd: REPO, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"],
    });
    probe = JSON.parse(out.trim().split("\n").pop());
  } catch (err) {
    if (/ENOENT|not found/i.test(String(err?.message))) denoAvailable = false;
    else throw err; // a throw inside the probe is a HARNESS defect, not a measurement
  }
});

for (const [name, action] of [["skill", "skill_retire"], ["policy", "retire_policy"]]) {
  describe(`${action}, twice`, () => {
    it("the first retire writes retired_at", (t) => {
      if (!denoAvailable) return t.skip("NOT_MEASURED — deno is not installed");
      const r = probe[name];
      assert.equal(r.first_status, 200);
      assert.ok(r.t1, "the first retire wrote no retired_at");
    });

    it("the second keeps the first retired_at and says it was already retired", (t) => {
      if (!denoAvailable) return t.skip("NOT_MEASURED — deno is not installed");
      const r = probe[name];
      assert.equal(r.second_status, 200);
      assert.equal(r.t2, r.t1, `retired_at rewritten ${r.t1} -> ${r.t2}`);
      assert.equal(r.second_already_retired, true);
      assert.equal(r.second_answer_retired_at, r.t1);
    });

    it("an id that is not in this workspace is still 404", (t) => {
      if (!denoAvailable) return t.skip("NOT_MEASURED — deno is not installed");
      assert.equal(probe[name].missing_status, 404);
    });
  });
}
