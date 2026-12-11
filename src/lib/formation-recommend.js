/**
 * Company formation — recommend an AI org from real connection signals.
 * Proposals are heuristics labeled as such. Hire commits via hire_agent only.
 * Employee ≠ Environment ≠ Tool — keep those layers explicit on every row.
 *
 * First-class SPA copy (2026-08-30, base44 cutover step 1). This is the
 * workforce recommendation engine — the thing that turns a company scan into
 * proposed employees. Its own rule is NO EVIDENCE, NO ROLE (see
 * `rolesFromCompanyMap` below): it does not import `@base44/sdk`, does not
 * touch a Base44 entity shape, and operates only on plain data (a
 * `connection_health` payload, an `Agent[]` array, a stored
 * `sessiontwin.company_map.v1`). It is not plane-specific — the only reason
 * it was on base44 at all was its three internal dependencies:
 *
 *   - `./departments.js`   — this file's sibling copy, migrated with it in
 *     cutover step 1 (both land in src/lib/ together, so this module reads
 *     the department registry from the same plane it now lives on).
 *   - `./execution-environment.js` (via `toolLabelFromExecutor`) — migrated
 *     in cutover step 2; this file was repointed to the sibling copy.
 *   - `./hire-agent.js`    — NOT migrated. `hire-agent.js` is the hire
 *     transaction engine (executeHireTransaction, validateHireInput, machine
 *     claim + control-store + outcome-ownership + machine-tools wiring), not
 *     a presentation constant — see the cutover-step-2 report for why it and
 *     the other "brain" modules (os-brief.js, customer-ops.js, super-agent.js,
 *     founder-orchestrator.js) are staying on base44/shared rather than being
 *     duplicated into src/lib/ for the two flat exports this file reads.
 *
 * The `base44/shared/formation-recommend.js` copy still exists. As of this
 * writing (2026-08-30) `src/pages/Formation.jsx` imports THIS copy —
 * `../lib/formation-recommend.js` — so this is the module a live hire flow
 * actually runs; the base44 copy is now read only by
 * test/formation-recommend.test.js, test/no-evidence-no-role.test.js and
 * test/formation-org-honesty.test.js (none of which import this file — no
 * test in the suite exercises this copy directly, only indirectly via
 * source-text assertions on Formation.jsx and the build). Keep the two in
 * sync until the base44 copy can be removed — WITH ONE NAMED EXCEPTION.
 *
 * One proposal field is deliberately NOT ported: the autonomy-select value
 * named in `HirePanel.jsx`'s "deleted field" comment (removed there and
 * struck from `knowledge-pack.js`, docs/PLAN-EMPLOYEES.md §1). On the base44
 * plane that field is real — `base44/entities/Agent.json` declares the
 * column and tests assert on it. On this plane it is a ghost: the `agents`
 * table carries no such column and `hire_agent` in `workspace/index.ts`
 * never reads it. This port briefly reintroduced it as a producer with no
 * consumer end-to-end — measured and reverted the same day it happened
 * (2026-08-30). Do not re-add it on a future sync pass without first
 * re-measuring whether `hire_agent` reads it; the two copies are meant to
 * differ on this one field, not to drift. Its name is left out of this
 * comment on purpose — same reason `HirePanel.jsx` leaves it out of its own
 * — so a future grep for a live producer does not find prose.
 */
import { DEPARTMENT_REGISTRY, departmentMeta } from "./departments.js";
import { DEFAULT_EXECUTOR_BY_DEPT, resolveExecutorUri } from "../../base44/shared/hire-agent.js";
import { toolLabelFromExecutor } from "./execution-environment.js";
import { NO_RUNNER_LABEL } from "./os-presentation.js";

/** @typedef {"run"|"block"|"off"} RunStatus */

/**
 * THE SEAM THAT WAS DEAD WIRE (fixed 2026-08-29). The live plane stores
 * `understanding.code_context_lines` (register_repo, workspace/index.ts) while
 * every consumer here read `understanding.code_context` — a key that never
 * existed on that plane. `repo_code_context` was therefore ALWAYS null, the
 * `fromRepo` branch in approvedHires never fired, and every hire shipped with
 * digest "formation" instead of the repo evidence the register step had
 * already gathered. Both shapes are accepted now, and a test pins each.
 */
