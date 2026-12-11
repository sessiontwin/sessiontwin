/**
 * Lease freshness under clock skew.
 *
 * `leased_at` is stamped by the cloud that granted the claim and evaluated
 * against a *different* clock (the worker's, the browser's, the next tick's).
 * A future `leased_at` is therefore an ordinary state, not an impossible one.
 *
 * The pre-fix predicate read `heldFor = now - leased_at` and returned false
 * whenever `heldFor < 0`. False means "no active lease" means "claimable", so a
 * lease one second into the future was instantly stealable from a holder that
 * was actively working — a dual writer, produced by benign skew and reachable
 * on purpose by anyone who can influence `leased_at`. It failed OPEN on exactly
 * the input an attacker would pick.
 *
 * These tests pin the replacement rule and its deliberate asymmetry:
 *   future-dated  -> HELD, and expires by itself at leased_at + ttl
 *   unparseable   -> NOT held, because NaN has no expiry and "held" would be a
 *                    permanent deadlock with no in-band recovery
 *   missing       -> NOT held (unclaimed, or a half-written lease with no clock)
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  leaseIsActive,
  isClaimableByMachine,
  machineMissionUiState,
  MACHINE_CLAIM_TTL_MS,
} from "../base44/shared/machine-claim.js";
import { buildConnectionHealth } from "../base44/shared/connection-health.js";

const T0 = Date.UTC(2026, 7, 9, 12, 0, 0);

/**
 * `repo` is here because a lease is a fact about a mission a machine could
 * claim, and the funnel writes no queue row without one. Without it these rows
 * were a shape `enqueueMachineMission` refuses, and the "expired lease is Ready
 * again" assertion below would be asserting Ready about a row no machine can
 * take — see `a-mission-nobody-can-claim-does-not-say-ready.test.js`. The
 * subject of this file is the CLOCK, and it stays the clock either way.
 */
function leased(atMs, extra = {}) {
  return {
    source: "cli",
    kind: "machine_queue",
    status: "running",
    repo: "acme/billing",
    lease_holder: "claimdig:holder-a",
    leased_at: new Date(atMs).toISOString(),
    ...extra,
  };
}

describe("lease freshness: forward clock skew fails closed", () => {
  it("REGRESSION: a future-dated lease is NOT claimable by a second machine", () => {
    // Cloud clock 30s ahead of the worker reading the row. Holder A is working.
    const m = leased(T0 + 30_000);
    assert.equal(
      leaseIsActive(m, T0),
      true,
      "a lease we cannot yet reason about must be treated as HELD, not free",
    );
    assert.equal(
      isClaimableByMachine(m, T0),
      false,
      "machine B must not be able to steal a lease whose holder is mid-flight",
    );
  });

  it("REGRESSION: even an absurd forward stamp is not instantly stealable", () => {
    // The attacker-chosen input: pick a skew so large the old `heldFor < 0`
    // branch fires with certainty.
    const m = leased(T0 + 365 * 24 * 60 * 60 * 1000);
    assert.equal(leaseIsActive(m, T0), true);
    assert.equal(isClaimableByMachine(m, T0), false);
  });

  it("PINNED SEMANTICS: a far-future lease still expires at leased_at + ttl", () => {
    // The hold is bounded because the expiry is anchored to leased_at — a fixed
    // instant — not to `now`. Cost of a hostile stamp is skew + ttl of downtime
    // on one mission; it never becomes permanently un-reclaimable.
    const skew = 60 * 60 * 1000; // one hour ahead
    const m = leased(T0 + skew);

    assert.equal(leaseIsActive(m, T0 + skew), true, "still held at the stamp itself");
    assert.equal(
      leaseIsActive(m, T0 + skew + MACHINE_CLAIM_TTL_MS - 1),
      true,
      "held right up to the TTL boundary",
    );
    assert.equal(
      leaseIsActive(m, T0 + skew + MACHINE_CLAIM_TTL_MS),
      false,
      "expired exactly one TTL after the stamp — self-healing, no operator step",
    );
    assert.equal(isClaimableByMachine(m, T0 + skew + MACHINE_CLAIM_TTL_MS + 1), true);
  });

  it("PINNED SEMANTICS: an unparseable leased_at is reclaimable, and why", () => {
    // Deliberately the opposite of the skew case. Failing closed is only safe
    // when the closed state terminates; NaN has no expiry, so "held" would
    // strand the mission forever with no TTL that could ever fire. A
    // non-timestamp also cannot arise by accident — it needs a writer on the
    // row, and that writer could equally have cleared lease_holder, so refusing
    // to reclaim buys no security, only deadlock.
    const garbage = leased(T0, { leased_at: "not-a-date" });
    assert.equal(leaseIsActive(garbage, T0), false);
    assert.equal(isClaimableByMachine(garbage, T0), true, "recovery beats an unbounded stall");

    const empty = leased(T0, { leased_at: "" });
    assert.equal(leaseIsActive(empty, T0), false);
  });

  it("PINNED SEMANTICS: a missing leased_at is reclaimable (no clock, no expiry)", () => {
    const halfWritten = { source: "cli", kind: "machine_queue", status: "running", lease_holder: "claimdig:x" };
    assert.equal(leaseIsActive(halfWritten, T0), false);
    assert.equal(isClaimableByMachine(halfWritten, T0), true);

    const unclaimed = { source: "cli", kind: "machine_queue", status: "running", lease_holder: null, leased_at: null };
    assert.equal(leaseIsActive(unclaimed, T0), false);
    assert.equal(isClaimableByMachine(unclaimed, T0), true);
  });

  it("NOT BROKEN: an ordinary expired lease is still reclaimable", () => {
    const m = leased(T0 - MACHINE_CLAIM_TTL_MS - 1000);
    assert.equal(leaseIsActive(m, T0), false);
    assert.equal(isClaimableByMachine(m, T0), true, "crash / disconnect recovery must keep working");
  });

  it("NOT BROKEN: a fresh lease is held and a boundary-aged lease expires", () => {
    assert.equal(leaseIsActive(leased(T0 - 1000), T0), true);
    assert.equal(leaseIsActive(leased(T0 - MACHINE_CLAIM_TTL_MS + 1), T0), true);
    assert.equal(leaseIsActive(leased(T0 - MACHINE_CLAIM_TTL_MS), T0), false);
  });

  it("a non-finite nowMs is caller garbage and fails closed (held)", () => {
    // NaN comparisons are false, which would otherwise read as "expired" and
    // hand the mission to a second machine.
    assert.equal(leaseIsActive(leased(T0), Number.NaN), true);
    assert.equal(isClaimableByMachine(leased(T0), Number.NaN), false);
  });
});

