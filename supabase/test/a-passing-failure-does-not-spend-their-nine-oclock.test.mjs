/**
 * A PASSING FAILURE DOES NOT SPEND THEM 09:00. Audit 2026-09-29, wave 2 (F30).
 *
 * `schedules_due` spends an occurrence whenever it reports a row blocked, by
 * design, for facts that will still be true next tick. Three of its exits were
 * not such facts: the employee's row could not be READ (the comment beside it
 * says that "clears by itself and the user should not touch anything"), the run
 * reserve ERRORED (and was reported as `schedule_run_cap`, a false reason),
 * and the mission insert failed for a reason other than the dedupe key. Each
 * moved `next_due_at` to tomorrow, so a one-minute blip at 09:00 turned them
 * daily instruction into "blocked" and nothing retried. The sibling
 * repositories read was already fixed to refuse with 500 for exactly this.
 *
 * Now those three leave `next_due_at` alone, report the row `deferred`, and
 * the tick answers 500 so the failure is loud and the next tick runs it. A
 * real cap (reserve returns no row and no error) is still `schedule_run_cap`
 * and still spends the occurrence.
 *
 * Executed through the real handler
 * (test/harness/supabase-plane/schedule-transient-fault-probe.mjs).
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = join(ROOT, "..");
const PROBE = join(REPO, "test/harness/supabase-plane/schedule-transient-fault-probe.mjs");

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

describe("schedules_due, one due row", () => {
  it("control: nothing fails — enqueued, the occurrence spent", (t) => {
    if (!denoAvailable) return t.skip("NOT_MEASURED — deno is not installed");
    const r = probe.control;
    assert.equal(r.status, 200);
    assert.equal(r.reason, null, "a tick that deferred nothing still named a refusal");
    assert.equal(r.results[0].status, "enqueued");
    assert.equal(r.spent, true);
    assert.equal(r.missions, 1);
  });

  for (const [name, reason] of [
    ["agent_read", "schedule_agent_read_failed"],
    ["reserve_error", "schedule_run_reserve_failed"],
    ["insert_error", "schedule_enqueue_failed"],
  ]) {
    it(`${name}: does not spend them 09:00, says so, and answers 500`, (t) => {
      if (!denoAvailable) return t.skip("NOT_MEASURED — deno is not installed");
      const r = probe[name];
      assert.equal(r.spent, false, `next_due_at moved on a failure that clears by itself (${JSON.stringify(r.results)})`);
      assert.equal(r.results?.[0]?.status, "deferred");
      assert.equal(r.results?.[0]?.reason, reason);
      assert.equal(r.status, 500, "a tick that deferred work answered 200");
      assert.equal(r.reason, "schedules_due_deferred", `the tick's own refusal names no reason (${JSON.stringify(r)})`);
      assert.equal(r.missions, 0);
      assert.equal(r.runs_used, 0, "a run stayed reserved for work that was not queued");
    });
  }

  it("a real cap is still schedule_run_cap, and still spends the occurrence", (t) => {
    if (!denoAvailable) return t.skip("NOT_MEASURED — deno is not installed");
    const r = probe.run_cap;
    assert.equal(r.status, 200);
    assert.equal(r.results[0].status, "blocked");
    assert.equal(r.results[0].reason, "schedule_run_cap");
    assert.equal(r.spent, true);
  });
});
