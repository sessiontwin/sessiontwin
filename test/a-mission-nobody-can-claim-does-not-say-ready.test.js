/**
 * MEASURED ON THE FOUNDER'S BOARD: one mission, `status: running`,
 * `run_state: "ready"`, `machine_ui: { state: "ready", label: "Ready" }`, and
 * no `repo`. Two `morning watch` workers were online on their machine at that
 * moment, polling every fifteen seconds.
 *
 * They will never meet, and that is not a scheduling accident — it is a closed
 * form. Both ends of the claim seam in `functions/report/entry.js` gate on
 * `repoMatchesMission(mission.repo, machineRepo)`, whose first statement is
 * `if (!want) return false` with `want` being the MISSION's repo. An empty
 * mission repo therefore fails against every machine repo that has ever been or
 * could be sent — including a worker that sends none. The row is filtered out of
 * `matched` for every poll, is skipped by the repo-less `claim` selector, and is
 * refused 409 `repo mismatch` if a worker names it by id.
 *
 * So the word on the card was the only thing wrong. READY means "waiting for a
 * worker": it is a claim that a worker could arrive, and for this row that claim
 * is false. §38 — the product must be able to say the truth about a row it
 * already has, without editing the row.
 *
 * THE OTHER HALF, and the reason this file asserts twice as much as the defect
 * needs: a mission that IS legitimately waiting for a worker must still read
 * Ready. Swapping one lie for another — making every unheld mission read as
 * unclaimable because some of them are — would have been the same failure with
 * a different sentence. `Ready` is pinned reachable below, on the row the funnel
 * actually writes, so no later edit can quietly make a true word unreachable.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  CLAIMABLE_BY,
  CLAIM_REASON,
  isClaimableByMachine,
  machineMissionUiState,
  missionClaimability,
  missionIsRunning,
  missionRunState,
  repoMatchesMission,
  RUN_STATE,
  RUN_STATE_LABEL,
} from "../base44/shared/machine-claim.js";
import { buildMissionControl, highlightKind } from "../base44/shared/os-brief.js";
import { enqueueMachineMission } from "../base44/shared/enqueue-machine-mission.js";

/** The row measured in production: queued for a machine, naming no repo. */
const UNCLAIMABLE = Object.freeze({
  id: "m-budget",
  title: "Close the runCommand budget",
  goal: "Close the runCommand budget",
  status: "running",
  source: "cli",
  kind: "machine_queue",
  executor: "cli://claude-code",
  repo: null,
  lease_holder: null,
  leased_at: null,
  created_date: new Date().toISOString(),
});

/** The same row as the funnel writes it: identical but for the one field. */
const WAITING = Object.freeze({ ...UNCLAIMABLE, id: "m-waiting", repo: "acme/billing" });

