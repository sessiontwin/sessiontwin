/**
 * THE SPA'S MACHINE-CLAIM COPY IS GRADED AGAINST THE GRADED ONE (audit F125).
 *
 * The SPA imports src/lib/machine-claim.js (os-presentation, OverviewView,
 * objective-presentation). Most "does not say Ready" suites import the
 * base44/shared copy instead. So a planted defect in the SPA copy —
 * `missionRunState` returning READY where it returns UNCLAIMABLE — left every
 * one of the 34 suites that read src/lib at its baseline exit code: the words
 * the founder reads were effectively ungraded.
 *
 * This file closes that by drift: both copies are run over the same matrix of
 * mission rows and must answer the same states, the same claimability and the
 * same "running", so every behaviour the base44-importing suites pin is pinned
 * for the SPA copy too. The differences that are meant are declared here, by
 * value, and nothing else may differ:
 *   - the SPA says "No Mac online" / "No Mac can take this" where base44 says
 *     "No worker" / "No worker can take this";
 *   - the SPA knows the `inconclusive` terminal status; base44 does not.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import * as B44 from "../base44/shared/machine-claim.js";
import * as SPA from "../src/lib/machine-claim.js";

const NOW = Date.parse("2026-09-29T12:00:00Z");
const FRESH = new Date(NOW - 60_000).toISOString();
const STALE = new Date(NOW - 60 * 60_000).toISOString();

/** The declared label differences, and only these. */
const LABEL_DIFF = {
  stalled: { base44: "No worker", spa: "No machine online" },
  unclaimable: { base44: "No worker can take this", spa: "No machine can take this" },
};

function rows() {
  const out = [];
  const shapes = {
    queue_repo: { source: "cli", kind: "machine_queue", repo: "o/r" },
    queue_no_repo: { source: "cli", kind: "machine_queue", repo: "" },
    queue_capped: { source: "cli", kind: "machine_queue", repo: "o/r", claim_count: 3 },
    cli_local: { source: "cli", kind: "local", repo: "o/r", executor: "cli://mac" },
    cloud: { source: "agent", executor: "agent://claude" },
  };
  const statuses = ["running", "queued", "awaiting_approval", "completed", "failed", "refused", ""];
  const leases = {
    none: {},
    held: { lease_holder: "claimdig:x", leased_at: FRESH },
    expired: { lease_holder: "claimdig:x", leased_at: STALE },
  };
  const evidence = { none: {}, steps: { step_count: 2 } };
  for (const [s, shape] of Object.entries(shapes)) {
    for (const status of statuses) {
      for (const [l, lease] of Object.entries(leases)) {
        for (const [e, ev] of Object.entries(evidence)) {
          out.push({ name: `${s}/${status || "∅"}/${l}/${e}`, row: { id: `m-${out.length}`, ...shape, status, ...lease, ...ev } });
        }
      }
    }
  }
  return out;
}

describe("src/lib/machine-claim.js answers what base44/shared/machine-claim.js answers", () => {
  it("exports the same names", () => {
    assert.deepEqual(Object.keys(SPA).sort(), Object.keys(B44).sort());
  });

  it("the run-state vocabulary is the same, plus the declared INCONCLUSIVE", () => {
    const { INCONCLUSIVE, ...spaStates } = SPA.RUN_STATE;
    assert.equal(INCONCLUSIVE, "inconclusive");
    assert.deepEqual(spaStates, { ...B44.RUN_STATE });
  });

  it("labels differ only where declared", () => {
    for (const [state, b44Label] of Object.entries(B44.RUN_STATE_LABEL)) {
      const want = LABEL_DIFF[state] ? LABEL_DIFF[state].spa : b44Label;
      if (LABEL_DIFF[state]) assert.equal(b44Label, LABEL_DIFF[state].base44, `base44 ${state} label moved`);
      assert.equal(SPA.RUN_STATE_LABEL[state], want, `SPA label for ${state}`);
    }
    assert.equal(SPA.RUN_STATE_LABEL.inconclusive, "Inconclusive");
    assert.notEqual(SPA.RUN_STATE_LABEL[SPA.RUN_STATE.UNCLAIMABLE], SPA.RUN_STATE_LABEL[SPA.RUN_STATE.READY]);
  });

  it("every mission row in the matrix reads the same state, claimability and running", () => {
    const all = rows();
    assert.ok(all.length >= 200, `HARNESS: only ${all.length} rows`);
    const seen = new Set();
    const diffs = [];
    for (const { name, row } of all) {
      const b = {
        run: B44.missionRunState(row, [], NOW),
        running: B44.missionIsRunning(row, [], NOW),
        ui: B44.machineMissionUiState(row, NOW, { hasEvidence: Boolean(row.step_count) }),
        claim: B44.missionClaimability(row),
        terminal: B44.isTerminalMission(row),
        claimable: B44.isClaimableByMachine(row, NOW),
      };
      const s = {
        run: SPA.missionRunState(row, [], NOW),
        running: SPA.missionIsRunning(row, [], NOW),
        ui: SPA.machineMissionUiState(row, NOW, { hasEvidence: Boolean(row.step_count) }),
        claim: SPA.missionClaimability(row),
        terminal: SPA.isTerminalMission(row),
        claimable: SPA.isClaimableByMachine(row, NOW),
      };
      seen.add(s.run);
      const diff = LABEL_DIFF[b.ui.state];
      if (diff && b.ui.label === diff.base44) b.ui = { ...b.ui, label: diff.spa };
      try { assert.deepEqual(s, b); } catch { diffs.push(`${name}: spa ${JSON.stringify(s)} vs base44 ${JSON.stringify(b)}`); }
    }
    assert.deepEqual(diffs, [], "the SPA copy drifted from the graded copy");
    for (const state of ["ready", "unclaimable", "stalled", "working", "starting", "completed", "blocked"]) {
      assert.ok(seen.has(state), `HARNESS: the matrix never reached ${state}`);
    }
  });

  it("the SPA copy closes `inconclusive` as its own terminal state", () => {
    const row = { id: "m-i", source: "cli", kind: "machine_queue", repo: "o/r", status: "inconclusive" };
    assert.equal(SPA.isTerminalMission(row), true);
    assert.equal(SPA.missionRunState(row, [], NOW), "inconclusive");
    assert.equal(SPA.missionIsRunning(row, [], NOW), false);
  });
});
