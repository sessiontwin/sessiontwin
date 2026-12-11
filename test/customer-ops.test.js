import { test } from "node:test";
import assert from "node:assert/strict";
import {
  detectHumanEscalation,
  analyzeConversation,
  buildSuggestedResponse,
  buildCustomerIntelligence,
  buildCustomerOpsDepartment,
  isFounderVisibleCase,
  mintCaseNumber,
  HUMAN_REQUEST_PHRASE_CORPUS,
} from "../base44/shared/customer-ops.js";

test("detectHumanEscalation catches mandatory phrases", () => {
  assert.equal(detectHumanEscalation("I want to speak with a human"), true);
  assert.equal(detectHumanEscalation("This isn't helping"), true);
  assert.equal(detectHumanEscalation("Please transfer me"), true);
  assert.equal(detectHumanEscalation("I don't want AI"), true);
  assert.equal(detectHumanEscalation("Can someone call me?"), true);
  assert.equal(detectHumanEscalation("I want a human"), true);
  assert.equal(detectHumanEscalation("speak to someone"), true);
  assert.equal(detectHumanEscalation("talk to someone"), true);
  assert.equal(detectHumanEscalation("I need a live agent"), true);
  assert.equal(detectHumanEscalation("get me an agent"), true);
  assert.equal(detectHumanEscalation("connect me to a human"), true);
  assert.equal(detectHumanEscalation("connect me with an agent"), true);
  // THE-COMPANY.md §11 explicit example — must not fall through as ordinary chat.
  assert.equal(detectHumanEscalation("Can someone from your team help me?"), true);
  assert.equal(detectHumanEscalation("Can someone from the team help"), true);
  assert.equal(detectHumanEscalation("נציג אנושי"), true);
  assert.equal(detectHumanEscalation("דבר עם בן אדם"), true);
  assert.equal(detectHumanEscalation("How do I reset my password?"), false);
});

/** D3.2 — every human-request phrase must fire, every time. */
test("HUMAN_REQUEST_PHRASE_CORPUS escalates every phrase", () => {
  assert.ok(HUMAN_REQUEST_PHRASE_CORPUS.length >= 20, "corpus must stay broad");
  for (const phrase of HUMAN_REQUEST_PHRASE_CORPUS) {
    assert.equal(
      detectHumanEscalation(phrase),
      true,
      `detect missed: ${JSON.stringify(phrase)}`,
    );
    assert.equal(
      analyzeConversation(phrase).human_required,
      true,
      `analyze missed: ${JSON.stringify(phrase)}`,
    );
  }
});

test("analyzeConversation routes billing and escalates humans", () => {
  const a = analyzeConversation("Please refund my invoice — I want to speak with a human");
  assert.equal(a.human_required, true);
  assert.equal(a.needs_billing, true);
  assert.equal(a.assigned_role, "escalation_manager");
  assert.equal(a.urgency, "critical");
});

test("analyzeConversation routes engineering bugs", () => {
  const a = analyzeConversation("Urgent: API bug returns 500 on /missions");
  assert.equal(a.needs_engineering, true);
  assert.equal(a.category, "technical");
  assert.equal(a.assigned_role, "technical_support");
});

test("buildSuggestedResponse never argues with human escalation", () => {
  const analysis = analyzeConversation("Transfer me to a real person");
  const draft = buildSuggestedResponse(analysis, {
    case_number: "CS-1",
    customer_name: "Alex",
    subject: "Help",
  }, []);
  assert.match(draft, /escalated/i);
  assert.doesNotMatch(draft, /I can help you myself/i);
});

test("mintCaseNumber is stable prefix", () => {
  assert.match(mintCaseNumber("a@b.com"), /^CS-/);
});

