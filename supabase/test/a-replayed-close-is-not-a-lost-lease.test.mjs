/**
 * A REPLAYED CLOSE IS NOT A LOST LEASE.
 *
 * `close_mission` commits the close and nulls `lease_holder` in one statement.
 * If the response to that close is lost on the wire, morning retries the same
 * close with the same claim token — and `report close` answered 409 "close
 * refused — lost lease or already closed". `morning/lib/run.js
 * isDefinitiveClaimLoss` reads any 409 as definitive, so the worker skipped
 * `verify` and the mission never got a Verdict. Measured on main before the
 * fix: the `replay` scenario's second close answered exactly that 409.
 *
 * The repaired answer is the shape morning already expects
 * (`morning/test/helpers/fake-cloud.mjs`, `run.js` `already_closed`):
 * 200 `{ ok: true, already_closed: true, status }` — and ONLY for a mission
 * in this workspace that is already terminal with the status this close asks
 * for, and that their stop did not end. Everything else stays 409: a different
 * status, a mission another lease still holds, a running mission back on the
 * queue, a mission in another workspace.
 *
 * Residual, stated: `close_mission` nulls the lease when it commits and no
 * column keeps the closing holder's digest, so a replay cannot prove it came
 * from the holder that closed. The caller is still bound to the workspace by
 * its machine credential, and `verify` takes no claim token at all
 * (`verify/index.ts` reads only the workspace and the mission's closed status).
 *
 * The probe drives the real `start`, `close` and `cancel_mission` handlers.
 * `denoAvailable: false` is NOT_MEASURED, never a pass.
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { planeProbeResults } from "./lib/plane-probe.mjs";

let probe;
let S;
before(() => {
  probe = planeProbeResults("replayed-close");
  S = probe.results?.scenarios || {};
});

describe("the same close, sent twice with the same claim token", () => {
  it("deno is present, or this file proves nothing and says so", () => {
    assert.ok(probe.denoAvailable,
      "UNVERIFIED: deno is not installed, so the real handlers never ran. This is not a pass.");
  });

  it("the first close commits, and releases the lease", () => {
    if (!probe.denoAvailable) return;
    const r = S.replay;
    assert.equal(r.first.status, 200, JSON.stringify(r.first));
    assert.equal(r.first.mission_status, "completed");
    assert.deepEqual(r.afterFirst.row && { status: r.afterFirst.row.status, lease_holder: r.afterFirst.row.lease_holder },
      { status: "completed", lease_holder: null });
  });

  it("the replay is 200 already_closed with the mission's status, not 409 lost lease", () => {
    if (!probe.denoAvailable) return;
    const r = S.replay.second;
    assert.equal(r.status, 200, `the replayed close answered ${JSON.stringify(r)}`);
    assert.equal(r.ok, true);
    assert.equal(r.already_closed, true);
    assert.equal(r.mission_status, "completed");
    assert.equal(r.mission_id, S.replay.missionId);
  });

  it("the replay is still not a Verdict", () => {
    if (!probe.denoAvailable) return;
    const r = S.replay.second;
    assert.equal(r.verified, false);
    assert.equal(r.verdict, null);
  });

  it("the replay writes nothing: no second head citation, no second outcome, the row unchanged", () => {
    if (!probe.denoAvailable) return;
    const r = S.replay;
    assert.equal(r.afterFirst.headSteps, 1, "the first close cited the head once");
    assert.equal(r.afterSecond.headSteps, 1, "a replay must not cite the head a second time");
    assert.equal(r.afterSecond.outcomes, r.afterFirst.outcomes);
    assert.deepEqual(r.afterSecond.row, r.afterFirst.row);
  });
});

describe("a close that is not a replay of the committed one stays refused", () => {
  it("the same token asking for a DIFFERENT status is 409, and the first status stands", () => {
    if (!probe.denoAvailable) return;
    const r = S.mismatch;
    assert.equal(r.first.status, 200, JSON.stringify(r.first));
    assert.equal(r.second.status, 409, JSON.stringify(r.second));
    assert.notEqual(r.second.already_closed, true);
    assert.equal(r.rowAfter.status, "completed");
  });

  it("a mission another holder still leases is 409, and its lease is untouched", () => {
    if (!probe.denoAvailable) return;
    const r = S.otherHolder;
    assert.equal(r.close.status, 409, JSON.stringify(r.close));
    assert.notEqual(r.close.already_closed, true);
    assert.equal(r.rowAfter.status, "running");
    assert.equal(r.holderUnchanged, true);
  });

  it("a running mission nobody holds (back on the queue) is 409", () => {
    if (!probe.denoAvailable) return;
    const r = S.unheld;
    assert.equal(r.close.status, 409, JSON.stringify(r.close));
    assert.equal(r.rowAfter.status, "running");
  });

  it("a mission closed in ANOTHER workspace is not already_closed in this one", () => {
    if (!probe.denoAvailable) return;
    const r = S.foreign;
    assert.notEqual(r.close.status, 200, JSON.stringify(r.close));
    assert.notEqual(r.close.already_closed, true);
    assert.equal(r.close.mission_status, null, "the other workspace's status must not be echoed");
    assert.equal(r.rowAfter.summary, "theirs");
  });

  it("a replay whose re-read fails is a retryable 503, never already_closed and never a definitive 409", () => {
    if (!probe.denoAvailable) return;
    const r = S.rereadFails;
    assert.equal(r.first.status, 200, JSON.stringify(r.first));
    assert.equal(r.second.status, 503, JSON.stringify(r.second));
    assert.notEqual(r.second.already_closed, true);
    assert.equal(r.rowAfter.status, "completed");
  });

  it("a mission their stop ended is not the worker's close, even when the word matches", () => {
    if (!probe.denoAvailable) return;
    const r = S.founderStop;
    assert.equal(r.stop.status, 200, JSON.stringify(r.stop));
    assert.equal(r.close.status, 409, JSON.stringify(r.close));
    assert.notEqual(r.close.already_closed, true);
    assert.match(String(r.rowAfter.summary), /^Stopped by /);
  });
});
