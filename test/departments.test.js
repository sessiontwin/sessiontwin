import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEPARTMENT_REGISTRY,
  DEPT_GROUPS,
  EXECUTOR_DEPARTMENTS,
  buildDepartments,
  deriveDepartmentHealth,
} from "../base44/shared/departments.js";
import {
  buildJudgmentQueue,
  buildTeamView,
  buildOSSnapshot,
} from "../base44/shared/os-brief.js";
import { buildCustomerOpsDepartment } from "../base44/shared/customer-ops.js";

const ws = { id: "ws1", name: "SessionTwin Inc" };

const hoursAgo = (h) => new Date(Date.now() - h * 3600000).toISOString();

const missions = [
  {
    id: "m1",
    goal: "Auth migration",
    status: "completed",
    executor: "cli://claude-code",
    summary: "1001 tests passing",
    created_date: hoursAgo(8),
    closed_at: hoursAgo(2),
  },
  {
    id: "m2",
    goal: "Perf pass",
    status: "running",
    executor: "cli://claude-code",
    created_date: hoursAgo(1),
  },
  {
    id: "m3",
    goal: "Campaign launch",
    status: "running",
    executor: "cli://cursor",
    created_date: hoursAgo(3),
  },
  {
    id: "m4",
    goal: "Benchmark models",
    status: "failed",
    executor: "cli://gemini",
    created_date: hoursAgo(6),
    closed_at: hoursAgo(4),
  },
  {
    id: "m5",
    goal: "Mystery task",
    status: "running",
    executor: "cli://mystery-agent",
    created_date: hoursAgo(2),
  },
];

const stepsByMission = {
  m1: [
    { seq: 0, kind: "plan", title: "Mission created" },
    { seq: 1, kind: "verify", title: "Verification passed" },
  ],
  m2: [
    { seq: 0, kind: "plan", title: "Mission created" },
    { seq: 1, kind: "command", title: "Running perf suite" },
  ],
  m3: [{ seq: 0, kind: "plan", title: "Planning" }],
};

const approvals = [
  {
    id: "a1",
    mission_id: "m3",
    question: "Approve payment up to $500 for ad spend?",
    answered: false,
    risk: "high",
    kind: "payment",
  },
  {
    id: "a2",
    mission_id: "m5",
    question: "Approve payment for mystery tooling?",
    answered: false,
    kind: "payment",
  },
  {
    id: "a3",
    mission_id: "m2",
    question: "Approve payment for CI runners?",
    answered: false,
    kind: "payment",
  },
  {
    id: "a4",
    mission_id: "m4",
    question: "Prefer serif or sans?",
    answered: false,
    kind: "style",
  },
];

const customerCases = [
  {
    id: "c1",
    case_number: "CS-1",
    customer_email: "a@x.com",
    customer_name: "A",
    subject: "I don't want AI — escalate",
    status: "human_required",
    category: "general",
    intent: "question",
    sentiment: "frustrated",
    priority: "critical",
    assigned_role: "escalation_manager",
    channel: "email",
    needs_founder: true,
    risk_level: "high",
    last_message_at: hoursAgo(0.5),
  },
  {
    id: "c2",
    case_number: "CS-2",
    customer_email: "b@x.com",
    customer_name: "B",
    subject: "How do I reset my password?",
    status: "open",
    category: "general",
    intent: "how_to",
    sentiment: "neutral",
    priority: "normal",
    assigned_role: "technical_support",
    channel: "email",
    risk_level: "low",
    last_message_at: hoursAgo(1),
  },
];

const customerOps = buildCustomerOpsDepartment(customerCases, []);

function assertNoNumbers(value, path) {
  if (typeof value === "number") {
    assert.fail(`registry carries numeric state at ${path}`);
  }
  if (Array.isArray(value)) {
    value.forEach((v, i) => assertNoNumbers(v, `${path}[${i}]`));
  } else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) assertNoNumbers(v, `${path}.${k}`);
  }
}