test("buildCustomerIntelligence feeds other departments", () => {
  const cases = [
    {
      id: "c1",
      case_number: "CS-1",
      customer_email: "a@x.com",
      customer_name: "A",
      subject: "API bug",
      status: "open",
      category: "technical",
      intent: "bug_report",
      sentiment: "negative",
      priority: "high",
      needs_engineering: true,
      risk_level: "medium",
    },
    {
      id: "c2",
      case_number: "CS-2",
      customer_email: "b@x.com",
      customer_name: "B",
      subject: "API timeout bug",
      status: "open",
      category: "technical",
      intent: "bug_report",
      sentiment: "frustrated",
      priority: "high",
      needs_engineering: true,
      risk_level: "high",
      needs_founder: true,
    },
    {
      id: "c3",
      case_number: "CS-3",
      customer_email: "c@x.com",
      subject: "Feature request Slack",
      status: "open",
      category: "product",
      intent: "how_to",
      sentiment: "positive",
      priority: "normal",
      risk_level: "low",
    },
  ];
  const intel = buildCustomerIntelligence(cases, []);
  assert.ok(intel.recurring_issues.some((r) => r.pattern.includes("bug_report")));
  assert.ok(intel.dept_feeds.engineering.length >= 2);
  assert.ok(intel.dept_feeds.product.length >= 1);
  assert.ok(intel.churn_signals.length >= 1);
  assert.ok(intel.recommendations.length >= 1);
});

test("buildCustomerOpsDepartment includes team and founder queue", () => {
  const cases = [{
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
    last_message_at: new Date().toISOString(),
  }];
  const dept = buildCustomerOpsDepartment(cases, [{
    id: "m1",
    case_id: "c1",
    kind: "escalation",
    body: "I don't want AI",
    author_name: "A",
    created_date: new Date().toISOString(),
  }]);
  assert.equal(dept.id, "customer_operations");
  assert.equal(dept.stats.human_required, 1);
  assert.equal(dept.founder_queue.length, 1);
  // §38: nobody was hired, so there is no team. The seven job titles are a
  // routing catalogue and are labelled as one.
  assert.deepEqual(dept.team, []);
  assert.equal(dept.staffed, false);
  assert.equal(dept.headcount, 0);
  assert.equal(dept.role_catalogue.length, 7);
  assert.ok(dept.role_catalogue.every((r) => !("status" in r)), "a bucket has no state");
  assert.ok(dept.intelligence);
  assert.equal(isFounderVisibleCase(cases[0]), true);
});

test("parseFromHeader extracts name and email", async () => {
  const { parseFromHeader } = await import("../base44/shared/customer-ops.js");
  assert.deepEqual(parseFromHeader("Alex Chen <alex@acme.com>"), {
    name: "Alex Chen",
    email: "alex@acme.com",
  });
  assert.equal(parseFromHeader("solo@x.com").email, "solo@x.com");
});

test("syncChannelMessagesToCases ingests and dedupes by external_id", async () => {
  const { syncChannelMessagesToCases, parseFromHeader } = await import("../base44/shared/customer-ops.js");
  assert.ok(parseFromHeader);
  const cases = [];
  const messages = [];
  const sr = {
    entities: {
      CustomerCase: {
        async get(id) { return cases.find((c) => c.id === id) || null; },
        async filter(q) {
          return cases.filter((c) => {
            if (q.workspace_id && c.workspace_id !== q.workspace_id) return false;
            if (q.customer_email && c.customer_email !== q.customer_email) return false;
            return true;
          });
        },
        async create(row) {
          const c = { id: `c${cases.length + 1}`, ...row };
          cases.push(c);
          return c;
        },
        async update(id, patch) {
          const i = cases.findIndex((c) => c.id === id);
          cases[i] = { ...cases[i], ...patch };
          return cases[i];
        },
      },
      CaseMessage: {
        async filter(q) {
          return messages.filter((m) => {
            if (q.external_id && m.external_id !== q.external_id) return false;
            if (q.case_id && m.case_id !== q.case_id) return false;
            return true;
          });
        },
        async create(row) {
          const m = { id: `m${messages.length + 1}`, ...row };
          messages.push(m);
          return m;
        },
      },
    },
  };
  const inbox = [
    {
      id: "g1",
      from: "Sam <sam@startup.io>",
      subject: "API bug urgent",
      snippet: "500 error on /missions",
    },
  ];
  const first = await syncChannelMessagesToCases(sr, {
    workspace: { id: "ws1" },
    ownerEmail: "owner@x.com",
    members: ["owner@x.com"],
    messages: inbox,
    channel: "email",
  });
  assert.equal(first.synced, 1);
  assert.equal(cases.length, 1);
  assert.equal(cases[0].needs_engineering, true);

  const second = await syncChannelMessagesToCases(sr, {
    workspace: { id: "ws1" },
    ownerEmail: "owner@x.com",
    members: ["owner@x.com"],
    messages: inbox,
    channel: "email",
  });
  assert.equal(second.skipped, 1);
  assert.equal(cases.length, 1);
});