export function repoCodeContextFrom(understanding) {
  const direct = understanding?.code_context || understanding?.understanding?.code_context;
  if (direct?.lines?.length) return direct;
  const lines = Array.isArray(understanding?.code_context_lines)
    ? understanding.code_context_lines
    : Array.isArray(understanding?.understanding?.code_context_lines)
      ? understanding.understanding.code_context_lines
      : null;
  return lines?.length ? { lines, digest: "repo-observed" } : null;
}

const CODE_AREA_MIN_FILES = 3;
const GROWTH_AREA = /^(content|marketing|landing|www|site|blog)(\/|$)/i;
const SUPPORT_AREA = /^(support|help|customers?)(\/|$)/i;
const DATA_AREA = /(^|\/)(migrations|schema|db|database|warehouse)(\/|$)/i;

/**
 * Evidence → role drafts, from a stored company map (scan_result, v1).
 *
 * The rule that carries this function: NO EVIDENCE, NO ROLE. Every draft names
 * the area path it was derived from in `evidence`, and a signal the map did
 * not measure (commits_window null) proposes nothing — unmeasured is not idle
 * (§38). This is what replaces the prototype's hardcoded "We found 6 operating
 * functions": the count is derived, so it is finally allowed to be said.
 *
 * @param {object|null} map sessiontwin.company_map.v1
 * @returns {Array<object>} proposal drafts for buildProposal
 */
export function rolesFromCompanyMap(map, { repo = null } = {}) {
  if (!map || !Array.isArray(map.areas) || !map.areas.length) return [];
  const areas = map.areas;
  const drafts = [];
  const codeAreas = areas
    .filter((a) => a.language && Number(a.files) >= CODE_AREA_MIN_FILES)
    .sort((x, y) => Number(y.files) - Number(x.files));
  const measured = areas.some((a) => a.commits_window !== null && a.commits_window !== undefined);

  if (codeAreas.length) {
    const top = codeAreas[0];
    drafts.push({
      id: "eng-software-engineer",
      display_name: "Software Engineer",
      role_title: "Software Engineer",
      department_id: "engineering",
      primary_mission_goal: repo
        ? `Own delivery quality on ${repo} (${top.language})`
        : `Own delivery quality (${top.language})`,
      why: `The map shows real code: ${codeAreas.length} code area(s), the largest ${top.path} (${top.files} files, ${top.language}).`,
      evidence: `Detected from scan: ${codeAreas.slice(0, 3).map((a) => `${a.path} — ${a.files} files, ${a.language}`).join(" · ")}.`,
      signals: { map: true, code: true },
    });

    const anyTests = codeAreas.some((a) => a.tests);
    const anyCi = areas.some((a) => a.ci);
    if (!anyTests || !anyCi) {
      drafts.push({
        id: "eng-qa-engineer",
        display_name: "QA Engineer",
        role_title: "QA Engineer",
        department_id: "engineering",
        primary_mission_goal: !anyTests
          ? "Stand up a test suite for the untested code areas"
          : "Keep the suite green and wire it into CI",
        why: !anyTests
          ? "Code areas exist and none of them carries tests."
          : "Tests exist but no CI workflow runs them.",
        evidence: !anyTests
          ? `Detected from scan: no test files in ${codeAreas.map((a) => a.path).join(", ")}.`
          : "Detected from scan: tests present, no .github/workflows area.",
        signals: { map: true, qa: true },
        // Born with its first standing instruction (Stage 2).
        schedule: { goal: "Run the test suite and fix any reds", weekday: null, hour: 9, minute: 0 },
      });
    }

    if (measured) {
      const docsAreas = areas.filter((a) => a.docs && a.path !== ".");
      const codeActive = codeAreas.some((a) => Number(a.commits_window) > 0);
      const docsDormant = docsAreas.length
        && docsAreas.every((a) => a.commits_window === 0);
      if (codeActive && docsDormant) {
        drafts.push({
          id: "content-technical-writer",
          display_name: "Technical Writer",
          role_title: "Technical Writer",
          department_id: "content",
          primary_mission_goal: "Bring the documentation back in step with the code",
          why: "The code moved this window and the docs did not.",
          evidence: `Detected from scan: ${docsAreas.map((a) => a.path).join(", ")} at 0 commits in window while code areas are active.`,
          signals: { map: true, docs: true },
        });
      }
    }
  }

  const growthArea = areas.find((a) => GROWTH_AREA.test(a.path));
  if (growthArea) {
    drafts.push({
      id: "marketing-growth",
      display_name: "Growth",
      role_title: "Growth Strategist",
      department_id: "marketing",
      primary_mission_goal: `Own the ${growthArea.path} surface and its reach`,
      why: `A marketing surface lives in the repo: ${growthArea.path}.`,
      evidence: `Detected from scan: ${growthArea.path} — ${growthArea.files} files.`,
      signals: { map: true, growth: true },
    });
  }

  const supportArea = areas.find((a) => SUPPORT_AREA.test(a.path));
  if (supportArea) {
    drafts.push({
      id: "cs-customer-operations",
      display_name: "Customer Operations",
      role_title: "Customer Operations",
      department_id: "cs",
      primary_mission_goal: "Work the support surface the repo already carries",
      why: `A support surface lives in the repo: ${supportArea.path}.`,
      evidence: `Detected from scan: ${supportArea.path} — ${supportArea.files} files.`,
      signals: { map: true, cs: true },
    });
  }

  const dataArea = areas.find((a) => DATA_AREA.test(a.path) || a.language === "sql");
  if (dataArea) {
    drafts.push({
      id: "analytics-data-engineer",
      display_name: "Data Engineer",
      role_title: "Data Engineer",
      department_id: "analytics",
      primary_mission_goal: "Own the schema and its migrations",
      why: `Schema work lives in the repo: ${dataArea.path}.`,
      evidence: `Detected from scan: ${dataArea.path} — ${dataArea.files} files${dataArea.language === "sql" ? ", sql" : ""}.`,
      signals: { map: true, data: true },
    });
  }

  return drafts;
}

