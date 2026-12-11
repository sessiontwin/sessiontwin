/**
 * Local Vite preview only — skips Base44 auth and serves a realistic OS snapshot.
 * Never active in production builds (import.meta.env.DEV is false after `vite build`).
 *
 * BASE44 CUTOVER DECISION (2026-08-30, this file's 7 base44/shared imports
 * stay put — not moved this step, and the argument is not "ran out of time"):
 *
 * This module is a LOCAL SIMULATOR of the real server, and every one of these
 * imports (`buildOSSnapshot`/`buildMissionControl`/`answerFounderQuery` from
 * os-brief.js, `planFounderChain` from founder-orchestrator.js,
 * `executeHireTransaction` from hire-agent.js, `buildCustomerOpsDepartment`
 * from customer-ops.js, `gmailListMessages` from gmail.js, `normalizePolicy`
 * from policy.js) is a call into the ACTUAL business-logic engine those
 * server functions run — not a shape this file could copy without becoming a
 * second, drifting implementation of hire transactions, brief generation and
 * policy application. Copying them into src/lib/ would (a) duplicate
 * thousands of lines of load-bearing engine code that dozens of dedicated
 * test files already pin against the base44 originals, with no drift test
 * covering a third copy, and (b) ship server transaction logic (gmail access,
 * hire transactions) into a client bundle for a code path that, per
 * `dev-bypass.js`'s own docstring and the 2026-08-16 dist audit, is proven
 * unreachable in a production build. `connect.js` only ever calls
 * `createDevClient()` behind `import.meta.env.DEV && devBypassEnabled()`,
 * and Vite folds that whole branch — dynamic import included — to dead code
 * when `import.meta.env.DEV` is statically `false`. Pointing this file at
 * base44/shared is therefore the correct state to stay in until base44 itself
 * is deleted, not a gap to close.
 */
import {
  buildOSSnapshot,
  buildMissionControl,
  answerFounderQuery,
} from "../../base44/shared/os-brief.js";
import {
  planFounderChain,
  formatInstructAnswer,
  isFounderInstruct,
} from "../../base44/shared/founder-orchestrator.js";
import {
  syncChannelMessagesToCases,
  spawnEngineeringMissionFromCase,
  buildCustomerOpsDepartment,
  closeCase,
} from "../../base44/shared/customer-ops.js";
import { validateHireInput, executeHireTransaction, findReadyHireByRequestId, findLiveHireByRequestId } from "../../base44/shared/hire-agent.js";
import { resolveOwnerAgentId } from "../../base44/shared/outcome-ownership.js";
import { gmailListMessages } from "../../base44/shared/gmail.js";
import { normalizePolicy, describePolicy } from "../../base44/shared/policy.js";
import {
  createDevStore,
  DEV_WS_ID,
  DEV_EMAIL,
} from "./dev-state.js";

export { DEV_WS_ID, DEV_EMAIL, createDevStore };

/**
 * Re-exported for local-preview callers. Production pages must import it from
 * `./dev-bypass.js` directly — importing it from here drags the demo cast into
 * the production bundle. See the header of that file.
 */
export { devBypassEnabled } from "./dev-bypass.js";
import { devFixtureMode } from "./dev-bypass.js";

/**
 * Vision cast for local preview HQ — same people as ultimate-vision-organized.html
 * (Sarah/Maya/David/Emma/Alex/James + Elena). Never invent "Claude"/"Codex" teammates.
 */
function visionDemoAgents(wsId) {
  const now = new Date().toISOString();
  const row = (id, display_name, role_title, department_id, executor_uri, primary_mission_goal) => ({
    id,
    workspace_id: wsId,
    display_name,
    role_title,
    department_id,
    executor_uri,
    primary_mission_goal,
    status: "active",
    hire_phase: "ready",
    hired_at: now,
    created_date: now,
  });
  // HQ floor cast matches ultimate-vision-organized.html EMPLOYEES.
  return [
    row("sarah", "Sarah", "Senior Backend Engineer", "engineering", "cli://claude-code", "Auth migration"),
    row("blake", "Blake", "Frontend Engineer", "engineering", "cli://cursor", "Campaign landing components"),
    row("sam", "Sam", "DevOps Engineer", "engineering", "cli://codex", "Deploy pipeline ready"),
    row("maya", "Maya", "Creative Director", "design", "cli://cursor", "Campaign Alpha variants"),
    row("david", "David", "Research Scientist", "research", "cli://gemini", "Model benchmark"),
    row("emma", "Emma", "Product Manager", "product", "agent://worker", "Enterprise pilot sequencing"),
    row("quinn", "Quinn", "SEO Specialist", "marketing", "cli://cursor", "Launch landing SEO audit"),
    row("alex", "Alex", "Growth Lead", "growth", "cli://cursor", "Campaign launch"),
    row("james", "James", "Legal Drafts", "legal", "cli://codex", "Deploy v2.4 review"),
    row("elena", "Elena", "Chief of Staff", "ceo", "cli://secretary", "Prioritize the founder day"),
  ];
}

const MISSION_SETS = {
  "ws-sessiontwin": [
    {
      id: "m1",
      goal: "Auth migration",
      status: "completed",
      executor: "cli://claude-code",
      agent_id: "sarah",
      summary: "1001 tests passing",
      created_date: new Date(Date.now() - 8 * 3600000).toISOString(),
      closed_at: new Date(Date.now() - 2 * 3600000).toISOString(),
    },
    {
      id: "m2",
      goal: "Deploy v2.4",
      status: "running",
      executor: "cli://codex",
      agent_id: "james",
      summary: "EU waiver expired — awaiting founder judgment",
      created_date: new Date(Date.now() - 10 * 3600000).toISOString(),
    },
    {
      id: "m3",
      goal: "Campaign launch",
      status: "running",
      executor: "cli://cursor",
      agent_id: "alex",
      created_date: new Date(Date.now() - 1 * 3600000).toISOString(),
    },
    {
      id: "m7",
      goal: "Campaign landing components",
      status: "running",
      executor: "cli://cursor",
      agent_id: "blake",
      created_date: new Date(Date.now() - 4 * 3600000).toISOString(),
    },
    {
      id: "m8",
      goal: "Deploy pipeline ready",
      status: "running",
      executor: "cli://codex",
      agent_id: "sam",
      created_date: new Date(Date.now() - 5 * 3600000).toISOString(),
    },
    {
      id: "m9",
      goal: "Launch landing SEO audit",
      status: "running",
      executor: "cli://cursor",
      agent_id: "quinn",
      created_date: new Date(Date.now() - 6 * 3600000).toISOString(),
    },
    {
      id: "m4",
      goal: "Model benchmark — inference cost",
      status: "completed",
      executor: "cli://gemini",
      agent_id: "david",
      summary: "Recommendation sealed, handed to Engineering",
      created_date: new Date(Date.now() - 12 * 3600000).toISOString(),
      closed_at: new Date(Date.now() - 7 * 3600000).toISOString(),
    },
    {
      id: "m5",
      goal: "Prioritize the founder day",
      status: "running",
      executor: "cli://secretary",
      agent_id: "elena",
      created_date: new Date(Date.now() - 2 * 3600000).toISOString(),
    },
    {
      id: "m6",
      goal: "Campaign Alpha variants",
      status: "running",
      executor: "cli://cursor",
      agent_id: "maya",
      created_date: new Date(Date.now() - 3 * 3600000).toISOString(),
    },
  ],
  "ws-brightwell": [
    {
      id: "p1",
      goal: "Launch checkout flow",
      status: "running",
      executor: "cli://claude-code",
      created_date: new Date(Date.now() - 3 * 3600000).toISOString(),
    },
    {
      id: "p2",
      goal: "Payments API integration",
      status: "completed",
      executor: "cli://codex",
      summary: "Staging verified",
      created_date: new Date(Date.now() - 20 * 3600000).toISOString(),
      closed_at: new Date(Date.now() - 6 * 3600000).toISOString(),
    },
  ],
  "ws-ashgrove": [],
};

