import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseExecutor,
  buildMorningBrief,
  buildTeamView,
  buildMissionControl,
  buildOrganizationMemory,
  answerFounderQuery,
  buildOSSnapshot,
  buildJudgmentQueue,
  missionProgress,
  verifiedHoursFromMissions,
  priorityRankBoost,
  BRIEF_SCHEMA,
} from "../base44/shared/os-brief.js";

const ws = { id: "ws1", name: "SessionTwin Inc" };

const missions = [
  {
    id: "m1",
    goal: "Auth migration",
    status: "completed",
    executor: "cli://claude-code",
    summary: "1001 tests passing",
    created_date: new Date(Date.now() - 8 * 3600000).toISOString(),
    closed_at: new Date(Date.now() - 2 * 3600000).toISOString(),
  },
  {
    id: "m2",
    goal: "Deploy v2.4",
    status: "refused",
    executor: "cli://codex",
    summary: "Deploy probe failed — rolled back",
    created_date: new Date(Date.now() - 10 * 3600000).toISOString(),
    closed_at: new Date(Date.now() - 5 * 3600000).toISOString(),
  },
  {
    id: "m3",
    goal: "Campaign launch",
    status: "running",
    executor: "cli://cursor",
    created_date: new Date(Date.now() - 1 * 3600000).toISOString(),
  },
];

const stepsByMission = {
  m1: [
    { seq: 0, kind: "plan", title: "Mission created" },
    { seq: 1, kind: "verify", title: "Verification passed" },
  ],
  m2: [
    { seq: 0, kind: "plan", title: "Mission created" },
    { seq: 1, kind: "refuse", title: "Deploy probe failed" },
  ],
  m3: [{ seq: 0, kind: "plan", title: "Planning" }],
};

const approvals = [
  {
    id: "a1",
    mission_id: "m3",
    question: "Approve payment up to $500 for production deploy?",
    answered: false,
    risk: "high",
    kind: "payment",
  },
  {
    id: "a2",
    mission_id: "m1",
    question: "Approve staging deploy?",
    answered: true,
    answered_by: "human",
    answer: "approve",
    pattern: "approve staging deploy?",
  },
  {
    id: "a3",
    mission_id: "m1",
    question: "Approve staging deploy?",
    answered: true,
    answered_by: "human",
    answer: "approve",
    pattern: "approve staging deploy?",
  },
  {
    id: "a4",
    mission_id: "m1",
    question: "Approve staging deploy?",
    answered: true,
    answered_by: "human",
    answer: "approve",
    pattern: "approve staging deploy?",
  },
];

test("parseExecutor maps cli executors", () => {
  assert.equal(parseExecutor("cli://claude-code").name, "Claude");
  assert.equal(parseExecutor("cli://codex").role, "Infrastructure");
});

test("buildMorningBrief uses real mission data", () => {
  const brief = buildMorningBrief({
    workspace: ws,
    missions,
    approvals,
    stepsByMission,
    windowHours: 24,
  });
  assert.equal(brief.stats.completed, 1);
  assert.equal(brief.stats.stopped_safely, 1);
  assert.equal(brief.stats.awaiting_you, 1);
  assert.ok(brief.highlights.some((h) => h.mission_id === "m1"));
  assert.ok(brief.pending_decisions.some((d) => d.approval_id === "a1"));
  // Was `assert.ok(brief.stats.verified_hours > 0)`, and that assertion was the
  // thing holding the defect in place: this fixture carries ZERO runtime
  // snapshots, so the only way the number could exceed 0 was the wall-clock
  // fallback the caller then labelled "verified". The assertion this test
  // exists to make — that the brief reports verified hours — is preserved; what
  // changed is that with nothing measured, the honest report is that nobody
  // knows. §38, and the same shape `confidence` and `progress` already use.
  assert.equal(brief.stats.verified_hours, null,
    "no mission in this fixture carries a runtime snapshot, so no hours were verified");
});

test("canonical brief has message spine hierarchy and deep links", () => {
  const brief = buildMorningBrief({
    workspace: { ...ws, founder_priorities: ["engineering", "security"] },
    missions,
    approvals,
    stepsByMission,
    windowHours: 24,
  });
  assert.equal(brief.schema, BRIEF_SCHEMA);
  assert.ok(brief.message?.text?.includes("Good morning"));
  assert.ok(brief.message.text.includes("decision"));
  assert.ok(Array.isArray(brief.items));
  assert.ok(brief.items.some((i) => i.tier === "needs_founder" || i.tier === "critical"));
  assert.ok(brief.items.some((i) => i.href?.section));
  assert.equal(brief.attention.derived, true);
  assert.ok(brief.attention.minutes >= 3);
  assert.deepEqual(brief.priorities_used, ["engineering", "security"]);
  const gate = brief.judgment.items.find((i) => i.approval_id === "a1");
  assert.ok(gate?.decision?.what);
  assert.ok(gate?.decision?.if_nothing);
  assert.ok(gate?.href?.section);
});