describe("a mission no machine can claim does not say it is waiting for one", () => {
  /**
   * The premise, proved rather than asserted. Every shape a worker can send —
   * including the ones the claim seam itself normalizes — and one exhaustive
   * statement about the mission side: an empty repo matches nothing.
   */
  it("PREMISE: no machine repo, of any shape, matches a mission with no repo", () => {
    const everyWorkerCouldSend = [
      "acme/billing",
      "ACME/Billing",
      "https://github.com/acme/billing.git",
      "git@github.com:acme/billing",
      "billing",
      "evil/acme/billing",
      "",
      null,
      undefined,
    ];
    for (const machineRepo of everyWorkerCouldSend) {
      assert.equal(
        repoMatchesMission(UNCLAIMABLE.repo, machineRepo),
        false,
        `a worker on ${JSON.stringify(machineRepo)} must not match a mission with no repo`,
      );
    }
    // And the same function is what lets the sibling row through, so the
    // premise is about THIS row and not about the seam being broken.
    assert.equal(repoMatchesMission(WAITING.repo, "acme/billing"), true);
  });

  it("says so in its state, and names what could take it and why", () => {
    const claim = missionClaimability(UNCLAIMABLE);
    assert.equal(claim.claimable_by, CLAIMABLE_BY.NOBODY);
    assert.equal(claim.reason, CLAIM_REASON.QUEUE_WITHOUT_REPO);
    assert.equal(
      claim.claimable_source,
      `mission_claimability:${UNCLAIMABLE.id}`,
      "an answer whose source cannot be named is the shape this codebase deletes",
    );

    assert.equal(missionRunState(UNCLAIMABLE), RUN_STATE.UNCLAIMABLE);
    assert.notEqual(
      missionRunState(UNCLAIMABLE),
      RUN_STATE.READY,
      "READY means waiting for a worker; no worker can take this row",
    );
  });

  it("THE FOUNDER-FACING WORD is not the word for waiting", () => {
    const label = RUN_STATE_LABEL[missionRunState(UNCLAIMABLE)];
    assert.equal(label, "No worker can take this");
    assert.notEqual(label, RUN_STATE_LABEL[RUN_STATE.READY]);
    assert.notEqual(
      label,
      RUN_STATE_LABEL[RUN_STATE.STALLED],
      "\"No worker\" leaves their waiting for one to arrive; this row has none to wait for",
    );
  });

  it("machine_ui cannot disagree with run_state in the payload that carries both", () => {
    const ui = machineMissionUiState(UNCLAIMABLE);
    assert.equal(ui.state, missionRunState(UNCLAIMABLE));
    assert.equal(ui.state, RUN_STATE.UNCLAIMABLE);
    assert.notEqual(ui.label, "Ready");
    assert.equal(ui.reason, CLAIM_REASON.QUEUE_WITHOUT_REPO);
    assert.equal(ui.claimable_source, `mission_claimability:${UNCLAIMABLE.id}`);
  });

  it("the mission card the founder reads carries the true word and its source", () => {
    const [card] = buildMissionControl([UNCLAIMABLE], { [UNCLAIMABLE.id]: [] }, [], []);
    assert.equal(card.run_state, RUN_STATE.UNCLAIMABLE);
    assert.equal(card.run_state_source, `mission_run_state:${UNCLAIMABLE.id}`);
    assert.equal(card.status_label, "No worker can take this");
    assert.notEqual(card.status_label, "Ready");
    assert.notEqual(
      card.status_label,
      "On track",
      "the status column says running; that is not evidence and never was",
    );
    assert.equal(card.machine_ui.state, card.run_state, "one payload, one answer");
    assert.equal(card.machine_ui.reason, CLAIM_REASON.QUEUE_WITHOUT_REPO);
  });

  it("and it is not counted as work in flight", () => {
    assert.equal(missionIsRunning(UNCLAIMABLE), false);
    assert.equal(highlightKind(UNCLAIMABLE).run_state, RUN_STATE.UNCLAIMABLE);
    assert.notEqual(
      highlightKind(UNCLAIMABLE).label,
      "QUEUED",
      "QUEUED is the pill for a claimable queue; this row is in no queue any worker reads",
    );
  });
});

describe("THE TRAP: a mission legitimately waiting for a worker still reads Ready", () => {
  it("names a repo, holds no lease, and no machine is online — Ready", () => {
    const claim = missionClaimability(WAITING);
    assert.equal(claim.claimable_by, CLAIMABLE_BY.MACHINE);
    assert.equal(claim.reason, CLAIM_REASON.QUEUED_FOR_MACHINE);

    assert.equal(isClaimableByMachine(WAITING), true);
    assert.equal(missionRunState(WAITING), RUN_STATE.READY);
    assert.equal(RUN_STATE_LABEL[RUN_STATE.READY], "Ready");
    assert.equal(machineMissionUiState(WAITING).state, "ready");
    assert.equal(machineMissionUiState(WAITING).label, "Ready");
  });

  it("Ready is reachable from the founder's card, not only from the helper", () => {
    const [card] = buildMissionControl([WAITING], { [WAITING.id]: [] }, [], []);
    assert.equal(card.run_state, RUN_STATE.READY);
    assert.equal(card.status_label, "Ready");
    assert.equal(highlightKind(WAITING).label, "QUEUED");
  });

  it("and the two rows differ in exactly one field", () => {
    const differing = Object.keys({ ...UNCLAIMABLE, ...WAITING })
      .filter((k) => k !== "id" && UNCLAIMABLE[k] !== WAITING[k]);
    assert.deepEqual(differing, ["repo"], "one field decides, and it is the one the seam reads");
    assert.notEqual(missionRunState(UNCLAIMABLE), missionRunState(WAITING));
  });
});

