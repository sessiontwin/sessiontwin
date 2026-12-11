/**
 * Adversarial: open payment approvals must survive mission/history caps.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  assembleOsMissions,
  collectOpenPaymentApprovals,
  ensureMissionsForPaymentApprovals,
  OS_LOAD_CAPS,
} from "../base44/shared/os-load.js";
import { buildOSSnapshot, buildJudgmentQueue } from "../base44/shared/os-brief.js";
import { isFounderBlockingApproval } from "../base44/shared/founder-orchestrator.js";

function makeMissions(n, { status = "completed", offsetDays = 0 } = {}) {
  return Array.from({ length: n }, (_, i) => ({
    id: `m-${i}`,
    workspace_id: "ws1",
    goal: `Mission ${i}`,
    status,
    executor: "agent://worker",
    created_date: new Date(Date.now() - (offsetDays + i) * 86400000).toISOString(),
  }));
}

describe("os-load payment gate discoverability", () => {
  it("assembles payment mission outside the newest 80", () => {
    const recent = makeMissions(85);
    const payMissionId = "m-ancient-pay";
    const paymentApprovals = [{
      id: "ap-old",
      mission_id: payMissionId,
      kind: "payment",
      answered: false,
      question: "Approve $99?",
      workspace_id: "ws1",
      created_date: new Date(Date.now() - 200 * 86400000).toISOString(),
    }];
    const { missions, payment_stub_missions } = assembleOsMissions({
      recentMissions: recent,
      awaitingMissions: [],
      paymentApprovals,
      workspaceId: "ws1",
      missionCap: 80,
    });
    assert.ok(missions.some((m) => m.id === payMissionId));
    assert.equal(payment_stub_missions, 1);
    assert.ok(missions.length >= 81);
  });

  it("judgment queue includes ancient payment after assemble", () => {
    const recent = makeMissions(90);
    const payId = "m-pay-ancient";
    const approvals = [{
      id: "ap1",
      mission_id: payId,
      kind: "payment",
      answered: false,
      question: "Approve infra?",
      risk: "high",
    }];
    const { missions } = assembleOsMissions({
      recentMissions: recent,
      awaitingMissions: [],
      paymentApprovals: approvals,
      workspaceId: "ws1",
    });
    const queue = buildJudgmentQueue({ missions, approvals, stepsByMission: {} });
    assert.equal(queue.count, 1);
    assert.equal(queue.primary.approval_id, "ap1");
  });

  it("mixed states: running + completed + awaiting + stub payment", () => {
    const recent = [
      ...makeMissions(40, { status: "completed" }),
      ...makeMissions(30, { status: "running" }).map((m, i) => ({ ...m, id: `run-${i}` })),
      { id: "await-1", workspace_id: "ws1", status: "awaiting_approval", goal: "Pay A", executor: "agent://banking", created_date: new Date().toISOString() },
    ];
    const awaiting = [
      { id: "await-1", workspace_id: "ws1", status: "awaiting_approval", goal: "Pay A", executor: "agent://banking" },
      { id: "await-old", workspace_id: "ws1", status: "awaiting_approval", goal: "Pay B", executor: "agent://banking", created_date: "2020-01-01T00:00:00.000Z" },
    ];
    const approvals = [
      { id: "ap-a", mission_id: "await-1", kind: "payment", answered: false, question: "Pay A?" },
      { id: "ap-b", mission_id: "await-old", kind: "payment", answered: false, question: "Pay B?" },
      { id: "ap-orphan", mission_id: "m-orphan-running", kind: "payment", answered: false, question: "Orphan pay?" },
      { id: "ap-ops", mission_id: "await-1", kind: "operational", answered: false, question: "noise" },
    ];
    const { missions } = assembleOsMissions({
      recentMissions: recent,
      awaitingMissions: awaiting,
      paymentApprovals: approvals.filter(isFounderBlockingApproval),
      workspaceId: "ws1",
    });
    const blocking = approvals.filter(isFounderBlockingApproval);
    const queue = buildJudgmentQueue({ missions, approvals: blocking, stepsByMission: {} });
    assert.equal(queue.count, 3);
    assert.ok(missions.some((m) => m.id === "m-orphan-running"));
    assert.ok(missions.some((m) => m.id === "await-old"));
  });

  it("reordered events: newer answered does not hide older open payment", () => {
    const approvals = [
      { id: "ap-new-answered", mission_id: "m1", kind: "payment", answered: true, answer: "approve", question: "Old answered" },
      { id: "ap-open", mission_id: "m2", kind: "payment", answered: false, question: "Still open" },
    ];
    const missions = [
      { id: "m1", status: "completed", goal: "done", executor: "agent://banking", created_date: new Date().toISOString() },
    ];
    const { missions: merged } = ensureMissionsForPaymentApprovals(
      approvals.filter(isFounderBlockingApproval),
      missions,
      "ws1",
    );
    const queue = buildJudgmentQueue({
      missions: merged,
      approvals: approvals.filter(isFounderBlockingApproval),
      stepsByMission: {},
    });
    assert.equal(queue.count, 1);
    assert.equal(queue.primary.approval_id, "ap-open");
  });

  it("collectOpenPaymentApprovals merges workspace_id and legacy member rows", async () => {
    const store = new Map();
    const missions = new Map([
      ["m1", { id: "m1", workspace_id: "ws1" }],
      ["m2", { id: "m2", workspace_id: "ws1" }],
      ["m3", { id: "m3", workspace_id: "ws-other" }],
      // Same owner email, different workspace — must not bleed into ws1.
      ["m4", { id: "m4", workspace_id: "ws-bleed" }],
    ]);
    const sr = {
      entities: {
        Approval: {
          async filter(q, _sort, limit = 50) {
            let rows = [...store.values()];
            for (const [k, v] of Object.entries(q)) {
              rows = rows.filter((r) => r[k] === v);
            }
            return rows.slice(0, limit);
          },
        },
        Mission: {
          async get(id) {
            return missions.get(id) || null;
          },
        },
      },
    };
    store.set("a1", {
      id: "a1", workspace_id: "ws1", answered: false, kind: "payment",
      question: "scoped", mission_id: "m1", owner_email: "a@b.co",
    });
    store.set("a2", {
      id: "a2", answered: false, kind: "payment",
      question: "legacy", mission_id: "m2", owner_email: "a@b.co",
      workspace_member_emails: ["a@b.co"],
    });
    store.set("a3", {
      id: "a3", workspace_id: "ws-other", answered: false, kind: "payment",
      question: "other ws", mission_id: "m3", owner_email: "x@y.co",
    });
    store.set("a4", {
      id: "a4", answered: false, kind: "payment",
      question: "bleed", mission_id: "m4", owner_email: "a@b.co",
      workspace_member_emails: ["a@b.co"],
    });

    const { approvals, source } = await collectOpenPaymentApprovals(sr, {
      workspaceId: "ws1",
      memberEmails: ["a@b.co"],
      cap: OS_LOAD_CAPS.PAYMENT_APPROVAL_CAP,
    });
    assert.equal(approvals.length, 2);
    assert.ok(approvals.some((a) => a.id === "a1"));
    assert.ok(approvals.some((a) => a.id === "a2"));
    assert.equal(approvals.some((a) => a.id === "a4"), false);
    assert.ok(source.includes("workspace") || source === "member_scan" || source.includes("legacy"));
  });

  it("buildOSSnapshot judgment survives stubbed payment mission", () => {
    const missions = makeMissions(5);
    const approvals = [{
      id: "ap-x",
      mission_id: "ghost-pay",
      kind: "payment",
      answered: false,
      question: "Approve ghost?",
    }];
    const { missions: full } = assembleOsMissions({
      recentMissions: missions,
      paymentApprovals: approvals,
      workspaceId: "ws1",
    });
    const snap = buildOSSnapshot({
      workspace: { id: "ws1", name: "T" },
      missions: full,
      approvals,
    });
    assert.equal(snap.judgment.count, 1);
    assert.equal(snap.brief.stats.awaiting_you, 1);
  });
});
