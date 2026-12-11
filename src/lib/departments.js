/**
 * Department registry + rollup — the organizational layer of the Company OS.
 *
 * The registry is DECLARATIVE IDENTITY ONLY: id, name, icon, accent, group,
 * culture, mission, suggested roles/integrations. It carries zero numbers and
 * zero state. Every count, health score, and headline is derived at read time
 * from Runtime facts (Missions / Steps / Judgment / Customer Ops rollups).
 *
 * Adding a department = adding one registry entry. The core never enumerates
 * department ids and must keep working at 100 departments / 1,000 agents.
 *
 * Product spec: public/vision/ultimate-vision-organized.html (DEPARTMENTS /
 * DEPT_GROUPS / renderDepartments). Fiction from the vision (fixed health %,
 * fake headcount, trust edges) is intentionally NOT here — those become real
 * in Waves 3–4 or not at all.
 *
 * First-class SPA copy (2026-08-30, base44 cutover step 1; `TERMINAL` closed
 * in step 2). `TERMINAL` now comes from the sibling first-class copy
 * `./twin.js`, so this module carries no base44 dependency at all. The
 * `base44/shared/departments.js` copy still exists and is still the one every
 * current *component* importer (AgentCharacter.jsx, EmployeeOffice.jsx,
 * ObjectivesView.jsx, PoliciesView.jsx) reads — this file is not yet
 * referenced by them. `src/lib/founder-home.js` and `src/lib/os-presentation.js`
 * were repointed to this copy in cutover step 2. Keep the two in sync until
 * every remaining importer is repointed here and the base44 copy can be
 * removed.
 */
import { TERMINAL } from "./twin.js";

/** Executor identity — who an executor is, before any mission exists. */
export const EXECUTOR_ROLES = {
  "claude-code": { name: "Claude", role: "Lead Engineer" },
  claude: { name: "Claude", role: "Lead Engineer" },
  codex: { name: "Codex", role: "Infrastructure" },
  cursor: { name: "Cursor", role: "Marketing" },
  gemini: { name: "Gemini", role: "Research" },
  worker: { name: "Worker", role: "Cloud agent" },
  secretary: { name: "Secretary", role: "Chief of Staff" },
  email: { name: "Email Agent", role: "Inbox & mail" },
  insurance: { name: "Insurance Agent", role: "Coverage" },
  banking: { name: "Banking Agent", role: "Payments" },
  procurement: { name: "Procurement", role: "Purchases" },
};

/** @param {string|null|undefined} executor */
export function parseExecutor(executor) {
  const raw = String(executor || "unknown");
  const slug = raw.includes("://") ? raw.split("://").pop() : raw;
  const key = slug.toLowerCase().replace(/[^a-z0-9-]/g, "");
  const hit = EXECUTOR_ROLES[key] || EXECUTOR_ROLES[key.replace(/-code$/, "")];
  if (hit) return { id: key, ...hit, executor: raw };
  return { id: key || "unknown", name: slug || "Unknown", role: "Agent", executor: raw };
}

export const DEPT_GROUPS = {
  leadership: "Leadership",
  build: "Build & Product",
  growth: "Growth & Revenue",
  operations: "Operations & Finance",
};

/**
 * Identity registry — mirrors the vision's 18 departments.
 * `cs` is the vision's Customer Success merged with the production
 * Customer Operations department (runtime_source: "customer_ops").
 */