test("registry is declarative identity only — no numbers, no state", () => {
  const ids = DEPARTMENT_REGISTRY.map((d) => d.id);
  assert.equal(new Set(ids).size, ids.length);

  const allowed = new Set([
    "id", "name", "icon", "accent", "group", "culture", "mission",
    "suggested_roles", "suggested_integrations", "runtime_source",
  ]);
  for (const entry of DEPARTMENT_REGISTRY) {
    assert.ok(
      Object.keys(DEPT_GROUPS).includes(entry.group),
      `${entry.id} group "${entry.group}" is not a DEPT_GROUPS key`,
    );
    for (const key of Object.keys(entry)) {
      assert.ok(allowed.has(key), `${entry.id}.${key} is not a declarative identity field`);
    }
    assertNoNumbers(entry, entry.id);
  }

  const customerOpsEntries = DEPARTMENT_REGISTRY.filter((d) => d.runtime_source === "customer_ops");
  assert.equal(customerOpsEntries.length, 1);
  assert.equal(customerOpsEntries[0].id, "cs");
});

test("judgment conservation: departments + unassigned === judgment.count", () => {
  const judgment = buildJudgmentQueue({ missions, approvals, customerOps, stepsByMission });
  assert.equal(judgment.count, 4); // 3 payment approvals + 1 founder-queue case

  const result = buildDepartments({ missions, stepsByMission, judgment, customerOps });
  const deptSum = result.departments.reduce((n, d) => n + d.needs_you, 0);
  assert.equal(deptSum + result.unassigned.needs_you, judgment.count);
  assert.equal(result.totals.needs_you, judgment.count);

  // Every judgment item lands in exactly one bucket — nothing lost, nothing doubled.
  const bucketed = [
    ...result.departments.flatMap((d) => d.judgment_item_ids),
    ...result.unassigned.judgment_item_ids,
  ];
  assert.equal(bucketed.length, judgment.count);
  assert.deepEqual(new Set(bucketed), new Set(judgment.items.map((i) => i.id)));
});

test("rollup exactness: engineering counts equal claude-code missions only", () => {
  const judgment = buildJudgmentQueue({ missions, approvals, customerOps, stepsByMission });
  const result = buildDepartments({ missions, stepsByMission, judgment, customerOps });

  const engineering = result.departments.find((d) => d.id === "engineering");
  // inconclusive joined the rollup 2026-09-02 (base44/shared/departments.js)
  // as its own bucket — closed but not graded a success or a failure — so a
  // department's counts object always carries the key, even when the value
  // here is 0 because none of engineering's fixture missions closed that way.
  assert.deepEqual(engineering.counts, {
    active: 1, completed: 1, failed: 0, stopped: 0, inconclusive: 0, total: 2,
  });
  assert.equal(engineering.agents.length, 1);
  assert.equal(engineering.agents[0].executor_id, "claude-code");
  assert.equal(engineering.agents[0].missions_total, 2);
  assert.equal(engineering.agents[0].missions_active, 1);

  const marketing = result.departments.find((d) => d.id === "marketing");
  assert.deepEqual(marketing.counts, {
    active: 1, completed: 0, failed: 0, stopped: 0, inconclusive: 0, total: 1,
  });
  const research = result.departments.find((d) => d.id === "research");
  assert.deepEqual(research.counts, {
    active: 0, completed: 0, failed: 1, stopped: 0, inconclusive: 0, total: 1,
  });

  // No department reports agents or missions it wasn't given.
  const staffedByMissions = new Set(["engineering", "marketing", "research"]);
  for (const d of result.departments) {
    if (staffedByMissions.has(d.id)) continue;
    assert.equal(d.counts.total, 0, `${d.id} invented missions`);
    assert.equal(d.agents.length, 0, `${d.id} invented agents`);
  }
  const totalRolled = result.departments.reduce((n, d) => n + d.counts.total, 0);
  assert.equal(totalRolled + result.unassigned.mission_count, missions.length);

  const allAgentIds = result.departments.flatMap((d) => d.agents.map((a) => a.executor_id));
  assert.deepEqual(new Set(allAgentIds), new Set(["claude-code", "cursor", "gemini"]));
});