const STEPS = {
  m1: [
    { seq: 0, kind: "plan", title: "Mission created" },
    { seq: 1, kind: "verify", title: "Verification passed" },
  ],
  m2: [
    { seq: 0, kind: "plan", title: "Mission created" },
    { seq: 1, kind: "refuse", title: "Deploy probe failed" },
  ],
  m3: [{ seq: 0, kind: "plan", title: "Planning" }],
  m4: [
    { seq: 0, kind: "plan", title: "Benchmark plan" },
    { seq: 1, kind: "verify", title: "Eval verified — 3 models compared" },
  ],
  m5: [{ seq: 0, kind: "command", title: "Compiling the morning brief" }],
  m6: [{ seq: 0, kind: "edit", title: "Campaign Alpha variants in Figma" }],
  p1: [{ seq: 0, kind: "plan", title: "Checkout wiring" }],
  p2: [{ seq: 0, kind: "verify", title: "API verified" }],
};

const VERDICTS = {
  "ws-sessiontwin": [{ mission_id: "m1", passed: true }, { mission_id: "m4", passed: true }],
  "ws-brightwell": [{ mission_id: "p2", passed: true }],
  "ws-ashgrove": [],
};

const hoursAgo = (h) => new Date(Date.now() - h * 3600000).toISOString();

const CASE_SETS = {
  "ws-sessiontwin": [
    {
      id: "case-1",
      case_number: "CS-1001A1B2",
      workspace_id: "ws-sessiontwin",
      customer_email: "alex@acme.com",
      customer_name: "Alex Chen",
      customer_company: "Acme Corp",
      channel: "email",
      subject: "Invoice charge looks wrong — and I want to speak with a human",
      status: "human_required",
      priority: "critical",
      sentiment: "frustrated",
      intent: "refund_request",
      category: "billing",
      assigned_role: "escalation_manager",
      needs_founder: true,
      needs_billing: true,
      needs_engineering: false,
      needs_legal: false,
      risk_level: "high",
      open_issues: ["refund_request"],
      resolved_issues: [],
      last_message_at: hoursAgo(1),
      suggested_response: "Hi Alex,\n\nI've escalated your case to our team — a human specialist will take over shortly.\n\nEscalation Manager\nCustomer Operations",
      created_date: hoursAgo(6),
    },
    {
      id: "case-2",
      case_number: "CS-1002C3D4",
      workspace_id: "ws-sessiontwin",
      customer_email: "sam@startup.io",
      customer_name: "Sam Rivera",
      customer_company: "Startup IO",
      channel: "chat",
      subject: "API returns 500 on /missions endpoint",
      status: "open",
      priority: "high",
      sentiment: "negative",
      intent: "bug_report",
      category: "technical",
      assigned_role: "technical_support",
      needs_founder: false,
      needs_billing: false,
      needs_engineering: true,
      needs_legal: false,
      risk_level: "medium",
      open_issues: ["bug_report"],
      resolved_issues: [],
      last_message_at: hoursAgo(3),
      suggested_response: "Hi Sam,\n\nOur Technical Support Engineer is investigating and will update you once we have findings.\n\n— Draft reply · review before sending",
      created_date: hoursAgo(8),
    },
    {
      id: "case-3",
      case_number: "CS-1003E5F6",
      workspace_id: "ws-sessiontwin",
      customer_email: "jordan@growth.co",
      customer_name: "Jordan Lee",
      customer_company: "Growth Co",
      channel: "form",
      subject: "Feature request: Slack notifications for approvals",
      status: "open",
      priority: "normal",
      sentiment: "positive",
      intent: "how_to",
      category: "product",
      assigned_role: "product_specialist",
      needs_founder: false,
      needs_billing: false,
      needs_engineering: false,
      needs_legal: false,
      risk_level: "low",
      open_issues: ["how_to"],
      resolved_issues: [],
      last_message_at: hoursAgo(5),
      suggested_response: "Hi Jordan,\n\nOur Product Specialist will share the steps that match your setup.\n\n— Draft reply · review before sending",
      created_date: hoursAgo(12),
    },
    {
      id: "case-4",
      case_number: "CS-1004G7H8",
      workspace_id: "ws-sessiontwin",
      customer_email: "sam@startup.io",
      customer_name: "Sam Rivera",
      customer_company: "Startup IO",
      channel: "email",
      subject: "Still seeing API timeout on staging",
      status: "open",
      priority: "high",
      sentiment: "frustrated",
      intent: "bug_report",
      category: "technical",
      assigned_role: "technical_support",
      needs_founder: false,
      needs_billing: false,
      needs_engineering: true,
      needs_legal: false,
      risk_level: "high",
      open_issues: ["bug_report"],
      resolved_issues: [],
      last_message_at: hoursAgo(2),
      created_date: hoursAgo(4),
    },
  ],
  "ws-brightwell": [],
  "ws-ashgrove": [],
};

const MESSAGE_SETS = {
  "ws-sessiontwin": [
    {
      id: "cm1",
      case_id: "case-1",
      workspace_id: "ws-sessiontwin",
      kind: "inbound",
      channel: "email",
      author_name: "Alex Chen",
      author_email: "alex@acme.com",
      body: "Invoice charge looks wrong. I want to speak with a human — this isn't helping.",
      intelligence: { human_required: true, category: "billing", intent: "refund_request" },
      created_date: hoursAgo(6),
    },
    {
      id: "cm1b",
      case_id: "case-1",
      workspace_id: "ws-sessiontwin",
      kind: "system",
      channel: "internal",
      author_name: "System",
      body: "Human escalation detected — case assigned Human Required status.",
      created_date: hoursAgo(6),
    },
    {
      id: "cm2",
      case_id: "case-2",
      workspace_id: "ws-sessiontwin",
      kind: "inbound",
      channel: "chat",
      author_name: "Sam Rivera",
      author_email: "sam@startup.io",
      body: "API returns 500 on /missions — urgent, blocking our staging deploy.",
      intelligence: { needs_engineering: true, category: "technical" },
      created_date: hoursAgo(8),
    },
    {
      id: "cm3",
      case_id: "case-3",
      workspace_id: "ws-sessiontwin",
      kind: "inbound",
      channel: "form",
      author_name: "Jordan Lee",
      body: "Feature request: Slack notifications when an approval is waiting. Would help our team a lot.",
      intelligence: { category: "product" },
      created_date: hoursAgo(12),
    },
    {
      id: "cm4",
      case_id: "case-4",
      workspace_id: "ws-sessiontwin",
      kind: "inbound",
      channel: "email",
      author_name: "Sam Rivera",
      body: "Still seeing API timeout on staging — bug is blocking us.",
      intelligence: { needs_engineering: true, category: "technical" },
      created_date: hoursAgo(2),
    },
  ],
};

