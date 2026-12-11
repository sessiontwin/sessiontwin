/**
 * EMPLOYEES BEYOND THE PLAN, THROUGH THE REAL HANDLERS.
 *
 * `an-employee-beyond-the-plan-is-billed-only-when-armed.test.mjs` grades the
 * module; this grades the doors. `employee-seats-handler-probe.mjs` (beside
 * this file) runs the unmodified `workspace` and `billing` handlers under Deno
 * against `test/harness/supabase-plane/supabase-fake.js` and an in-memory
 * Stripe, and prints what each door did: its status, its reason, how many
 * live employees the company has after, what Stripe's seat quantity is after,
 * and how many calls reached Stripe at all.
 *
 * What it proves that the module suite cannot: that each door — hire_agent,
 * employee_create, restore_agent, retire_agent, create_checkout, status — is
 * WIRED to the gate in the right place: a refused hire leaves no row, a
 * dismiss is never blocked, and unarmed nothing reaches Stripe.
 *
 * `deno` missing is NOT_MEASURED, and the first case below fails rather than
 * letting every other case return early as a pass.
 *
 * PASS here is PASS (participant-executed): the lane that wired the doors
 * wrote this file and its probe. Shown red at 44e7750, before the wiring.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PROBE = join(REPO, "supabase", "test", "employee-seats-handler-probe.mjs");
const CONFIG = join(REPO, "test", "harness", "supabase-plane", "deno.json");

let cached = null;
function probe() {
  if (cached) return cached;
  try {
    const out = execFileSync("deno", ["run", "-A", "--config", CONFIG, PROBE], {
      cwd: REPO, encoding: "utf8", timeout: 240_000, stdio: ["ignore", "pipe", "pipe"],
    });
    cached = { deno: true, r: JSON.parse(out.trim().split("\n").pop()) };
  } catch (err) {
    if (/ENOENT/.test(String(err?.code || err?.message))) cached = { deno: false, r: null };
    else throw err;
  }
  return cached;
}
const r = () => probe().r;

describe("employees beyond the plan — the real handlers", () => {
  it("deno is present, or nothing below was measured and this says so", () => {
    assert.ok(probe().deno, "NOT_MEASURED: deno is not installed, so the real handlers never ran. This is not a pass.");
  });

  describe("dark until armed — exactly today", () => {
    for (const name of ["unarmed_hire_past_n", "half_armed_price_only", "half_armed_n_only", "malformed_n"]) {
      it(`${name}: the sixth employee is hired, and nothing reaches Stripe`, () => {
        if (!probe().deno) return;
        const x = r()[name];
        assert.equal(x.status, 200, JSON.stringify(x));
        assert.equal(x.live_after, 6);
        assert.equal(x.stripe_calls, 0, JSON.stringify(x));
      });
    }
    it("unarmed retire: no employee_seats key on the answer, no Stripe call", () => {
      if (!probe().deno) return;
      const x = r().unarmed_retire;
      assert.equal(x.status, 200);
      assert.equal(x.live_after, 4);
      assert.equal(x.stripe_calls, 0);
      assert.ok(!x.keys.includes("employee_seats"), JSON.stringify(x.keys));
    });
    it("unarmed checkout: today's body, one line item", () => {
      if (!probe().deno) return;
      const x = r().checkout_unarmed;
      assert.equal(x.status, 200, JSON.stringify(x));
      assert.equal(x.form["line_items[0][quantity]"], "1");
      assert.ok(!("line_items[1][price]" in x.form), JSON.stringify(x.form));
    });
    it("unarmed status: no employee_seats key", () => {
      if (!probe().deno) return;
      assert.equal(r().status_unarmed.status, 200);
      assert.equal(r().status_unarmed.has_key, false);
    });
  });

  describe("armed, N = 3: seat math through hire_agent", () => {
    it("a hire that makes N: hired, no Stripe write", () => {
      if (!probe().deno) return;
      const x = r().armed_hire_to_n;
      assert.equal(x.status, 200, JSON.stringify(x));
      assert.equal(x.live_after, 3);
      assert.equal(x.stripe_writes, 0);
      assert.equal(x.seat_quantity, 0);
    });
    it("a hire that makes N+1: hired, one seat on the subscription", () => {
      if (!probe().deno) return;
      const x = r().armed_hire_to_n_plus_1;
      assert.equal(x.status, 200, JSON.stringify(x));
      assert.equal(x.live_after, 4);
      assert.equal(x.seat_quantity, 1);
    });
    it("a hire that makes N+3: hired, three seats", () => {
      if (!probe().deno) return;
      const x = r().armed_hire_to_n_plus_3;
      assert.equal(x.status, 200, JSON.stringify(x));
      assert.equal(x.live_after, 6);
      assert.equal(x.seat_quantity, 3);
    });
  });

  describe("armed: a hire past N that cannot be billed is refused by name and writes nobody", () => {
    it("Stripe refuses the write → 502 employee_seat_sync_failed, no row, nothing charged", () => {
      if (!probe().deno) return;
      const x = r().armed_hire_stripe_refuses;
      assert.equal(x.status, 502, JSON.stringify(x));
      assert.equal(x.reason, "employee_seat_sync_failed");
      assert.equal(x.hired, false);
      assert.equal(x.charged, false);
      assert.equal(x.rows_after, 4, "not even an archived row was written");
      assert.equal(x.seat_quantity, 1);
    });
    it("Stripe unreachable → refused, charged UNKNOWN (null), no row", () => {
      if (!probe().deno) return;
      const x = r().armed_hire_stripe_unreachable;
      assert.equal(x.reason, "employee_seat_sync_failed");
      assert.equal(x.charged, null);
      assert.equal(x.rows_after, 3);
    });
    it("no subscription → 402 employee_seat_no_subscription", () => {
      if (!probe().deno) return;
      const x = r().armed_hire_no_subscription;
      assert.equal(x.status, 402);
      assert.equal(x.reason, "employee_seat_no_subscription");
      assert.equal(x.rows_after, 3);
      assert.equal(x.stripe_calls, 0);
    });
    it("no Stripe API key → 503 employee_seat_billing_unavailable", () => {
      if (!probe().deno) return;
      const x = r().armed_hire_no_api_key;
      assert.equal(x.status, 503);
      assert.equal(x.reason, "employee_seat_billing_unavailable");
      assert.equal(x.rows_after, 3);
    });
    it("employee_create past N with Stripe refusing → 502 by name, nothing written to roll back", () => {
      if (!probe().deno) return;
      const x = r().armed_employee_create_stripe_refuses;
      assert.equal(x.status, 502, JSON.stringify(x));
      assert.equal(x.reason, "employee_seat_sync_failed");
      assert.equal(x.rows_after, 3);
    });
    it("employee_create refused before its first write leaves no seat billed", () => {
      if (!probe().deno) return;
      const x = r().armed_employee_create_refused_before_write;
      assert.notEqual(x.status, 200, JSON.stringify(x));
      assert.equal(x.rows_after, 3, JSON.stringify(x));
      assert.equal(x.seat_quantity, 0, "a seat billed for an employee who was never made");
      assert.equal(x.stripe_writes, 0, JSON.stringify(x));
    });
    it("restore past N with Stripe refusing → 502 by name, the employee stays retired", () => {
      if (!probe().deno) return;
      const x = r().armed_restore_stripe_refuses;
      assert.equal(x.status, 502, JSON.stringify(x));
      assert.equal(x.reason, "employee_seat_sync_failed");
      assert.equal(x.live_after, 3);
    });
  });

  describe("armed: every door that adds an employee bills it", () => {
    it("employee_create past N: live, one seat", () => {
      if (!probe().deno) return;
      const x = r().armed_employee_create_past_n;
      assert.equal(x.status, 200, JSON.stringify(x));
      assert.equal(x.live_after, 4);
      assert.equal(x.seat_quantity, 1);
    });
    it("restore past N: back on the team, one seat", () => {
      if (!probe().deno) return;
      const x = r().armed_restore_past_n;
      assert.equal(x.status, 200, JSON.stringify(x));
      assert.equal(x.live_after, 4);
      assert.equal(x.seat_quantity, 1);
    });
  });

  describe("a retried hire does not double-charge", () => {
    it("refused once, retried with the same key: one employee, one seat", () => {
      if (!probe().deno) return;
      const x = r().armed_hire_retried;
      assert.equal(x.first.status, 502, JSON.stringify(x.first));
      assert.equal(x.first.rows_after, 3);
      assert.equal(x.again.status, 200, JSON.stringify(x.again));
      assert.equal(x.again.live_after, 4);
      assert.equal(x.again.seat_quantity, 1);
      for (const k of x.keys) assert.match(String(k), /hire-retry-1$/, "the caller's key reaches Stripe");
    });
  });

  describe("a dismiss lowers the quantity and is never blocked", () => {
    it("5 → 4 live: two seats become one, said on the answer", () => {
      if (!probe().deno) return;
      const x = r().armed_retire_lowers;
      assert.equal(x.status, 200);
      assert.equal(x.live_after, 4);
      assert.equal(x.seat_quantity, 1);
      assert.equal(x.employee_seats.synced, true);
      assert.equal(x.employee_seats.seats, 1);
    });
    it("4 → 3 live: the seat item leaves", () => {
      if (!probe().deno) return;
      assert.equal(r().armed_retire_to_n.seat_quantity, 0);
      assert.equal(r().armed_retire_to_n.live_after, 3);
    });
    it("Stripe down: retired anyway, the answer flags the sync by name", () => {
      if (!probe().deno) return;
      const x = r().armed_retire_stripe_down;
      assert.equal(x.status, 200, JSON.stringify(x));
      assert.equal(x.live_after, 4);
      assert.equal(x.employee_seats.synced, false);
      assert.equal(x.employee_seats.flagged, true);
      assert.equal(x.employee_seats.reason, "employee_seat_sync_failed");
      assert.equal(x.seat_quantity, 2, "what Stripe still holds — the drift the status read reports");
      assert.ok(r().logged_seat_lines > 0, "and the function log has it");
    });
  });

  describe("the plan word, not this, caps free and frees the founder", () => {
    it("free, armed: the second hire is the free plan's 402, and Stripe is not asked", () => {
      if (!probe().deno) return;
      const x = r().armed_free_second_hire;
      assert.equal(x.status, 402);
      assert.equal(x.reason, "free_agent_cap");
      assert.equal(x.stripe_calls, 0);
    });
    it("founder, armed: hired past any N, never billed", () => {
      if (!probe().deno) return;
      const x = r().armed_founder_hire;
      assert.equal(x.status, 200, JSON.stringify(x));
      assert.equal(x.stripe_calls, 0);
    });
  });

  describe("billing, armed", () => {
    it("checkout for a company of five with N=3 sells two seats beside the office", () => {
      if (!probe().deno) return;
      const x = r().checkout_armed;
      assert.equal(x.status, 200, JSON.stringify(x));
      assert.equal(x.form["line_items[1][price]"], "price_employeeseat01");
      assert.equal(x.form["line_items[1][quantity]"], "2");
    });
    it("a team that cannot be counted starts no checkout", () => {
      if (!probe().deno) return;
      const x = r().checkout_armed_team_unreadable;
      assert.equal(x.status, 503, JSON.stringify(x));
      assert.equal(x.reason, "employee_seat_check_unreadable");
      assert.equal(x.stripe_calls, 0);
    });
    it("status carries the derived count beside Stripe's, and says when they differ", () => {
      if (!probe().deno) return;
      const ok = r().status_armed_in_sync.employee_seats;
      assert.deepEqual(ok, { included: 3, active: 5, seats: 2, billed_quantity: 2, in_sync: true });
      const drift = r().status_armed_drift.employee_seats;
      assert.deepEqual(drift, { included: 3, active: 5, seats: 2, billed_quantity: 1, in_sync: false });
    });
  });
});