export const DEPARTMENT_REGISTRY = [
  { id: "ceo", name: "CEO Office", icon: "◆", accent: "#5856d6", group: "leadership", culture: "Calm execution · founder time sacred", mission: "Protect founder attention · prioritize the day · coordinate departments", suggested_roles: ["Chief of Staff", "Executive Assistant", "Strategy Analyst"], suggested_integrations: ["Calendar", "Notion", "Slack"] },
  { id: "founder-brand", name: "Founder Brand", icon: "✦", accent: "#bf5af2", group: "leadership", culture: "Thought leadership · authentic voice", mission: "Build founder public positioning · thought leadership · investor narrative", suggested_roles: ["Brand Strategist", "Ghostwriter", "Conference Scout", "Investor Comms"], suggested_integrations: ["LinkedIn", "Newsletter", "Podcast RSS"] },
  { id: "engineering", name: "Engineering", icon: "⚙", accent: "#007aff", group: "build", culture: "Ship safely · evidence over speed", mission: "Build reliable product · ship with confidence · maintain velocity", suggested_roles: ["Backend Engineer", "Frontend Engineer", "QA Engineer", "DevOps", "AI Architect"], suggested_integrations: ["GitHub", "Cursor", "Claude Code", "CI/CD", "AWS"] },
  { id: "product", name: "Product", icon: "◎", accent: "#ff9500", group: "build", culture: "Clarity · sequencing · customer truth", mission: "Define what to build · unblocked dependencies · roadmap integrity", suggested_roles: ["Product Manager", "Product Analyst", "User Research"], suggested_integrations: ["Linear", "Notion", "Amplitude"] },
  { id: "design", name: "Design", icon: "◐", accent: "#ff2d55", group: "build", culture: "Bold narrative · conversion craft", mission: "Brand experience · conversion design · launch creative", suggested_roles: ["Creative Director", "UI Designer", "Motion Designer"], suggested_integrations: ["Figma", "Principle", "Brand kit"] },
  { id: "research", name: "Research", icon: "🔬", accent: "#30b0c7", group: "build", culture: "Skeptical · reproducible · honest", mission: "Evaluate options · reduce uncertainty · inform decisions", suggested_roles: ["Research Scientist", "ML Engineer", "Data Analyst"], suggested_integrations: ["Eval harness", "Notebooks", "ArXiv"] },
  { id: "security", name: "Security", icon: "🛡", accent: "#636366", group: "build", culture: "Assume breach · verify everything", mission: "Protect infrastructure · audit access · incident readiness", suggested_roles: ["Security Engineer", "Compliance Analyst"], suggested_integrations: ["SIEM", "Vault", "Pen test tools"] },
  { id: "marketing", name: "Marketing", icon: "📣", accent: "#5ac8fa", group: "growth", culture: "Pipeline · brand · measurable growth", mission: "Demand generation · launches · brand consistency · SEO", suggested_roles: ["Growth Strategist", "SEO Specialist", "Campaign Manager", "Performance Marketing", "Partnership Manager"], suggested_integrations: ["HubSpot", "Google Ads", "Mailchimp", "Webflow"] },
  { id: "growth", name: "Growth", icon: "↗", accent: "#34c759", group: "growth", culture: "Experiment · measure · compound", mission: "Acquisition · activation · retention loops", suggested_roles: ["Growth Lead", "Lifecycle Manager", "Experiment Analyst"], suggested_integrations: ["Mixpanel", "Optimizely", "Stripe"] },
  { id: "content", name: "Content Studio", icon: "✎", accent: "#ff6482", group: "growth", culture: "Clear words · technical truth", mission: "Documentation · copy · video scripts · newsletters", suggested_roles: ["Technical Writer", "Copywriter", "Video Script Writer", "Newsletter Editor", "Documentation Writer"], suggested_integrations: ["Notion", "CMS", "Descript"] },
  { id: "social", name: "Social Media", icon: "◉", accent: "#007aff", group: "growth", culture: "Always-on · platform-native · coordinated", mission: "Monitor accounts · create content · schedule publishing · track engagement · coordinate launches", suggested_roles: ["Social Media Manager", "LinkedIn Manager", "X Manager", "YouTube Manager", "Community Manager"], suggested_integrations: ["LinkedIn", "X", "YouTube", "Instagram", "Reddit", "Buffer"] },
  { id: "sales", name: "Sales", icon: "$", accent: "#5856d6", group: "growth", culture: "Relationships · pipeline · close with trust", mission: "Pipeline · outbound · demos · contracts · revenue", suggested_roles: ["Account Executive", "SDR", "Sales Ops", "Solutions Engineer"], suggested_integrations: ["CRM", "Outreach", "Calendly", "DocuSign"] },
  { id: "cs", name: "Customer Operations", icon: "♥", accent: "#ff9500", group: "growth", culture: "Proactive · retention · advocacy", mission: "Onboarding · health scores · renewals · support escalation", suggested_roles: ["CS Manager", "Support Engineer", "Onboarding Specialist"], suggested_integrations: ["Gmail", "Intercom", "Zendesk"], runtime_source: "customer_ops" },
  { id: "finance", name: "Finance", icon: "◈", accent: "#30b0c7", group: "operations", culture: "Runway clarity · scenario thinking", mission: "Cash · revenue · expenses · forecasts · budgets · billing", suggested_roles: ["Finance Lead", "Accountant", "FP&A Analyst"], suggested_integrations: ["QuickBooks", "Stripe", "Mercury", "Carta"] },
  { id: "legal", name: "Legal", icon: "⚖", accent: "#ff3b30", group: "operations", culture: "Protect · precise · never surprise", mission: "Drafts for a qualified lawyer to review · compliance · deploy policy · risk review — not legal advice", suggested_roles: ["Legal Drafts", "Compliance Officer"], suggested_integrations: ["Ironclad", "Policy engine"] },
  { id: "people", name: "People & Recruiting", icon: "👥", accent: "#ac8e68", group: "operations", culture: "Culture carriers · intentional hiring", mission: "Role design · hiring process · onboarding · org design. Not for screening, ranking or evaluating job candidates or employees.", suggested_roles: ["People Ops", "Recruiter", "Culture Lead"], suggested_integrations: [] },
  { id: "analytics", name: "Analytics", icon: "📊", accent: "#64d2ff", group: "operations", culture: "Truth in numbers · actionable insight", mission: "Company metrics · dashboards · experiment analysis", suggested_roles: ["Analytics Lead", "Data Engineer"], suggested_integrations: ["BigQuery", "Metabase", "dbt"] },
  { id: "operations", name: "Operations", icon: "⬡", accent: "#8e8e93", group: "operations", culture: "Systems · reliability · invisible excellence", mission: "Internal systems · vendor management · process optimization", suggested_roles: ["Ops Manager", "Systems Admin"], suggested_integrations: ["Zapier", "1Password", "Linear"] },
];