/**
 * @param {object|null|undefined} health connection_health payload
 * @param {object[]} [existingAgents] Agent rows already in the workspace
 * @param {object} [opts]
 * @param {string} [opts.companyName]
 * @param {string|null} [opts.defaultRepo] owner/name when one repo is registered
 * @param {object|null} [opts.repoUnderstanding] Repository.understanding / observed fields
 * @param {object|null} [opts.companyMap] stored scan map (sessiontwin.company_map.v1) — when
 *   present, evidence-derived roles replace the connector-keyed ones that share an id
 */
export function recommendFormationOrg(health, existingAgents = [], opts = {}) {
  const w = health?.workspace || {};
  const company = String(opts.companyName || "your company").trim() || "your company";
  const defaultRepo = opts.defaultRepo ? String(opts.defaultRepo).trim() : null;
  const understanding = opts.repoUnderstanding || null;
  const observedBits = [];
  if (understanding?.language) observedBits.push(`language ${understanding.language}`);
  if (understanding?.framework) observedBits.push(`framework ${understanding.framework}`);
  if (understanding?.package_manager) observedBits.push(understanding.package_manager);
  if (understanding?.has_tests === true) observedBits.push("tests observed");
  else if (understanding?.has_tests === false) observedBits.push("no tests observed");
  const observedEvidence = observedBits.length
    ? `Observed from ${defaultRepo}: ${observedBits.join(", ")}.`
    : (defaultRepo ? `Registered: ${defaultRepo} (stack unknown until observe completes).` : null);
  const hiredKeys = new Set(
    (existingAgents || [])
      .filter((a) => a && (a.hire_phase === "ready" || !a.hire_phase))
      .map((a) => `${String(a.department_id || "").toLowerCase()}::${String(a.role_title || a.role || "").toLowerCase()}`),
  );

  /** @type {ReturnType<typeof buildProposal>[]} */
  const proposals = [];

  /* Evidence first (Stage 4): a stored company map produces roles that carry
   * their own why + the area path they were derived from. A map-derived id
   * supersedes the connector-keyed proposal of the same id — the connector
   * version knows a repo EXISTS; the map version knows what is IN it. */
  const mapDrafts = rolesFromCompanyMap(opts.companyMap || null, { repo: defaultRepo });
  const mapIds = new Set(mapDrafts.map((d) => d.id));
  for (const draft of mapDrafts) {
    const enriched = { ...draft };
    if (draft.department_id === "engineering") {
      enriched.executor_uri = w.cli_linked ? "cli://claude-code" : resolveExecutorUri("engineering");
      enriched.env_label = w.cli_linked ? "Linked machine" : "Not assigned";
      enriched.repo = defaultRepo;
      enriched.repo_code_context = repoCodeContextFrom(understanding);
    } else {
      enriched.executor_uri = resolveExecutorUri(draft.department_id);
      enriched.env_label = "Not assigned";
    }
    proposals.push(buildProposal(enriched, w, hiredKeys));
  }

  // Always propose a judgment layer — Company OS coordinates; does not invent work.
  // Role title only: a first name here would look like a hired person.
  proposals.push(buildProposal({
    id: "ops-chief-of-staff",
    display_name: "Chief of Staff",
    role_title: "Chief of Staff",
    department_id: "ceo",
    primary_mission_goal: "Surface founder decisions from Runtime — Morning Brief and Approvals",
    executor_uri: resolveExecutorUri("ceo"),
    why: "Every company needs a judgment layer. This role surfaces decisions — it does not invent work.",
    evidence: "Derived from product architecture: Company OS + Approvals queue. Proposal only — not hired.",
    // agent://secretary has no runner (see NO_RUNNER_LABEL) — never claim SessionTwin executes it.
    env_label: NO_RUNNER_LABEL,
    signals: { always: true },
  }, w, hiredKeys));

  if (!mapIds.has("eng-software-engineer")
    && (w.github_connected || w.repos_registered > 0 || w.cli_linked)) {
    const engGoal = defaultRepo
      ? (understanding?.framework
        ? `Own delivery quality on ${defaultRepo} (${understanding.framework}${understanding.language ? ` · ${understanding.language}` : ""})`
        : `Own delivery quality on ${defaultRepo}`)
      : "Own core product delivery on the linked machine";
    proposals.push(buildProposal({
      id: "eng-software-engineer",
      display_name: "Software Engineer",
      role_title: "Software Engineer",
      department_id: "engineering",
      primary_mission_goal: engGoal,
      executor_uri: w.cli_linked ? "cli://claude-code" : resolveExecutorUri("engineering"),
      why: w.repos_registered > 0
        ? (observedBits.length
          ? `Repository observed — Engineering can operate against ${observedBits.join(", ")}.`
          : "Repositories are registered — Engineering can operate against real code.")
        : w.cli_linked
          ? "CLI is linked — Engineering can run on your machine once a repo is registered."
          : "GitHub is connected — register a repo to unlock git-routed work.",
      evidence: [
        w.cli_linked ? "Detected: CLI linked" : "Missing: CLI link",
        w.github_connected ? `Detected: GitHub${w.github_login ? ` @${w.github_login}` : ""}` : "Missing: GitHub",
        w.repos_registered > 0 ? `Detected: ${w.repos_registered} repo(s)` : "Missing: registered repos",
        observedEvidence,
      ].filter(Boolean).join(" · "),
      env_label: w.cli_linked ? "Linked machine" : "Not assigned",
      repo: defaultRepo,
      repo_code_context: repoCodeContextFrom(understanding),
      signals: { cli: w.cli_linked, github: w.github_connected, repos: w.repos_registered > 0 },
    }, w, hiredKeys));
  }

  if (!mapIds.has("cs-customer-operations") && w.gmail_connected) {
    proposals.push(buildProposal({
      id: "cs-customer-operations",
      display_name: "Customer Operations",
      role_title: "Customer Operations",
      department_id: "cs",
      primary_mission_goal: "Triage unresolved customer conversations from the connected inbox",
      executor_uri: resolveExecutorUri("cs"),
      why: "Gmail is connected — Customer Operations can work from real inbox evidence.",
      evidence: `Detected: Gmail${w.gmail_address ? ` · ${w.gmail_address}` : ""}. Proposal only — not hired.`,
      // agent://email has no runner (see NO_RUNNER_LABEL) — never claim SessionTwin executes it.
      env_label: NO_RUNNER_LABEL,
      signals: { gmail: true },
    }, w, hiredKeys));
  } else if (!mapIds.has("cs-customer-operations")) {
    // Recommend but not default-approved — unknown until inbox connects.
    proposals.push(buildProposal({
      id: "cs-customer-operations",
      display_name: "Customer Operations",
      role_title: "Customer Operations",
      department_id: "cs",
      primary_mission_goal: "Review unresolved conversations once an inbox is connected",
      executor_uri: resolveExecutorUri("cs"),
      why: "Customer coverage is unknown until Gmail is connected. Proposal only.",
      evidence: "Unknown: no MailConnection for this workspace. Proposal only — not hired.",
      env_label: "Not assigned",
      default_approved: false,
      signals: { gmail: false },
    }, w, hiredKeys));
  }

  // Growth / content stay proposals when no product connector exists — unless
  // the map already proposed a growth surface with real evidence (review
  // 2026-08-29: two growth cards side by side, one evidenced, one not).
  if (!mapIds.has("marketing-growth")) proposals.push(buildProposal({
    id: "growth-operator",
    display_name: "Growth Operator",
    role_title: "Growth Operator",
    department_id: "growth",
    primary_mission_goal: "Analyze acquisition signals once measurement exists",
    executor_uri: resolveExecutorUri("growth"),
    why: "Growth is inferred only when measurement tools exist — blocked in product today.",
    evidence: "Unavailable: Analytics connector not in product.",
    env_label: "Not assigned",
    default_approved: false,
    product_blocked: true,
    signals: {},
  }, w, hiredKeys));

  const sorted = proposals.sort((a, b) => {
    const order = { run: 0, block: 1, off: 2 };
    const d = order[a.run_status] - order[b.run_status];
    if (d) return d;
    return a.department_id.localeCompare(b.department_id) || a.display_name.localeCompare(b.display_name);
  });

  const functions = new Set(sorted.map((p) => p.department_id));
  return {
    company,
    headline: `Recommended roles for ${company} — proposals, not a live org.`,
    lead: "Empty departments stay Not staffed until you hire. Approve a role before it exists.",
    function_count: functions.size,
    proposals: sorted,
  };
}

