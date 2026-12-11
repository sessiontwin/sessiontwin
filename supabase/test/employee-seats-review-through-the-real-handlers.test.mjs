/**
 * EMPLOYEE SEATS — THE 2026-10-04 REVIEW FINDINGS, THROUGH THE REAL HANDLER.
 *
 * Drafted by edge-hand, adopted by plane-test-mender. Runs
 * employee-seats-review-probe.mjs under Deno against the tree it lives in and
 * asserts what each door answered. `deno` missing is NOT_MEASURED and the
 * first case fails.
 *
 * PASS here is PASS (participant-executed).
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const TREE = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PROBE = join(TREE, "supabase", "test", "employee-seats-review-probe.mjs");
const CONFIG = join(TREE, "test", "harness", "supabase-plane", "deno.json");

let cached = null;
function probe() {
  if (cached) return cached;
  try {
    const out = execFileSync("deno", ["run", "-A", "--config", CONFIG, PROBE], {
      cwd: TREE, encoding: "utf8", timeout: 240_000, stdio: ["ignore", "pipe", "pipe"],
    });
    cached = { deno: true, r: JSON.parse(out.trim().split("\n").pop()) };
  } catch (err) {
    if (/ENOENT/.test(String(err?.code || err?.message))) cached = { deno: false, r: null };
    else throw err;
  }
  return cached;
}
const r = (k) => probe().r[k];
const show = (x) => JSON.stringify(x);

describe("employee seats, review fixes — the real workspace handler", () => {
  it("deno is present, or nothing below was measured", () => {
    assert.ok(probe().deno, "NOT_MEASURED: deno is not installed");
  });

  describe("1 · one caller key cannot make a hire free", () => {
    it("hire → retire → hire with the same idempotency_key: the second seat is on the subscription", () => {
      const x = r("replay_hire_retire_hire");
      assert.equal(x.first_qty, 1);
      assert.equal(x.after_retire_qty, 0);
      assert.equal(x.second.status, 200, show(x.second));
      assert.equal(x.second.seat_quantity, 1, `hired green with Stripe holding ${x.second.seat_quantity} seats`);
      assert.equal(x.second.replays, 0, "a seat write was answered from Stripe's cache");
    });
  });

  describe("2 · a write that fails after a billed gate says what happened to the seat", () => {
    const putBack = (name, { reason = null, rolledBack } = {}) => {
      it(`${name}: Stripe DELETE 500 → charged null, the reason named`, () => {
        const x = r(`${name}_delete_500`);
        assert.equal(x.charged, null, show(x));
        assert.equal(x.employee_seats.synced, false, show(x));
        assert.equal(x.employee_seats.reason, "employee_seat_sync_failed");
        assert.equal(x.seat_quantity, 1, "the seat is still billed — which is why charged cannot be false");
        if (rolledBack !== undefined) assert.equal(x.rolled_back, false, "the seat was not put back, so this was not rolled back");
        if (reason) assert.equal(x.reason, reason.delete, show(x));
      });
      it(`${name}: Stripe fine → charged false, the seat is off`, () => {
        const x = r(`${name}_stripe_ok`);
        assert.equal(x.charged, false, show(x));
        assert.equal(x.employee_seats.synced, true);
        assert.equal(x.seat_quantity, 0);
        if (rolledBack !== undefined) assert.equal(x.rolled_back, true);
      });
    };
    putBack("hire_insert_fails");
    putBack("create_write_fails", { rolledBack: true, reason: { delete: "employee_create_rollback_incomplete" } });
    putBack("restore_write_fails");
    putBack("restore_lead_read_fails");
    putBack("restore_lead_conflict");

    for (const name of ["hire_insert_free_cap_after_billed", "restore_write_free_cap_after_billed"]) {
      it(`${name}: the free cap's 402 still takes the billed seat off and says so`, () => {
        const x = r(name);
        assert.equal(x.status, 402, show(x));
        assert.equal(x.reason, "free_agent_cap");
        assert.equal(x.charged, false, show(x));
        assert.equal(x.seat_quantity, 0);
      });
    }

    it("employee_create whose commit landed and whose answer was lost: the seat comes off after the row does", () => {
      const x = r("create_commit_applied_then_fails");
      assert.equal(x.live_after, 3, show(x));
      assert.equal(x.seat_quantity, 0, "the put-back counted the half-made employee as live");
      assert.equal(x.charged, false);
      assert.equal(x.rolled_back, true);
    });
  });

  describe("3 · a landed door says what it billed — and only when armed", () => {
    for (const name of ["armed_hire_past_n", "armed_create_past_n", "armed_restore_past_n"]) {
      it(`${name}: employee_seats { billed: true, seats: 1 }`, () => {
        const x = r(name);
        assert.equal(x.status, 200, show(x));
        assert.deepEqual(x.employee_seats, { billed: true, seats: 1, included: 3, active: 4, synced: true });
        assert.equal(x.seat_quantity, 1);
      });
    }
    it("armed, within N: employee_seats says not billed", () => {
      assert.deepEqual(r("armed_hire_within_n").employee_seats, { billed: false, seats: 0, included: 3, active: 2, synced: true });
    });
    it("armed, the post-write sync failing: the hire stands and the answer flags it", () => {
      const x = r("armed_hire_post_write_sync_fails");
      assert.equal(x.status, 200);
      assert.equal(x.employee_seats.billed, true);
      assert.equal(x.employee_seats.synced, false);
      assert.equal(x.employee_seats.reason, "employee_seat_sync_failed");
    });
    for (const name of ["unarmed_hire", "unarmed_create", "unarmed_create_write_fails", "unarmed_restore", "unarmed_restore_write_fails"]) {
      it(`${name}: no seat key, no Stripe call`, () => {
        const x = r(name);
        assert.equal(x.employee_seats, "absent", show(x.keys));
        assert.equal(x.charged, "absent", show(x.keys));
        assert.equal(x.stripe_calls, 0);
      });
    }
  });

  describe("6 · two hires at N sent together", () => {
    it("both are hired, and Stripe ends holding the rows' number", () => {
      const x = r("concurrent_hires_at_n");
      assert.deepEqual(x.statuses, [200, 200]);
      assert.equal(x.live_after, 5);
      assert.equal(x.seat_quantity, 2);
    });
  });
});