function seedApprovals(wsId) {
  if (wsId === "ws-sessiontwin") {
    return [
      {
        id: "a1",
        mission_id: "m2",
        question: "Renew EU waiver and approve production deploy v2.4? (~$40K ARR)",
        answered: false,
        risk: "medium",
        kind: "payment",
      },
      {
        id: "a2",
        mission_id: "m1",
        question: "Approve staging deploy?",
        answered: true,
        answered_by: "human",
        answered_by_email: "alex@northstar.example",
        answered_at: hoursAgo(30),
        answer: "approve",
        pattern: "approve staging deploy?",
      },
      /* The same question the payment gate above asks, already decided once —
       * so the local Memory screen shows a precedent forming out of the exact
       * string the 2026-08-11 UI audit reported, and a reviewer can see that it
       * now reads as a sentence rather than as "…deploy v2.<n>? (~$40k arr)". */
      {
        id: "a3",
        mission_id: "m2",
        question: "Renew EU waiver and approve production deploy v2.3? (~$38K ARR)",
        answered: true,
        answered_by: "human",
        answered_by_email: "alex@northstar.example",
        answered_at: hoursAgo(52),
        answer: "approve",
      },
      /* An answer from before `answered_by_email` existed. Kept deliberately:
       * the row that CANNOT name its decider is the one the §22 display has to
       * get right, and a fixture where everything is populated would never show
       * it. It renders "decided by Unknown" — not a blank. */
      {
        id: "a4",
        mission_id: "m1",
        question: "Approve the vendor invoice for $2,400?",
        answered: true,
        answered_by: "human",
        answer: "approve",
      },
    ];
  }
  if (wsId === "ws-brightwell") {
    return [{
      id: "a-p1",
      mission_id: "p1",
      question: "Enable production checkout?",
      answered: false,
      risk: "high",
      kind: "payment",
    }];
  }
  return [];
}

function workspaceById(store, id) {
  return store.getWorkspace(id) || store.getWorkspace(DEV_WS_ID);
}

function ensureCaseBucket(wsId) {
  if (!CASE_SETS[wsId]) CASE_SETS[wsId] = [];
  if (!MESSAGE_SETS[wsId]) MESSAGE_SETS[wsId] = [];
  return { cases: CASE_SETS[wsId], messages: MESSAGE_SETS[wsId] };
}

/* Objectives in local preview.
 *
 * Deliberately EMPTY at boot and only ever written by the founder's own action:
 * a seeded objective would be an outcome nobody stated, and the preview would
 * be showing a company that never existed. `create_objective` here mirrors the
 * real handler's one honest promise — it records planning and runs nothing. */
/* Founder-authored rules, in the preview. Same shape and the same refusals as
 * the handler — `normalizePolicy` is the real one, imported, so the preview
 * cannot accept a rule production would reject. */
const POLICY_SETS = {};
const OBJECTIVE_SETS = {};
const PLAN_SETS = {};

function ensureObjectiveBucket(wsId) {
  if (!OBJECTIVE_SETS[wsId]) OBJECTIVE_SETS[wsId] = [];
  if (!PLAN_SETS[wsId]) PLAN_SETS[wsId] = [];
  return { objectives: OBJECTIVE_SETS[wsId], plans: PLAN_SETS[wsId] };
}

function ensureMissionBucket(wsId, missionSets = MISSION_SETS) {
  if (!missionSets[wsId]) missionSets[wsId] = [];
  return missionSets[wsId];
}