/**
 * @param {object} draft
 * @param {object} w workspace health slice
 * @param {Set<string>} hiredKeys
 */
function buildProposal(draft, w, hiredKeys) {
  const meta = departmentMeta(draft.department_id) || DEPARTMENT_REGISTRY.find((d) => d.id === draft.department_id);
  const executor_uri = draft.executor_uri || DEFAULT_EXECUTOR_BY_DEPT[draft.department_id] || "agent://worker";
  const tool = toolLabelFromExecutor(executor_uri) || executor_uri;
  const key = `${draft.department_id}::${String(draft.role_title).toLowerCase()}`;
  const already_hired = hiredKeys.has(key);
  const run_status = deriveRunStatus(draft, w);
  const approved = already_hired
    ? true
    : draft.default_approved === false
      ? false
      : run_status === "run";

  return {
    id: draft.id,
    display_name: draft.display_name,
    role_title: draft.role_title,
    department_id: draft.department_id,
    department_name: meta?.name || draft.department_id,
    primary_mission_goal: draft.primary_mission_goal,
    // One formation person per department → default lead; founder can remove.
    outcome_owner: draft.outcome_owner === false ? false : true,
    executor_uri,
    tool,
    env_label: draft.env_label || "Not assigned",
    why: draft.why,
    evidence: draft.evidence,
    run_status,
    run_label: runLabel(run_status),
    approved,
    already_hired,
    product_blocked: Boolean(draft.product_blocked),
    proposal: !already_hired,
    repo: draft.repo || null,
    repo_code_context: draft.repo_code_context || null,
    hire_request_id: `formation:${draft.id}`,
    signals: draft.signals || {},
    // Stage 2 marriage: a role may be born with its first standing
    // instruction. Carried verbatim; created via schedule_create on hire.
    schedule: draft.schedule || null,
  };
}