describe("NEGATIVE CONTROLS — the derivation refuses to guess", () => {
  it("a local morning-run CLI mission is UNKNOWN, never NOBODY", () => {
    // kind unset: `morning run` owns its own lease locally. This module cannot
    // see that process, so it does not get to call the mission unclaimable.
    const localRun = { id: "m-local", source: "cli", status: "running", lease_holder: null };
    const claim = missionClaimability(localRun);
    assert.equal(claim.claimable_by, CLAIMABLE_BY.UNKNOWN);
    assert.equal(claim.reason, CLAIM_REASON.LOCAL_CLI);
    assert.notEqual(claim.claimable_by, CLAIMABLE_BY.NOBODY);
    // Unchanged: still the STALLED it always was, not the new state.
    assert.equal(missionRunState(localRun), RUN_STATE.STALLED);
  });

  it("cloud work is CLOUD — nothing claims it, and that is not a defect", () => {
    const cloud = { id: "m-cloud", source: "cloud", status: "running", executor: "agent://worker" };
    const claim = missionClaimability(cloud);
    assert.equal(claim.claimable_by, CLAIMABLE_BY.CLOUD);
    assert.equal(claim.reason, CLAIM_REASON.CLOUD_EXECUTOR);
    assert.equal(missionRunState(cloud), RUN_STATE.READY, "cloud READY is untouched by this change");
  });

  it("no row at all is UNKNOWN with a null source, not a flattering default", () => {
    const claim = missionClaimability(null);
    assert.equal(claim.claimable_by, CLAIMABLE_BY.UNKNOWN);
    assert.equal(claim.claimable_source, null);
    assert.equal(missionRunState(null), RUN_STATE.UNKNOWN);
  });

  it("a repo-less queue row that a machine IS holding reads Working, not unclaimable", () => {
    // Evidence beats structure. If something is demonstrably on it and writing
    // to the ledger, that is a fact and unclaimability is an inference.
    const held = {
      ...UNCLAIMABLE,
      lease_holder: "claimdig:abc",
      leased_at: new Date().toISOString(),
      step_count: 3,
    };
    assert.equal(missionRunState(held), RUN_STATE.WORKING);
    assert.equal(machineMissionUiState(held, Date.now(), { hasEvidence: true }).state, "working");
  });

  it("a terminal repo-less queue row keeps its own word", () => {
    for (const [status, expected] of [
      ["completed", RUN_STATE.COMPLETED],
      ["failed", RUN_STATE.BLOCKED],
      ["refused", RUN_STATE.BLOCKED],
    ]) {
      assert.equal(missionRunState({ ...UNCLAIMABLE, status }), expected);
      assert.notEqual(missionRunState({ ...UNCLAIMABLE, status }), RUN_STATE.UNCLAIMABLE);
    }
    // Claimability still answers NOBODY for them — a row that stopped is not
    // waiting for anybody — and says that is why.
    assert.equal(
      missionClaimability({ ...UNCLAIMABLE, status: "completed" }).reason,
      CLAIM_REASON.TERMINAL,
    );
  });

  it("a repo the workspace registered is still required — the funnel is not weakened", async () => {
    const missions = [];
    const sr = {
      entities: {
        Mission: {
          async filter() { return []; },
          async create(row) { const r = { id: `m-${missions.length + 1}`, ...row }; missions.push(r); return r; },
          async update() { return null; },
          async get() { return null; },
        },
        Contract: { async filter() { return []; }, async create(row) { return { id: "c-1", ...row }; } },
        Repository: {
          async filter() {
            return [{ id: "r1", workspace_id: "ws1", full_name: "acme/billing", status: "active" }];
          },
        },
      },
    };
    const args = (over) => ({
      workspace: { id: "ws1", owner_email: "a@ex.co", member_emails: ["a@ex.co"], acl_epoch: 1 },
      ownerEmail: "a@ex.co",
      members: ["a@ex.co"],
      goal: "close the runCommand budget",
      appendStep: async () => null,
      ...over,
    });

    const refused = await enqueueMachineMission(sr, args({ repo: null }));
    assert.equal(refused.ok, false);
    assert.match(String(refused.error), /repo is required/i);
    assert.equal(missions.length, 0, "the row this whole file is about is still never created here");

    // And the accepted row's `ui` is now DERIVED from what was written, not a
    // literal beside it — so it would stop reading Ready if the guard ever did.
    const ok = await enqueueMachineMission(sr, args({ repo: "acme/billing" }));
    assert.equal(ok.ok, true, ok.error);
    assert.equal(ok.ui.state, "ready");
    assert.equal(ok.ui.state, missionRunState(missions[0]));
  });
});
