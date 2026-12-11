/**
 * ONE SEAT SYNC PER COMPANY AT A TIME.
 *
 * Two hires at N could both read the team as N and both pass the gate; the
 * code converged only by re-syncing after the write, and when that re-sync
 * failed the second employee stayed live and unbilled (wire-check, 2026-10-04).
 * Migration 20261005090000 adds a per-company lease (compare-and-set, TTL,
 * holder-only release); this suite holds the gate to it:
 *
 *   - an armed gate takes the lease before it counts the team, and a held
 *     lease refuses the hire by name — `employee_seat_sync_busy`, nothing
 *     charged, no Stripe call
 *   - a lease that cannot be read refuses too (`employee_seat_lease_unavailable`)
 *   - every way out releases it: after the hire (`seatAfterHire`), after a
 *     failed write (`seatPutBack`, billed or not), and on the gate's own
 *     refusals after it took the lease
 *   - dark, the lease is never touched
 *   - two gates racing at N: the second waits for the first, then counts N+1
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const seats = () => import(pathToFileURL(join(ROOT, "functions/_shared/employee-seats.ts")).href);

const BASE_PRICE = "price_" + "companybase01";
const SEAT_PRICE = "price_" + "employeeseat01";
const SUB_ID = "sub_" + "lease01";
const UNARMED = { secretKey: "sk_" + "unit_test_not_a_real_key", priceId: BASE_PRICE, siteUrl: "https://sessiontwin.example" };
const armed = (included = "3") => ({ ...UNARMED, employeePriceId: SEAT_PRICE, includedEmployees: included });
const PRO = { id: "ws-pro", plan: "pro", stripe_subscription_id: SUB_ID };
const live = (n) => Array.from({ length: n }, (_, i) => ({ id: `a${i}`, status: "active", hire_phase: "ready" }));

/** Stripe with one subscription: base item, plus a seat item once one is bought. */
function stripe() {
  const items = [{ id: "si_base", price: { id: BASE_PRICE }, quantity: 1 }];
  let n = 1;
  const calls = [];
  const answer = (status, body) => ({ ok: status < 400, status, json: async () => body });
  const fn = async (url, init = {}) => {
    const method = String(init.method || "GET").toUpperCase();
    const path = String(url).replace("https://api.stripe.com/v1", "");
    const form = Object.fromEntries(new URLSearchParams(String(init.body || "")));
    calls.push({ method, path });
    let m;
    if (method === "GET" && /^\/subscriptions\//.test(path)) {
      return answer(200, { id: SUB_ID, status: "active", items: { data: items.map((i) => ({ ...i })) } });
    }
    if (method === "POST" && path === "/subscription_items") {
      const it = { id: `si_seat${n++}`, price: { id: form.price }, quantity: Number(form.quantity) };
      items.push(it);
      return answer(200, { ...it });
    }
    if (method === "POST" && (m = /^\/subscription_items\/([^?]+)/.exec(path))) {
      const it = items.find((i) => i.id === decodeURIComponent(m[1]));
      it.quantity = Number(form.quantity);
      return answer(200, { ...it });
    }
    if (method === "DELETE" && (m = /^\/subscription_items\/([^?]+)/.exec(path))) {
      items.splice(items.findIndex((i) => i.id === decodeURIComponent(m[1])), 1);
      return answer(200, { deleted: true });
    }
    return answer(404, { error: { message: "no route" } });
  };
  fn.calls = calls;
  fn.seatQuantity = () => items.find((i) => i.price.id === SEAT_PRICE)?.quantity ?? 0;
  return fn;
}

/** The lease as migration 20261005090000 defines it, in memory. */
function lease({ broken = false } = {}) {
  const held = { holder: null };
  const log = [];
  return {
    held,
    log,
    async acquire(holder) {
      log.push(["acquire", holder]);
      if (broken) return null;
      if (held.holder === null || held.holder === holder) { held.holder = holder; return true; }
      return false;
    },
    async release(holder) {
      log.push(["release", holder]);
      if (held.holder === holder) held.holder = null;
    },
  };
}

const ctx = (env, team, fetchImpl, l, extra = {}) => ({
  env, workspace: PRO, fetchImpl, requestKey: "req", lease: l, leaseWaitMs: 5, leaseTries: 3,
  readTeam: async () => ({ rows: team(), error: null }),
  ...extra,
});