/**
 * @param {object} draft
 * @param {object} w
 * @returns {RunStatus}
 */
/** The wire vocabulary `morning` will accept. See `morning/lib/run.js:1435`. */
function executorCanRun(draft) {
  const uri = draft.executor_uri || DEFAULT_EXECUTOR_BY_DEPT[draft.department_id] || "agent://worker";
  return String(uri).startsWith("cli://");
}

function deriveRunStatus(draft, w) {
  if (draft.product_blocked) return "block";

  /* A role can only "run today" if something will accept its executor.
   * `morning/lib/run.js:1435` refuses any executorUri that is not `cli://…`
   * outright — "unsupported executorUri … must be cli://…" — before it writes
   * anything. So `agent://secretary` (ceo), `agent://procurement` (operations)
   * and `agent://email` (cs) cannot run, whatever their signals say.
   *
   * Measured 2026-09-04: this function returned "run" unconditionally for ceo
   * and operations with no signal check at all, and `runLabel` renders that as
   * "Can run today" on the shipped /formation route. Three of its four "run"
   * paths named a role the runtime refuses. The Chief of Staff proposal even
   * carries `evidence: "Proposal only — not hired."` while being labelled
   * runnable and arriving pre-approved.
   *
   * Deriving the gate from the executor rather than from a hand-kept list of
   * department ids is the repair: a list drifts the moment a department's
   * default executor changes, and nothing would say so.
   *
   * THIS FILE IS THE ONE THE PAGE IMPORTS. The same repair landed first in
   * `base44/shared/formation-recommend.js` and was reported as shipped; an
   * audit on 2026-09-04 found `src/pages/Formation.jsx:9` imports THIS copy,
   * so the badge on the live route was unchanged for the whole day the fix was
   * believed to be in. Two copies of one rule is the standing hazard here:
   * change one, grep for the other. */
  /* "off", not "block". The two labels are not interchangeable and this file
   * says so a few lines down: "Blocked in product" is reserved for what the
   * product genuinely refuses to run, and `product_blocked` — checked at the
   * top of this function, before this line — is what carries that. An executor
   * nothing will accept is not a refusal by the product; it is a role whose
   * tool is not connected, which is exactly what "Not connected" means.
   *
   * Measured 2026-09-05, before the change: ops-chief-of-staff and
   * cs-customer-operations both read "Blocked in product" with
   * product_blocked=false, while Formation.jsx keys its Approve button off
   * product_blocked — so the founder read a refusal on a card whose Approve
   * button was live, and the hire door accepted it. growth-operator reads the
   * same words and earns them: its own product_blocked is true.
   *
   * The gate itself is unchanged. A role whose executor the runtime refuses
   * still cannot be approved and still cannot run; it now says which of the
   * two things is wrong with it. */
  if (!executorCanRun(draft)) return "off";

  if (draft.department_id === "ceo" || draft.department_id === "operations") return "run";
  if (draft.department_id === "engineering") {
    if (w.cli_linked && (w.repos_registered > 0 || w.github_connected)) return "run";
    if (w.cli_linked || w.github_connected) return "off";
    return "off";
  }
  if (draft.department_id === "cs") {
    return w.gmail_connected ? "run" : "off";
  }
  /* Map-derived departments (review 2026-08-29): nothing in the product
   * BLOCKS a writer or a growth strategist — their tools are simply not
   * connected yet. "Not connected" is the honest label; "Blocked in product"
   * is reserved for what the product genuinely refuses to run. */
  if (["marketing", "content", "analytics"].includes(draft.department_id)) {
    return "off";
  }
  return "block";
}