test("spawnEngineeringMissionFromCase enqueues machine_queue Mission (Runtime-honest)", async () => {
  const { spawnEngineeringMissionFromCase } = await import("../base44/shared/customer-ops.js");
  const missions = [];
  const contracts = [];
  const messages = [];
  const steps = [];
  const customerCase = {
    id: "case-eng",
    case_number: "CS-9",
    subject: "API timeout",
    customer_email: "sam@x.com",
    needs_engineering: true,
    category: "technical",
    linked_mission_ids: [],
    repo: "acme/billing",
  };
  const cases = [customerCase];
  const sr = {
    entities: {
      CustomerCase: {
        async get() { return customerCase; },
        async update(id, patch) {
          Object.assign(customerCase, patch);
          return customerCase;
        },
      },
      CaseMessage: {
        async create(row) {
          messages.push(row);
          return { id: "cm1", ...row };
        },
      },
      Mission: {
        async get() { return null; },
        async filter() { return []; },
        async create(row) {
          const m = { id: `mission-${missions.length + 1}`, status: "running", ...row };
          missions.push(m);
          return m;
        },
        async update(id, patch) {
          const m = missions.find((x) => x.id === id);
          Object.assign(m, patch);
          return m;
        },
      },
      Contract: {
        async create(row) {
          const c = { id: `c-${contracts.length + 1}`, ...row };
          contracts.push(c);
          return c;
        },
      },
      /* The case names `acme/billing`, so the workspace must have registered
       * it. This fixture returned `[]` — nothing registered — and the test
       * still passed, because `enqueueMachineMission` read `route.source`
       * rather than `route.ok` and ignored the allowlist's refusal. With the
       * funnel now reading the router's actual verdict, an unregistered
       * repository refuses here too, which is the point. */
      Repository: {
        async filter() {
          return [{ id: "repo-1", workspace_id: "ws1", full_name: "acme/billing", status: "active" }];
        },
      },
    },
  };
  const result = await spawnEngineeringMissionFromCase(sr, {
    workspace: { id: "ws1", owner_email: "owner@x.com", member_emails: ["owner@x.com"], acl_epoch: 1 },
    ownerEmail: "owner@x.com",
    members: ["owner@x.com"],
    customerCase,
    appendStepFn: async (_sr, step) => { steps.push(step); },
  });
  assert.equal(result.mission.id, "mission-1");
  assert.equal(result.mission.kind, "machine_queue");
  assert.equal(result.mission.source, "cli");
  assert.equal(result.mission.executor, "cli://claude-code");
  assert.equal(result.mission.lease_holder, null);
  assert.ok(contracts[0]?.id);
  assert.deepEqual(result.case.linked_mission_ids, ["mission-1"]);
  assert.equal(messages[0].kind, "engineering_update");
  assert.equal(messages[0].intelligence.machine_queue, true);
  assert.equal(cases[0].linked_mission_ids[0], "mission-1");
  assert.equal(steps[0].payload.machine_queue, true);
});