test("priority boost ranks engineering higher when preferred", () => {
  assert.ok(
    priorityRankBoost("auth migration deploy", ["engineering"]) >
    priorityRankBoost("auth migration deploy", ["fundraising"]),
  );
});

test("buildTeamView derives agents from missions", () => {
  const team = buildTeamView(missions, approvals, stepsByMission);
  assert.ok(team.some((a) => a.name === "Claude"));
  assert.ok(team.some((a) => a.name === "Codex"));
  const cursor = team.find((a) => a.name === "Cursor");
  assert.equal(cursor?.needs_founder, true);
});

test("buildMissionControl includes progress and timeline", () => {
  const cards = buildMissionControl(missions, stepsByMission, [], approvals);
  const auth = cards.find((c) => c.mission_id === "m1");
  // A completed mission is 100% through its own lifecycle, and the card names
  // that as the source. Every other percentage was a lookup table (§38).
  assert.equal(auth.progress, 100);
  assert.equal(auth.progress_source, "mission_status:completed");
  assert.ok(auth.timeline.length >= 1);
});

test("buildTeamView uses verdict confidence when present", () => {
  const verdicts = [{ mission_id: "m1", passed: true }];
  const team = buildTeamView(missions, approvals, stepsByMission, verdicts);
  const claude = team.find((a) => a.name === "Claude");
  // An independent verdict decides in booleans. 98 was a hedge nobody measured.
  assert.equal(claude?.confidence, 100);
  assert.equal(claude?.confidence_source, "verdict");
});

test("buildTeamView names the source of every value it sends", () => {
  const team = buildTeamView(missions, approvals, stepsByMission);
  const claude = team.find((a) => a.name === "Claude");
  // No verdict and no precedent → no number at all, and no _derived flag
  // pretending one was computed.
  assert.equal(claude?.confidence, null);
  assert.equal(claude?.confidence_source, null);
  assert.equal("confidence_derived" in claude, false);
  assert.equal("health_derived" in claude, false);
  /* WAS: `assert.match(claude?.health_source, /^mission_status:/)`.
   *
   * The assertion was true and the value beneath it was not. `health` was a
   * five-way lookup on the status column rendered as praise — `running →
   * "Strong"`, `completed → "Excellent"` — and naming the column an adjective
   * was read from does not make the adjective a measurement of anything.
   * Nothing on a Mission row measures health, so the card now says nothing:
   * null value, null source, which is the shape a hire with no mission has
   * always emitted. Health that IS measured lives on `departments[].health`,
   * with a score and a source, null when nothing was observed. */
  assert.equal(claude?.health, null, "no health metric exists on a Mission row");
  assert.equal(claude?.health_source, null, "no value, no source");
  // `eta` on a mission that STOPPED is still read off the status column and
  // says so — m1 is completed, a fact about the row. Non-terminal cards now
  // cite the run derivation instead, because "Active" never came from status.
  assert.equal(claude?.status, "completed");
  assert.match(claude?.eta_source, /^mission_status:/);
});

test("pending decisions default to approve and deny options", () => {
  const brief = buildMorningBrief({
    workspace: ws,
    missions,
    approvals,
    stepsByMission,
  });
  const pending = brief.pending_decisions.find((d) => d.approval_id === "a1");
  assert.deepEqual(pending?.options, ["approve", "deny"]);
});

test("buildOrganizationMemory from human approvals", () => {
  const memory = buildOrganizationMemory(approvals);
  assert.ok(memory.length >= 1);
  assert.ok(memory.some((m) => m.type === "Policy learned" || m.type === "Organization"));
});

test("answerFounderQuery cites overnight activity", () => {
  const snap = buildOSSnapshot({
    workspace: ws,
    missions,
    approvals,
    stepsByMission,
  });
  const { answer, citations } = answerFounderQuery("What happened while I slept?", snap);
  assert.match(answer, /Auth migration|completed|verified/i);
  assert.ok(citations);
});

test("runtime snapshot enriches brief highlights", () => {
  const stepsByMission = {
    m1: [{
      seq: 5,
      kind: "note",
      title: "Runtime snapshot",
      payload: {
        runtime_snapshot: {
          schema: "stwin.report.v1",
          verified: true,
          summary: "Auth migration · COMPLETE · VERIFIED",
          unattended_hours: 4.2,
          triage: { semantic_count: 3 },
          human_inputs: 0,
          citations: { ledger_events: 847 },
          graph: { digest: "abc123def456", node_count: 12, build_ms: 40 },
          code_context: { digest: "abc123def456", shown: 4, node_count: 12 },
          graph_token_savings_estimate: 10000,
        },
      },
    }],
  };
  const brief = buildMorningBrief({
    workspace: ws,
    missions,
    approvals: [],
    stepsByMission,
  });
  const h = brief.highlights.find((x) => x.mission_id === "m1");
  assert.ok(h);
  assert.equal(h.label, "PASS");
  assert.match(h.description, /semantic hunks/);
  assert.equal(brief.stats.verified_hours, 4.2);
  assert.equal(brief.citations.runtime_snapshots, 1);
  assert.equal(h.runtime_snapshot.graph.digest, "abc123def456");
  assert.equal(h.runtime_snapshot.code_context.shown, 4);
  assert.equal(h.runtime_snapshot.graph_token_savings_estimate, 10000);
  assert.equal(h.runtime_snapshot.graph_token_savings_is_estimate, true);
});