/** In-memory entity surface for Customer Ops bridges in local preview. */
function createDevCaseSr(wsId, missionSets = MISSION_SETS, stepsMap = STEPS) {
  const { cases, messages } = ensureCaseBucket(wsId);
  const missions = ensureMissionBucket(wsId, missionSets);
  return {
    entities: {
      CustomerCase: {
        async get(id) {
          return cases.find((c) => c.id === id) || null;
        },
        async filter(q = {}) {
          let rows = [...cases];
          if (q.workspace_id) rows = rows.filter((c) => c.workspace_id === q.workspace_id);
          if (q.customer_email) rows = rows.filter((c) => c.customer_email === q.customer_email);
          if (q.status) rows = rows.filter((c) => c.status === q.status);
          return rows;
        },
        async create(row) {
          const c = {
            id: `case-dev-${Date.now()}`,
            created_date: new Date().toISOString(),
            workspace_id: wsId,
            ...row,
          };
          cases.unshift(c);
          return c;
        },
        async update(id, patch) {
          const i = cases.findIndex((c) => c.id === id);
          if (i < 0) return null;
          cases[i] = { ...cases[i], ...patch };
          return cases[i];
        },
      },
      CaseMessage: {
        async filter(q = {}) {
          let rows = [...messages];
          if (q.workspace_id) rows = rows.filter((m) => m.workspace_id === q.workspace_id);
          if (q.case_id) rows = rows.filter((m) => m.case_id === q.case_id);
          if (q.external_id) rows = rows.filter((m) => m.external_id === q.external_id);
          return rows;
        },
        async create(row) {
          const m = {
            id: `cm-dev-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
            created_date: new Date().toISOString(),
            workspace_id: wsId,
            ...row,
          };
          messages.push(m);
          return m;
        },
      },
      Mission: {
        async get(id) {
          return missions.find((m) => m.id === id) || null;
        },
        async create(row) {
          const m = {
            id: `m-dev-${Date.now()}`,
            created_date: new Date().toISOString(),
            workspace_id: wsId,
            ...row,
          };
          missions.unshift(m);
          stepsMap[m.id] = [{ seq: 0, kind: "plan", title: "Opened from Customer Operations" }];
          return m;
        },
      },
    },
  };
}

function buildSnapshot(store, wsId, approvals, agentsByWs = {}, missionSets = MISSION_SETS, stepsMap = STEPS) {
  const workspace = workspaceById(store, wsId);
  const missions = (missionSets[wsId] || []).map((m) => ({ ...m, workspace_id: wsId }));
  const stepsByMission = Object.fromEntries(
    missions.map((m) => [m.id, stepsMap[m.id] || [{ seq: 0, kind: "plan", title: "Mission created" }]]),
  );
  ensureCaseBucket(wsId);
  const { objectives, plans } = ensureObjectiveBucket(wsId);
  return buildOSSnapshot({
    workspace,
    missions,
    approvals,
    verdicts: VERDICTS[wsId] || [],
    stepsByMission,
    windowHours: 24,
    customerCases: CASE_SETS[wsId] || [],
    caseMessages: MESSAGE_SETS[wsId] || [],
    agents: agentsByWs[wsId] || [],
    objectives,
    plans,
    policies: POLICY_SETS[wsId] || [],
  });
}

function invokeWorkspace(body, store, approvalsByWs, agentsByWs, missionSets, stepsMap, employeeChatByWs = {}) {
  const wsId = body.workspace_id || DEV_WS_ID;
  const approvals = approvalsByWs[wsId] || seedApprovals(wsId);
  approvalsByWs[wsId] = approvals;
  if (!agentsByWs[wsId]) agentsByWs[wsId] = [];
  if (!missionSets[wsId]) missionSets[wsId] = [];
  if (!employeeChatByWs[wsId]) employeeChatByWs[wsId] = {};
  const action = body.action;
  const workspace = workspaceById(store, wsId);

  return (async () => {
  const storeResult = await store.handleAction(body);
  if (storeResult) return storeResult;

  /* ── THE TWIN, IN THE FIXTURE ─────────────────────────────────────────────
   *
   * WHY THIS EXISTS AT ALL. `TwinView` has four render branches and the tests
   * that guard it READ THE JSX AS TEXT — node cannot import a `.jsx`, so every
   * suite in `test/` greps this component rather than rendering it. A runtime
   * error in the LOADED branch (one bad property access on a nested field) is
   * invisible to all of them. Demo mode is the only place that branch can
   * actually be executed, and without a fixture it can only ever show
   * "Unknown — the Twin was not loaded".
   *
   * IT IS DERIVED, NOT INVENTED. Every row below comes from the same fake store
   * the rest of this file serves — the missions, agents and approvals the demo
   * company already has — shaped into the state `foldCompany` emits. It is a
   * HAND COPY of that shape, and `a-hand-copied-list-that-nothing-compares-is-
   * drift.test.mjs`-style comparison lives in
   * `test/a-twin-that-was-not-loaded-is-not-an-unchanged-company.test.js`,
   * which imports the REAL `foldCompany` and asserts the two agree key for key.
   * A fixture nothing compares would drift into describing a company shape the
   * product no longer produces.
   *
   * IT IS SIMULATED AND THE PAGE SAYS SO. `FixtureDisclosureBanner` is on every
   * demo surface; this adds no claim the banner does not already carry. */
  /* The standing rules, in the fixture. Same reason as the Twin above: the
   * create/retire door has render branches (not loaded / none / some / a
   * server refusal) and demo mode is the only place they can be executed.
   * The two lists come from the same place the wire sends them, so the demo
   * cannot offer a department the real handler would refuse. */
  if (action === "department_subscriptions") {
    store.__devSubs = store.__devSubs || [];
    return {
      ok: true,
      subscriptions: store.__devSubs,
      subscribable_deltas: ["product_changed"],
      graded_departments: ["content", "marketing", "sales"],
    };
  }
  if (action === "department_subscription_create") {
    store.__devSubs = store.__devSubs || [];
    const dept = String(body.department_id || "");
    if (!["content", "marketing", "sales"].includes(dept)) {
      return {
        ok: false,
        reason: "department_has_no_grader",
        error: `${dept || "(none)"} has no mechanical grader, so a mission proposed to it could only ever close UNVERIFIED. `
          + "Departments with a grader: content, marketing, sales.",
      };
    }
    if (store.__devSubs.some((r) => r.status === "active" && r.department_id === dept)) {
      return { ok: false, reason: "already_subscribed", error: `an active subscription for ${dept} on product_changed already exists — retire it before writing another` };
    }
    const row = {
      id: `fixture-sub-${store.__devSubs.length + 1}`,
      on_delta: "product_changed",
      department_id: dept,
      status: "active",
      title_template: String(body.title_template || ""),
      goal_template: String(body.goal_template || ""),
      done_when: body.done_when ? String(body.done_when) : null,
      created_at: new Date().toISOString(),
      retired_at: null,
    };
    store.__devSubs.push(row);
    return { ok: true, subscription: row };
  }
  if (action === "department_subscription_retire") {
    store.__devSubs = store.__devSubs || [];
    const row = store.__devSubs.find((r) => r.id === body.subscription_id && r.status === "active");
    if (!row) return { ok: false, reason: "not_active", error: "no active subscription with that id" };
    row.status = "retired";
    row.retired_at = new Date().toISOString();
    return { ok: true, subscription: row };
  }

  if (action === "twin" || action === "twin_deltas") {
    const twinMissions = (missionSets[wsId] || []).map((m) => ({ ...m, workspace_id: wsId }));
    const twinAgents = agentsByWs[wsId] || [];
    const verified = twinMissions
      .filter((m) => m.status === "completed")
      .slice(0, 6)
      .map((m, i) => ({
        verdict_id: `fixture-verdict-${i}`,
        mission_id: String(m.id),
        verdict: "PASS",
        attempt: 1,
        evidence_count: 1,
        department_id: "engineering",
        department_source: "objective",
        repo: m.repo || null,
        head_authenticated: false,
      }));
    const state = {
      fold_version: "sessiontwin.twin.v2",
      product: {
        repositories: (workspace?.repositories || [{ id: "fixture-repo", full_name: "northstar/app" }])
          .map((r) => ({
            id: String(r.id || "fixture-repo"),
            full_name: r.full_name || "northstar/app",
            default_branch: r.default_branch || "main",
            language: r.language || null,
            has_tests: typeof r.has_tests === "boolean" ? r.has_tests : null,
            map_id: null,
          })),
        truncated: false,
      },
      work: {
        missions_by_status: twinMissions.reduce((acc, m) => {
          const k = String(m.status || "unknown");
          acc[k] = (acc[k] || 0) + 1;
          return acc;
        }, {}),
        missions_in_window: twinMissions.length,
        missions_truncated: false,
        verified,
        verified_truncated: false,
      },
      objectives: { by_status: {}, in_window: 0, truncated: false, terminal_ids: [] },
      judgment: {
        open_in_window: (approvals || []).filter((a) => a.answered !== true).length,
        answered: [],
        truncated: false,
      },
      people: {
        employees: twinAgents.map((a) => ({
          id: String(a.id),
          department_id: a.department_id || null,
          status: a.status || null,
        })),
        truncated: false,
      },
      /* NULL, not 0 — the fixture must not teach the eye that "no model calls"
       * is a thing this screen ever says. Unmeasured is unmeasured, in the
       * demo exactly as on the live plane. */
      inference: { calls: null, input_tokens: null, output_tokens: null },
    };
    const deltas = verified.slice(0, 3).map((v, i) => ({
      kind: i === 0 ? "product_changed" : "verdict_landed",
      subject_id: v.verdict_id,
      facts: {
        mission_id: v.mission_id,
        repo: v.repo,
        department_id: v.department_id,
        department_source: v.department_source,
        evidence_count: v.evidence_count,
        head_authenticated: v.head_authenticated,
      },
      seq: 2,
      at: new Date().toISOString(),
    }));
    if (action === "twin_deltas") {
      return { ok: true, deltas, snapshots_read: 2, truncated: false, limit: 20 };
    }
    return {
      ok: true,
      seq: 2,
      digest: "f".repeat(64),
      prev_digest: "e".repeat(64),
      fold_version: "sessiontwin.twin.v2",
      computed_at: new Date().toISOString(),
      cursor: {},
      snapshot: state,
      deltas,
    };
  }

  if (action === "os") return { ok: true, ...buildSnapshot(store, wsId, approvals, agentsByWs, missionSets, stepsMap), data_limits: null };
  if (action === "brief") {
    const snap = buildSnapshot(store, wsId, approvals, agentsByWs, missionSets, stepsMap);
    return { ok: true, brief: snap.brief, data_limits: null };
  }
  if (action === "create_policy") {
    const shaped = normalizePolicy(body);
    if (!shaped.ok) throw new Error(shaped.error);
    if (!POLICY_SETS[wsId]) POLICY_SETS[wsId] = [];
    const row = {
      id: `policy-${Date.now().toString(36)}`,
      workspace_id: wsId,
      created_by: DEV_EMAIL,
      created_date: new Date().toISOString(),
      ...shaped.policy,
    };
    POLICY_SETS[wsId].unshift(row);
    return {
      ok: true,
      policy: { ...row, description: describePolicy(row) },
      next: "The company will apply this on the next tick. It can only make it ask you more often.",
    };
  }
  if (action === "retire_policy") {
    const rows = POLICY_SETS[wsId] || [];
    const row = rows.find((p) => p.id === body.policy_id);
    if (!row) throw new Error("policy not found");
    row.status = "retired";
    row.retired_at = new Date().toISOString();
    return { ok: true, policy: row };
  }
  if (action === "create_objective") {
    const statement = String(body.statement || "").trim();
    if (!statement) throw new Error("statement is required");
    const { objectives, plans } = ensureObjectiveBucket(wsId);
    const target = String(body.target || "").trim();
    const objective = {
      id: `obj-${Date.now().toString(36)}`,
      workspace_id: wsId,
      department_id: body.department_id || null,
      statement,
      target: target || null,
      horizon: String(body.horizon || "").trim() || null,
      status: "planning",
      owner_super_agent: `super-agent://${body.department_id || "company"}`,
      owner_agent_id: resolveOwnerAgentId(agentsByWs[wsId] || [], body.department_id || null),
      source: "founder",
      created_by: DEV_EMAIL,
      created_date: new Date().toISOString(),
      evidence: [],
      tick_count: 0,
    };
    /* THEIR STEPS, IF THE USER WROTE ANY — and only theirs.
     *
     * The preview must not pretend a plan exists before one does, which is why
     * this used to be unconditionally empty. But steps the FOUNDER typed are
     * not an invention: they arrived in the request, exactly as the real
     * handler receives them. What the preview still refuses to invent is a
     * decomposition of its own and any mission: the Super Agent tick writes
     * those, and the tick does not run here. Shape mirrors the handler's,
     * including the twelve-step ceiling and `done_when` as a verifier name. */
    const rawPlan = Array.isArray(body.plan) ? body.plan.slice(0, 12) : [];
    const steps = [];
    for (const [i, row] of rawPlan.entries()) {
      const goal = String(row?.goal || "").trim();
      if (!goal) continue;
      steps.push({
        order: i + 1,
        title: String(row?.title || goal).slice(0, 120),
        goal: goal.slice(0, 4000),
        department_id: row?.department_id || body.department_id || null,
        done_when: row?.done_when ? String(row.done_when) : null,
        status: "pending",
        mission_id: null,
        agent_id: null,
        environment_id: null,
        attempts: 0,
        reassignments: 0,
        dedupe_key: null,
        last_error: null,
      });
    }
    if (steps.length) objective.plan = steps;
    const plan = {
      id: `plan-${objective.id}`,
      objective_id: objective.id,
      steps,
      revision: steps.length ? 1 : 0,
      mission_ids: [],
    };
    objective.plan_id = plan.id;
    objectives.unshift(objective);
    plans.unshift(plan);
    return {
      ok: true,
      state: "planning",
      next: !target
        ? "No target was given — say what success means before the company starts. Nothing has run yet."
        : steps.length
          ? `Your ${steps.length} step(s) are recorded. They run in your order on the next tick. Nothing has run yet.`
          : "Nothing has run yet — the next tick picks this up if an employee, a repo, and this machine are online.",
    };
  }
  if (action === "cancel_objective") {
    const { objectives } = ensureObjectiveBucket(wsId);
    const row = objectives.find((o) => o.id === body.objective_id);
    if (!row) throw new Error("objective not found");
    row.status = "cancelled";
    row.closed_at = new Date().toISOString();
    row.outcome_summary = `Cancelled by ${DEV_EMAIL}.`;
    return { ok: true, note: "No missions had been delegated." };
  }
  if (action === "hire_agent") {
    const validated = validateHireInput(body);
    if (!validated.ok) throw new Error(validated.error);
    if (!agentsByWs[wsId]) agentsByWs[wsId] = [];
    if (!missionSets[wsId]) missionSets[wsId] = [];
    // Same saga as production — seed Agent table from the durable OS store so
    // retries see prior hires (idempotency / in-progress).
    const tables = {
      Agent: new Map(agentsByWs[wsId].map((a) => [a.id, { ...a }])),
      Mission: new Map(),
      Step: new Map(),
      Contract: new Map(),
    };
    let seq = 0;
    const id = (p) => `${p}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}-${++seq}`;
    const match = (r, q) => Object.entries(q || {}).every(([k, v]) => {
      if (v && typeof v === "object" && !Array.isArray(v) && "$ne" in v) {
        if (r[k] === undefined || r[k] === null) return true;
        return String(r[k]) !== String(v.$ne);
      }
      return r[k] === v;
    });
    const mem = {
      entities: {
        Agent: {
          async create(row) {
            const rec = { id: id("agent"), ...row };
            tables.Agent.set(rec.id, rec);
            return { ...rec };
          },
          async update(aid, patch) {
            const cur = tables.Agent.get(aid);
            if (!cur) throw new Error("missing agent");
            const next = { ...cur, ...patch };
            tables.Agent.set(aid, next);
            return { ...next };
          },
          async delete(aid) { tables.Agent.delete(aid); },
          async filter(q) { return [...tables.Agent.values()].filter((r) => match(r, q)); },
          async get(aid) { return tables.Agent.get(aid) || null; },
        },
        Mission: {
          async create(row) {
            const rec = { id: id("mission"), ...row };
            tables.Mission.set(rec.id, rec);
            return { ...rec };
          },
          async update(mid, patch) {
            const cur = tables.Mission.get(mid);
            if (!cur) throw new Error("missing mission");
            const next = { ...cur, ...patch };
            tables.Mission.set(mid, next);
            return { ...next };
          },
          async delete(mid) { tables.Mission.delete(mid); },
          async filter(q) { return [...tables.Mission.values()].filter((r) => match(r, q)); },
        },
        Contract: {
          async create(row) {
            const rec = { id: id("contract"), ...row };
            tables.Contract.set(rec.id, rec);
            return { ...rec };
          },
          async delete(cid) { tables.Contract.delete(cid); },
        },
        Step: {
          async create(row) {
            const rec = { id: id("step"), seq: row.seq ?? tables.Step.size, ...row };
            tables.Step.set(rec.id, rec);
            return rec;
          },
          async filter(q) { return [...tables.Step.values()].filter((r) => match(r, q)); },
        },
      },
    };
    const ready = await findReadyHireByRequestId(mem, wsId, validated.data.hire_request_id);
    if (ready) {
      return {
        ok: true,
        agent: ready,
        charter_mission_id: ready.charter_mission_id || null,
        first_mission_id: ready.first_mission_id || null,
        dispatched: Boolean(ready.first_mission_id),
        idempotent: true,
      };
    }
    const inFlight = await findLiveHireByRequestId(mem, wsId, validated.data.hire_request_id);
    if (inFlight) {
      return {
        error: "hire already in progress",
        in_progress: true,
        agent: inFlight,
      };
    }
    const result = await executeHireTransaction(mem, {
      workspace: {
        id: wsId,
        owner_email: DEV_EMAIL,
        member_emails: [DEV_EMAIL],
        acl_epoch: 0,
      },
      ownerEmail: DEV_EMAIL,
      members: [DEV_EMAIL],
      hire: validated.data,
      appendStepFn: async (_sr, step) => mem.entities.Step.create(step),
      identity: { runtime: "dev" },
    });
    if (!result.ok) {
      if (result.in_progress) {
        return {
          error: result.error || "hire already in progress",
          in_progress: true,
          agent: result.agent || null,
        };
      }
      throw new Error(result.error || "hire failed");
    }
    const existingIdx = agentsByWs[wsId].findIndex((a) => a.id === result.agent.id);
    if (existingIdx >= 0) agentsByWs[wsId][existingIdx] = result.agent;
    else agentsByWs[wsId].push(result.agent);
    for (const m of tables.Mission.values()) {
      if (!missionSets[wsId].some((x) => x.id === m.id)) missionSets[wsId].unshift(m);
      stepsMap[m.id] = [...tables.Step.values()]
        .filter((s) => s.mission_id === m.id)
        .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
    }
    return {
      ok: true,
      agent: result.agent,
      charter_mission_id: result.charter_mission_id,
      first_mission_id: result.first_mission_id || null,
      dispatched: Boolean(result.dispatched),
      ...(result.idempotent ? { idempotent: true } : {}),
    };
  }
  if (action === "start_machine_mission") {
    const goal = String(body.goal || "").trim();
    if (!goal) throw new Error("goal is required");
    if (!workspace.cli_token_hash) {
      const err = new Error("No linked machine — mint a CLI token and run morning link + morning watch");
      err.data = {
        blocked: {
          missing: "CLI token / morning link",
          why: "There is no machine credential for this workspace.",
          do: "Settings → CLI → mint token → morning link → morning watch",
        },
      };
      throw err;
    }
    if (!missionSets[wsId]) missionSets[wsId] = [];
    const mid = `mission-machine-${Date.now().toString(36)}`;
    const mission = {
      id: mid,
      goal,
      title: String(body.title || goal).slice(0, 120),
      status: "running",
      source: "cli",
      executor: "cli://claude-code",
      verifier: "cli://local",
      owner_email: workspace.owner_email,
      workspace_id: wsId,
      workspace_member_emails: [workspace.owner_email, ...(workspace.member_emails || [])],
      agent_id: body.agent_id || null,
      repo: body.repo || null,
      lease_holder: null,
      leased_at: null,
      kind: "machine_queue",
      summary: "Queued — waiting for linked machine to claim",
      created_date: new Date().toISOString(),
      cursor: 0,
      attempts: 0,
    };
    missionSets[wsId].unshift(mission);
    if (body.agent_id && agentsByWs[wsId]) {
      agentsByWs[wsId] = agentsByWs[wsId].map((a) => (
        a.id === body.agent_id
          ? { ...a, first_mission_id: mid, recent: `Queued on machine · ${goal.slice(0, 80)}` }
          : a
      ));
    }
    return {
      ok: true,
      queued: true,
      mission_id: mid,
      agent_id: body.agent_id || null,
      ui: { state: "ready", label: "Ready" },
      next: "Linked machine running morning watch will claim and execute.",
    };
  }
  if (action === "founder_query") {
    const q = String(body.query || "").toLowerCase();
    const allWs = store.listWorkspaces();
    // Dev-only portfolio view — must NOT shadow production routing, so it
    // fires only on explicit portfolio phrasing. Everything else flows to
    // answerFounderQuery exactly like base44/functions/workspace/entry.js.
    if (q.includes("portfolio") || q.includes("workspaces") || q.includes("all companies")) {
      const lines = allWs.map((w) => {
        const snap = buildSnapshot(
          store,
          w.id,
          approvalsByWs[w.id] || seedApprovals(w.id),
          agentsByWs,
          missionSets,
          stepsMap,
        );
        const s = snap.brief.stats;
        return `· ${w.name}: ${s.completed} completed, ${s.awaiting_you} awaiting you`;
      });
      return {
        ok: true,
        answer: `Portfolio (${allWs.length} workspaces):\n${lines.join("\n")}\n\nCurrently viewing ${workspace.name}.`,
        citations: { missions_in_window: allWs.length },
      };
    }
    const snap = buildSnapshot(store, wsId, approvals, agentsByWs, missionSets, stepsMap);
    const { answer, citations } = answerFounderQuery(String(body.query || ""), snap);
    return { ok: true, mode: "query", answer, citations };
  }
  if (action === "founder_instruct") {
    let instruction = String(body.instruction || body.query || "").trim();
    const rawAgentId = String(body.agent_id || "").trim();
    let targetAgent = null;
    if (rawAgentId) {
      targetAgent = (agentsByWs[wsId] || []).find((a) => a.id === rawAgentId) || null;
      if (!targetAgent) throw new Error("agent not found in this workspace");
      const name = targetAgent.display_name || targetAgent.name || "employee";
      if (!instruction.toLowerCase().includes(String(name).toLowerCase()) && !instruction.includes(rawAgentId)) {
        instruction = `For employee ${name} (${rawAgentId}): ${instruction}`;
      }
    }
    if (!isFounderInstruct(instruction)) {
      throw new Error("not an instruct command");
    }
    const plan = planFounderChain(instruction);
    const parent = {
      id: `chain-${Date.now()}`,
      status: "running",
      goal: instruction,
      ...(targetAgent ? { agent_id: targetAgent.id } : {}),
    };
    const children = plan.steps.map((s, i) => ({
      id: `chain-c-${wsId}-${i}`,
      status: s.requires_payment ? "awaiting_approval" : "completed",
      chain_specialist: s.specialist,
      goal: s.goal,
      ...(targetAgent ? { agent_id: targetAgent.id } : {}),
    }));
    const payIdx = plan.steps.findIndex((s) => s.requires_payment);
    const paymentApproval = payIdx >= 0
      ? {
          id: `ap-dev-${Date.now()}`,
          mission_id: children[payIdx].id,
          question: plan.payment_cap
            ? `Approve payment up to $${plan.payment_cap} for: ${plan.steps[payIdx].goal.slice(0, 80)}?`
            : `Approve payment for: ${plan.steps[payIdx].goal.slice(0, 80)}?`,
          answered: false,
          risk: "medium",
          kind: "payment",
        }
      : null;
    if (paymentApproval) approvals.push(paymentApproval);
    return {
      ok: true,
      mode: "instruct",
      instruction,
      parent_mission_id: parent.id,
      agent_id: targetAgent?.id || null,
      agent_name: targetAgent?.display_name || null,
      chain: plan.steps.map((s, i) => ({
        order: s.order,
        specialist: s.specialist,
        mission_id: children[i].id,
        requires_payment: s.requires_payment,
      })),
      payment_approval_id: paymentApproval?.id || null,
      completed: !paymentApproval,
      answer: formatInstructAnswer(plan, parent, children, paymentApproval),
    };
  }

  if (action === "employee_chat_list") {
    const agentId = String(body.agent_id || "").trim();
    if (!agentId) throw new Error("agent_id is required");
    const agent = (agentsByWs[wsId] || []).find((a) => a.id === agentId);
    if (!agent) throw new Error("agent not found in this workspace");
    if (!employeeChatByWs[wsId]) employeeChatByWs[wsId] = {};
    const thread = Array.isArray(employeeChatByWs[wsId][agentId])
      ? employeeChatByWs[wsId][agentId]
      : [];
    return {
      ok: true,
      agent_id: agentId,
      agent_name: agent.display_name || null,
      storage: "dev",
      messages: thread.slice(-(Number(body.limit) || 80)),
    };
  }

  if (action === "employee_chat_append") {
    const agentId = String(body.agent_id || "").trim();
    if (!agentId) throw new Error("agent_id is required");
    const agent = (agentsByWs[wsId] || []).find((a) => a.id === agentId);
    if (!agent) throw new Error("agent not found in this workspace");
    if (body.role && String(body.role).toLowerCase() !== "founder") {
      throw new Error("client may only append founder messages");
    }
    const text = String(body.text || "").trim().slice(0, 8000);
    if (!text) throw new Error("text is required");
    if (!employeeChatByWs[wsId]) employeeChatByWs[wsId] = {};
    const prev = Array.isArray(employeeChatByWs[wsId][agentId])
      ? employeeChatByWs[wsId][agentId]
      : [];
    const message = {
      id: `echat-dev-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      agent_id: agentId,
      role: "user",
      text,
      cite: String(body.cite || "Chat · founder").slice(0, 500),
      status: "recorded",
      effect: null,
      created_at: new Date().toISOString(),
    };
    employeeChatByWs[wsId][agentId] = [...prev, message].slice(-120);
    return {
      ok: true,
      storage: "dev",
      message,
      agent_id: agentId,
      agent_name: agent.display_name || null,
    };
  }

  if (action === "employee_chat_effect") {
    const agentId = String(body.agent_id || "").trim();
    if (!agentId) throw new Error("agent_id is required");
    const agent = (agentsByWs[wsId] || []).find((a) => a.id === agentId);
    if (!agent) throw new Error("agent not found in this workspace");
    const text = String(body.text || "").trim().slice(0, 8000);
    if (!text) throw new Error("text is required");
    const effect = body.effect && typeof body.effect === "object" ? body.effect : null;
    if (!effect) throw new Error("effect is required");
    let status = "recorded";
    if (effect.parent_mission_id || effect.mission_id) {
      status = "queued";
    } else if (effect.approval_id) {
      status = "applied";
    } else if (effect.kind === "refuse") {
      status = "refused";
    } else if (effect.objective_id) {
      status = "recorded";
    }
    if (!employeeChatByWs[wsId]) employeeChatByWs[wsId] = {};
    const prev = Array.isArray(employeeChatByWs[wsId][agentId])
      ? employeeChatByWs[wsId][agentId]
      : [];
    const message = {
      id: `echat-dev-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      agent_id: agentId,
      role: body.role === "system" ? "system" : "employee",
      text,
      cite: String(body.cite || "").slice(0, 500),
      status,
      effect,
      created_at: new Date().toISOString(),
    };
    employeeChatByWs[wsId][agentId] = [...prev, message].slice(-120);
    return {
      ok: true,
      storage: "dev",
      message,
      agent_id: agentId,
      agent_name: agent.display_name || null,
    };
  }
  if (action === "list_cases") {
    ensureCaseBucket(wsId);
    return {
      ok: true,
      department: buildCustomerOpsDepartment(CASE_SETS[wsId] || [], MESSAGE_SETS[wsId] || []),
    };
  }
  if (action === "sync_gmail_cases") {
    const inbox = await gmailListMessages("dev-gmail-access-token", {
      q: body.query || "newer_than:14d",
      maxResults: body.max_results || 10,
    });
    const sr = createDevCaseSr(wsId, missionSets, stepsMap);
    const sync = await syncChannelMessagesToCases(sr, {
      workspace: { id: wsId },
      ownerEmail: DEV_EMAIL,
      members: [DEV_EMAIL],
      messages: inbox.messages,
      channel: "email",
    });
    return {
      ok: true,
      gmail_address: "dev-inbox@localhost",
      query: inbox.query,
      ...sync,
      department: buildCustomerOpsDepartment(CASE_SETS[wsId] || [], MESSAGE_SETS[wsId] || []),
    };
  }
  if (action === "spawn_case_mission") {
    const sr = createDevCaseSr(wsId, missionSets, stepsMap);
    const customerCase = await sr.entities.CustomerCase.get(body.case_id);
    if (!customerCase) throw new Error("case not found");
    const result = await spawnEngineeringMissionFromCase(sr, {
      workspace: { id: wsId },
      ownerEmail: DEV_EMAIL,
      members: [DEV_EMAIL],
      customerCase,
    });
    return {
      ok: true,
      mission: { id: result.mission.id, goal: result.mission.goal, status: result.mission.status },
      case_id: result.case.id,
      linked_mission_ids: result.case.linked_mission_ids,
      already_linked: result.already_linked,
    };
  }
  /* A case gets its ending in local preview too.
   *
   * The REAL `closeCase` from shared/customer-ops.js does the work — the preview
   * gets no private notion of what closing means, so it cannot accept a close
   * production would refuse (no closer, already-terminal, a status outside the
   * pair). Only the store underneath is fake.
   *
   * `hint` is the production handler's sentence verbatim; `close_case` in
   * base44/functions/workspace/entry.js is the original, and
   * `a-case-has-an-ending-a-founder-can-reach.test.js` binds the two so this
   * copy cannot quietly drift into a friendlier promise than the server makes. */
  if (action === "close_case") {
    const sr = createDevCaseSr(wsId, missionSets, stepsMap);
    const customerCase = await sr.entities.CustomerCase.get(body.case_id);
    if (!customerCase) throw new Error("case not found");
    const closed = await closeCase(sr, {
      workspace: { id: wsId },
      customerCase,
      closedBy: DEV_EMAIL,
      ownerEmail: DEV_EMAIL,
      members: [DEV_EMAIL],
      note: body.note || "",
      status: body.status === "closed" ? "closed" : "resolved",
    });
    if (!closed.ok) throw new Error(closed.error);
    return {
      ok: true,
      case: closed.case,
      closed_by: closed.case.closed_by,
      sent: false,
      hint: "The case is resolved because you say you answered the customer. "
        + "Closing emails nothing — a reply is sent only by approving its exact text.",
      department: buildCustomerOpsDepartment(CASE_SETS[wsId] || [], MESSAGE_SETS[wsId] || []),
    };
  }
  if (action === "mission_detail") {
    const missions = missionSets[wsId] || [];
    const mission = missions.find((m) => m.id === body.mission_id);
    if (!mission) throw new Error("mission not found");
    const steps = stepsMap[body.mission_id] || [];
    const missionApprovals = approvals.filter((a) => a.mission_id === body.mission_id);
    const verdict = (VERDICTS[wsId] || []).find((v) => v.mission_id === body.mission_id) || null;
    const card = buildMissionControl(
      [mission],
      { [body.mission_id]: steps },
      verdict ? [verdict] : [],
      missionApprovals,
    )[0];
    return {
      ok: true,
      mission: { ...mission, workspace_id: wsId },
      steps,
      approvals: missionApprovals,
      /* The plane's read report (`workspace/index.ts` mission_detail): the
       * page prints Not measured unless the read says it happened. Preview
       * holds every seeded question, so it is read whole and never cut. */
      approvals_loaded: true,
      approvals_error: null,
      approvals_truncated: false,
      verdict,
      contract: null,
      card,
    };
  }
  throw new Error(`dev preview: unsupported workspace action "${action}"`);
  })();
}

function invokeBilling(body, store) {
  const wsId = body.workspace_id || DEV_WS_ID;
  const action = body.action;
  if (action === "status") {
    const b = store.billingStatus(wsId);
    return { ok: true, ...b, usage: b.usage };
  }
  throw new Error(`dev preview: unsupported billing action "${action}"`);
}

async function invokeGmailOAuth(body, store) {
  const wsId = body.workspace_id || DEV_WS_ID;
  const action = body.action;
  const origin = String(body.origin || "http://localhost:5173").replace(/\/$/, "");

  if (action === "start") {
    const state = encodeURIComponent(`dev-state-${wsId}`);
    const auth_url = `${origin}/gmail/callback?code=dev_gmail_code&state=${state}`;
    return { ok: true, auth_url, redirect_uri: `${origin}/gmail/callback` };
  }

  if (action === "callback") {
    const res = store.connectGmail(wsId, "dev_gmail_refresh");
    return {
      ok: true,
      connection: res.connection,
      hint: "Gmail connected. Email Agent will read this inbox on founder instruct.",
    };
  }

  throw new Error(`dev preview: unsupported gmail-oauth action "${action}"`);
}

async function invokeGithubOAuth(body, store) {
  const wsId = body.workspace_id || DEV_WS_ID;
  const action = body.action;
  const origin = String(body.origin || "http://localhost:5173").replace(/\/$/, "");

  if (action === "start") {
    const state = encodeURIComponent(`dev-gh-state-${wsId}`);
    const auth_url = `${origin}/github/callback?code=dev_github_code&state=${state}`;
    return { ok: true, auth_url, redirect_uri: `${origin}/github/callback` };
  }

  if (action === "callback") {
    const res = store.connectGithub(wsId, "gho_dev_oauth_token");
    return {
      ok: true,
      connection: { ...res.connection, auth_type: "oauth" },
      hint: "GitHub connected. Register a repository to observe the stack.",
    };
  }

  throw new Error(`dev preview: unsupported github-oauth action "${action}"`);
}

const DEV_RUNTIME_KEY = "stwin-dev-runtime-v1";

function loadDevRuntime() {
  if (typeof sessionStorage === "undefined") return null;
  try {
    const raw = sessionStorage.getItem(DEV_RUNTIME_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function saveDevRuntime(payload) {
  if (typeof sessionStorage === "undefined") return;
  try {
    sessionStorage.setItem(DEV_RUNTIME_KEY, JSON.stringify(payload));
  } catch { /* quota */ }
}

/** @returns {import("@base44/sdk").Base44Client} */
export function createDevClient({ empty = devFixtureMode() === "empty" } = {}) {
  const store = createDevStore({ empty });
  // The empty company (`?demo=empty`) never reads or writes the sample
  // company's persisted runtime — the point is that nothing is there.
  const persisted = empty ? null : loadDevRuntime();
  if (empty) {
    // The module-level fixture maps are keyed by workspace id and the empty
    // company keeps the sample id (every per-workspace lookup resolves); so
    // for this page load they are emptied. `?demo=empty` is a whole-page
    // mode, and createDevClient runs once per load.
    for (const m of [CASE_SETS, MESSAGE_SETS, VERDICTS, POLICY_SETS, OBJECTIVE_SETS, PLAN_SETS]) {
      for (const k of Object.keys(m)) delete m[k];
    }
  }

  const approvalsByWs = persisted?.approvalsByWs || Object.fromEntries(
    store.listWorkspaces().map((w) => [w.id, empty ? [] : seedApprovals(w.id)]),
  );
  /** @type {Record<string, object[]>} */
  const agentsByWs = persisted?.agentsByWs || Object.fromEntries(
    store.listWorkspaces().map((w) => [
      w.id,
      // Vision cast on the primary preview workspace only; nobody at all in
      // the empty company.
      !empty && w.id === "ws-sessiontwin" ? visionDemoAgents(w.id) : [],
    ]),
  );
  // Per-client clones — hires/charters must not leak across createDevClient() instances
  // unless restored from sessionStorage (same browser tab refresh).
  const missionSets = persisted?.missionSets
    ? JSON.parse(JSON.stringify(persisted.missionSets))
    : (empty ? {} : JSON.parse(JSON.stringify(MISSION_SETS)));
  const stepsMap = persisted?.stepsMap
    ? JSON.parse(JSON.stringify(persisted.stepsMap))
    : (empty ? {} : JSON.parse(JSON.stringify(STEPS)));
  /** @type {Record<string, Record<string, object[]>>} */
  const employeeChatByWs = persisted?.employeeChatByWs
    ? JSON.parse(JSON.stringify(persisted.employeeChatByWs))
    : {};

  const persistRuntime = () => {
    if (empty) return;
    saveDevRuntime({
      agentsByWs,
      missionSets,
      stepsMap,
      approvalsByWs,
      employeeChatByWs,
    });
  };

  return {
    auth: {
      me: async () => ({ email: DEV_EMAIL, id: "dev-user", full_name: "Local preview" }),
      isAuthenticated: async () => true,
      logout: async () => {},
      setToken: () => {},
      loginWithProvider: () => {},
      loginViaEmailPassword: async () => ({ access_token: "dev-local" }),
    },
    functions: {
      invoke: async (name, data = {}) => {
        if (name === "workspace") {
          const out = await invokeWorkspace(
            data, store, approvalsByWs, agentsByWs, missionSets, stepsMap, employeeChatByWs,
          );
          if (
            data?.action === "hire_agent"
            || data?.action === "start_machine_mission"
            || data?.action === "employee_chat_append"
            || data?.action === "employee_chat_effect"
          ) {
            persistRuntime();
          }
          return out;
        }
        if (name === "billing") return invokeBilling(data, store);
        if (name === "gmail-oauth") return invokeGmailOAuth(data, store);
        if (name === "github-oauth") return invokeGithubOAuth(data, store);
        if (name === "answer") {
          for (const approvals of Object.values(approvalsByWs)) {
            const row = approvals.find((a) => a.id === data.approval_id);
            if (row) {
              row.answered = true;
              row.answer = data.answer;
              row.answered_by = "human";
              break;
            }
          }
          persistRuntime();
          return { ok: true };
        }
        throw new Error(`dev preview: unknown function "${name}"`);
      },
    },
  };
}
