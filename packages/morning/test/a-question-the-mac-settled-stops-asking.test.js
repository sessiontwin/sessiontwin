/**
 * A QUESTION THE MAC ALREADY SETTLED STOPS ASKING IN NEEDS YOU.
 *
 * Measured 2026-09-23: the worker waits a bounded time (MORNING_MAX_WAIT_MS,
 * 5 minutes by default) for an answer, then stwin applies the decision's
 * declared default. The approval the bridge had mirrored stayed open in the
 * cloud, so the page kept offering the buttons, and a click hours later was
 * told `ok: true` while this bridge refused it as "no longer open locally".
 *
 * `settleClosedApprovals` now closes the cloud approval for every mirrored
 * decision the Mac settled without them, with the ledger's own choice and
 * author. This drives it against a real stwin ledger and a counting fake cloud.
 */
import { it, beforeEach, afterEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

import { Log } from "stwin";
import { queue, resolve } from "stwin/decisions";

import {
  syncDecisions,
  settleClosedApprovals,
  readDecisionJournal,
  decisionJournalPath,
  decisionBridgeLines,
} from "../lib/decision-bridge.js";
import { approvalPlane } from "./helpers/approval-plane.mjs";

process.env.MORNING_CREDENTIAL_STORE = "file";

const MISSION = "msn_settle_0001";
const CREDENTIAL = { token: "stwin_fake", workspaceId: "ws_settle", url: "https://cloud.invalid/api/functions/workspace" };

let home;
let savedHome;
let repo;

beforeEach(() => {
  savedHome = process.env.HOME;
  home = mkdtempSync(join(tmpdir(), "morning-settle-home-"));
  process.env.HOME = home;
  repo = mkdtempSync(join(tmpdir(), "morning-settle-repo-"));
  execFileSync("git", ["init", "-q", repo]);
});

afterEach(() => {
  process.env.HOME = savedHome;
  for (const d of [home, repo]) rmSync(d, { recursive: true, force: true });
});

function queueOne() {
  const log = new Log(join(repo, ".stwin"));
  log.append("MissionCreated", { id: "m_local", goal: "g" });
  log.append("EffectProposed", { id: "eff_1", kind: "shell.run", target: { command: "ls" } });
  const q = queue(log, { effectId: "eff_1", question: "Run ls?", byDefault: "deny", deadlineMs: 300_000, reason: "policy" });
  return { log, id: q.id };
}

/** A cloud that serves create/list/settle and counts; `settleStatus` forces an answer. */
function fakeCloud({ settleStatus = 200 } = {}) {
  const plane = approvalPlane({ settleStatus });
  return { fetchImpl: plane.fetchImpl, state: { settles: plane.settles } };
}

const noCli = async () => { throw new Error("the runtime must not be called here"); };

describe("a decision the Mac settled closes its approval in the cloud", () => {
  it("the declared default applied → settle_approval with the ledger's own choice and author, once", async () => {
    const { log, id } = queueOne();
    const cloud = fakeCloud();
    await syncDecisions({ repo, missionId: MISSION, credential: CREDENTIAL, fetchImpl: cloud.fetchImpl, runCli: noCli });
    assert.equal(cloud.state.settles.length, 0, "an open decision was settled in the cloud");

    resolve(log, id, { choice: "deny", author: "default", rationale: "no answer by the deadline" });
    const r = await syncDecisions({ repo, missionId: MISSION, credential: CREDENTIAL, fetchImpl: cloud.fetchImpl, runCli: noCli });
    assert.equal(cloud.state.settles.length, 1);
    const sent = cloud.state.settles[0];
    assert.equal(sent.approval_id, "apr_1");
    assert.equal(sent.mission_id, MISSION);
    assert.equal(sent.choice, "deny");
    assert.equal(sent.author, "default");
    assert.ok(readDecisionJournal(MISSION).decisions[id].cloud_settled_at);
    assert.ok(decisionBridgeLines(r).some((l) => /closed approval apr_1 in Needs You/.test(l)));

    await syncDecisions({ repo, missionId: MISSION, credential: CREDENTIAL, fetchImpl: cloud.fetchImpl, runCli: noCli });
    assert.equal(cloud.state.settles.length, 1, "the same approval was settled twice");
  });

  it("their answer got there first (409) → recorded, not retried", async () => {
    const { log, id } = queueOne();
    const cloud = fakeCloud({ settleStatus: 409 });
    await syncDecisions({ repo, missionId: MISSION, credential: CREDENTIAL, fetchImpl: cloud.fetchImpl, runCli: noCli });
    resolve(log, id, { choice: "deny", author: "default" });
    const r = await settleClosedApprovals({ repo, missionId: MISSION, credential: CREDENTIAL, fetchImpl: cloud.fetchImpl });
    assert.equal(r.already.length, 1);
    await settleClosedApprovals({ repo, missionId: MISSION, credential: CREDENTIAL, fetchImpl: cloud.fetchImpl });
    assert.equal(cloud.state.settles.length, 1);
  });

  it("a decision applied FROM the cloud is not settled back", async () => {
    const { id } = queueOne();
    const cloud = fakeCloud();
    await syncDecisions({ repo, missionId: MISSION, credential: CREDENTIAL, fetchImpl: cloud.fetchImpl, runCli: noCli });
    // What applyCloudAnswers writes when their answer is relayed, written into
    // the same journal file it would write.
    const j = readDecisionJournal(MISSION);
    assert.ok(j.decisions[id]?.approval_id, "harness failure — the decision was never mirrored");
    j.decisions[id] = { ...j.decisions[id], applied_at: "2026-09-23T00:00:00Z", applied_choice: "approve" };
    writeFileSync(decisionJournalPath(MISSION), JSON.stringify(j));
    resolve(new Log(join(repo, ".stwin")), id, { choice: "approve", author: "human" });
    await settleClosedApprovals({ repo, missionId: MISSION, credential: CREDENTIAL, fetchImpl: cloud.fetchImpl });
    assert.equal(cloud.state.settles.length, 0);
  });
});