/** Executor id → department id. Unknown executors map to null (unassigned). */
export const EXECUTOR_DEPARTMENTS = {
  "claude-code": "engineering",
  claude: "engineering",
  codex: "engineering",
  worker: "engineering",
  cursor: "marketing",
  gemini: "research",
  secretary: "ceo",
  email: "cs",
  insurance: "operations",
  banking: "finance",
  procurement: "operations",
};

/** @param {string} executorId — normalized id from parseExecutor().id */
export function departmentForExecutor(executorId) {
  const key = String(executorId || "");
  return EXECUTOR_DEPARTMENTS[key]
    || EXECUTOR_DEPARTMENTS[key.replace(/-code$/, "")]
    || null;
}

/** @param {string} deptId */
export function departmentMeta(deptId, registry = DEPARTMENT_REGISTRY) {
  return registry.find((d) => d.id === deptId) || null;
}

/** Vision activity vocabulary — labels for derived agent state. */
export const ACTIVITY_LABELS = {
  idle: "Standing by",
  typing: "Producing work",
  reading: "Reviewing output",
  waiting: "Waiting on department",
  "looking-founder": "Awaiting your judgment",
  relaxed: "Mission complete",
  focused: "High complexity task",
  walking: "Moving between work",
};

/**
 * Derived agent activity — Runtime facts only, no simulation.
 * @param {{ needsFounder?: boolean, status?: string, lastStepKind?: string|null }} p
 */
export function agentActivity({ needsFounder = false, status = "", lastStepKind = null }) {
  if (needsFounder) return "looking-founder";
  if (status === "completed") return "relaxed";
  if (status === "refused" || status === "failed") return "waiting";
  if (lastStepKind === "verify") return "reading";
  if (status === "verifying") return "reading";
  if (status === "running") return lastStepKind === "command" ? "typing" : "focused";
  return "idle";
}

/**
 * Derived department health — a documented formula over Runtime facts,
 * never a stored score. Returns null when the department has no activity
 * (no data ≠ perfect health).
 *
 * Formula: start 100; −25 per failed mission, −10 per stopped mission,
 * −8 per open judgment item, −10 per critical case, −4 per human-required
 * case. Clamped to [35, 100].
 *
 * 2026-08-31 REGRESSION: `report/index.ts` began closing an undecided mission
 * as `status: "inconclusive"`. This formula had no term for it — not
 * `failed` (nothing measured a failure), not counted anywhere else in the
 * rollup either — so a department holding exactly one closed, ungraded
 * mission and nothing else scored a clean 100 / "Excellent", `derived: true`,
 * with a named source. That is the health bullet §38 lists first, reporting
 * a department as thriving on work nobody graded.
 *
 * An ungraded mission is neither a success signal nor a failure signal. A
 * penalty here would assert it probably failed; the omission it is
 * replacing asserted it succeeded. Both are guesses this formula has no
 * standing to make. So a department that carries one or more `inconclusive`
 * missions reports health as NOT MEASURED rather than a number — "not
 * measured" is the honest answer, not a fallback for one, and it is what the
 * rest of this module already does for a department with no activity at
 * all. `score` stays `null` on purpose: nothing downstream may read a
 * number here and believe it was computed.
 */