test("spawnEngineeringMissionFromCase scans all linked ids (not only [0])", async () => {
  const { spawnEngineeringMissionFromCase } = await import("../base44/shared/customer-ops.js");
  const live = {
    id: "mission-live",
    status: "running",
    kind: "machine_queue",
  };
  const customerCase = {
    id: "case-multi",
    case_number: "CS-11",
    subject: "multi link",
    needs_engineering: true,
    linked_mission_ids: ["mission-done", "mission-live"],
  };
  const sr = {
    entities: {
      Mission: {
        async get(id) {
          if (id === "mission-done") return { id, status: "completed" };
          if (id === "mission-live") return live;
          return null;
        },
        async create() {
          throw new Error("must not create when live linked mission exists");
        },
      },
    },
  };
  const result = await spawnEngineeringMissionFromCase(sr, {
    workspace: { id: "ws1" },
    ownerEmail: "o@x.com",
    members: ["o@x.com"],
    customerCase,
    appendStepFn: async () => {},
  });
  assert.equal(result.already_linked, true);
  assert.equal(result.mission.id, "mission-live");
});

test("ingestCaseMessage rejects foreign workspace case_id (no cross-tenant write)", async () => {
  const { ingestCaseMessage } = await import("../base44/shared/customer-ops.js");
  const cases = [{
    id: "foreign-case",
    workspace_id: "ws-bob",
    customer_email: "victim@bob.com",
    subject: "Bob secret",
    status: "open",
    open_issues: [],
    resolved_issues: [],
    products_used: [],
    policy_refs: [],
    linked_mission_ids: [],
  }];
  const messages = [];
  const sr = {
    entities: {
      CustomerCase: {
        async get(id) { return cases.find((c) => c.id === id) || null; },
        async filter(q) {
          return cases.filter((c) => {
            if (q.workspace_id && c.workspace_id !== q.workspace_id) return false;
            if (q.customer_email && c.customer_email !== q.customer_email) return false;
            return true;
          });
        },
        async create(row) {
          const c = { id: `c${cases.length + 1}`, ...row };
          cases.push(c);
          return c;
        },
        async update(id, patch) {
          const i = cases.findIndex((c) => c.id === id);
          cases[i] = { ...cases[i], ...patch };
          return cases[i];
        },
      },
      CaseMessage: {
        async filter() { return []; },
        async create(row) {
          const m = { id: `m${messages.length + 1}`, ...row };
          messages.push(m);
          return m;
        },
      },
    },
  };
  const result = await ingestCaseMessage(sr, {
    workspace: { id: "ws-alice" },
    ownerEmail: "alice@ex.co",
    members: ["alice@ex.co"],
    customerEmail: "alice-customer@ex.co",
    channel: "email",
    subject: "Alice inquiry",
    body: "Hello from Alice workspace",
    existingCaseId: "foreign-case",
  });
  assert.notEqual(result.case.id, "foreign-case");
  assert.equal(result.case.workspace_id, "ws-alice");
  assert.equal(cases.find((c) => c.id === "foreign-case").subject, "Bob secret");
  assert.ok(messages.every((m) => m.workspace_id === "ws-alice"));
});

test("spawnEngineeringMissionFromCase requires appendStepFn", async () => {
  const { spawnEngineeringMissionFromCase } = await import("../base44/shared/customer-ops.js");
  await assert.rejects(
    () => spawnEngineeringMissionFromCase(
      { entities: { Mission: { get: async () => null, create: async () => ({}) } } },
      {
        workspace: { id: "ws1" },
        ownerEmail: "o@x.com",
        members: ["o@x.com"],
        customerCase: { id: "c", case_number: "CS-1", subject: "x", needs_engineering: true, linked_mission_ids: [] },
      },
    ),
    /appendStepFn required/,
  );
});
