/**
 * A REMOVED FIXED HOUR CAN BE ADDED BACK. Audit 2026-09-29, wave 2 (F159).
 *
 * `social_slot_retire` deactivates and never deletes, and `social_slot` is
 * `unique (workspace_id, weekday, hour, minute)` with no WHERE clause, so the
 * retired row kept the key. Adding the hour back hit the constraint and the
 * handler answered 409 "That hour is already one of your fixed times." under
 * a list that no longer showed it — and no action reactivates a slot, so the
 * hour was lost for good.
 *
 * Now a duplicate on create first brings back the matching INACTIVE row
 * (a conditional update on `active = false`); only an active row holding the
 * key is still "already one of your fixed times". Executed through the real
 * handler with the migration's constraint modelled
 * (test/harness/supabase-plane/slot-readd-probe.mjs). Against a real cluster
 * the constraint itself is NOT_MEASURED here.
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = join(ROOT, "..");
const PROBE = join(REPO, "test/harness/supabase-plane/slot-readd-probe.mjs");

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

describe("social_slot_create after social_slot_retire", () => {
  it("adding a removed hour back succeeds and the hour is listed again", (t) => {
    if (!denoAvailable) return t.skip("NOT_MEASURED — deno is not installed");
    const r = probe.readd;
    assert.equal(r.create_status, 200);
    assert.equal(r.retire_status, 200);
    assert.equal(r.again_status, 200, `refused: ${r.again_error}`);
    assert.equal(r.active_listed.length, 1, "the hour did not come back on their list");
    assert.equal(r.again_slot_id, r.first_slot_id, "the retired row was not the one brought back");
    assert.equal(r.rows, 1);
  });

  it("control: pressing Add twice on an active hour is still refused", (t) => {
    if (!denoAvailable) return t.skip("NOT_MEASURED — deno is not installed");
    const r = probe.twice;
    assert.equal(r.create_status, 200);
    assert.equal(r.again_status, 409);
    assert.equal(r.again_reason, "slot_exists");
    assert.equal(r.active_listed.length, 1);
  });
});