test("answerFounderQuery covers team and memory", () => {
  const snap = buildOSSnapshot({
    workspace: ws,
    missions,
    approvals,
    stepsByMission,
  });
  const team = answerFounderQuery("How is my AI team?", snap);
  assert.match(team.answer, /Claude|Codex|Cursor/i);
  const mem = answerFounderQuery("What policies has the twin learned?", snap);
  assert.match(mem.answer, /memory|policy|precedent|decisions/i);
});

test("runtime snapshot marks unverified completed mission as FAIL", () => {
  const stepsByMission = {
    m1: [{
      seq: 5,
      kind: "note",
      title: "Runtime snapshot",
      payload: {
        runtime_snapshot: {
          schema: "stwin.report.v1",
          verified: false,
          summary: "Auth migration · COMPLETE · unverified",
          unattended_hours: 4.2,
        },
      },
    }],
  };
  const brief = buildMorningBrief({
    workspace: ws,
    missions: [{
      id: "m1",
      goal: "Auth migration",
      status: "completed",
      executor: "cli://claude-code",
      closed_at: new Date().toISOString(),
    }],
    approvals: [],
    stepsByMission,
  });
  const h = brief.highlights.find((x) => x.mission_id === "m1");
  assert.equal(h?.label, "FAIL");
});

test("answerFounderQuery routes company focus chip to workspace", () => {
  const snap = buildOSSnapshot({
    workspace: ws,
    missions,
    approvals,
    stepsByMission,
  });
  const { answer } = answerFounderQuery("Which company should I focus on?", snap);
  assert.match(answer, /Workspace SessionTwin Inc/i);
  assert.doesNotMatch(answer, /Nothing urgent/i);
});

test("verifiedHoursFromMissions prefers snapshot over timestamps", () => {
  /* The snapshot carried no `verified` boolean and this asserted 5.5 anyway,
   * which made the assertion a lock on the defect rather than on the rule: the
   * only thing saying the mission worked was its own `status` column. The
   * question this test exists to ask — does the SNAPSHOT, not the clock, supply
   * the number — is unchanged; the fixture now also says who graded it.
   * `test/an-hour-is-not-verified-without-a-verdict.test.js` holds the other
   * half shut. */
  const hours = verifiedHoursFromMissions(
    [{ id: "m1", status: "completed" }],
    {
      m1: [{ payload: { runtime_snapshot: { schema: "stwin.report.v1", verified: true, unattended_hours: 5.5 } } }],
    },
  );
  assert.equal(hours, 5.5);
});

test("buildJudgmentQueue unifies payment approvals and customer cases", () => {
  const queue = buildJudgmentQueue({
    missions,
    approvals,
    customerOps: {
      founder_queue: [{
        id: "c1",
        subject: "VIP churn risk",
        priority: "critical",
        human_required: true,
        risk_level: "high",
        citations: [{ type: "case", id: "c1" }],
      }],
    },
    stepsByMission,
  });
  assert.equal(queue.count, 2);
  assert.equal(queue.primary.kind, "approval");
  assert.ok(queue.items.some((i) => i.kind === "customer_case" && i.case_id === "c1"));
  assert.equal(queue.citations.pending_approvals, 1);
  assert.equal(queue.citations.customer_cases, 1);
});

test("buildOSSnapshot judgment drives awaiting_you across departments", () => {
  const snap = buildOSSnapshot({
    workspace: ws,
    missions,
    approvals,
    stepsByMission,
    customerCases: [{
      id: "c9",
      status: "human_required",
      priority: "critical",
      needs_founder: true,
      subject: "Billing dispute",
      channel: "email",
    }],
    caseMessages: [],
  });
  assert.ok(snap.judgment.count >= 2);
  assert.equal(snap.brief.stats.awaiting_you, snap.judgment.count);
  assert.equal(snap.brief.judgment.count, snap.judgment.count);
  assert.ok(snap.brief.judgment.items.some((i) => i.kind === "approval"));
  assert.ok(snap.brief.judgment.items.some((i) => i.kind === "customer_case"));
});

test("non-payment unanswered approvals do not enter judgment queue", () => {
  const queue = buildJudgmentQueue({
    missions,
    approvals: [
      ...approvals,
      {
        id: "a-style",
        mission_id: "m3",
        question: "Prefer serif or sans?",
        answered: false,
        kind: "style",
      },
    ],
    stepsByMission,
  });
  assert.equal(queue.count, 1);
  assert.equal(queue.primary.approval_id, "a1");
});