/** @param {RunStatus} s */
export function runLabel(s) {
  return ({
    run: "Can run today",
    block: "Blocked in product",
    off: "Not connected",
  })[s] || s;
}

/**
 * Map approved proposals to hire_agent payloads.
 * @param {object[]} proposals
 */
export function approvedHires(proposals) {
  return (proposals || [])
    .filter((p) => p.approved && !p.already_hired && !p.product_blocked)
    .map((p) => {
      const fromRepo = p.repo_code_context?.lines?.length
        ? p.repo_code_context.lines.slice(0, 20)
        : [];
      const lines = [
        `- Primary mission — ${String(p.primary_mission_goal).slice(0, 200)}`,
        `- Role — ${p.display_name} · ${p.role_title}`,
        `- Department — ${p.department_id}`,
        `- Using — ${p.tool}`,
        `- Runs on — ${p.env_label}`,
        ...(p.repo ? [`- Repository — ${p.repo}`] : []),
        ...fromRepo.filter((l) => !String(l).startsWith("- Repository —")),
      ].slice(0, 30);
      return {
        display_name: p.display_name,
        role_title: p.role_title,
        ...(p.schedule ? { schedule: p.schedule } : {}),
        department_id: p.department_id,
        primary_mission_goal: p.primary_mission_goal,
        executor_uri: p.executor_uri,
        hire_request_id: p.hire_request_id,
        outcome_owner: p.outcome_owner === true,
        ...(p.repo ? { repo: p.repo } : {}),
        code_context: {
          digest: fromRepo.length ? (p.repo_code_context.digest || "repo-observed") : "formation",
          lines,
          shown: lines.length,
          node_count: lines.length,
        },
      };
    });
}
