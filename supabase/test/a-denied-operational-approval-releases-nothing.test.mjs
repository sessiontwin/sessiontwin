/**
 * A DENIED OPERATIONAL APPROVAL RELEASES NOTHING, AND NO ANSWER BRINGS A
 * STOPPED MISSION BACK.
 *
 * Audit F11 (2026-09-29), measured on the real handlers: `answer` released the
 * lease on ANY answer to a `kind: "operational"` approval and wrote
 * `status: "running"` with no guard on the mission's status. The user pressed
 * Stop (cancel_mission → `failed`, lease cleared); the approval stayed open;
 * answering it — even "deny" — set the mission back to `running` and
 * unleased, and the next claim ran the work the user had stopped and denied. On a
 * mission still running, a deny dropped the live worker's lease.
 *
 * Asserted on status, body and the mission rows the handlers left, through
 * `test/harness/supabase-plane/operational-answer-lease-probe.mjs`.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PROBE = join(REPO, "test", "harness", "supabase-plane", "operational-answer-lease-probe.mjs");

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

describe("answer — an operational approval and its mission's lease", () => {
  it("deno is installed, or this file proves nothing and says so", () => {
    assert.ok(denoAvailable, "deno is not installed — every assertion below is NOT_MEASURED");
    assert.ok(r, "the probe printed nothing");
  });

  it("CONTROL — approve on a running mission releases its lease, as before", () => {
    assert.equal(r.approveRunning.status, 200);
    assert.equal(r.approveRunning.lease_released, true);
    assert.deepEqual(r.approveRunning.mission, { status: "running", lease_holder: null });
  });

  it("deny on a running mission leaves the live worker's lease where it is", () => {
    assert.equal(r.denyRunning.status, 200);
    assert.equal(r.denyRunning.lease_released, null, "NOT ATTEMPTED — a deny releases nothing");
    assert.deepEqual(r.denyRunning.mission, { status: "running", lease_holder: "mac-1" });
  });

  for (const answer of ["deny", "approve"]) {
    it(`${answer} after the user stopped the mission: it stays stopped and unleased`, () => {
      const s = r[`${answer}AfterStop`];
      assert.equal(s.stop, 200, "the stop itself failed — broken fixture");
      assert.equal(s.afterStop.status, "failed", "the stop wrote no failed row — broken fixture");
      assert.equal(s.status, 200, "the answer is still recorded");
      assert.equal(s.mission.status, "failed", `the answer resurrected a stopped mission: ${JSON.stringify(s)}`);
      assert.equal(s.mission.lease_holder, null);
      assert.notEqual(s.lease_released, true, `the response claimed a release on a stopped mission: ${JSON.stringify(s)}`);
    });
  }

  it("approve after a stop says in this repository's words why nothing was released", () => {
    const s = r.approveAfterStop;
    assert.equal(s.lease_released, false);
    assert.equal(typeof s.lease_release_error, "string");
    assert.match(s.lease_release_error, /no longer running/);
  });
});
