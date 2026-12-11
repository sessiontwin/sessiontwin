import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isFounderInstruct,
  planFounderChain,
  extractPaymentCap,
  isFounderBlockingApproval,
  formatInstructAnswer,
} from "../base44/shared/founder-orchestrator.js";

test("isFounderInstruct detects command verbs", () => {
  assert.equal(isFounderInstruct("What happened overnight?"), false);
  // The ChatRail fallback chip's send text (2026-08-21) must stay a query, not an instruct.
  assert.equal(isFounderInstruct("What happened while I was away?"), false);
  assert.equal(isFounderInstruct("Check insurance emails and activate coverage"), true);
  assert.equal(isFounderInstruct("בדוק מיילים מביטוח והפעל כיסוי"), true);
});

test("planFounderChain decomposes email + insurance + payment", () => {
  const plan = planFounderChain(
    "Check insurance emails and activate travel coverage — max $200",
  );
  assert.equal(extractPaymentCap(plan.instruction), 200);
  assert.ok(plan.steps.some((s) => s.specialist === "email"));
  assert.ok(plan.steps.some((s) => s.specialist === "insurance"));
  const payStep = plan.steps.find((s) => s.requires_payment);
  assert.ok(payStep);
  // Prep before pay — payment must be last among mixed specialists.
  const last = plan.steps[plan.steps.length - 1];
  assert.equal(last.requires_payment, true);
  for (const s of plan.steps.slice(0, -1)) {
    assert.equal(s.requires_payment, false);
  }
});

test("planFounderChain falls back to worker for vague instruct", () => {
  const plan = planFounderChain("Handle the vendor contract renewal paperwork today");
  assert.equal(plan.steps.length, 1);
  assert.equal(plan.steps[0].specialist, "worker");
});

test("isFounderBlockingApproval is payment-only", () => {
  assert.equal(isFounderBlockingApproval({ answered: false, kind: "payment" }), true);
  assert.equal(isFounderBlockingApproval({ answered: false, kind: "operational" }), false);
  assert.equal(isFounderBlockingApproval({ answered: true, kind: "payment" }), false);
});

test("formatInstructAnswer summarizes chain", () => {
  const plan = planFounderChain("Check email from bank and pay invoice max $50");
  const parent = { id: "p1" };
  const children = plan.steps.map((s, i) => ({
    id: `c${i}`,
    status: s.requires_payment ? "awaiting_approval" : "completed",
  }));
  const text = formatInstructAnswer(plan, parent, children, {
    question: "Approve payment up to $50?",
  });
  assert.match(text, /Secretary received/);
  assert.match(text, /Approve payment/);
});