describe("one seat sync per company at a time", () => {
  it("a lease held by another hire refuses this one by name, charges nothing, calls Stripe never", async () => {
    const s = await seats();
    const l = lease();
    l.held.holder = "someone-else";
    const st = stripe();
    const gate = await s.seatGateBeforeHire(ctx(armed("3"), () => live(3), st, l));
    assert.equal(gate.kind, "refuse");
    assert.equal(gate.body.reason, "employee_seat_sync_busy");
    assert.equal(gate.body.charged, false);
    assert.equal(gate.body.hired, false);
    assert.equal(st.calls.length, 0, "no Stripe call while another sync holds the company");
    assert.equal(l.held.holder, "someone-else", "and the other holder keeps its lease");
  });

  it("a lease that cannot be read refuses the hire — never a hire without serialization", async () => {
    const s = await seats();
    const st = stripe();
    const gate = await s.seatGateBeforeHire(ctx(armed("3"), () => live(3), st, lease({ broken: true })));
    assert.equal(gate.kind, "refuse");
    assert.equal(gate.body.reason, "employee_seat_lease_unavailable");
    assert.equal(gate.body.charged, false);
    assert.equal(st.calls.length, 0);
  });

  it("the lease is taken before the team is counted, and released after the hire", async () => {
    const s = await seats();
    const l = lease();
    const order = [];
    const st = stripe();
    const c = ctx(armed("3"), () => { order.push(`count while held=${l.held.holder !== null}`); return live(3); }, st, l);
    const gate = await s.seatGateBeforeHire(c);
    assert.equal(gate.kind, "billed");
    assert.equal(order[0], "count while held=true");
    assert.notEqual(l.held.holder, null, "held across the write");
    await s.seatAfterHire(gate, { ...c, readTeam: async () => ({ rows: live(4), error: null }) });
    assert.equal(l.held.holder, null, "released once the hire's own sync ran");
  });

  it("a failed write releases it — billed or within the plan", async () => {
    const s = await seats();
    for (const [team, kind] of [[3, "billed"], [1, "within_included"]]) {
      const l = lease();
      const c = ctx(armed("3"), () => live(team), stripe(), l);
      const gate = await s.seatGateBeforeHire(c);
      assert.equal(gate.kind, kind);
      assert.notEqual(l.held.holder, null);
      await s.seatPutBack(gate, c);
      assert.equal(l.held.holder, null, `${kind}: released after the put-back`);
    }
  });

  it("the gate's own refusals after taking the lease release it", async () => {
    const s = await seats();
    const l = lease();
    const st = stripe();
    const noSub = { ...ctx(armed("3"), () => live(3), st, l), workspace: { id: "ws-pro", plan: "pro" } };
    const gate = await s.seatGateBeforeHire(noSub);
    assert.equal(gate.body?.reason, "employee_seat_no_subscription");
    assert.equal(l.held.holder, null);
    const unreadable = { ...ctx(armed("3"), () => live(3), st, l), readTeam: async () => ({ rows: null, error: { message: "x" } }) };
    const g2 = await s.seatGateBeforeHire(unreadable);
    assert.equal(g2.body?.reason, "employee_seat_check_unreadable");
    assert.equal(l.held.holder, null);
  });

  it("dark, the lease is never touched", async () => {
    const s = await seats();
    const l = lease();
    const gate = await s.seatGateBeforeHire(ctx(UNARMED, () => live(3), stripe(), l));
    assert.equal(gate.kind, "dark");
    assert.deepEqual(l.log, []);
    await s.seatAfterHire(gate, ctx(UNARMED, () => live(4), stripe(), l));
    await s.seatPutBack(gate, ctx(UNARMED, () => live(3), stripe(), l));
    assert.deepEqual(l.log, []);
  });

  it("two hires racing at N: the second waits for the first, then counts N+1 and bills both", async () => {
    const s = await seats();
    const l = lease();
    const st = stripe();
    let team = 3; // N = 3: the next hire is the first billed seat
    const mk = () => ctx(armed("3"), () => live(team), st, l, { leaseWaitMs: 10, leaseTries: 50 });
    const a = s.seatGateBeforeHire(mk());
    const b = s.seatGateBeforeHire(mk());
    const first = await Promise.race([a, b]);
    assert.equal(first.kind, "billed");
    team = 4; // the first hire's employee row lands
    await s.seatAfterHire(first, mk());
    const second = await (first === (await a) ? b : a);
    assert.equal(second.kind, "billed");
    assert.equal(second.seats, 2, "the second counted the first's employee");
    team = 5;
    await s.seatAfterHire(second, mk());
    assert.equal(st.seatQuantity(), 2, "five employees, three included, two billed");
    assert.equal(l.held.holder, null);
  });
});