test("unstaffed department reports suggestions, never fake data", () => {
  const judgment = buildJudgmentQueue({ missions, approvals, customerOps, stepsByMission });
  const result = buildDepartments({ missions, stepsByMission, judgment, customerOps });

  const sales = result.departments.find((d) => d.id === "sales");
  assert.equal(sales.staffed, false);
  assert.equal(sales.health, null);
  assert.equal(sales.headline, "Not staffed");
  // Same rollup shape as the staffed departments above: an unstaffed
  // department reports the real (zero) counts, including inconclusive,
  // never an object missing the key just because nothing landed in it.
  assert.deepEqual(sales.counts, {
    active: 0, completed: 0, failed: 0, stopped: 0, inconclusive: 0, total: 0,
  });
  assert.equal(sales.needs_you, 0);

  const meta = DEPARTMENT_REGISTRY.find((d) => d.id === "sales");
  assert.ok(sales.suggested_roles.length > 0);
  assert.ok(sales.suggested_integrations.length > 0);
  assert.deepEqual(sales.suggested_roles, meta.suggested_roles);
  assert.deepEqual(sales.suggested_integrations, meta.suggested_integrations);
});

test("cs department merges Customer Operations runtime", () => {
  const ops = buildCustomerOpsDepartment(customerCases, []);
  const judgment = buildJudgmentQueue({ missions: [], approvals: [], customerOps: ops });
  const result = buildDepartments({ missions: [], judgment, customerOps: ops });

  const cs = result.departments.find((d) => d.id === "cs");
  assert.equal(cs.customer_ops.open, ops.stats.open);
  assert.equal(cs.customer_ops.open, 2);
  assert.equal(cs.staffed, false); // cases are not headcount — Not staffed until a hire
  assert.equal(cs.counts.total, 0);

  // customer_case judgment items land in cs
  assert.equal(judgment.count, 1);
  assert.equal(cs.needs_you, 1);
  assert.deepEqual(cs.judgment_item_ids, ["case:c1"]);
  assert.ok(cs.health, "cs has activity so health must be derived, not null");
  assert.equal(result.totals.needs_you, judgment.count);
});

test("unknown executor lands in unassigned with its judgment item", () => {
  const judgment = buildJudgmentQueue({ missions, approvals, stepsByMission });
  const result = buildDepartments({ missions, stepsByMission, judgment });

  assert.equal(result.unassigned.mission_count, 1);
  assert.ok(result.unassigned.executor_ids.includes("mystery-agent"));
  assert.ok(result.unassigned.judgment_item_ids.includes("approval:a2"));
  assert.equal(result.unassigned.needs_you, 1);

  const deptSum = result.departments.reduce((n, d) => n + d.needs_you, 0);
  assert.equal(deptSum + result.unassigned.needs_you, judgment.count);
  assert.equal(result.totals.needs_you, judgment.count);
});

test("core is generic: injected registry needs no core change", () => {
  const customRegistry = [
    {
      id: "quantum-lab", name: "Quantum Lab", icon: "◇", accent: "#123456",
      group: "build", culture: "Measure twice", mission: "Collapse wavefunctions responsibly",
      suggested_roles: ["Quantum Engineer"], suggested_integrations: ["Qiskit"],
    },
    {
      id: "espionage", name: "Espionage", icon: "▣", accent: "#654321",
      group: "operations", culture: "Quiet", mission: "Know things",
      suggested_roles: ["Analyst"], suggested_integrations: ["Signal"],
    },
  ];
  // No executor maps to these departments — the core must not care.
  assert.ok(!Object.values(EXECUTOR_DEPARTMENTS).includes("quantum-lab"));
  assert.ok(!Object.values(EXECUTOR_DEPARTMENTS).includes("espionage"));

  const judgment = buildJudgmentQueue({ missions, approvals, customerOps, stepsByMission });
  const result = buildDepartments({
    missions, stepsByMission, judgment, customerOps, registry: customRegistry,
  });

  assert.equal(result.departments.length, 2);
  for (const d of result.departments) {
    assert.equal(d.staffed, false);
    assert.equal(d.health, null);
    assert.equal(d.headline, "Not staffed");
    assert.ok(d.suggested_roles.length > 0);
  }

  // Nothing lost: all work falls to unassigned, the invariant is registry-independent.
  assert.equal(result.unassigned.mission_count, missions.length);
  assert.equal(result.unassigned.needs_you, judgment.count);
  assert.equal(result.totals.needs_you, judgment.count);

  const build = result.groups.find((g) => g.id === "build");
  assert.deepEqual(build.department_ids, ["quantum-lab"]);
});

test("groups cover all DEPT_GROUPS with correct department_ids", () => {
  const judgment = buildJudgmentQueue({ missions, approvals, customerOps, stepsByMission });
  const result = buildDepartments({ missions, stepsByMission, judgment, customerOps });

  assert.deepEqual(result.groups.map((g) => g.id), Object.keys(DEPT_GROUPS));
  for (const g of result.groups) {
    assert.equal(g.label, DEPT_GROUPS[g.id]);
    assert.deepEqual(
      g.department_ids,
      DEPARTMENT_REGISTRY.filter((d) => d.group === g.id).map((d) => d.id),
    );
  }
});

