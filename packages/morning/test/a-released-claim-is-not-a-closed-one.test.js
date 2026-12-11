/**
 * "Worker last claim" must say what actually happened, not one word for
 * three different outcomes.
 *
 * MEASURED LIVE, 2026-08-31/09-01, alongside the heartbeat honesty bug:
 *
 *   ✓ Worker last claim — 9f488712 claimed 2026-08-31T22:54:47.178Z · released/closed
 *
 * That claim FAILED at `start` and was given back to the queue — it was never
 * closed. `claimCheck` collapsed "the cloud accepted our evidence" and "we
 * refused to even attempt this" into the same word. `lib/run.js` already
 * distinguishes them on disk (`closed: true` only after a synced close;
 * `released_at` + `release_reason` for a pre-flight give-back) — this file
 * proves `claimCheck` now reads that distinction instead of erasing it.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.MORNING_CREDENTIAL_STORE = "file";

function fakeLaunchctl({ pid = process.pid } = {}) {
  const fn = (args) => {
    const [verb, arg1] = args;
    if (verb === "print") {
      const label = String(arg1).split("/").pop();
      return { ok: true, status: 0, stdout: `\tstate = running\n\tpid = ${pid}\n\tlabel = ${label}\n`, stderr: "" };
    }
    if (verb === "list") {
      return { ok: true, status: 0, stdout: `{\n\t"PID" = ${pid};\n\t"Label" = "${arg1}";\n};\n`, stderr: "" };
    }
    return { ok: false, status: 1, stdout: "", stderr: `unknown verb ${verb}\n` };
  };
  return fn;
}

describe("Worker last claim reports what actually happened to the claim", () => {
  let repo;
  let home;
  let prevHome;
  let lc;

  before(() => {
    home = mkdtempSync(join(tmpdir(), "morning-claimcheck-home-"));
    repo = mkdtempSync(join(tmpdir(), "morning-claimcheck-repo-"));
    mkdirSync(join(repo, ".stwin"), { recursive: true });
    prevHome = process.env.HOME;
    process.env.HOME = home;
    lc = fakeLaunchctl();
  });

  after(() => {
    process.env.HOME = prevHome;
    rmSync(home, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  });

  async function lastClaimDetail(state) {
    const { saveCloudState } = await import(`../lib/run.js?t=${Date.now()}-${Math.random()}`);
    const { workerChecks } = await import(`../lib/watch.js?t=${Date.now()}-${Math.random()}`);
    saveCloudState(repo, state);
    const checks = workerChecks(repo, { launchctl: lc, platform: "darwin" });
    return checks.find((c) => c.name === "Worker last claim");
  }

  it("a claim that FAILED at start and was released is reported as FAILED, not 'released/closed'", async () => {
    // The exact live shape: mission_id set, claimed cleared, closed:false,
    // release_reason carrying the refusal text — what `releaseClaim` writes.
    const claim = await lastClaimDetail({
      mission_id: "9f488712",
      goal: "a mission this repo could not start",
      claimed: false,
      closed: false,
      claimed_at: "2026-08-31T22:54:47.178Z",
      released_at: "2026-08-31T22:54:50.000Z",
      release_reason: "start failed: repo already holds a different mission",
    });
    assert.match(claim.detail, /FAILED — released: start failed/);
    assert.doesNotMatch(claim.detail, /released\/closed/, "the collapsed word must be gone");
  });

  it("a claim that actually closed (evidence synced) is reported as closed", async () => {
    const claim = await lastClaimDetail({
      mission_id: "m-real",
      goal: "a mission that actually ran",
      claimed: false,
      closed: true,
      claimed_at: "2026-08-31T20:00:00.000Z",
      status: "COMPLETE",
    });
    assert.match(claim.detail, /closed \(COMPLETE\)/);
    assert.doesNotMatch(claim.detail, /FAILED/);
  });

  it("a claim still in flight is STILL HELD, not released or closed", async () => {
    const claim = await lastClaimDetail({
      mission_id: "m-inflight",
      goal: "still running",
      claimed: true,
      claim_token: "morning:test:1",
      closed: false,
      claimed_at: "2026-08-31T20:00:00.000Z",
    });
    assert.match(claim.detail, /STILL HELD/);
  });

  it("RULE 11 — a claim record with neither closed nor released_at is UNKNOWN, never guessed", async () => {
    const claim = await lastClaimDetail({
      mission_id: "m-ambiguous",
      goal: "an outcome this machine never recorded",
      claimed: false,
      closed: false,
      claimed_at: "2026-08-31T20:00:00.000Z",
      // no claim_token (claim_open false), no closed, no released_at.
    });
    assert.match(claim.detail, /outcome UNKNOWN/);
  });
});
