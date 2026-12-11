/**
 * A TYPED BAR ON A FLEET PARENT IS NOT DROPPED.
 *
 * ── THE MEASURED DEFECT (2026-10-01) ────────────────────────────────────────
 *
 * The plane's `start_fleet_mission` runs `doneWhenGate` on the fleet's
 * top-level done_when, accepts a typed bar such as
 *
 *     { "verifier": "path-exists", "path": "src/a/login.jsx" }
 *
 * and stores it the way a single mission's is stored: the verifier NAME in
 * `missions.done_when` and the parameters in `missions.done_when_typed`. The
 * claim (`report`'s `doneWhenForWorker`) hands the worker both fields.
 *
 * Two copies of the claim reader disagreed about that. The single-mission path
 * (lib/watch.js) resolves `claimed.done_when_typed || claimed.done_when`. The
 * fleet planner read only `claimed.done_when` — the bare string `path-exists`,
 * which is no verifier on its own — and refused it with phase `done-when`,
 * on every claim. watch releases the lease for that phase, so the fleet went
 * back on the queue and was claimed and refused every cycle, while the caller
 * that queued it had a 200.
 *
 * Measured by driving the plane's own `doneWhenGate` / `doneWhenForWorker` /
 * `validateFleetStreams` / `fleetStreamsForWorker` and this file's subject in
 * one script: "cloud accepted: true", then "morning plan ok: false | phase:
 * done-when | error: fleet parent done_when refused: refusing to run a
 * done_when this machine did not author: \"path-exists\"".
 *
 * ── THE CONTRACT ────────────────────────────────────────────────────────────
 *
 * The claims below are the shape `doneWhenForWorker` returns for a stored row:
 * `done_when` = the verifier name, `done_when_typed` = the validated object
 * (or null for a whole-suite verifier). A fleet parent is resolved exactly as a
 * single mission is: typed first, through the same `resolveClaimedDoneWhen`,
 * with the same `repo` guard and the same refusal of a malformed object — the
 * name beside it is never a fall-back for parameters that failed to validate.
 *
 * MUTATION: put `resolveClaimedDoneWhen(claimed?.done_when, { home })` back in
 * `planClaimedFleet` → the first three cases are red.
 */
import assert from "node:assert/strict";
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { planClaimedFleet } from "../lib/fleet-claim.js";
import { typedDoneWhenCommand, VERIFIERS } from "../lib/done-when.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

// An empty home: no operator allowlist can authorise anything here, so every
// pass below is the closed vocabulary's, not a local escape hatch's.
const HOME = mkdtempSync(join(tmpdir(), "morning-fleet-typed-home-"));
process.on("exit", () => { try { rmSync(HOME, { recursive: true, force: true }); } catch { /* gone */ } });

const TYPED = Object.freeze({ verifier: "path-exists", path: "src/a/login.jsx" });

/** What `report` hands the worker for a fleet row (fleetStreamsForWorker + doneWhenForWorker). */
const claimFromPlane = (doneWhen, doneWhenTyped) => ({
  ok: true,
  mission_id: "m-fleet-typed",
  claim_token: "morning:test:typed",
  goal: "add a login page and its docs",
  fleet: true,
  max_streams: 2,
  streams: [
    { stream_key: "a", goal: "add login page", path_prefix: "src/a", done_when: "npm-test" },
    { stream_key: "b", goal: "add its docs", path_prefix: "docs/b", done_when: "npm-test" },
  ],
  done_when: doneWhen,
  done_when_typed: doneWhenTyped,
  done_when_rejected: null,
});

describe("a fleet parent's typed bar reaches the plan", () => {
  it("a typed parent the plane accepted is planned, as this machine's typed-verifier command", () => {
    const plan = planClaimedFleet(claimFromPlane("path-exists", { ...TYPED }), { home: HOME });
    assert.equal(plan.fleet, true);
    assert.equal(plan.ok, true, `refused a bar the plane accepted: ${plan.error}`);
    assert.equal(plan.parent.doneWhen, typedDoneWhenCommand(TYPED));
    // The streams were untouched by the parent's shape.
    assert.deepEqual(plan.streams.map((s) => s.done_when), [VERIFIERS["npm-test"], VERIFIERS["npm-test"]]);
  });

  it("a typed parent gets the same repo guard a single mission gets", () => {
    // This package's own checkout carries lib/typed-verifier.js — a fleet over
    // it would deliver a grader the streams could rewrite. runMission refuses
    // that; the fleet planner must refuse it for the same reason, not for a
    // different one.
    const plan = planClaimedFleet(claimFromPlane("path-exists", { ...TYPED }), { home: HOME, repo: ROOT });
    assert.equal(plan.ok, false);
    assert.equal(plan.phase, "done-when");
    assert.match(plan.error, /lives inside the repository being verified/);
  });

  it("a malformed typed parent is refused by name, never re-read as the verifier name beside it", () => {
    const plan = planClaimedFleet(
      claimFromPlane("path-exists", { verifier: "path-exists", path: "../etc/passwd" }),
      { home: HOME },
    );
    assert.equal(plan.ok, false);
    assert.equal(plan.phase, "done-when");
    assert.match(plan.error, /typed done_when refused: .*climbs out of the repository/);
  });

  it("a whole-suite parent (done_when_typed null) is planned exactly as before", () => {
    const plan = planClaimedFleet(claimFromPlane("npm-test", null), { home: HOME });
    assert.equal(plan.ok, true, plan.error);
    assert.equal(plan.parent.doneWhen, VERIFIERS["npm-test"]);
  });
});
