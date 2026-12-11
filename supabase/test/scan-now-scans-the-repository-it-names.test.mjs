/**
 * "SCAN NOW" SCANS THE REPOSITORY IT NAMES.
 *
 * `start_repo_scan` decides "already queued" from today's prior scans of the
 * repository, read by `dedupe_key`. The read is a `.like()` on
 * `scan:<repo>:<day>%`, and `_` — a character GitHub names may carry — is a
 * LIKE wildcard. So with `acme/web-app` scanned today, "Scan now" on
 * `acme/web_app` found the other repository's scan and answered
 * `idempotent: true` with its mission id: nothing was queued for
 * `acme/web_app`, and the screen said it was (F92).
 *
 * The same read counted a scan that had already FINISHED today as "open or
 * done", so "Rescan" after a completed (or inconclusive, or cancelled) scan
 * queued nothing until UTC midnight while the map screen said "A scan for
 * this repo is already queued today" (F210). Only an open scan is "already
 * queued"; a closed one opens the next `:rN` slot, as a failed one did.
 *
 * A second press while the scan is open must give back the run it reserved:
 * on a free workspace a kept reservation spends one of three monthly runs on
 * a scan that was never queued. `runs_used` is read from the plane before and
 * after the press.
 *
 * The probe drives the real handler on the fake plane, whose `.like()` is SQL
 * LIKE. `denoAvailable: false` is NOT_MEASURED, never a pass.
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { planeProbeResults } from "./lib/plane-probe.mjs";

let probe;
before(() => { probe = planeProbeResults("repo-scan-slot"); });

describe("start_repo_scan — the real handler", () => {
  it("deno is present, or this file proves nothing and says so", () => {
    assert.ok(probe.denoAvailable,
      "UNVERIFIED: deno is not installed, so the real handler never ran. This is not a pass.");
  });

  it("both repositories were registered", () => {
    if (!probe.denoAvailable) return;
    assert.equal(probe.results.registerDash.status, 200, JSON.stringify(probe.results.registerDash));
    assert.equal(probe.results.registerUnderscore.status, 200, JSON.stringify(probe.results.registerUnderscore));
  });

  it("a scan of acme/web-app today does not stand in for a scan of acme/web_app", () => {
    if (!probe.denoAvailable) return;
    const { scanDash, scanUnderscore, wildcardMissions } = probe.results;
    assert.equal(scanDash.status, 200, JSON.stringify(scanDash));
    assert.equal(scanUnderscore.status, 200, JSON.stringify(scanUnderscore));
    assert.notEqual(scanUnderscore.body?.idempotent, true,
      `"Scan now" on acme/web_app answered ${JSON.stringify(scanUnderscore.body)}; missions: ${JSON.stringify(wildcardMissions)}`);
    assert.deepEqual(wildcardMissions.map((m) => m.repo).sort(), ["acme/web-app", "acme/web_app"]);
    const underscore = wildcardMissions.find((m) => m.repo === "acme/web_app");
    assert.equal(underscore?.id, scanUnderscore.body?.mission_id);
    assert.match(String(underscore?.dedupe_key), /^scan:acme\/web_app:\d{4}-\d{2}-\d{2}$/,
      "the first scan of a repository today takes the plain daily key, not a retry slot");
  });
});

describe("Rescan after today's scan closed — the real handler", () => {
  it("a second press while today's scan is still open is the same scan", () => {
    if (!probe.denoAvailable) return;
    const { scanOpen, scanWhileOpen } = probe.results;
    assert.equal(scanOpen.status, 200, JSON.stringify(scanOpen));
    assert.equal(scanWhileOpen.body?.idempotent, true, JSON.stringify(scanWhileOpen.body));
    assert.equal(scanWhileOpen.body?.mission_id, scanOpen.body?.mission_id);
  });

  it("a scan that closed today — completed, inconclusive, cancelled — does not answer \"already queued\"", () => {
    if (!probe.denoAvailable) return;
    const { rescans, rescanMissions } = probe.results;
    assert.equal(rescans.length, 3);
    for (const [i, { closedAs, previous, rescan, queued }] of rescans.entries()) {
      assert.equal(rescan.status, 200, JSON.stringify(rescan));
      assert.notEqual(rescan.body?.idempotent, true,
        `today's scan is ${closedAs}, not queued, and Rescan answered ${JSON.stringify(rescan.body)}; missions: ${JSON.stringify(rescanMissions)}`);
      assert.notEqual(rescan.body?.mission_id, previous);
      assert.equal(queued?.status, "running", `the Rescan after a ${closedAs} scan queued ${JSON.stringify(queued)}`);
      assert.match(String(queued?.dedupe_key), new RegExp(`^scan:acme/api:\\d{4}-\\d{2}-\\d{2}:r${i + 1}$`));
    }
  });
});

describe("a second press gives its run back — the real handler, a free workspace", () => {
  it("the first press reserves one run and queues one scan", () => {
    if (!probe.denoAvailable) return;
    const { refundRegister, refundScanOpen, refundRunsBeforeFirst, refundRunsBeforeSecond, refundMissions } = probe.results;
    assert.equal(refundRegister.status, 200, JSON.stringify(refundRegister));
    assert.equal(refundScanOpen.status, 200, JSON.stringify(refundScanOpen));
    assert.notEqual(refundScanOpen.body?.idempotent, true, JSON.stringify(refundScanOpen.body));
    assert.equal(refundRunsBeforeFirst, 0);
    assert.equal(refundRunsBeforeSecond, 1, "the first scan is a started run on the free plan's count");
    assert.equal(refundMissions.length, 1, JSON.stringify(refundMissions));
  });

  it("pressing \"Scan now\" again while that scan is open leaves runs_used unchanged", () => {
    if (!probe.denoAvailable) return;
    const { refundScanOpen, refundScanWhileOpen, refundRunsBeforeSecond, refundRunsAfterSecond, refundMissions } = probe.results;
    assert.equal(refundScanWhileOpen.status, 200, JSON.stringify(refundScanWhileOpen));
    assert.equal(refundScanWhileOpen.body?.idempotent, true, JSON.stringify(refundScanWhileOpen.body));
    assert.equal(refundScanWhileOpen.body?.mission_id, refundScanOpen.body?.mission_id);
    assert.equal(refundRunsAfterSecond, refundRunsBeforeSecond,
      `the second press queued nothing and still spent a run: runs_used ${refundRunsBeforeSecond} -> ${refundRunsAfterSecond}`);
    assert.equal(refundMissions.length, 1, JSON.stringify(refundMissions));
  });
});