export function deriveDepartmentHealth({
  failed = 0, stopped = 0, needsYou = 0, criticalCases = 0, humanRequired = 0,
  inconclusive = 0, hasActivity = false,
}) {
  if (!hasActivity) return null;
  if (inconclusive > 0) {
    return {
      score: null,
      label: "Not measured",
      derived: true,
      source: "formula:missions+judgment+cases",
      reason: `${inconclusive} mission${inconclusive === 1 ? "" : "s"} closed inconclusive — not graded`,
    };
  }
  const score = Math.max(35, Math.min(100,
    100 - failed * 25 - stopped * 10 - needsYou * 8 - criticalCases * 10 - humanRequired * 4));
  const label = score >= 90 ? "Excellent" : score >= 75 ? "Steady" : score >= 60 ? "Strained" : "Critical";
  // `derived: true` says only "something computed this". The source names the
  // inputs, so a founder who disagrees with the number knows what to look at.
  return { score, label, derived: true, source: "formula:missions+judgment+cases" };
}

/**
 * What a mission is CALLED, when it has no goal and no title.
 *
 * The old fallback was the word "Mission", which reads as a name and is not
 * one. The row's id is a real fact the founder can look up (§38: better a
 * useful identifier than a friendly-sounding blank).
 */
function missionLabel(m) {
  return m?.goal || m?.title || (m?.id ? `Mission ${m.id}` : "An unnamed mission");
}

/** Priority-ordered derived headline for a department. */
function deriveHeadline({ needsYou, failed, stopped, inconclusive, running, lastCompleted, csStats }) {
  if (needsYou > 0) return `${needsYou} judgment${needsYou === 1 ? "" : "s"} awaiting you`;
  if (failed.length) return `${missionLabel(failed[0])} failed — review needed`;
  if (stopped.length) return `${missionLabel(stopped[0])} stopped safely`;
  /* 2026-08-31 REGRESSION: with no branch here, a department whose only work
   * closed `inconclusive` fell through to "not staffed" (nothing else true)
   * or, before the running-filter fix above, silently counted as "in
   * flight" — either way the founder was never told the one true fact: the
   * mission is closed and nobody graded it. */
  if (inconclusive.length) return `${missionLabel(inconclusive[0])} closed inconclusive — not graded`;
  if (csStats && csStats.open > 0) return `${csStats.open} open case${csStats.open === 1 ? "" : "s"} · ${csStats.resolved} resolved`;
  if (running.length) return `${running.length} mission${running.length === 1 ? "" : "s"} in flight`;
  if (lastCompleted) return `${missionLabel(lastCompleted)} complete`;
  // THE-COMPANY.md §12: empty departments are Not staffed — never "Ready to staff".
  return "Not staffed";
}

const UNASSIGNED_ID = "__unassigned__";

/**
 * Case counts for the Customer Operations department, from whichever payload
 * the plane sent.
 *
 * The base44 rollup sends `stats`. The Supabase `case_list` sends `{ cases }`
 * and no stats, and reading `stats?.open ?? 0` off that printed "0 open" for a
 * company with open cases. So:
 *   - `stats` present → it is the source, as before;
 *   - `stats` absent, `cases` an array → open and resolved are counted from
 *     each row's `status` ("open" / "closed"); human_required counts open
 *     cases whose latest draft waits on their approval; critical and
 *     founder_queue are null, because the rows carry no priority;
 *   - neither → null. No payload is not zero cases (§38).
 * Held by test/support-cases-section-says-what-it-knows.test.js.
 */
export function customerOpsStats(customerOps) {
  if (!customerOps || typeof customerOps !== "object") return null;
  const stats = customerOps.stats;
  if (stats && typeof stats === "object") {
    return {
      open: stats.open ?? 0,
      human_required: stats.human_required ?? 0,
      critical: stats.critical ?? 0,
      founder_queue: stats.founder_queue ?? 0,
      resolved: stats.resolved ?? 0,
    };
  }
  if (!Array.isArray(customerOps.cases)) return null;
  const rows = customerOps.cases.filter((c) => c && typeof c === "object");
  const open = rows.filter((c) => c.status === "open");
  return {
    open: open.length,
    human_required: open.filter((c) => c.latest_draft?.approval_state === "pending").length,
    critical: null,
    founder_queue: null,
    resolved: rows.filter((c) => c.status === "closed" || c.status === "resolved").length,
  };
}