describe("lease freshness: call sites", () => {
  it("UI reports a skewed lease as in-progress, not Ready", () => {
    const m = leased(T0 + 30_000);
    assert.equal(
      machineMissionUiState(m, T0).state,
      "starting",
      "showing Ready while a holder works invited the operator to double-start",
    );
    assert.equal(machineMissionUiState(m, T0, { hasEvidence: true }).state, "working");
    // And an actually-expired lease still surfaces as Ready.
    const stale = leased(T0 - MACHINE_CLAIM_TTL_MS - 1);
    assert.equal(machineMissionUiState(stale, T0).state, "ready");
  });
});

function healthSr(missions) {
  return {
    entities: {
      GitConnection: { async filter() { return []; } },
      MailConnection: { async filter() { return []; } },
      Repository: { async filter() { return []; } },
      Mission: { async filter() { return missions; } },
      Environment: { async filter() { return []; } },
    },
  };
}

describe("connection-health under skew", () => {
  const ws = { id: "ws1", cli_token_hash: "abc" };

  it("a live lease is neither queued nor stuck", async () => {
    const h = await buildConnectionHealth(healthSr([
      leased(Date.now() - 60_000, { id: "m-live", goal: "working" }),
    ]), ws);
    assert.equal(h.workspace.queue_waiting, 0);
    assert.equal(h.workspace.stuck_leases, 0);
  });

  it("a skewed (future) lease is not reported stuck — the holder is working", async () => {
    // Before the fix this was a false alarm: a cloud clock a few seconds ahead
    // made every freshly claimed mission look stuck, which pushed
    // worker_offline_with_work into `blocking` and flipped ok to false.
    const h = await buildConnectionHealth(healthSr([
      leased(Date.now() + 45_000, { id: "m-skew", goal: "working" }),
    ]), ws);
    assert.equal(h.workspace.stuck_leases, 0);
    assert.equal(h.workspace.queue_waiting, 0);
  });

  it("a genuinely expired lease is still reported stuck", async () => {
    const h = await buildConnectionHealth(healthSr([
      leased(Date.now() - MACHINE_CLAIM_TTL_MS - 60_000, { id: "m-stale", goal: "abandoned" }),
    ]), ws);
    assert.equal(h.workspace.stuck_leases, 1);
    assert.equal(h.workspace.queue_waiting, 0);
  });
});