test("deriveDepartmentHealth follows the documented formula", () => {
  assert.equal(deriveDepartmentHealth({ hasActivity: false }), null);
  assert.equal(deriveDepartmentHealth({ failed: 5, hasActivity: false }), null);

  assert.deepEqual(deriveDepartmentHealth({ hasActivity: true }), {
    score: 100, label: "Excellent", derived: true, source: "formula:missions+judgment+cases",
  });

  assert.equal(deriveDepartmentHealth({ failed: 1, hasActivity: true }).score, 75);
  assert.equal(deriveDepartmentHealth({ failed: 1, hasActivity: true }).label, "Steady");
  assert.equal(deriveDepartmentHealth({ stopped: 1, hasActivity: true }).score, 90);
  assert.equal(deriveDepartmentHealth({ needsYou: 1, hasActivity: true }).score, 92);
  assert.equal(deriveDepartmentHealth({ criticalCases: 1, hasActivity: true }).score, 90);
  assert.equal(deriveDepartmentHealth({ humanRequired: 1, hasActivity: true }).score, 96);

  const combined = deriveDepartmentHealth({
    failed: 1, stopped: 1, needsYou: 1, criticalCases: 1, humanRequired: 1, hasActivity: true,
  });
  assert.equal(combined.score, 43); // 100 − 25 − 10 − 8 − 10 − 4
  assert.equal(combined.label, "Critical");

  // Clamped at 35 minimum.
  assert.equal(deriveDepartmentHealth({ failed: 10, hasActivity: true }).score, 35);
  assert.equal(
    deriveDepartmentHealth({ failed: 99, stopped: 99, needsYou: 99, hasActivity: true }).score,
    35,
  );
});

test("buildTeamView needs_founder derives only from the judgment queue", () => {
  const queue = buildJudgmentQueue({ missions, approvals, stepsByMission });
  const explicit = buildTeamView(missions, approvals, stepsByMission, [], queue);

  const cursor = explicit.find((a) => a.executor_id === "cursor");
  assert.equal(cursor.needs_founder, true);
  assert.equal(cursor.judgment_item_id, "approval:a1");
  assert.equal(cursor.activity, "looking-founder");

  // a4 (kind style, unanswered) exists on gemini's mission but is not
  // founder-blocking — the card must NOT claim founder attention.
  const gemini = explicit.find((a) => a.executor_id === "gemini");
  assert.equal(gemini.needs_founder, false);
  assert.equal(gemini.judgment_item_id, null);

  // Internal fallback uses the same buildJudgmentQueue — identical truth.
  const implicit = buildTeamView(missions, approvals, stepsByMission);
  assert.equal(implicit.length, explicit.length);
  for (const card of explicit) {
    const twin = implicit.find((c) => c.executor_id === card.executor_id);
    assert.ok(twin, `missing card for ${card.executor_id}`);
    assert.equal(twin.needs_founder, card.needs_founder);
    assert.equal(twin.judgment_item_id, card.judgment_item_id);
  }
});

test("buildTeamView cards carry department, last step, and mission counts", () => {
  const team = buildTeamView(missions, approvals, stepsByMission);
  const claude = team.find((a) => a.executor_id === "claude-code");
  assert.equal(claude.department_id, "engineering");
  assert.equal(claude.mission_id, "m2"); // most recent of the two claude-code missions
  assert.equal(claude.missions_total, 2);
  assert.equal(claude.missions_active, 1);
  assert.deepEqual(claude.last_step, {
    seq: 1, kind: "command", title: "Running perf suite",
  });
});

test("buildOSSnapshot extends the awaiting_you invariant to departments", () => {
  const snap = buildOSSnapshot({
    workspace: ws,
    missions,
    approvals,
    stepsByMission,
    customerCases,
    caseMessages: [],
  });
  assert.ok(snap.departments);
  assert.equal(snap.judgment.count, 4);
  assert.equal(snap.departments.totals.needs_you, snap.judgment.count);
  assert.equal(snap.brief.stats.awaiting_you, snap.judgment.count);
});