/**
 * Department rollup — one derived view per registry entry, plus an explicit
 * `unassigned` bucket for work whose executor maps to no department. Nothing
 * is hidden and nothing is invented: an unstaffed department reports
 * staffed:false, health:null, and its registry suggestions.
 *
 * Invariant (tested): sum(dept.needs_you) + unassigned.needs_you === judgment.count.
 *
 * @param {object} opts
 * @param {object[]} opts.missions
 * @param {Record<string, object[]>} [opts.stepsByMission]
 * @param {object|null} opts.judgment — buildJudgmentQueue output (single truth)
 * @param {object|null} [opts.customerOps] — buildCustomerOpsDepartment output
 * @param {object[]} [opts.registry] — injectable for tests / future dynamic registry
 */
export function buildDepartments({
  missions = [],
  stepsByMission = {},
  judgment = null,
  customerOps = null,
  registry = DEPARTMENT_REGISTRY,
  agents = [],
}) {
  // Hired agent_id → department (intentional org over executor defaults).
  const agentRows = agents || [];
  const agentDept = new Map(
    agentRows
      .filter((a) => a?.id && a.department_id && departmentMeta(a.department_id, registry))
      .map((a) => [a.id, a.department_id]),
  );
  const hiredCountByDept = new Map();
  for (const row of agentRows) {
    if (!row?.id || !row.department_id) continue;
    if (!departmentMeta(row.department_id, registry)) continue;
    hiredCountByDept.set(row.department_id, (hiredCountByDept.get(row.department_id) || 0) + 1);
  }

  // Mission → department attribution (single pass; scale-safe).
  const missionDept = new Map();
  const missionsByDept = new Map();
  const unassignedMissions = [];
  for (const m of missions) {
    const exec = parseExecutor(m.executor);
    const deptId = (m.agent_id && agentDept.get(m.agent_id))
      || departmentForExecutor(exec.id);
    missionDept.set(m.id, deptId || UNASSIGNED_ID);
    if (deptId && departmentMeta(deptId, registry)) {
      if (!missionsByDept.has(deptId)) missionsByDept.set(deptId, []);
      missionsByDept.get(deptId).push({ mission: m, exec });
    } else {
      unassignedMissions.push({ mission: m, exec });
    }
  }

  // Judgment attribution — every item lands in exactly one bucket.
  const judgmentByDept = new Map();
  const unassignedJudgment = [];
  for (const item of judgment?.items || []) {
    let deptId = null;
    if (item.kind === "customer_case") {
      deptId = registry.find((d) => d.runtime_source === "customer_ops")?.id || null;
    } else if (item.department_id) {
      // An objective names its own department, and it may have no mission yet —
      // a NOT STAFFED objective is precisely the case where the department has
      // nothing running. Attributing it here is what makes an empty department
      // say "you asked for this and nobody can do it" instead of staying silent.
      deptId = item.department_id;
    } else if (item.mission_id) {
      const mapped = missionDept.get(item.mission_id);
      deptId = mapped && mapped !== UNASSIGNED_ID ? mapped : null;
    }
    if (deptId && departmentMeta(deptId, registry)) {
      if (!judgmentByDept.has(deptId)) judgmentByDept.set(deptId, []);
      judgmentByDept.get(deptId).push(item);
    } else {
      unassignedJudgment.push(item);
    }
  }

  const departments = registry.map((meta) => {
    const entries = missionsByDept.get(meta.id) || [];
    const deptMissions = entries.map((e) => e.mission);
    const failed = deptMissions.filter((m) => m.status === "failed");
    const stopped = deptMissions.filter((m) => m.status === "refused");
    const completed = deptMissions.filter((m) => m.status === "completed");
    // Closed, but graded neither a success nor a failure — its own bucket,
    // not folded into `running` (TERMINAL now includes it, so it already
    // reads as stopped-moving) and not silently dropped from every count.
    const inconclusive = deptMissions.filter((m) => m.status === "inconclusive");
    const running = deptMissions.filter((m) => !TERMINAL.includes(m.status));
    const judgmentItems = judgmentByDept.get(meta.id) || [];
    const needsYou = judgmentItems.length;

    // Agents = distinct executors with real missions in this department.
    const agentMap = new Map();
    for (const { mission, exec } of entries) {
      const cur = agentMap.get(exec.id) || {
        executor_id: exec.id, name: exec.name, role: exec.role,
        missions_total: 0, missions_active: 0,
      };
      cur.missions_total += 1;
      if (!TERMINAL.includes(mission.status)) cur.missions_active += 1;
      agentMap.set(exec.id, cur);
    }
    const agents = [...agentMap.values()];

    const csStats = meta.runtime_source === "customer_ops"
      ? customerOpsStats(customerOps)
      : null;

    const hasActivity = deptMissions.length > 0 || Boolean(csStats && (csStats.open || csStats.resolved));
    // Staffed means a hired Agent row — never an executor name, a case, or a
    // registry seat. Missions and cases can still fill the headline.
    const staffed = (hiredCountByDept.get(meta.id) || 0) > 0;

    const lastCompleted = completed
      .slice()
      .sort((a, b) => Date.parse(b.closed_at || 0) - Date.parse(a.closed_at || 0))[0] || null;
    const lastActivity = deptMissions
      .map((m) => m.closed_at || m.updated_date || m.created_date)
      .filter(Boolean)
      .sort((a, b) => Date.parse(b) - Date.parse(a))[0] || null;

    const health = deriveDepartmentHealth({
      failed: failed.length,
      stopped: stopped.length,
      needsYou,
      criticalCases: csStats?.critical || 0,
      humanRequired: csStats?.human_required || 0,
      inconclusive: inconclusive.length,
      hasActivity,
    });

    return {
      // Identity (registry — declarative, no state)
      id: meta.id,
      name: meta.name,
      icon: meta.icon,
      accent: meta.accent,
      group: meta.group,
      culture: meta.culture,
      mission: meta.mission,
      // Derived state (Runtime — never stored, never invented)
      staffed,
      agents,
      counts: {
        active: running.length,
        completed: completed.length,
        failed: failed.length,
        stopped: stopped.length,
        inconclusive: inconclusive.length,
        total: deptMissions.length,
      },
      needs_you: needsYou,
      judgment_item_ids: judgmentItems.map((i) => i.id),
      headline: deriveHeadline({ needsYou, failed, stopped, inconclusive, running, lastCompleted, csStats }),
      headline_derived: true,
      health,
      // Null health means no activity, not perfect health — and the source
      // names the formula rather than merely asserting one exists.
      health_source: health ? health.source : null,
      last_activity: lastActivity,
      customer_ops: csStats,
      // Suggestions (registry — for unstaffed departments; never counted as data)
      suggested_roles: meta.suggested_roles || [],
      suggested_integrations: meta.suggested_integrations || [],
      citations: [
        ...deptMissions.slice(0, 10).map((m) => ({ type: "mission", id: m.id })),
        ...(csStats ? [{ type: "department", id: "customer_operations" }] : []),
      ],
    };
  });

  // Groups derive from the registry itself so a custom registry (or a future
  // dynamic one) needs zero core changes: known DEPT_GROUPS keep their label
  // and order, unknown group ids found in registry entries are appended.
  const groupIds = [
    ...Object.keys(DEPT_GROUPS).filter((id) => registry.some((d) => d.group === id)),
    ...[...new Set(registry.map((d) => d.group))].filter((g) => g && !(g in DEPT_GROUPS)),
  ];
  const groups = groupIds.map((id) => {
    const members = departments.filter((d) => d.group === id);
    return {
      id,
      label: DEPT_GROUPS[id] || id,
      department_ids: members.map((d) => d.id),
      staffed_count: members.filter((d) => d.staffed).length,
      needs_you: members.reduce((n, d) => n + d.needs_you, 0),
    };
  });

  return {
    departments,
    groups,
    unassigned: {
      executor_ids: [...new Set(unassignedMissions.map((e) => e.exec.id))],
      mission_count: unassignedMissions.length,
      needs_you: unassignedJudgment.length,
      judgment_item_ids: unassignedJudgment.map((i) => i.id),
    },
    totals: {
      departments: departments.length,
      staffed: departments.filter((d) => d.staffed).length,
      needs_you: departments.reduce((n, d) => n + d.needs_you, 0)
        + unassignedJudgment.length,
    },
  };
}
