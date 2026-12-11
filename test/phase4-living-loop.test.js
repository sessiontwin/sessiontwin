/**
 * Phase 4 — living loop wrap. Clock is this Mac's watch.
 * Needs You = judgment only. Verdict only when a step is verified.
 * Door does not POST advance or start a mission.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { livingLoopStatus } from "../src/lib/living-loop.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

function health({
  linked = true,
  online = true,
  claude = true,
  repos = 1,
  watched = ["acme/app"],
  claimable = true,
} = {}) {
  return {
    workspace: {
      cli_linked: linked,
      worker_online: online,
      worker_stale: false,
      claude_code_connected: claude,
      repos_registered: repos,
      watched_repos: watched,
      work_claimable: claimable,
    },
    machine_tools: claude ? [{ id: "claude-code", connected: true }] : [],
  };
}

const engineer = {
  department_id: "engineering",
  executor_uri: "cli://claude-code",
  hire_phase: "ready",
};

describe("Phase 4 living loop", () => {
  it("Needs You only from the judgment queue", () => {
    const blocked = livingLoopStatus({
      health: health(),
      snapshot: {
        objectives: [{ id: "o1", status: "blocked", target: "tests pass", steps_verified: 0 }],
        team: [engineer],
        judgment: { items: [] },
        management: { state: "never", live_objectives: 1 },
      },
      registeredRepo: "acme/app",
    });
    assert.notEqual(blocked.id, "needs_you");

    const needs = livingLoopStatus({
      health: health(),
      snapshot: {
        objectives: [{ id: "o1", status: "blocked", target: "tests pass", steps_verified: 0 }],
        team: [engineer],
        judgment: { items: [{ kind: "objective", objective_id: "o1" }] },
        management: { state: "never", live_objectives: 1 },
      },
      registeredRepo: "acme/app",
    });
    assert.equal(needs.id, "needs_you");
    assert.equal(needs.needsYou, true);
  });

  it("does not claim a Verdict until a step is verified", () => {
    const waiting = livingLoopStatus({
      health: health(),
      snapshot: {
        objectives: [{ id: "o1", status: "planning", target: "tests pass", steps_verified: 0 }],
        team: [engineer],
        judgment: { items: [] },
        management: { state: "never", live_objectives: 1 },
      },
      registeredRepo: "acme/app",
    });
    assert.equal(waiting.id, "waiting_clock");
    assert.equal(waiting.briefReady, false);

    const verdict = livingLoopStatus({
      health: health(),
      snapshot: {
        objectives: [{ id: "o1", status: "executing", target: "tests pass", steps_verified: 1 }],
        team: [engineer],
        judgment: { items: [] },
        management: { state: "live", live_objectives: 1, last_tick_at: "2026-08-15T00:00:00.000Z" },
      },
      registeredRepo: "acme/app",
    });
    assert.equal(verdict.id, "verdict");
    assert.equal(verdict.briefReady, true);
  });

  it("a watch on the wrong repo is degraded, not waiting for this Mac", () => {
    const snapshot = {
      objectives: [{ id: "o1", status: "planning", target: "tests pass" }],
      team: [engineer],
      judgment: { items: [] },
      management: { state: "never", live_objectives: 1 },
    };
    const wrong = livingLoopStatus({
      health: health({ watched: ["other/repo"], claimable: false }),
      snapshot,
      registeredRepo: "acme/app",
    });
    assert.equal(wrong.id, "degraded");
    assert.notEqual(wrong.id, "waiting_clock");
    assert.match(wrong.detail, /other\/repo/);

    const unmeasured = livingLoopStatus({
      health: health({ watched: null }),
      snapshot,
      registeredRepo: "acme/app",
    });
    assert.equal(unmeasured.id, "degraded");
    assert.match(unmeasured.detail, /has not been measured/);
  });

  it("paused Mac is an honest block — not a live company", () => {
    const paused = livingLoopStatus({
      health: health({ online: false }),
      snapshot: {
        objectives: [{ id: "o1", status: "planning", target: "tests pass" }],
        team: [engineer],
        judgment: { items: [] },
        management: { state: "never", live_objectives: 1 },
      },
      registeredRepo: "acme/app",
    });
    assert.equal(paused.id, "paused");
    assert.match(paused.detail, /watch/);
    assert.doesNotMatch(paused.detail, /GitHub Actions is the clock/i);
  });

  it("missing employee or repo is a block, not a running office", () => {
    const noHire = livingLoopStatus({
      health: health(),
      snapshot: {
        objectives: [{ id: "o1", status: "planning", target: "tests pass" }],
        team: [],
        judgment: { items: [] },
      },
      registeredRepo: "acme/app",
    });
    assert.equal(noHire.id, "blocked_no_employee");

    const noRepo = livingLoopStatus({
      health: health({ repos: 0 }),
      snapshot: {
        objectives: [{ id: "o1", status: "planning", target: "tests pass" }],
        team: [engineer],
        judgment: { items: [] },
      },
      registeredRepo: "",
    });
    assert.equal(noRepo.id, "blocked_no_repo");
  });

  it("door wraps the existing clock and never starts a mission or unscoped advance", () => {
    const door = read("src/components/ConnectWorkspacePreview.jsx");
    const lib = read("src/lib/living-loop.js");
    assert.match(door, /livingLoopStatus/);
    assert.match(door, /Brief is empty until a Verdict exists/);
    assert.match(lib, /This machine's watch/);
    assert.doesNotMatch(door, /startMachineMission/);
    assert.doesNotMatch(door, /action: "advance"/);
    assert.doesNotMatch(door, /\/functions\/advance/);
    assert.doesNotMatch(door, /walk-away|close your laptop/i);
    assert.doesNotMatch(lib, /walk-away|close your laptop/i);
  });
});
