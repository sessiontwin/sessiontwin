/**
 * Company OS rollup — deterministic views over Mission / Step / Approval / Verdict.
 * No LLM. Fields marked `derived: true` are UI estimates, not runtime facts.
 */
import { precedent, twinProfile, TERMINAL } from "./twin.js";
/* One list of the states an objective stops at, imported rather than restated.
 * `super-agent.js` imports nothing from here, so this is a one-way edge. */
import { OBJECTIVE_TERMINAL } from "./super-agent.js";
import { describePolicy } from "./policy.js";
import { isFounderBlockingApproval } from "./founder-orchestrator.js";
import {
  buildCustomerOpsDepartment,
  customerOpsBriefLines,
} from "./customer-ops.js";
import {
  parseExecutor,
  departmentForExecutor,
  agentActivity,
  buildDepartments,
} from "./departments.js";
import {
  mergeAgentsIntoTeam,
  mergeAgentsIntoDepartments,
  isHireReadyForTeam,
  isHireCharterMission,
} from "./hire-agent.js";
import {
  machineMissionUiState,
  missionRunState,
  missionIsRunning,
  RUN_STATE,
  RUN_STATE_LABEL,
} from "./machine-claim.js";
import { publicEnvironment, environmentPresence, isCliExecutor } from "./execution-environment.js";
import { publicObjective } from "./public-sanitize.js";
import { brainView } from "./company-brain.js";
import { brainOptionsForObjective } from "./brain-judgment.js";
import { LEDGER_BINDING_CHECK_ID } from "./ledger-binding.js";
/* The company's single metric, derived from the same rows this file already
 * reads. `vuh.js` imports three primitives back out of here — `missionVerdict`,
 * `runtimeSnapshotFromSteps`, `verifiedHoursFromMissions` — so it grades a
 * mission exactly the way the founder's pill does instead of keeping a second
 * opinion. Neither side touches the other at module-evaluation time, so the
 * cycle never resolves a binding in its temporal dead zone; `vuh.test.js` loads
 * the pair in both orders to keep that true. */
import { buildVUH } from "./vuh.js";

export { TERMINAL };
// Executor identity lives in departments.js (organizational layer); re-export
// so existing consumers keep one import path.
export { parseExecutor, EXECUTOR_ROLES } from "./departments.js";

/** Canonical brief schema — all surfaces (OS, email, MCP, messaging) consume this object. */
export const BRIEF_SCHEMA = "sessiontwin.brief.v1";

/** Intelligence hierarchy — cognitive compression tiers. */
export const BRIEF_TIERS = [
  "critical",
  "needs_founder",
  "important",
  "handled",
  "informational",
];

/** Founder-declared company priorities (Workspace.founder_priorities). */
export const FOUNDER_PRIORITY_OPTIONS = [
  "revenue",
  "growth",
  "product",
  "engineering",
  "customer_retention",
  "fundraising",
  "hiring",
  "cash_runway",
  "security",
  "speed",
];

export const FOUNDER_PRIORITY_LABELS = {
  revenue: "Revenue",
  growth: "Growth",
  product: "Product",
  engineering: "Engineering",
  customer_retention: "Customer retention",
  fundraising: "Fundraising",
  hiring: "Hiring",
  cash_runway: "Cash runway",
  security: "Security",
  speed: "Speed",
};

const PRIORITY_HINTS = {
  revenue: ["revenue", "billing", "payment", "invoice", "mrr", "arr"],
  growth: ["growth", "campaign", "acquisition", "marketing", "pipeline", "deal"],
  product: ["product", "feature", "roadmap", "launch"],
  engineering: ["engineering", "deploy", "auth", "migration", "cli://", "claude", "codex", "cursor", "verify"],
  customer_retention: ["customer", "churn", "support", "case", "vip", "human required"],
  fundraising: ["fundrais", "investor", "runway"],
  hiring: ["hire", "hiring", "recruit"],
  cash_runway: ["runway", "spend", "budget", "cash"],
  security: ["security", "policy", "blocked", "refuse", "risk"],
  speed: ["blocker", "blocked", "waiting", "urgent", "critical"],
};

/**
 * @param {string} haystack
 * @param {string[]} priorities
 */
export function priorityRankBoost(haystack, priorities = []) {
  const text = String(haystack || "").toLowerCase();
  if (!text || !priorities?.length) return 0;
  let boost = 0;
  for (let i = 0; i < priorities.length; i++) {
    const key = priorities[i];
    const hints = PRIORITY_HINTS[key] || [key];
    if (hints.some((h) => text.includes(h))) {
      boost += Math.max(1, priorities.length - i);
    }
  }
  return boost;
}

/**
 * Frame a judgment item for founder decision UX — never invents options/evidence.
 * @param {object} item
 * @param {object[]} [memory]
 */
export function frameFounderDecision(item, memory = []) {
  const twin = item.twin || {};
  const memHit = memory.find((m) =>
    m.confident && item.pattern && String(m.title || "").toLowerCase().includes("auto-appl"));
  const patternMem = twin.confident && twin.agreed
    ? {
        text: `You approved this class of decision ${twin.agreed} time${twin.agreed === 1 ? "" : "s"} previously.`,
        source: "organization_memory",
        citations: item.citations || [],
      }
    : (memHit ? {
        text: memHit.description || memHit.title,
        source: "organization_memory",
        citations: memHit.citations || [],
      } : null);

  const ifNothing = item.kind === "approval"
    ? "Runtime stays gated — the mission cannot proceed past this payment gate."
    : item.kind === "customer_case"
      ? "The customer case remains open until someone responds."
      : item.kind === "objective"
        // Stated plainly rather than softened: a blocked objective does not
        // decay into a partial result, and nothing else in the system will pick
        // it up. The Super Agent has already used every move it is allowed.
        ? "The objective stays blocked. No mission will be created and no work will happen until you act."
        : "Unknown — insufficient evidence.";

  const brainOpts = Array.isArray(item.brain_options) ? item.brain_options : [];

  return {
    what: item.title,
    why: item.summary || null,
    options: item.options?.length
      ? item.options
      : (brainOpts.length
        ? brainOpts.map((o) => o.label)
        : (item.kind === "customer_case"
        ? ["review", "delegate", "discuss"]
        : item.kind === "objective"
          // Not approve/reject: there is no pending request to grant. The
          // objective is stopped, and these are the moves that actually unstick
          // one. Offering "approve" would imply a button that does nothing.
          ? ["staff_it", "clarify", "reassign", "cancel"]
          : ["approve", "reject", "modify", "delegate", "discuss"])),
    recommend: twin.confident ? twin.answer : null,
    recommend_reason: twin.reason || null,
    if_nothing: ifNothing,
    evidence: {
      citations: item.citations || [],
      step_count: item.evidence?.step_count ?? null,
      runtime_snapshot: item.evidence?.runtime_snapshot || null,
      customer: item.evidence?.customer || null,
    },
    memory: patternMem,
  };
}

/**
 * Deep link into Company OS for a brief/judgment item.
 * @param {object} item
 */
export function briefItemHref(item) {
  if (!item) return { section: "brief" };
  // A blocked objective is a decision, so it deep-links into "Needs You" — the
  // section the founder already opens for everything else in this queue. No new
  // section, no new view: the point of the fourth feed was to avoid a second
  // place to look, and inventing `section: "objectives"` here would have put one
  // back.
  if (item.kind === "objective" || item.objective_id) {
    return { section: "decisions", objective_id: item.objective_id || null };
  }
  if (item.kind === "customer_case" || item.case_id) {
    return { section: "customers", case_id: item.case_id || null };
  }
  if (item.kind === "approval" || item.approval_id) {
    return {
      section: "decisions",
      approval_id: item.approval_id || null,
      mission_id: item.mission_id || null,
    };
  }
  if (item.mission_id) {
    return { section: "mission", mission_id: item.mission_id };
  }
  return { section: "brief" };
}

/**
 * Build cognitively compressed brief items from Runtime-derived inputs only.
 * @param {object} opts
 */
export function buildBriefSpine({
  highlights = [],
  judgment = null,
  customerOps = null,
  memory = [],
  priorities = [],
}) {
  const items = [];

  for (const j of judgment?.items || []) {
    const tier = (j.risk === "high" || j.priority === 0) ? "critical" : "needs_founder";
    const marker = tier === "critical" ? "critical" : "needs_founder";
    const hay = `${j.title} ${j.summary || ""} ${j.kind}`;
    items.push({
      id: j.id,
      tier,
      marker,
      department: j.kind === "customer_case"
        ? "Customer Operations"
        : (j.kind === "objective" ? "Objectives" : "Runtime"),
      title: j.title,
      body: j.summary || "Requires founder judgment.",
      kind: j.kind,
      approval_id: j.approval_id || null,
      mission_id: j.mission_id || null,
      case_id: j.case_id || null,
      objective_id: j.objective_id || null,
      href: briefItemHref(j),
      decision: frameFounderDecision(j, memory),
      priority_boost: priorityRankBoost(hay, priorities),
      citations: j.citations || [],
      evidence_ok: Boolean(j.citations?.length || j.evidence?.step_count || j.case_id || j.approval_id),
    });
  }

  const coStats = customerOps?.stats || {};
  if (coStats.human_required > 0 && !(judgment?.items || []).some((i) => i.kind === "customer_case")) {
    items.push({
      id: "customer_ops:human_required",
      tier: "needs_founder",
      marker: "needs_founder",
      department: "Customer Operations",
      title: `${coStats.human_required} customer case(s) need a human response`,
      body: "Escalated from Customer Operations — not a generic support flood.",
      kind: "customer_ops",
      href: { section: "customers" },
      priority_boost: priorityRankBoost("customer human required churn", priorities),
      citations: [{ type: "customer_ops", field: "human_required" }],
      evidence_ok: true,
    });
  }

  for (const h of highlights) {
    if (items.some((i) => i.mission_id && i.mission_id === h.mission_id)) continue;
    // These tiers are read as English on the morning screen: `handled` renders
    // "Handled overnight" in green, `informational` renders "Still running".
    // Both were assigned from `h.status` alone, so a completion nobody graded
    // landed under "Handled overnight" and an abandoned mission landed under
    // "Still running". The highlight now carries the grader's answer
    // (`verified`) and the one run derivation (`run_state`); this reads those,
    // falling back to status only for a caller that hand-built highlights.
    const isFail = h.status === "failed" || h.label === "FAIL" || h.verified === false;
    const isStop = h.status === "refused";
    const isDone = h.status === "completed" && h.verified === true;
    // A completion no independent grader signed is not "handled". It is the one
    // thing on this screen the founder still has to look at themselves (§38).
    const isUngraded = h.status === "completed" && h.verified !== true;
    const isRun = h.run_state !== undefined
      ? (h.run_state === RUN_STATE.WORKING || h.run_state === RUN_STATE.STARTING)
      : (h.status === "running" || h.status === "verifying" || h.status === "awaiting_approval");
    const isOpen = !TERMINAL.includes(h.status);
    let tier = "informational";
    let marker = "info";
    if (isFail) { tier = "important"; marker = "danger"; }
    else if (isStop) { tier = "important"; marker = "warn"; }
    else if (isDone) { tier = "handled"; marker = "success"; }
    else if (isUngraded) { tier = "important"; marker = "warn"; }
    else if (isRun) { tier = "informational"; marker = "info"; }
    // Open, nobody on shift: not "Still running". Surfaced in amber as its own
    // problem rather than filed under a heading claiming work is happening.
    else if (isOpen) { tier = "important"; marker = "warn"; }

    // Prefer showing handled + important; skip pure noise beyond a soft cap later.
    const hay = `${h.title} ${h.description} ${h.executor}`;
    const evidenceOk = Boolean(h.citations?.length || h.runtime_snapshot || h.step_count);
    items.push({
      id: `mission:${h.mission_id}`,
      tier,
      marker,
      department: h.executor || "Operations",
      title: h.title,
      body: evidenceOk
        ? (h.description || `${h.executor} · ${h.status}`)
        : "Unknown — insufficient evidence.",
      kind: "mission",
      mission_id: h.mission_id,
      href: { section: "mission", mission_id: h.mission_id },
      priority_boost: priorityRankBoost(hay, priorities),
      citations: h.citations || [{ type: "mission", id: h.mission_id }],
      evidence_ok: evidenceOk,
      status: h.status,
      label: h.label,
    });
  }

  const tierRank = Object.fromEntries(BRIEF_TIERS.map((t, i) => [t, i]));
  items.sort((a, b) => {
    const td = (tierRank[a.tier] ?? 9) - (tierRank[b.tier] ?? 9);
    if (td) return td;
    if (b.priority_boost !== a.priority_boost) return b.priority_boost - a.priority_boost;
    return String(a.id).localeCompare(String(b.id));
  });

  // Cognitive compression — founder never sees the whole company.
  const kept = [];
  const caps = { critical: 8, needs_founder: 8, important: 6, handled: 5, informational: 3 };
  const used = { critical: 0, needs_founder: 0, important: 0, handled: 0, informational: 0 };
  for (const item of items) {
    if ((used[item.tier] || 0) >= (caps[item.tier] || 0)) continue;
    used[item.tier] = (used[item.tier] || 0) + 1;
    kept.push(item);
  }
  return kept;
}

/**
 * Deterministic founder attention estimate (minutes). Derived, not a fact.
 * @param {object[]} spine
 * @param {number} judgmentCount
 */
export function estimateFounderAttentionMinutes(spine = [], judgmentCount = 0) {
  const tiers = { critical: 0, needs_founder: 0, important: 0 };
  let mins = 0;
  for (const item of spine) {
    if (item.tier === "critical") { mins += 4; tiers.critical++; }
    else if (item.tier === "needs_founder") { mins += 3; tiers.needs_founder++; }
    else if (item.tier === "important") { mins += 1; tiers.important++; }
  }
  if (judgmentCount > 0 && mins < 3) mins = 3;
  const minutes = Math.min(45, mins);
  return {
    minutes,
    derived: true,
    /* THE RULE THAT PRODUCED THE NUMBER, NAMED — because without it this is a
     * status→number lookup table rendered as a measurement of a human's time,
     * which is exactly the shape `honest-display.js` says was removed from
     * `missionConfidence` and `missionProgress` as fabrication. Its own words:
     * *"A `<field>_derived: true` flag is NOT a source, and never was."* This
     * was the only metric in the payload with no `*_source` beside it —
     * `confidence_source`, `progress_source`, `health_source`, `eta_source` and
     * `recommendation_source` all exist.
     *
     * Nobody timed a founder, so the honest thing to publish is the arithmetic
     * and the counts it summed. A reader can then see that "12 minutes" means
     * "three items, weighted", and disbelieve the minutes while still trusting
     * the three. */
    minutes_source: {
      kind: "weighted_item_count",
      rule: "critical×4 + needs_founder×3 + important×1, floored at 3 when anything needs you, capped at 45",
      tiers,
      items: spine.length,
      judgment_count: judgmentCount,
      measured: false,
      why: "No founder has been timed. This is arithmetic over the judgment queue, not an observation.",
    },
    label: mins <= 0 ? "Nothing needs you" : `~${minutes} min`,
  };
}

/**
 * SMS / email / push — same canonical text every surface renders.
 * @param {object} opts
 */
export function buildBriefMessage({
  workspaceName,
  spine = [],
  judgmentCount = 0,
  attention = null,
  incomplete = false,
}) {
  const company = workspaceName || "Your company";
  const lines = [];
  lines.push(`Good morning. ${company} moved forward overnight.`);
  lines.push("");

  const show = spine.filter((i) =>
    ["critical", "needs_founder", "important", "handled"].includes(i.tier));
  for (const item of show.slice(0, 8)) {
    const icon = item.marker === "success" || item.tier === "handled" ? "🟢"
      : (item.marker === "danger" || item.tier === "critical") ? "🔴"
        : (item.marker === "warn" || item.tier === "needs_founder" || item.tier === "important") ? "🟠"
          : "🟢";
    const dept = item.department ? `${item.department}: ` : "";
    const title = item.evidence_ok
      ? item.title
      : `${item.title} — Unknown — insufficient evidence.`;
    lines.push(`${icon} ${dept}${title}`.replace(/\s+/g, " ").trim());
  }

  if (!show.length) {
    lines.push("No Runtime-backed activity in this window.");
  }

  lines.push("");
  if (judgmentCount > 0) {
    lines.push(`You need to make ${judgmentCount} decision${judgmentCount === 1 ? "" : "s"}.`);
  } else {
    lines.push("No founder decisions waiting.");
  }
  if (attention?.minutes > 0) {
    lines.push(`Estimated founder attention today: ${attention.minutes} minutes.`);
  }
  if (incomplete) {
    lines.push("");
    lines.push("Note: some workspace data may be truncated — treat incomplete areas as Unknown.");
  }

  return {
    text: lines.join("\n"),
    lines,
    schema: BRIEF_SCHEMA,
  };
}

/** @param {object} mission */
export function missionDurationHours(mission) {
  const start = mission.created_date ? Date.parse(mission.created_date) : NaN;
  const end = mission.closed_at ? Date.parse(mission.closed_at) : NaN;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  return Math.round((end - start) / 360000) / 10;
}

/**
 * The word for an outcome nobody independently graded — THE-COMPANY.md §38.
 * "Unverified means: UNVERIFIED." One spelling, exported, so no surface can
 * invent a second one.
 */
export const UNVERIFIED = "UNVERIFIED";

/** The word for an open mission no worker holds. §38's register, not "RUN". */
export const NO_WORKER = "NO WORKER";

/* THE ONE RUN DERIVATION, re-exported rather than defined.
 *
 * It moved to `machine-claim.js` — beside the lease it reads — the day the
 * employee card was found saying `running` about a workspace whose every
 * Environment was offline. `hire-agent.js` builds that card and this file
 * imports `hire-agent.js`, so the derivation could not live here and still be
 * reachable from there without a cycle. Every existing import path is
 * unchanged; there is still exactly one function. */
export { missionRunState, missionIsRunning, RUN_STATE, RUN_STATE_LABEL } from "./machine-claim.js";

/**
 * Did anything OTHER THAN THE WORKER say this mission worked? — §38, §19.
 *
 * `status === "completed"` is the worker's own report. The product's whole
 * thesis is that the actor does not grade its own work, so that field can never
 * be the thing that prints PASS. Two independent graders exist and this reads
 * exactly those two:
 *
 *   · a Verdict row — the authority that decides whether a mission worked, in
 *     booleans. A PASS that cites no ledger chain is a claim, not a grade, and
 *     `ledgerUnbound` already knows how to tell those apart (missionConfidence
 *     has refused to number them since the binding row shipped). Same function
 *     here, so the pill and the confidence cannot disagree about one verdict.
 *   · a runtime snapshot (`stwin.report.v1`) — its `verified` boolean is the
 *     verification pass the runtime ran, not the status the worker set. The
 *     brief already trusted this one; it just trusted `status` as well.
 *
 * A FAIL from either grader outranks a PASS from the other: verification that
 * came back negative is never softened by a second opinion.
 *
 * No grader at all → `verified: null`. Not true, not false — UNVERIFIED. This
 * is the same shape the repository already chose for every value it cannot
 * source (`confidence`, `progress`, `impact`): null, never a flattering default.
 *
 * @param {object} mission
 * @param {{verdict?: object|null, snapshot?: object|null}} [graders]
 * @returns {{verified: boolean|null, label: string, source: string|null}}
 */
export function missionVerdict(mission, { verdict = null, snapshot = null } = {}) {
  const snapIsReport = snapshot?.schema === "stwin.report.v1"
    && typeof snapshot.verified === "boolean";

  if (verdict?.passed === false) {
    return { verified: false, label: "FAIL", source: "verdict" };
  }
  if (snapIsReport && snapshot.verified === false) {
    return { verified: false, label: "FAIL", source: "runtime_snapshot:stwin.report.v1" };
  }
  if (verdict?.passed === true && !ledgerUnbound(verdict)) {
    return { verified: true, label: "PASS", source: "verdict" };
  }
  // An UNBOUND close still writes a runtime snapshot, often with
  // `verified: true` — that boolean is the reporting machine's own word, the
  // same word the verdict already made. Letting it print PASS here is how a
  // locally-started CLI close with no `local_head` rendered as verified in
  // Company OS while the binding row said UNBOUND. The snapshot is a grader
  // only when the close is not an explicit unbound claim.
  if (snapIsReport && snapshot.verified === true && !ledgerUnbound(verdict)) {
    return { verified: true, label: "PASS", source: "runtime_snapshot:stwin.report.v1" };
  }
  // A passing verdict with no chain behind it lands here on purpose: it is a
  // claim, and a claim reads UNVERIFIED rather than PASS.
  return { verified: null, label: UNVERIFIED, source: null };
}

/**
 * WHICH VERDICT COUNTS, when a mission has more than one — stated, because for
 * a long time the answer was "whichever row the query happened to return last".
 *
 * Every builder below used to key its verdicts with
 * `new Map(verdicts.map((v) => [v.mission_id, v]))`. In a Map built that way the
 * LAST row in input order wins, so a mission that failed at attempt 1 and passed
 * at attempt 2 graded PASS or FAIL depending on nothing but array position.
 * Measured on 2026-08-11, feeding the same two rows to `buildMorningBrief` in
 * the two possible orders moved the pill from PASS to FAIL and the headline
 * `stats.verified_hours` from 6.5 to null. Row order is not evidence.
 *
 * It stopped being only a cosmetic defect when `verifiedHoursWithSource` began
 * grading through `missionVerdict` off that same map: the hours the company
 * sells inherited the coin flip.
 *
 * THE RULE IS `vuh.js`'s RULE, deliberately. `verdictsByMission()` there sorts
 * by `attempt` and takes the last, because `attempt` is the field the verifier
 * writes and the only ordering the Verdict schema guarantees (`minimum: 1`). A
 * retry that passes supersedes the failure it was a retry OF; a later attempt
 * that fails withdraws the earlier pass, which is exactly what `vuh.js`'s
 * `verdict_contradicted` counts. Two rules would mean the pill and the VUH block
 * in ONE snapshot payload could grade one mission two ways, and `buildOSSnapshot`
 * hands both of them the same `verdicts` array.
 *
 * WHY THE COMPARATOR DOES NOT STOP AT `attempt`. Sorting on `attempt` alone is a
 * total order only while the attempts differ: `Array.prototype.sort` is stable,
 * so two rows at the same attempt — or two rows with no `attempt` at all, which
 * the schema permits since it is not in `required` — still resolve by input
 * position. That is the same defect one field further in. So the comparator here
 * falls through to `created_date` and then to `id`: both are on the row, neither
 * is the array.
 *
 * `vuh.js` USED TO STOP AT `attempt` and was recorded here as a handoff: when
 * attempts differed the two files picked the same row, and when they tied this
 * one picked a row while `vuh.js` picked a position. The handoff has since been
 * made — `vuh.js` imports `verdictsByMissionOrdered` below rather than grouping
 * and sorting again, so there is now ONE comparator in the repository and the
 * tie cases cannot diverge. The grep in `test/vuh.test.js` that forbids
 * `Date.parse` and `created_date` inside `vuh.js` is why the comparator lives
 * here and is imported there, rather than the other way round.
 *
 * @param {object} a @param {object} b
 */
export const VERDICT_SELECTION = Object.freeze({
  SOLE: "sole_verdict",
  LATEST_ATTEMPT: "latest_attempt",
  LATEST_CREATED: "latest_created_date",
  VERDICT_ID: "verdict_id_tiebreak",
});

function byVerdictPrecedence(a, b) {
  /* Absent `attempt` reads as 0 — below every numbered row, so a verdict
   * written before the field existed never supersedes one written after it.
   * Same coercion as `vuh.js`. */
  const attemptA = Number(a?.attempt) || 0;
  const attemptB = Number(b?.attempt) || 0;
  if (attemptA !== attemptB) return attemptA - attemptB;

  const dateA = Date.parse(a?.created_date ?? "");
  const dateB = Date.parse(b?.created_date ?? "");
  const hasA = Number.isFinite(dateA);
  const hasB = Number.isFinite(dateB);
  // A row that says when it was written outranks one that does not.
  if (hasA !== hasB) return hasA ? 1 : -1;
  if (hasA && hasB && dateA !== dateB) return dateA - dateB;

  /* LAST RESORT, and the selection says so when it lands here. Two verdicts at
   * one attempt with one timestamp is a row-writing bug upstream; `id` is only
   * how this function refuses to answer it differently on two page loads. */
  return String(a?.id ?? "").localeCompare(String(b?.id ?? ""));
}

/**
 * WHICH FIELD ACTUALLY SEPARATED THESE TWO ROWS.
 *
 * Derived here rather than re-tested at the call site, because the first
 * version of this file did re-test it and got it wrong in the honest direction:
 * `Date.parse(undefined ?? "")` is `NaN`, `NaN !== NaN` is `true`, so two rows
 * with NO timestamps at all reported `latest_created_date` as the reason they
 * were ordered. A provenance field that names a comparison nobody could make is
 * worse than no provenance field — it is the flattering default §38 exists to
 * forbid, wearing a `*_source`'s clothes. One function, so the reason and the
 * ordering cannot say different things.
 *
 * @param {object} taken @param {object} runnerUp
 */
function verdictPrecedenceField(taken, runnerUp) {
  if ((Number(taken?.attempt) || 0) !== (Number(runnerUp?.attempt) || 0)) {
    return VERDICT_SELECTION.LATEST_ATTEMPT;
  }
  const dateTaken = Date.parse(taken?.created_date ?? "");
  const dateRunnerUp = Date.parse(runnerUp?.created_date ?? "");
  const hasTaken = Number.isFinite(dateTaken);
  const hasRunnerUp = Number.isFinite(dateRunnerUp);
  if (hasTaken !== hasRunnerUp) return VERDICT_SELECTION.LATEST_CREATED;
  if (hasTaken && hasRunnerUp && dateTaken !== dateRunnerUp) return VERDICT_SELECTION.LATEST_CREATED;
  return VERDICT_SELECTION.VERDICT_ID;
}

/**
 * Mission id → that mission's Verdict rows, in precedence order, oldest first.
 *
 * THE ONE GROUPING LOOP. `selectVerdicts` below takes the last element; `vuh.js`
 * takes the last element for the standing grade and walks the whole list for
 * `verdict_contradicted`. Those were two loops with two comparators until
 * 2026-08-11, and the second one sorted on `attempt` alone — so a mission with
 * two rows at one attempt could have its standing grade decided by array
 * position in the VUH block and by `created_date` in the pill, inside a single
 * `buildOSSnapshot` payload built from a single `verdicts` array.
 *
 * Rows with no `mission_id` are dropped rather than bucketed under `undefined`:
 * a verdict that names no mission grades nothing.
 *
 * @param {object[]} [verdicts]
 * @returns {Map<string, object[]>}
 */
export function verdictsByMissionOrdered(verdicts = []) {
  const by = new Map();
  for (const v of Array.isArray(verdicts) ? verdicts : []) {
    if (!v?.mission_id) continue;
    if (!by.has(v.mission_id)) by.set(v.mission_id, []);
    by.get(v.mission_id).push(v);
  }
  for (const rows of by.values()) rows.sort(byVerdictPrecedence);
  return by;
}

/**
 * Mission id → the one Verdict that counts, WITH the answer to "how do you know".
 *
 * The run state carries `run_state_source` and the hours carry
 * `verified_hours_source` for the same reason this carries `rule` and
 * `superseded`: a caller that reads a grade must be able to ask which row
 * produced it and what was set aside to get there. `disagreed` is the field that
 * matters — it is true exactly when a row this function did NOT take graded the
 * mission the other way, which is the only case where the choice changed an
 * answer.
 *
 * @param {object[]} [verdicts]
 * @returns {Map<string, {verdict: object, verdict_id: string|null, attempt: number|null,
 *   rule: string, considered: number, superseded: object[], disagreed: boolean}>}
 */
export function selectVerdicts(verdicts = []) {
  const selected = new Map();
  for (const [missionId, ordered] of verdictsByMissionOrdered(verdicts)) {
    const taken = ordered[ordered.length - 1];
    const rest = ordered.slice(0, -1);

    /* The reason is about the row this beat — the runner-up — not about the
     * whole set. "Attempt 3 supersedes attempt 2" is the sentence a founder
     * needs; the rest of the history is in `superseded`. */
    const rule = rest.length
      ? verdictPrecedenceField(taken, rest[rest.length - 1])
      : VERDICT_SELECTION.SOLE;

    selected.set(missionId, {
      verdict: taken,
      verdict_id: taken?.id ?? null,
      attempt: Number.isFinite(Number(taken?.attempt)) ? Number(taken.attempt) : null,
      rule,
      considered: ordered.length,
      superseded: rest.map((v) => ({
        id: v?.id ?? null,
        attempt: Number.isFinite(Number(v?.attempt)) ? Number(v.attempt) : null,
        passed: typeof v?.passed === "boolean" ? v.passed : null,
      })),
      /* Two verdicts DISAGREEING is the case the founder is entitled to see.
       * Two verdicts that both passed are a retry of the plumbing, not of the
       * grade, and they do not need them. */
      disagreed: rest.some((v) => typeof v?.passed === "boolean"
        && typeof taken?.passed === "boolean"
        && v.passed !== taken.passed),
    });
  }
  return selected;
}

/**
 * The selection as a payload carries it — the reasons, never the Verdict row.
 *
 * The row is private (it names the failures and is as private as the mission);
 * which row was taken, and what was set aside to take it, is provenance and
 * travels with the grade. `null` when nothing graded the mission, so the field
 * is absent exactly when the pill reads UNVERIFIED.
 *
 * @param {ReturnType<typeof selectVerdicts> extends Map<string, infer T> ? T : never} [chosen]
 */
export function verdictSelectionCitation(chosen) {
  if (!chosen) return null;
  return {
    verdict_id: chosen.verdict_id,
    attempt: chosen.attempt,
    rule: chosen.rule,
    considered: chosen.considered,
    superseded: chosen.superseded,
    disagreed: chosen.disagreed,
  };
}

/**
 * The same selection, flattened to the shape `missionVerdict` and
 * `verifiedHoursWithSource` already take. One derivation, two views — never a
 * second grouping loop, which is how the three builders below drifted apart from
 * `vuh.js` in the first place.
 *
 * @param {object[]} [verdicts]
 * @returns {Map<string, object>}
 */
export function verdictByMissionId(verdicts = []) {
  const out = new Map();
  for (const [missionId, chosen] of selectVerdicts(verdicts)) out.set(missionId, chosen.verdict);
  return out;
}

/**
 * The pill on a brief highlight.
 *
 * This used to be `status === "completed" → PASS`, with no grader consulted at
 * all. It printed "PASS · Handled overnight" over an agent hired eleven minutes
 * earlier whose only real event was the product refusing it for having no
 * linked machine, in a workspace with no worker. Every field in that row was
 * accurate except the one word the founder actually reads.
 *
 * @param {object} mission
 * @param {{verdict?: object|null, snapshot?: object|null, steps?: object[], nowMs?: number}} [evidence]
 */
export function highlightKind(mission, evidence = {}) {
  const { verdict = null, snapshot = null, steps = [], nowMs = Date.now() } = evidence;
  const run_state = missionRunState(mission, steps, nowMs);

  if (run_state === RUN_STATE.COMPLETED) {
    const v = missionVerdict(mission, { verdict, snapshot });
    if (v.verified === true) {
      return { kind: "success", label: "PASS", verified: true, verdict_source: v.source, run_state };
    }
    if (v.verified === false) {
      return { kind: "warning", label: "FAIL", verified: false, verdict_source: v.source, run_state };
    }
    return { kind: "warning", label: UNVERIFIED, verified: null, verdict_source: null, run_state };
  }
  if (mission?.status === "refused") {
    return { kind: "warning", label: "STOP", verified: null, verdict_source: null, run_state };
  }
  if (mission?.status === "failed") {
    return { kind: "warning", label: "FAIL", verified: false, verdict_source: "mission_status:failed", run_state };
  }
  if (run_state === RUN_STATE.AWAITING_FOUNDER) {
    return { kind: "accent", label: "WAIT", verified: null, verdict_source: null, run_state };
  }
  if (run_state === RUN_STATE.WORKING || run_state === RUN_STATE.STARTING) {
    return { kind: "accent", label: "RUN", verified: null, verdict_source: null, run_state };
  }
  if (run_state === RUN_STATE.READY) {
    return { kind: "warning", label: "QUEUED", verified: null, verdict_source: null, run_state };
  }
  // Open, and nobody holds it. §38 does not let the pill say RUN just because
  // the status column does.
  return { kind: "warning", label: NO_WORKER, verified: null, verdict_source: null, run_state };
}

/**
 * How far a mission has actually got — or nothing at all (§38).
 *
 * This used to map a status string onto 72 / 48 / 58 / 38, and an in-flight
 * mission onto `cursor * 12 + steps * 3`. Both were inventions: a percentage
 * needs a numerator AND a denominator, and this system has no denominator for
 * a mission in flight. `Contract.budget.max_steps` is a STOP, not a plan
 * length — dividing by it would say "5% done" about a three-step mission.
 *
 * So there is exactly one honest percentage here, and it is a tautology rather
 * than a measurement: a mission the runtime moved to `completed` is 100% of the
 * way through its own lifecycle. Everything else returns null, and the founder
 * reads "Not measured" instead of a number nobody produced.
 *
 * The number never travels alone. A `*_source` names the basis, because a
 * `*_derived: true` flag is not a source — it is a label on an invention.
 *
 * @param {object} mission
 * @returns {{progress: number, progress_source: string}|null}
 */
export function missionProgress(mission) {
  if (mission?.status === "completed") {
    return { progress: 100, progress_source: "mission_status:completed" };
  }
  return null;
}

/**
 * How much the system trusts this mission's outcome — or nothing at all (§38).
 *
 * Two things in this product actually MEASURE that, and this function reports
 * those two and refuses to report anything else:
 *
 *   · an independent Verdict. It is the only authority that decides whether a
 *     mission worked (§19), and it decides in booleans — so it yields 100 or 0,
 *     not the 98 that used to be sent as a way of sounding careful. Hedging a
 *     verified pass down to 98 is fabricating doubt exactly as much as claiming
 *     78 for `running` fabricated confidence.
 *   · precedent. `twin_confidence` carries a real tally of the founder's own
 *     prior answers, so `agreed / (agreed + opposed)` is a ratio over a sample
 *     that exists, and the source names that sample: `precedent:3-of-3`.
 *
 * `running`, `completed`, `failed` and `refused` are statuses. A status is not
 * a measurement, and there is no lookup table here any more.
 *
 * @param {object} mission
 * @param {object|null} verdict
 * @param {object|null} pendingApproval
 * @returns {{confidence: number, confidence_source: string}|null}
 */
/**
 * Did this verdict cite a ledger chain, or is it only a claim?
 *
 * The runtime now sends `local_head` on close and the report function records
 * the outcome as a first row in `results` — `{id:"ledger-binding", passed:false,
 * actual:"UNBOUND — …"}` when the close cited no chain. Written for exactly one
 * reason: a completion nobody's runtime can be shown to have produced must not
 * read like one that can.
 *
 * It was recorded and then rendered away. `missionConfidence` returned 100 for
 * any `passed === true`, so bound and unbound arrived at the founder as the
 * same number with the same source string. The row was distinguishable and the
 * surface was not, which makes the binding decorative.
 *
 * Only an EXPLICIT unbound marker downgrades. A verdict with no binding row at
 * all predates the field and is history, not a finding — treating silence as a
 * failure would retroactively mark every real verified mission as suspect,
 * which is the opposite error and just as dishonest.
 */
function ledgerUnbound(verdict) {
  const rows = Array.isArray(verdict?.results) ? verdict.results : [];
  return rows.some((r) => r?.id === LEDGER_BINDING_CHECK_ID && r?.passed === false);
}

/** A stored step title must not keep saying Verified after the close was UNBOUND. */
function titleWithoutFalseVerified(title, unbound) {
  if (!title || !unbound) return title;
  return String(title).replace(/\bVerified\b/g, "Recorded");
}

export function missionConfidence(mission, verdict, pendingApproval) {
  // A passing verdict that cites no chain is a claim, and a claim does not get
  // a number. `null` renders as unknown rather than as certainty, which is the
  // honest shape: we know the tests were reported to pass and we cannot show
  // which runtime produced that report.
  if (verdict?.passed === true && ledgerUnbound(verdict)) {
    return { confidence: null, confidence_source: "verdict:unbound — no ledger chain cited" };
  }
  if (verdict?.passed === true) return { confidence: 100, confidence_source: "verdict" };
  if (verdict?.passed === false) return { confidence: 0, confidence_source: "verdict" };

  const agreed = Number(pendingApproval?.twin_confidence?.agreed) || 0;
  const opposed = Number(pendingApproval?.twin_confidence?.opposed) || 0;
  const sample = agreed + opposed;
  if (sample > 0) {
    return {
      confidence: Math.round((agreed / sample) * 100),
      confidence_source: `precedent:${agreed}-of-${sample}`,
    };
  }
  return null;
}

/**
 * @param {object[]} missions
 * @param {number} [windowHours]
 */
export function missionsInWindow(missions, windowHours = 24) {
  const since = Date.now() - windowHours * 3600000;
  return missions.filter((m) => {
    if (isHireCharterMission(m)) return false;
    const t = m.closed_at || m.updated_date || m.created_date;
    return t && Date.parse(t) >= since;
  });
}

/** @param {object[]} steps */
export function runtimeSnapshotFromSteps(steps = []) {
  for (let i = steps.length - 1; i >= 0; i--) {
    const snap = steps[i]?.payload?.runtime_snapshot;
    if (snap && snap.schema === "stwin.report.v1") return snap;
  }
  return null;
}

/**
 * THE HOURS THE COMPANY SELLS, and the word "verified" is the whole function.
 *
 * It used to consult two things — `status === "completed"` and a snapshot
 * carrying `unattended_hours` — and NOT the grader. So a runtime that reported
 * `{verified: false, unattended_hours: 4.2}` had its four hours added to the
 * founder's "4.2h verified" headline by the same brief whose pill, one field
 * away, read FAIL: `highlightKind` went through `missionVerdict` and this did
 * not. Two surfaces, one mission, opposite claims — the same shape three lanes
 * fixed today for `missionRunState`, one step further on. The run derivation
 * answers *is work happening*; this answers *did a verifier decide it worked*,
 * and it must ask the same function the pill asks.
 *
 * So: `missionVerdict` decides, per mission, and nothing here second-guesses
 * it. `status` survives as a SCOPE filter — which rows closed — and is never
 * again the thing that makes an hour verified.
 *
 * `verdictByMission` is the evidence: the Verdict rows the caller already
 * loaded, keyed by mission. Hand it over and every mission is graded here.
 *
 * THERE IS NO PRE-GRADED FORM ANY MORE. There used to be: omitting
 * `verdictByMission` meant "I have already put these rows through
 * `missionVerdict` myself, sum them", and `vuh.js` was the one caller trusted
 * with it. `vuh.js` now passes the map it graded from, so every caller is graded
 * here, and `test/an-hour-is-not-verified-without-a-verdict.test.js` greps
 * `base44/shared` so a second trusted caller cannot appear quietly.
 *
 * Omitting the argument is still legal API and now means what it says: NO
 * VERDICT ROWS WERE SUPPLIED. Every mission is then graded on its snapshot
 * alone, which is the same rule the pill applies to a mission with no Verdict
 * row. While the trust branch existed it meant the opposite — the grader was
 * skipped entirely, so a snapshot reading `{verified: false, unattended_hours:
 * 4.2}` had its 4.2 summed into a number called "verified". No caller reached
 * that path, and reachable API that inverts its own headline word is not a
 * branch worth keeping warm.
 *
 * @param {object[]} missions
 * @param {Record<string, object[]>} [stepsByMission]
 * @param {Map<string, object>|Record<string, object>|null} [verdictByMission]
 * @returns {number|null}
 */
export function verifiedHoursFromMissions(missions, stepsByMission = {}, verdictByMission = null) {
  return verifiedHoursWithSource(missions, stepsByMission, verdictByMission).hours;
}

/**
 * The same arithmetic, with the answer to "how do you know".
 *
 * A number the founder shows a customer has to be followable back to a row, so
 * the sum never travels without `hours_source` — the string names the schema it
 * was read off and how many missions it came from, exactly as
 * `vuh.js`'s `verified_unattended_hours.hours_source` does. One vocabulary; the
 * two blocks in an OS snapshot cannot describe the same rows differently.
 *
 * `hours_withheld_ungraded` is the number this function REFUSED to add: rows
 * that closed and reported hours with no grader behind them. It exists so the
 * refusal is visible rather than silent — a zero there and `hours: null` mean
 * "nothing measured", while a positive count and `hours: null` mean "hours were
 * reported and none of them are verified", and those are different sentences.
 *
 * THE HANDOFF IS DONE. `vuh.js` now calls
 * `verifiedHoursFromMissions(contributing, stepsByMission, latestVerdict)`, so
 * the trust branch that let one caller skip `missionVerdict` had no callers left
 * and has been deleted. `null` here no longer means "already graded"; it means
 * "no Verdict rows", and the grader runs over every mission either way. The
 * call-site grep in the test stays: it is what keeps a new caller from quietly
 * dropping the argument, which now costs verified hours rather than inventing
 * them, and is still a caller not handing over evidence it holds.
 *
 * @param {object[]} missions
 * @param {Record<string, object[]>} [stepsByMission]
 * @param {Map<string, object>|Record<string, object>|null} [verdictByMission]
 */
export function verifiedHoursWithSource(missions, stepsByMission = {}, verdictByMission = null) {
  const verdictFor = (id) => {
    if (verdictByMission == null || id == null) return null;
    if (typeof verdictByMission.get === "function") return verdictByMission.get(id) || null;
    return verdictByMission[id] || null;
  };

  let total = 0;
  let measured = 0;
  let withheld = 0;
  for (const m of Array.isArray(missions) ? missions : []) {
    // `status` scopes the set to work that CLOSED. It is the worker's own
    // report and it decides nothing about verification — that is the next
    // block, and the whole of this change.
    if (m?.status !== "completed") continue;
    const steps = stepsByMission[m.id] || [];
    const snap = runtimeSnapshotFromSteps(steps);
    const hasHours = snap?.unattended_hours != null;

    // THE ONE VERDICT DERIVATION. `verified === true` or the hours do not exist
    // for this purpose — `false` is a grader saying no, `null` is nobody having
    // said anything, and neither is evidence that an hour worked.
    if (missionVerdict(m, { verdict: verdictFor(m.id), snapshot: snap }).verified !== true) {
      if (hasHours) withheld += 1;
      continue;
    }

    if (hasHours) {
      total += snap.unattended_hours;
      measured += 1;
    }
    // No `else`. There used to be one, and it added `missionDurationHours(m)` —
    // wall-clock from created to closed — to a number the founder reads as
    // "verified". Elapsed time is not evidence that anything was checked, and
    // the Elena rail beside it truthfully said "0 runtime snapshots" while the
    // headline claimed hours verified. §38.
  }

  // Unknown is not zero, and it is certainly not wall-clock. `null` is the
  // settled shape here for a measurement nobody made — the same answer
  // `confidence`, `progress` and stwin's `tokens_unmeasured` all landed on —
  // and `DailyBriefView.jsx:192` already branches on `!= null`.
  return {
    hours: measured > 0 ? Math.round(total * 10) / 10 : null,
    hours_source: measured > 0 ? `runtime_snapshot:stwin.report.v1 × ${measured}` : null,
    missions_with_hours: measured,
    hours_withheld_ungraded: withheld,
  };
}

/**
 * THE FIRST SENTENCE THE FOUNDER READS — and for a while the only one in the
 * brief that had not been given the run derivation.
 *
 * Its whole input was `completed` / `stopped` / `failed` / `pending`. The first
 * three are `missionsInWindow(...)` filtered to TERMINAL statuses, so a mission
 * only reaches them by CLOSING inside the window. Nothing in flight can be in
 * any of them. So a company with an Objective in `executing` and three open
 * Missions produced an empty `parts`, fell to the literal at the end, and said
 * `"Organization is idle."` — in the same payload whose `stats.running` said 3
 * and whose `organization_running` said true, because `buildMorningBrief` had
 * already computed `open` and `running` from `missionIsRunning` and handed them
 * to every field except this one.
 *
 * The wording was never the bug; the input contract was. So the fix is that
 * `running` and `open` — the SAME arrays `stats` is built from, derived by the
 * same `missionRunState` — and the live objectives now arrive here, and the
 * sentence is chosen from what they say.
 *
 * Three distinct states, and the point is that they are three:
 *
 *   · work FINISHED in the window → report the outcomes, unchanged.
 *   · work IN FLIGHT and nothing finished → say exactly that. It claims no
 *     progress, because there is no denominator in this system for progress
 *     (see `missionProgress`) and none is invented here.
 *   · work OPEN that nobody is holding → `NO WORKER`'s register, not "running".
 *     This is the state the founder most needs told, and the old headline was
 *     structurally incapable of telling it.
 *
 * "Organization is idle." survives only where it is true: nothing finished,
 * nothing running, nothing open, no live objective.
 *
 * @param {{ completed: object[], stopped: object[], failed: object[],
 *           pending: object[], running?: object[], open?: object[],
 *           objectives?: object[], windowHours?: number }} counts
 */
export function buildHeadline({
  completed,
  stopped,
  failed,
  pending,
  running = [],
  open = [],
  objectives = [],
  windowHours = 24,
}) {
  const plural = (n, one, many) => (n === 1 ? one : many);
  const parts = [];
  if (completed.length) parts.push(`${completed.length} mission${plural(completed.length, "", "s")} completed`);
  if (stopped.length) parts.push(`${stopped.length} stopped safely`);
  if (failed.length) parts.push(`${failed.length} failed`);

  const secondary = pending.length
    ? `${pending.length} item${plural(pending.length, "", "s")} need${plural(pending.length, "s", "")} your judgment.`
    : "Nothing awaiting your judgment.";

  if (parts.length) return { primary: parts.join(". ") + ".", secondary };

  // Nothing CLOSED in the window. That is not the same as nothing happening,
  // and the next three branches are the difference.
  if (running.length) {
    return {
      primary: `${running.length} mission${plural(running.length, "", "s")} in flight. Nothing finished in the last ${windowHours}h.`,
      secondary,
    };
  }
  // Open, and the run derivation says nobody is holding any of them. Same fact
  // the mission pills print as NO WORKER, in a sentence.
  if (open.length) {
    return {
      primary: `${open.length} mission${plural(open.length, "", "s")} open. No worker is on ${plural(open.length, "it", "any of them")}.`,
      secondary,
    };
  }
  // The Super Agent is managing something even though no Mission row exists for
  // it yet. Stated, because "idle" would be a claim about a company that has
  // told the product what it is trying to do.
  const liveObjectives = (objectives || []).filter(
    (o) => o?.id && !OBJECTIVE_TERMINAL.includes(o.status),
  );
  if (liveObjectives.length) {
    return {
      primary: `${liveObjectives.length} objective${plural(liveObjectives.length, "", "s")} open. No missions running.`,
      secondary,
    };
  }
  if (!pending.length) {
    return { primary: "No overnight activity in this window.", secondary: "Start a mission or link the morning CLI." };
  }
  return { primary: "Organization is idle.", secondary };
}

/**
 * How long the management layer may be silent before silence is a finding.
 *
 * The tick runs every five minutes. Six missed ticks is not a slow morning, it
 * is something stopped — and the thing that runs it says so about itself:
 * `.github/workflows/tick.yml` is best-effort, delayed under load, and GitHub
 * disables a scheduled workflow on a repository with no commits for 60 days,
 * silently.
 */
export const MANAGEMENT_STALE_AFTER_MS = 30 * 60 * 1000;

/**
 * IS THE MANAGEMENT LAYER ALIVE — the question the product could not answer.
 *
 * `ObjectiveDetailView` renders `last_tick_at` per objective, which is right
 * and is not enough: "Never — the Super Agent has not looked at this yet" reads
 * identically for an objective stated ten seconds ago and for a company whose
 * scheduler died three weeks back. A dead Super Agent was indistinguishable
 * from a patient one, in a product whose entire proposition is that the founder
 * can stop watching.
 *
 * Four states, and the first is the one that keeps this honest:
 *
 *   · `no_objectives` — nothing has been stated, so nothing has been managed.
 *     Silence here is not evidence of anything and must never be reported as a
 *     failure; a company at rest is a company at rest.
 *   · `never` — live objectives exist and NO tick has ever touched one. Either
 *     the scheduler has not fired yet, or it cannot.
 *   · `stale` — the newest tick is older than the budget above.
 *   · `live` — a tick has run inside it.
 *
 * Derived from the same `Objective` rows the founder's screens already read.
 * There is no heartbeat table and no second clock: a liveness signal with its
 * own storage is a thing that can be alive while the work is not.
 *
 * @param {object[]} objectives Objective rows
 * @param {number} [nowMs]
 */
export function managementLiveness(objectives, nowMs = Date.now()) {
  const live = (objectives || []).filter(
    (o) => o?.id && !OBJECTIVE_TERMINAL.includes(o.status),
  );
  const stamps = live
    .map((o) => Date.parse(o.last_tick_at || ""))
    .filter((t) => Number.isFinite(t));
  const newest = stamps.length ? Math.max(...stamps) : null;
  /* A tick stamped in the future is a clock disagreement, not freshness. Age is
   * clamped at zero so a skewed stamp can never read as "stale"; `leaseIsActive`
   * learned the same lesson from the other direction. */
  const ageMs = newest == null ? null : Math.max(0, nowMs - newest);

  let state = "live";
  if (!live.length) state = "no_objectives";
  else if (newest == null) state = "never";
  else if (ageMs > MANAGEMENT_STALE_AFTER_MS) state = "stale";

  return {
    state,
    last_tick_at: newest == null ? null : new Date(newest).toISOString(),
    age_ms: ageMs,
    live_objectives: live.length,
    stale_after_ms: MANAGEMENT_STALE_AFTER_MS,
  };
}

/**
 * Founder-facing titles for a blocked objective. The Super Agent's reason codes
 * are stable tokens; these are the sentences a human reads. Kept beside the
 * queue so a new reason code cannot ship without someone writing its sentence.
 */
export const OBJECTIVE_BLOCK_TITLES = Object.freeze({
  not_staffed: "Objective cannot start — NOT STAFFED",
  no_target: "Objective has no definition of success",
  no_plan: "Objective has no plan",
  unverified_close: "A mission claimed done without independent verification",
  lease_expired: "Worker vanished mid-flight — objective paused",
  worker_decision: "A worker is asking for a decision",
  recovery_exhausted: "Recovery exhausted — the Super Agent is out of safe moves",
  awaiting_founder: "Objective is waiting on your answer",
  stalled: "Objective stalled — no runnable step",
  /* THE TICK'S OWN BLOCK REASONS, which had no sentences here until 2026-08-11.
   *
   * The list above covers what the pure manager decides, and a test in
   * `super-agent.test.js` has pinned that half since it was written. The other
   * half — the reasons `super-agent-tick.js` writes when the world refuses the
   * decision — was never covered, so five tokens reached the founder's queue
   * raw: the user read "Objective blocked — enqueue_refused" with the funnel's own
   * wire text ("repo is required for machine_queue missions (owner/name)") as
   * the explanation. A 400 written for a caller is not an answer for the person
   * who has to fix it. `objective-block-reasons.test.js` now asserts both
   * halves against the source, so the next token cannot ship without a
   * sentence. */
  no_repo: "Objective cannot start — NO REPOSITORY CONNECTED",
  /* Not a failure. The founder wrote a rule that says ask, and the company
   * asked — which is the rule working, so the sentence says so rather than
   * reading like something went wrong. */
  policy: "Held by your own policy — the company is asking first",
  /* IT SAID "this month's VERIFIED runs are spent" until 2026-08-11, and the
   * word was untrue in the one place the founder reads it as a promise.
   * `billing.js` meters `METERED_UNIT = "started_run"`, moved at enqueue, and
   * `usageForWorkspace` declares `verification_consulted: false` in a field
   * rather than a comment: nothing verified is consulted when this counter
   * moves. `freeCapReason()` was corrected to say "counted when a run starts —
   * not when a verifier passes it" and a test pins it; this sentence is the
   * same claim on the objective's blocked card and had not been corrected with
   * it. Naming the unit is the whole fix — a run that STARTED is exactly what
   * ran out. */
  billing: "Objective cannot start — this month's mission starts are spent",
  workspace_missing: "Objective belongs to no workspace — the company cannot run it",
  plan_missing: "Objective has no plan row — nothing to run",
  enqueue_refused: "The company refused to create this mission",
  delegation_refused: "The company refused to delegate this step",
  /* THE COMPANY BRAIN ADDS NOTHING HERE, and that is the finding rather than an
   * omission. Three tokens were drafted for it — "held back, acting now would be
   * guessing" and two siblings — and then removed: the Brain does not block
   * objectives, because every refusal it would have made, the Super Agent
   * already makes AND attaches an answerable Approval to. A second block would
   * have replaced their question with a statement. Its reasoning reaches them
   * through `snapshot.brain`, which is analysis; this list is for things that
   * need them. See `BRAIN_RANK` in `company-brain.js`. */
});

/**
 * Single founder judgment queue — Approvals + Customer Ops escalations.
 * Applications must consume this; do not invent a parallel "needs you" count.
 *
 * @param {object} opts
 * @param {object[]} opts.missions
 * @param {object[]} opts.approvals
 * @param {object|null} [opts.customerOps] — buildCustomerOpsDepartment / View
 * @param {Record<string, object[]>} [opts.stepsByMission]
 * @param {object[]} [opts.objectives] — Objective rows; only `blocked` ones enter
 * @param {object[]} [opts.plans] — Plan rows. An objective's missions live on its
 *        plan, so without these the queue cannot tell a mission a Super Agent is
 *        already recovering from one nobody is managing.
 * @param {object[]} [opts.deliberations] — Deliberation rows. When a Super Agent
 *        has already blocked `no_target`, Brain options (if any) ride that same
 *        card — they do not create a second Needs You item.
 */
/**
 * Tools advertised by online Execution Workers — for Needs You tool gaps.
 * Offline/stale workers do not count (they cannot run the tool now).
 */
function onlineWorkerToolSet(environments = [], nowMs = Date.now()) {
  const tools = new Set();
  for (const env of environments || []) {
    if (environmentPresence(env, nowMs).status !== "online") continue;
    for (const t of Array.isArray(env.tools) ? env.tools : []) {
      const uri = String(t || "").trim().toLowerCase();
      if (uri.startsWith("cli://")) tools.add(uri);
    }
  }
  return tools;
}

export function buildJudgmentQueue({
  missions = [],
  approvals = [],
  customerOps = null,
  stepsByMission = {},
  objectives = [],
  plans = [],
  deliberations = [],
  environments = [],
}) {
  const planByObjective = new Map(
    (plans || []).filter((p) => p?.objective_id).map((p) => [p.objective_id, p]),
  );
  const answered = approvals.filter((a) => a.answered);
  const items = [];

  for (const a of approvals.filter(isFounderBlockingApproval)) {
    const mission = missions.find((m) => m.id === a.mission_id);
    const twin = precedent(a.question, answered);
    const steps = stepsByMission[a.mission_id] || [];
    const snap = runtimeSnapshotFromSteps(steps);
    const lastStep = steps[steps.length - 1];
    const riskRank = a.risk === "high" ? 0 : a.risk === "medium" ? 1 : 2;
    items.push({
      id: `approval:${a.id}`,
      kind: "approval",
      priority: riskRank,
      title: a.question,
      summary: mission?.goal || mission?.title || null,
      approval_id: a.id,
      mission_id: a.mission_id,
      case_id: null,
      options: a.options?.length ? a.options : ["approve", "deny"],
      risk: a.risk || "medium",
      pattern: a.pattern || twin.pattern,
      cta: "decide",
      twin: {
        confident: twin.confident,
        answer: twin.answer,
        agreed: twin.agreed,
        reason: twin.reason,
      },
      evidence: {
        step_count: steps.length,
        last_step_title: lastStep?.title || null,
        last_step_seq: lastStep?.seq ?? null,
        runtime_snapshot: snap ? {
          schema: snap.schema,
          phase: snap.phase,
          verified: snap.verified,
          summary: snap.summary || null,
          unattended_hours: snap.unattended_hours,
          ledger_events: snap.citations?.ledger_events,
          graph: snap.graph || null,
          code_context: snap.code_context
            ? { digest: snap.code_context.digest, shown: snap.code_context.shown, node_count: snap.code_context.node_count }
            : null,
          graph_token_savings_estimate: snap.graph_token_savings_estimate ?? null,
          // Heuristic only — not a measured billing delta. UI must not claim proven savings.
          graph_token_savings_is_estimate: snap.graph_token_savings_estimate != null,
        } : null,
      },
      citations: [
        { type: "approval", id: a.id },
        { type: "mission", id: a.mission_id },
      ],
    });
  }

  const caseQueue = customerOps?.founder_queue || [];
  for (const c of caseQueue) {
    const pri = c.priority === "critical" ? 0
      : (c.human_required || c.risk_level === "high") ? 1
        : 2;
    const subject = c.subject || c.title || `Case ${String(c.id || "").slice(0, 8)}`;
    items.push({
      id: `case:${c.id}`,
      kind: "customer_case",
      priority: pri,
      title: subject,
      summary: [
        c.assigned_name || c.assigned_role,
        c.human_required ? "human required" : null,
        c.risk_level ? `risk ${c.risk_level}` : null,
        c.suggested_response ? String(c.suggested_response).slice(0, 120) : null,
      ].filter(Boolean).join(" · ") || null,
      approval_id: null,
      mission_id: c.linked_mission_ids?.[0] || null,
      case_id: c.id,
      options: [],
      risk: c.risk_level || (c.priority === "critical" ? "high" : "medium"),
      pattern: c.category || "customer_case",
      cta: "review_case",
      twin: {
        confident: false,
        answer: null,
        agreed: 0,
        reason: "Customer Operations escalation — not a payment approval",
      },
      evidence: {
        step_count: c.timeline?.length || 0,
        last_step_title: c.timeline?.[c.timeline.length - 1]?.summary || null,
        last_step_seq: null,
        runtime_snapshot: null,
        channel: c.channel || null,
        customer: c.customer_name || c.customer_email || null,
      },
      citations: c.citations || [{ type: "case", id: c.id }],
    });
  }

  // Stuck / failed machine workers — escalate into Needs you (no separate alert system).
  // Only machine_queue / CLI missions — cloud agent:// work uses Approvals, not this path.
  //
  // EXCEPT work a Super Agent is actively managing. A failed mission that the
  // manager has already retried is not a thing the founder must do something
  // about — showing it anyway would put them back in the loop the management
  // layer exists to take them out of, and the user would be looking at a mission whose
  // replacement is already running. The exemption is narrow on purpose: it ends
  // the moment the objective is `blocked`, because a blocked objective means the
  // manager is out of moves, and then its own item appears below.
  //
  // `cancelled` is in the set for the opposite reason: not because a manager is
  // still working, but because a HUMAN already decided. Stopping an objective —
  // whether through `cancel_objective` or by denying its escalation — and then
  // being paged about the failed mission underneath it is being asked twice
  // about one thing the user has already settled (§15). `achieved` and `failed` are
  // deliberately NOT here: nobody decided those, so their missions still speak.
  const managedMissionIds = new Set();
  for (const o of objectives) {
    if (!["planning", "executing", "cancelled"].includes(o?.status)) continue;
    for (const id of planByObjective.get(o.id)?.mission_ids || []) managedMissionIds.add(id);
  }

  const nowMs = Date.now();
  const onlineTools = onlineWorkerToolSet(environments, nowMs);
  for (const m of missions) {
    if (managedMissionIds.has(m?.id)) continue;
    const isMachine =
      m?.kind === "machine_queue"
      || m?.source === "cli";
    if (!isMachine) continue;

    const steps = stepsByMission[m.id] || [];
    const hasEvidence = steps.length > 0;
    const ui = machineMissionUiState(m, nowMs, { hasEvidence });
    const snapPending = steps.some((s) =>
      s?.payload?.needs_founder
      || s?.payload?.stwin_type === "DecisionQueued"
      || s?.local_event === "DecisionQueued"
      || (Number(s?.payload?.decisions_pending) > 0));

    const unclaimedTooLong =
      ui.state === "ready"
      && m.kind === "machine_queue"
      && Date.parse(m.created_date || 0) < nowMs - 30 * 60 * 1000;

    // Had a lease + evidence, lease no longer active, still running → worker dropped.
    const workerDropped =
      m.status === "running"
      && Boolean(m.lease_holder)
      && hasEvidence
      && ui.state === "ready"
      && Date.parse(m.leased_at || 0) < nowMs - 15 * 60 * 1000;

    /* Tool pin the online fleet cannot run — escalate immediately into Needs You.
     * Do not wait 30m: inventing "Ready" while every worker lacks Cursor/Codex
     * is the hub trust failure MVP forbids. Only fires when at least one worker
     * is online (otherwise unclaimed / connection health owns the story). */
    const execUri = String(m.executor || "").trim().toLowerCase();
    const toolUnavailable =
      ui.state === "ready"
      && m.kind === "machine_queue"
      && isCliExecutor(execUri)
      && onlineTools.size > 0
      && !onlineTools.has(execUri);

    const failed = m.status === "failed" || m.status === "refused";
    const stuck = failed || unclaimedTooLong || workerDropped || toolUnavailable;

    if (!stuck && !snapPending) continue;
    if (items.some((i) => i.mission_id === m.id && (i.kind === "stuck_worker" || i.kind === "approval"))) {
      continue;
    }

    /* Two of these headlines spoke to the founder in scheduler vocabulary.
     *
     * `${execUri}` interpolated a raw URI, so the top line of a decision in
     * their Daily Brief read "Tool not connected — cli://cursor is not on an
     * online worker". `parseExecutor` is already imported in this file and
     * already answers "Cursor" — the same leak fixed on mission rows, coming
     * back in from the producer.
     *
     * "lease expired mid-flight" is the scheduler's word for it. The user is being
     * asked to act on this headline, and a lease is not a thing the user has. The
     * stable machine token stays `lease_expired` in `stuckReason` below, where
     * Super Agent recovery reads it; only the sentence the user reads changes. */
    const toolName = parseExecutor(execUri).name;
    const title = failed
      ? "Worker stopped — mission failed"
      : toolUnavailable
        ? `${toolName} is not running on any connected machine`
        : unclaimedTooLong
          ? "Worker has not claimed this mission"
          : workerDropped
            ? "The machine stopped reporting while this was running"
            : "Stream decision needs you";

    // Stable tokens for Super Agent recovery — never parse the human title.
    const stuckReason = failed
      ? "failed"
      : toolUnavailable
        ? "tool_unavailable"
        : unclaimedTooLong
          ? "unclaimed"
          : workerDropped
            ? "lease_expired"
            : "decision_pending";

    items.push({
      id: `stuck:${m.id}`,
      kind: "stuck_worker",
      priority: failed ? 0 : 1,
      title,
      summary: m.goal || m.title || null,
      approval_id: null,
      mission_id: m.id,
      case_id: null,
      options: ["review"],
      risk: failed ? "high" : "medium",
      pattern: "stuck_worker",
      cta: "review_mission",
      twin: {
        confident: false,
        answer: null,
        agreed: 0,
        reason: "Machine/worker health — not an irreversible payment gate",
      },
      evidence: {
        step_count: steps.length,
        last_step_title: steps[steps.length - 1]?.title || null,
        last_step_seq: steps[steps.length - 1]?.seq ?? null,
        runtime_snapshot: null,
        machine_ui: ui.state,
        stuck_reason: stuckReason,
        lease_holder: m.lease_holder ? "set" : null,
        executor: execUri || null,
      },
      citations: [{ type: "mission", id: m.id }],
    });
  }

  // Objectives a Super Agent could not manage without a human.
  //
  // A FOURTH FEED, not a fourth queue. The docstring above is law — applications
  // consume this and never invent a parallel "needs you" count — and an objective
  // that is NOT STAFFED has no mission to hang an Approval on, so without this it
  // would have had nowhere to go but a new list. Only `blocked` objectives with a
  // reason appear: a manager that is merely working is not an item.
  for (const o of objectives) {
    if (!o?.id || o.status !== "blocked") continue;
    // An objective whose block already produced an Approval is represented by
    // that Approval. Two rows for one decision is the parallel count again.
    if (o.escalation_approval_id
      && items.some((i) => i.approval_id === o.escalation_approval_id)) continue;
    // Nor twice for one customer. An objective the Customer Operations Super
    // Agent opened from a case, whose case is already an item, is the same
    // problem seen from the other end — and the founder acts on the customer,
    // not on the manager's bookkeeping.
    if (o.customer_case_id && items.some((i) => i.case_id === o.customer_case_id)) continue;

    const reason = o.blocked_reason || "unknown";
    // Same card the Super Agent already put in Needs You. Brain candidates ride
    // it when the block is "no definition of success" — pick → clarify_objective.
    const brain_options = reason === "no_target"
      ? brainOptionsForObjective(o.id, deliberations)
      : [];
    items.push({
      id: `objective:${o.id}`,
      kind: "objective",
      priority: reason === "not_staffed" || reason === "no_target" ? 1 : 0,
      title: OBJECTIVE_BLOCK_TITLES[reason] || `Objective blocked — ${reason}`,
      summary: o.statement || null,
      approval_id: o.escalation_approval_id || null,
      mission_id: null,
      case_id: null,
      objective_id: o.id,
      department_id: o.department_id || null,
      options: [],
      brain_options,
      risk: reason === "unverified_close" || reason === "lease_expired" ? "high" : "medium",
      pattern: brain_options.length ? "brain_direction" : `objective_${reason}`,
      cta: brain_options.length ? "pick_target" : "review_objective",
      twin: {
        confident: false,
        answer: null,
        agreed: 0,
        reason: "Objective management — the Super Agent has no move it is allowed to make",
      },
      evidence: {
        // Read off the Plan row, never off a counter stored on the objective —
        // a stored count is a rollup, and a rollup drifts from the plan it
        // claims to summarise. No plan loaded means UNKNOWN, said as null.
        step_count: planByObjective.get(o.id)
          ? (planByObjective.get(o.id).steps || []).length
          : null,
        last_step_title: o.target ? `Target: ${o.target}` : null,
        last_step_seq: null,
        runtime_snapshot: null,
        blocked_reason: reason,
        missions_spawned: planByObjective.get(o.id)
          ? (planByObjective.get(o.id).mission_ids || []).length
          : null,
        last_tick_at: o.last_tick_at || null,
      },
      citations: [
        { type: "objective", id: o.id },
        ...(brain_options.length ? [{ type: "deliberation", id: `objective:${o.id}` }] : []),
      ],
    });
  }

  items.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    // Payments before cases at same priority — money gates Runtime.
    if (a.kind !== b.kind) {
      const order = { approval: 0, stuck_worker: 1, objective: 2, customer_case: 3 };
      return (order[a.kind] ?? 9) - (order[b.kind] ?? 9);
    }
    return String(a.id).localeCompare(String(b.id));
  });

  return {
    count: items.length,
    primary: items[0] || null,
    items,
    citations: {
      pending_approvals: items.filter((i) => i.kind === "approval").length,
      customer_cases: items.filter((i) => i.kind === "customer_case").length,
      stuck_workers: items.filter((i) => i.kind === "stuck_worker").length,
      blocked_objectives: items.filter((i) => i.kind === "objective").length,
    },
  };
}

/**
 * Morning Brief — CEO-facing rollup.
 * @param {object} opts
 * @param {object} opts.workspace
 * @param {object[]} opts.missions
 * @param {object[]} opts.approvals
 * @param {object[]} [opts.verdicts]
 * @param {Record<string, object[]>} [opts.stepsByMission]
 * @param {number} [opts.windowHours]
 * @param {object|null} [opts.customerOps]
 */
export function buildMorningBrief({
  workspace,
  missions,
  approvals,
  verdicts = [],
  stepsByMission = {},
  windowHours = 24,
  customerOps = null,
  objectives = [],
  plans = [],
  deliberations = [],
  environments = [],
}) {
  const recent = missionsInWindow(missions, windowHours);
  const completed = recent.filter((m) => m.status === "completed");
  const stopped = recent.filter((m) => m.status === "refused");
  const failed = recent.filter((m) => m.status === "failed");
  const judgment = buildJudgmentQueue({
    missions, approvals, customerOps, stepsByMission, objectives, plans, deliberations,
    environments,
  });
  const pending = judgment.items.filter((i) => i.kind === "approval");
  const briefNowMs = Date.now();
  /* ONE ROW PER MISSION, chosen by `selectVerdicts` rather than by whichever
   * row the query returned last. `verdictChoice` keeps the reason so a
   * highlight can print it; `verdictByMission` is the flattened view the
   * grader and the hours arithmetic take. */
  const verdictChoice = selectVerdicts(verdicts);
  const verdictByMission = new Map(
    [...verdictChoice].map(([missionId, chosen]) => [missionId, chosen.verdict]),
  );

  // Two different questions, previously answered by one list.
  //   open      — the row has not reached a terminal status (what to still SHOW)
  //   running   — a worker is demonstrably on shift (what to COUNT as running)
  // Every open mission still appears in the brief; only the ones somebody is
  // actually holding are counted, and each pill says which of the two it is.
  const open = missions.filter((m) => !TERMINAL.includes(m.status));
  const running = open.filter((m) => missionIsRunning(m, stepsByMission[m.id] || [], briefNowMs));

  // The SAME `verdictByMission` map the pills are graded from, handed to the
  // hours arithmetic. Before this the headline number was computed from
  // `completed` and steps alone, so the brief could print "4.2h verified" beside
  // a FAIL pill on the one mission those hours came from.
  const verifiedHours = verifiedHoursWithSource(completed, stepsByMission, verdictByMission);

  const answered = approvals.filter((a) => a.answered);

  const highlights = [...recent]
    .sort((a, b) => Date.parse(b.closed_at || b.created_date) - Date.parse(a.closed_at || a.created_date))
    .slice(0, 12)
    .map((m) => {
      const exec = parseExecutor(m.executor);
      const steps = stepsByMission[m.id] || [];
      const snap = runtimeSnapshotFromSteps(steps);
      const hk = highlightKind(m, {
        verdict: verdictByMission.get(m.id) || null,
        snapshot: snap,
        steps,
        nowMs: briefNowMs,
      });
      const lastStep = steps[steps.length - 1];
      let description = m.summary || lastStep?.title || `${exec.name} · ${m.status}`;
      if (snap) {
        const parts = [snap.summary || description];
        if (snap.triage?.semantic_count) {
          parts.push(`${snap.triage.semantic_count} semantic hunks for review`);
        }
        if (snap.human_inputs != null) {
          parts.push(`${snap.human_inputs} human inputs`);
        }
        if (snap.crashes_count) {
          parts.push(`${snap.crashes_count} crash(es) recovered`);
        }
        description = parts.filter(Boolean).join(" · ");
      }
      return {
        mission_id: m.id,
        title: m.title || m.goal,
        description,
        kind: hk.kind,
        // One producer of this word. The snapshot is read by highlightKind as
        // one of the two graders, so the pill and the verdict cannot disagree
        // — and a completion with neither grader no longer borrows PASS from
        // the status column.
        label: hk.label,
        verified: hk.verified,
        verdict_source: hk.verdict_source,
        /* `verdict_source` says WHICH GRADER spoke; this says WHICH ROW of that
         * grader was taken and what was set aside to take it. A founder looking
         * at a FAIL on a mission the user remembers passing can now see that a later
         * attempt withdrew the pass, instead of having to trust the pill. */
        verdict_selection: verdictSelectionCitation(verdictChoice.get(m.id)),
        run_state: hk.run_state,
        status: m.status,
        executor: exec.name,
        closed_at: m.closed_at || null,
        step_count: steps.length,
        last_step_seq: lastStep?.seq ?? null,
        runtime_snapshot: snap ? {
          schema: snap.schema,
          phase: snap.phase,
          verified: snap.verified,
          unattended_hours: snap.unattended_hours,
          ledger_events: snap.citations?.ledger_events,
          graph: snap.graph || null,
          code_context: snap.code_context
            ? { digest: snap.code_context.digest, shown: snap.code_context.shown, node_count: snap.code_context.node_count }
            : null,
          graph_token_savings_estimate: snap.graph_token_savings_estimate ?? null,
          // Heuristic only — not a measured billing delta. UI must not claim proven savings.
          graph_token_savings_is_estimate: snap.graph_token_savings_estimate != null,
        } : null,
        citations: [
          { type: "mission", id: m.id },
          ...(snap ? [{ type: "runtime_snapshot", schema: snap.schema }] : []),
        ],
      };
    });

  // Open missions appear in the brief even if not closed in the window. They
  // are shown whether or not anybody is holding them — a mission nobody picked
  // up is exactly what the founder needs to see — but the pill comes from the
  // same derivation as the count, so a row cannot say RUN while `stats.running`
  // says nothing is.
  for (const m of open) {
    if (highlights.some((h) => h.mission_id === m.id)) continue;
    const steps = stepsByMission[m.id] || [];
    const exec = parseExecutor(m.executor);
    const hk = highlightKind(m, {
      verdict: verdictByMission.get(m.id) || null,
      snapshot: runtimeSnapshotFromSteps(steps),
      steps,
      nowMs: briefNowMs,
    });
    highlights.unshift({
      mission_id: m.id,
      title: m.title || m.goal,
      description: `${exec.name} · ${m.status} · ${steps.length} ledger steps synced`,
      kind: hk.kind,
      label: hk.label,
      verified: hk.verified,
      verdict_source: hk.verdict_source,
      verdict_selection: verdictSelectionCitation(verdictChoice.get(m.id)),
      run_state: hk.run_state,
      status: m.status,
      executor: exec.name,
      closed_at: null,
      step_count: steps.length,
      last_step_seq: steps[steps.length - 1]?.seq ?? null,
      runtime_snapshot: null,
      citations: [{ type: "mission", id: m.id }],
    });
  }

  // Backward-compatible approval-only list (same fields as before).
  const pendingDecisions = pending.map((item) => ({
    approval_id: item.approval_id,
    mission_id: item.mission_id,
    question: item.title,
    options: item.options,
    risk: item.risk,
    pattern: item.pattern,
    mission_goal: item.summary,
    twin: item.twin,
    citations: item.citations,
  }));

  const headline = buildHeadline({
    completed,
    stopped,
    failed,
    pending: judgment.items,
    // The same two arrays `stats.running` and `organization_running` are built
    // from, so the first sentence and the numbers under it cannot disagree.
    running,
    open,
    objectives,
    windowHours,
  });

  const priorities = Array.isArray(workspace?.founder_priorities)
    ? workspace.founder_priorities.filter((p) => FOUNDER_PRIORITY_OPTIONS.includes(p))
    : [];
  const memory = buildOrganizationMemory(approvals, objectives);
  const spine = buildBriefSpine({
    highlights,
    judgment,
    customerOps,
    memory,
    priorities,
  });
  const attention = estimateFounderAttentionMinutes(spine, judgment.count);
  const message = buildBriefMessage({
    workspaceName: workspace?.name,
    spine,
    judgmentCount: judgment.count,
    attention,
  });

  // Enrich judgment items with decision framing + deep links (same queue, richer).
  judgment.items = judgment.items.map((item) => ({
    ...item,
    href: briefItemHref(item),
    decision: frameFounderDecision(item, memory),
    tier: (item.risk === "high" || item.priority === 0) ? "critical" : "needs_founder",
  }));
  if (judgment.primary) {
    const enriched = judgment.items.find((i) => i.id === judgment.primary.id);
    if (enriched) judgment.primary = enriched;
  }

  return {
    schema: BRIEF_SCHEMA,
    generated_at: new Date().toISOString(),
    workspace_id: workspace?.id || null,
    workspace_name: workspace?.name || null,
    window_hours: windowHours,
    headline,
    message,
    attention,
    items: spine,
    priorities_used: priorities,
    stats: {
      completed: completed.length,
      stopped_safely: stopped.length,
      failed: failed.length,
      awaiting_you: judgment.count,
      awaiting_approvals: judgment.citations.pending_approvals,
      awaiting_customer: judgment.citations.customer_cases,
      running: running.length,
      verified_hours: verifiedHours.hours,
      /* The founder can ask this number how it knows. `null` when there is
       * nothing to source, which is the only case where the number is null too
       * — the pair is never half-present. */
      verified_hours_source: verifiedHours.hours_source,
      /* Hours that WERE reported and are not in the total because no grader
       * passed the mission. Zero and null-hours means nothing was measured;
       * a positive count and null-hours means work reported hours and none of
       * it was verified. The founder needs those told apart. */
      verified_hours_withheld_ungraded: verifiedHours.hours_withheld_ungraded,
    },
    highlights,
    pending_decisions: pendingDecisions,
    judgment,
    organization_running: running.length > 0,
    citations: {
      missions_in_window: recent.length,
      missions_total: missions.length,
      pending_approvals: judgment.citations.pending_approvals,
      customer_cases_needing_you: judgment.citations.customer_cases,
      precedent_count: answered.filter((a) => a.answered_by === "human").length,
      runtime_snapshots: completed.filter((m) => runtimeSnapshotFromSteps(stepsByMission[m.id] || [])).length,
    },
  };
}

/**
 * AI Team view — one card per executor with active or recent mission.
 *
 * `needs_founder` derives ONLY from the judgment queue (single founder
 * attention truth). When no queue is passed, one is built internally from the
 * same inputs via buildJudgmentQueue — same function, never parallel logic.
 *
 * @param {object[]} missions
 * @param {object[]} approvals
 * @param {Record<string, object[]>} [stepsByMission]
 * @param {object[]} [verdicts]
 * @param {object|null} [judgment] — buildJudgmentQueue output
 */
export function buildTeamView(missions, approvals, stepsByMission = {}, verdicts = [], judgment = null) {
  const queue = judgment || buildJudgmentQueue({ missions, approvals, stepsByMission });
  // First blocking approval per mission wins (stable under input order).
  const pendingByMission = new Map();
  for (const a of approvals.filter(isFounderBlockingApproval)) {
    if (!pendingByMission.has(a.mission_id)) pendingByMission.set(a.mission_id, a);
  }
  // Same selection rule as the brief and as `vuh.js` — see `selectVerdicts`.
  const verdictByMission = verdictByMissionId(verdicts);

  const byExecutor = new Map();
  for (const m of missions) {
    const exec = parseExecutor(m.executor);
    const key = exec.id;
    const entry = byExecutor.get(key) || { exec, mission: m, total: 0, active: 0, missionIds: new Set() };
    entry.total += 1;
    entry.missionIds.add(m.id);
    if (!TERMINAL.includes(m.status)) entry.active += 1;
    const mTime = Date.parse(m.closed_at || m.created_date) || 0;
    const eTime = Date.parse(entry.mission.closed_at || entry.mission.created_date) || 0;
    if (mTime > eTime) entry.mission = m;
    byExecutor.set(key, entry);
  }

  return [...byExecutor.values()].map(({ exec, mission: m, total, active, missionIds }) => {
    // Judgment item for this executor: prefer the displayed mission's item,
    // else the highest-priority item across its missions (queue is sorted).
    const judgmentItem = queue.items.find((i) => i.mission_id === m.id)
      || queue.items.find((i) => i.mission_id && missionIds.has(i.mission_id))
      || null;
    const steps = stepsByMission[m.id] || [];
    const pending = pendingByMission.get(m.id);
    const verdict = verdictByMission.get(m.id) || null;
    const confidence = missionConfidence(m, verdict, pending);
    const lastVerify = [...steps].reverse().find((s) => s.kind === "verify" || s.kind === "refuse");
    const lastStep = steps[steps.length - 1] || null;
    const needsFounder = Boolean(judgmentItem);
    const runState = missionRunState(m, steps, Date.now());
    const snap = runtimeSnapshotFromSteps(steps);
    const hk = highlightKind(m, { verdict, snapshot: snap, steps });
    const gradeLabel = hk.label === "PASS" || hk.label === "FAIL" || hk.label === UNVERIFIED
      ? hk.label
      : null;
    /* Terminal status is a FACT about the row — the mission stopped, and which
     * way it stopped is written on it. Everything short of that is a question
     * about the world ("is anyone on this?") that only the derivation answers. */
    const isTerminal = TERMINAL.includes(m.status);
    return {
      executor_id: exec.id,
      name: exec.name,
      role: exec.role,
      department_id: departmentForExecutor(exec.id),
      mission_id: m.id,
      mission: m.goal,
      status: m.status,
      // The run derivation travels WITH the status column, so a card consumer
      // never has to decide for itself what `status: "running"` means. §13:
      // "Their visible state must correspond to real Runtime state."
      run_state: runState,
      run_state_source: `mission_run_state:${m.id}`,
      /* Same grade the Brief highlight and Mission Control card stamp — Overview
       * reads the employee card, and must not invent a second PASS/UNVERIFIED. */
      verified: gradeLabel != null ? hk.verified : null,
      verdict_label: gradeLabel,
      verdict_source: gradeLabel != null ? hk.verdict_source : null,
      /* NOTHING ON A MISSION ROW MEASURES HEALTH, so this card no longer claims
       * to (§38).
       *
       * It used to be a five-way lookup on the status column rendered as praise:
       * `running → "Strong"`, `completed → "Excellent"`, and `else → "Idle"`.
       * It was sourced, so it was not fabrication — `health_source` honestly
       * said `mission_status:running` — but a source names where a value came
       * from, not whether the value means what it says. "Strong" about a
       * `running` row that no worker holds a lease on is the SAME untruth the
       * brief headline and the employee card were just cured of, in a friendlier
       * voice; and "Excellent" about a completion no independent verifier signed
       * is a grade this file elsewhere refuses to give ("a completion no
       * independent grader signed is not handled").
       *
       * Nothing warmer survives, because there is nothing left for health to
       * say that is its own. Whether work is happening is `run_state`, and it
       * is right there. Whether the work was any good is the VERDICT, and that
       * is `confidence` / `confidence_source` two lines down — null until a
       * verifier produced one. A third adjective over the same two facts is not
       * a third measurement, it is a second opinion, and a second opinion is
       * what this whole lane exists to delete.
       *
       * Health that IS measured lives on the department rollup
       * (`departments[].health` — a score with a source, null when nothing was
       * observed, because "no data is not perfect health"). This is the same
       * shape a hire with no mission of its own has always emitted: null value,
       * null source, and no `health_derived: true` flag pretending otherwise. */
      health: null,
      health_source: null,
      // Null unless a verifier or a real precedent sample produced it.
      confidence: confidence?.confidence ?? null,
      confidence_source: confidence?.confidence_source ?? null,
      /* `"Active"` was the literal every non-terminal mission got, whatever the
       * world was doing — the executor-card twin of the `"Working"` the hire
       * path stopped emitting. Both were `!TERMINAL.includes(status)` wearing a
       * founder-facing word: "this row has not stopped moving" restated as
       * "this is moving". A stranded `cli://` mission with no lease and no
       * linked machine scored `"Active"` on that test.
       *
       * It is now the derivation's own word, from the one exported table, so
       * the same state cannot be spelled two ways on two screens. And the
       * source names which of the two it is rather than citing the status
       * column for a word the status column did not produce. */
      eta: isTerminal
        ? (m.status === "refused" ? "Paused" : "Done")
        : (RUN_STATE_LABEL[runState] || "Standing by"),
      eta_source: isTerminal ? `mission_status:${m.status}` : `mission_run_state:${m.id}`,
      needs_founder: needsFounder,
      judgment_item_id: judgmentItem?.id || null,
      activity: agentActivity({
        needsFounder,
        status: m.status,
        lastStepKind: lastStep?.kind || null,
      }),
      last_step: lastStep
        ? {
          seq: lastStep.seq ?? null,
          kind: lastStep.kind || null,
          title: titleWithoutFalseVerified(lastStep.title || null, ledgerUnbound(verdict)),
        }
        : null,
      missions_total: total,
      missions_active: active,
      recent: titleWithoutFalseVerified(lastVerify?.title, ledgerUnbound(verdict))
        || m.summary
        || m.status,
      step_count: steps.length,
      citations: [{ type: "mission", id: m.id }],
    };
  });
}

/**
 * Mission Control cards.
 * @param {object[]} missions
 * @param {Record<string, object[]>} stepsByMission
 * @param {object[]} verdicts
 * @param {object[]} approvals
 */
export function buildMissionControl(missions, stepsByMission = {}, verdicts = [], approvals = []) {
  // Same selection rule as the brief and as `vuh.js` — see `selectVerdicts`.
  const verdictChoice = selectVerdicts(verdicts);
  // First blocking approval per mission wins (stable under input order).
  const pendingByMission = new Map();
  for (const a of approvals.filter(isFounderBlockingApproval)) {
    if (!pendingByMission.has(a.mission_id)) pendingByMission.set(a.mission_id, a);
  }

  // Caller (loadWorkspaceOSData) already applies MISSION_CAP — do not silently re-slice.
  return missions
    .filter((m) => !m.fleet_role || m.fleet_role !== "stream")
    .map((m) => {
      const steps = stepsByMission[m.id] || [];
      const chosenVerdict = verdictChoice.get(m.id);
      const verdict = chosenVerdict?.verdict;
      const pending = pendingByMission.get(m.id);
      const progress = missionProgress(m);
      const confidence = missionConfidence(m, verdict, pending);
      /* THE ONE DERIVATION, ON THE CARD — the field `missionState` reads.
       *
       * Mission cards were honest before this line existed, and that was the
       * problem. `missionState` in `src/lib/os-presentation.js` ran its own
       * heuristic over `status_label` and `machineMissionUiState` and arrived
       * at the same answers by a different route: a SECOND implementation of
       * "is anybody working on this". That is exactly the shape that produced
       * the idle brief and the running employee with no machine — two surfaces,
       * two private opinions, agreeing until the day they did not. Stamping it
       * here (with the ledger steps, which the view does not have) collapses
       * the reader to a lookup and makes the next divergence impossible rather
       * than merely unlikely. */
      const runState = missionRunState(m, steps, Date.now());
      const isTerminal = TERMINAL.includes(m.status);
      const snap = runtimeSnapshotFromSteps(steps);
      const hk = highlightKind(m, { verdict, snapshot: snap, steps });
      /* Only the grade words travel as `verdict_label`. RUN / WAIT / QUEUED /
       * NO WORKER are run-state claims — putting them under "verified" would
       * make Overview and Missions invent a second channel for the same fact. */
      const gradeLabel = hk.label === "PASS" || hk.label === "FAIL" || hk.label === UNVERIFIED
        ? hk.label
        : null;
      const timeline = steps
        .filter((s) => ["plan", "command", "verify", "refuse", "approval"].includes(s.kind))
        .slice(-8)
        .map((s) => ({ seq: s.seq, kind: s.kind, title: s.title }));

      /* A recommendation is advice, and advice nobody has is silence.
       *
       * The default used to be "No action needed" — which is a CLAIM about a
       * mission nothing was checked on — and a completed mission always got
       * "Review summary and merge if applicable" whether or not there was
       * anything to merge. Both now return null, and the founder's screen shows
       * nothing rather than a sentence that sounds like a conclusion.
       *
       * What survives is what has a basis: a pending decision (there is one, so
       * there is something to say), and a mission the runtime refused (it
       * stopped, and the ledger says why). */
      let recommendation = null;
      let recommendationSource = null;
      if (pending) {
        const twin = precedent(pending.question, approvals.filter((a) => a.answered));
        recommendation = twin.confident
          ? `Twin recommends ${twin.answer} — ${twin.reason}`
          : "Your judgment required";
        recommendationSource = twin.confident
          ? `precedent:${twin.agreed}-of-${twin.agreed + twin.opposed}`
          : `approval:${pending.id || "pending"}`;
      } else if (m.status === "refused") {
        recommendation = "Review why the mission stopped — check ledger";
        recommendationSource = "mission_status:refused";
      }

      return {
        mission_id: m.id,
        title: m.title || m.goal,
        // Null, never "Mission". A filler word rendered as impact is a fact the
        // founder never learned dressed as one the user did.
        impact: m.summary?.slice(0, 120) || m.repo || m.source || null,
        status: m.status,
        run_state: runState,
        run_state_source: `mission_run_state:${m.id}`,
        /* One word per state, from the one exported table. This branched on
         * `m.source === "cli"` and gave everything else `statusLabel(status)`,
         * whose `running → "On track"` is a claim about a mission's trajectory
         * made from the fact that a column says `running` — the same sentence
         * as `"Strong"` and `"Active"`, and it survived on the cloud path only
         * because nothing rendered it. The `cli://` branch had the opposite
         * fault: it called `machineMissionUiState(m)` with no evidence
         * argument, so a mission holding a live lease AND writing steps read
         * "Starting" while `run_state` beside it said WORKING.
         *
         * Terminal statuses keep their own words — "Complete" / "Stopped
         * safely" / "Failed" are facts about a row that stopped, not guesses
         * about a world. */
        /* Terminal statuses keep their own words — "Done" / "Stopped
         * safely" / "Failed" are facts about a row that stopped, not guesses
         * about a world. "Complete" used to disagree with RUN_STATE_LABEL's
         * "Done" and with the employee card's eta — four screens, two spellings
         * of the same terminal fact (G5). */
        status_label: isTerminal
          ? statusLabel(m.status)
          : (RUN_STATE_LABEL[runState] || statusLabel(m.status)),
        // Same rows, same evidence — so `machine_ui.state` cannot disagree with
        // `run_state` in the payload that carries both.
        machine_ui: m.source === "cli"
          ? machineMissionUiState(m, Date.now(), { hasEvidence: steps.length > 0 })
          : null,
        /* THE ONE GRADE, stamped beside the run state. Brief highlights already
         * carry `label`/`verified` from `highlightKind` → `missionVerdict`.
         * Without these fields Missions list/detail had no way to print the
         * same PASS/FAIL/UNVERIFIED the Brief showed for the same row. */
        verified: gradeLabel != null ? hk.verified : null,
        verdict_label: gradeLabel,
        verdict_source: gradeLabel != null ? hk.verdict_source : null,
        progress: progress?.progress ?? null,
        progress_source: progress?.progress_source ?? null,
        confidence: confidence?.confidence ?? null,
        confidence_source: confidence?.confidence_source ?? null,
        /* `confidence` is numbered off the Verdict row above, so the card says
         * which row that was. Without it a mission with two verdicts shows a
         * number whose evidence the reader cannot name. */
        verdict_selection: verdictSelectionCitation(chosenVerdict),
        recommendation,
        recommendation_source: recommendationSource,
        timeline,
        executor: parseExecutor(m.executor).name,
        step_count: steps.length,
        closed_at: m.closed_at || null,
        citations: [{ type: "mission", id: m.id }],
      };
    });
}

/** @param {string} status */
function statusLabel(status) {
  const map = {
    completed: "Done",
    refused: "Stopped safely",
    failed: "Failed",
    running: "On track",
    verifying: "Verifying",
    awaiting_approval: "Needs approval",
  };
  return map[status] || status;
}

/**
 * §22 provenance for exactly one memory row: WHEN it formed, WHO decided it,
 * and the row it came from.
 *
 * "Memory must retain provenance. Generated text does not automatically become
 * company truth." The Memory screen rendered a title, a blurb and a count, and
 * a founder reading it could not tell whether a precedent was earned last
 * Tuesday or last quarter, by them or by a teammate, from which decision. Text
 * with no origin is exactly what §22 says must not become the company's truth.
 *
 * Every field is a value lifted off a real row or `null`, and a `*_source` is
 * non-null if and only if its value is — enforced here, not assumed, and
 * asserted in `test/memory-keeps-its-provenance.test.js`. `null` means the row
 * could not say, and the display layer turns it into the word UNKNOWN rather
 * than into a blank that reads like "nobody". There is no default and no guess: a
 * plausible actor in this field would be the §38 fabrication with the longest
 * reach in the product, because a precedent is what the company later acts on.
 *
 * @param {{formed_at?: string|null, formed_at_field?: string|null,
 *          decided_by?: string|null, decided_by_field?: string|null,
 *          source_type?: string|null, source_id?: string|null,
 *          mission_id?: string|null}} [fields]
 */
export function memoryProvenance(fields = {}) {
  const real = (v) => {
    const s = typeof v === "string" ? v.trim() : "";
    return s ? s : null;
  };
  /* All or nothing, both ways. A value with no field name behind it is the
   * shape `honest-display.js` already refuses for percentages — "no source, no
   * number" — and a field name beside a null value is a citation for nothing.
   * Enforcing it here means a future caller cannot half-populate provenance and
   * have the screen present the half as whole. */
  const pair = (value, source) => {
    const v = real(value);
    const s = real(source);
    return v && s ? [v, s] : [null, null];
  };
  const [formedAt, formedAtSource] = pair(fields.formed_at, fields.formed_at_field);
  const [decidedBy, decidedBySource] = pair(fields.decided_by, fields.decided_by_field);
  const [sourceId, sourceType] = pair(fields.source_id, fields.source_type);
  return {
    formed_at: formedAt,
    formed_at_source: formedAtSource,
    decided_by: decidedBy,
    decided_by_source: decidedBySource,
    source_type: sourceType,
    source_id: sourceId,
    mission_id: real(fields.mission_id),
  };
}

/**
 * Organization Memory from answered approvals (Twin fold).
 * @param {object[]} approvals
 */
export function buildOrganizationMemory(approvals, objectives = []) {
  const answered = approvals.filter((a) => a.answered);
  const human = answered.filter((a) => a.answered_by === "human");
  const profile = twinProfile(answered);

  const memories = profile.slice(0, 12).map((p) => ({
    type: p.confident ? "Policy learned" : "Precedent forming",
    title: p.confident
      ? `"${p.answer}" auto-applies for this class of decision`
      /* `p.label`, not `p.pattern`. The pattern is the Twin's matching key and
       * reads like one — see twin.js `patternLabel` for the exact string this
       * used to put in front of a founder. */
      : `Pattern emerging: ${p.label.slice(0, 80)}`,
    description: p.confident
      ? `You answered "${p.answer}" consistently ${p.agreed} times. Twin may handle similar questions.`
      : p.opposed > 0
        ? `You have answered both ways (${p.agreed} vs ${p.opposed}) — still yours to decide.`
        : `${p.agreed} of 3 decisions recorded — not enough for autonomy yet.`,
    stat: `${p.agreed} precedent${p.agreed === 1 ? "" : "s"} · ${p.label.slice(0, 40)}`,
    confident: p.confident,
    citations: p.examples.map((q, i) => ({ type: "approval_example", index: i, question: q })),
    provenance: memoryProvenance({
      ...p.source,
      source_type: "approval",
      source_id: p.source.approval_id,
    }),
  }));

  if (human.length) {
    /* The rollup is a fold, not a decision — so its provenance is the fold's
     * own: the most recent answer that changed it. That row is a real Approval
     * and the founder can open it; "when did this last move, and who moved it"
     * is the only honest thing a count of many decisions can cite. */
    const newest = human.reduce(
      (best, a) => (
        (Date.parse(a?.answered_at || a?.created_date || "") || 0)
          > (Date.parse(best?.answered_at || best?.created_date || "") || 0) ? a : best
      ),
      human[0],
    );
    memories.unshift({
      type: "Organization",
      title: "Your company remembers how it decides",
      description: `${human.length} founder decisions are folded into the Twin. Uninstalling would lose this operational judgment.`,
      stat: `${human.length} founder decisions logged`,
      confident: true,
      citations: [{ type: "precedent_fold", count: human.length }],
      provenance: memoryProvenance({
        formed_at: newest?.answered_at || newest?.created_date || null,
        formed_at_field: newest?.answered_at ? "Approval.answered_at" : (newest?.created_date ? "Approval.created_date" : null),
        decided_by: newest?.answered_by_email || null,
        decided_by_field: newest?.answered_by_email ? "Approval.answered_by_email" : null,
        source_type: "approval",
        source_id: newest?.id || null,
        mission_id: newest?.mission_id || null,
      }),
    });
  }

  // What the company LEARNED by doing, not only by being asked.
  //
  // This function folded answered Approvals and nothing else, so the memory was
  // a record of the founder's decisions and contained no record of the
  // company's WORK. An Objective that was planned, delegated, executed by a
  // worker and then confirmed by a Verdict is the strongest evidence this
  // system can produce about what actually works — and it was discarded the
  // moment the objective closed.
  //
  // WHAT THE ROW MAY NOT SAY (audit v2 F4). It said "achieved and
  // independently verified", and this plane cannot know that: a base44
  // Verdict is written either by the cloud `verify` function or by the CLI
  // close as `verifier: "cli://local"` — the worker's own machine reporting —
  // and an evidence entry cites the row by id and nothing more. The supabase
  // plane stores who vouched (`verdicts.attestation`) and says "independent"
  // only for a distinct credential; this one has no such column, so the row
  // names the Verdicts it cites and says who wrote them is not recorded.
  //
  // Two conditions, both from §38, and both narrow on purpose:
  //
  //   status === "achieved"     a plan that ran is not a lesson; a plan that
  //                             was CONFIRMED to have worked is.
  //   at least one verdict      an outcome with no verdict citation is a claim
  //                             about work, not evidence of it. Folding those
  //                             would let "the manager said it finished" become
  //                             "the company knows this works", which is the
  //                             fabrication this file exists to refuse.
  //
  // Citations are followable rows (`verdict` id + the `mission_id` that carried
  // it), never a generated summary — the same rule the approval memories above
  // already keep.
  // `Array.isArray`, not `|| []`. This runs inside the snapshot every founder
  // loads, so a caller that passes a string, an object, or anything else must
  // cost them the memory section and never the whole morning brief.
  const proven = (Array.isArray(objectives) ? objectives : []).filter((o) => {
    if (o?.status !== "achieved") return false;
    return (o.evidence || []).some((e) => e?.type === "verdict" && e.id);
  });

  for (const o of proven.slice(0, 6)) {
    const verdicts = (o.evidence || []).filter((e) => e?.type === "verdict" && e.id);
    /* WHEN it formed: the objective closed, or failing that the moment the
     * evidence was observed. Both are recorded times, not `Date.now()` — a
     * memory stamped with the moment the snapshot was BUILT would say the
     * company learned this while the founder was looking at it. */
    const observed = verdicts
      .map((e) => e.observed_at)
      .filter((t) => typeof t === "string" && t.trim())
      .sort()
      .pop() || null;
    memories.unshift({
      type: "Outcome verified",
      title: `"${String(o.statement || o.title || "an objective").slice(0, 80)}" was achieved, citing ${verdicts.length} Verdict${verdicts.length === 1 ? "" : "s"}`,
      description: o.outcome_summary
        ? String(o.outcome_summary)
        : `${verdicts.length} Verdict${verdicts.length === 1 ? "" : "s"} cited. Whether ${verdicts.length === 1 ? "it was" : "they were"} `
          + "written by the worker's own machine or by the cloud verifier is not recorded on this plane.",
      stat: `${verdicts.length} verified mission${verdicts.length === 1 ? "" : "s"}`,
      confident: true,
      citations: verdicts.map((e) => ({ type: "verdict", id: e.id, mission_id: e.mission_id ?? null })),
      /* WHO decided: the manager that owns the outcome, named by its URI —
       * §22 accepts a machine principal, and this one is a real field on a real
       * row. It is not the verifier: the verifier is named ON the Verdict this
       * cites, which is the point of citing an id the founder can open rather
       * than copying a name out of it. An objective with no manager reads
       * UNKNOWN; `owner_agent_id` is deliberately not substituted, because a
       * hired Agent owning the outcome is a different claim from a Super Agent
       * managing it. */
      provenance: memoryProvenance({
        formed_at: o.closed_at || observed,
        formed_at_field: o.closed_at ? "Objective.closed_at" : (observed ? "Objective.evidence[].observed_at" : null),
        decided_by: o.owner_super_agent || null,
        decided_by_field: o.owner_super_agent ? "Objective.owner_super_agent" : null,
        source_type: "verdict",
        source_id: verdicts[0]?.id || null,
        mission_id: verdicts[0]?.mission_id || null,
      }),
    });
  }

  return memories;
}

/**
 * Deterministic founder Q&A — no LLM, cites brief data.
 * @param {string} query
 * @param {{ brief: ReturnType<typeof buildMorningBrief>, team: ReturnType<typeof buildTeamView>, missions: ReturnType<typeof buildMissionControl>, memory: ReturnType<typeof buildOrganizationMemory>, departments?: ReturnType<typeof buildDepartments> }} ctx
 */
export function answerFounderQuery(query, ctx) {
  const q = String(query || "").trim().toLowerCase();
  const { brief, team, missions, memory, customer_ops, departments } = ctx;

  if (!q) {
    return emptyQuery(brief);
  }

  // Department-grounded answers — longest name wins ("customer operations"
  // before "operations"). Derived rollup state only, never invented.
  const namedDept = departments?.departments
    ?.filter((d) => q.includes(d.name.toLowerCase()))
    .sort((a, b) => b.name.length - a.name.length)[0] || null;
  if (namedDept) {
    const d = namedDept;
    if (!d.staffed) {
      const roles = d.suggested_roles.slice(0, 3).join(", ");
      return {
        answer: `${d.name} is not staffed yet — no missions have run there. It is part of the organization and ready: suggested first hires ${roles}. Route a mission to bring it online.`,
        citations: [{ type: "department", id: d.id }],
      };
    }
    const parts = [`${d.name}: ${d.headline}.`];
    const c = d.counts;
    const countBits = [
      c.active ? `${c.active} active` : null,
      c.completed ? `${c.completed} completed` : null,
      c.stopped ? `${c.stopped} stopped safely` : null,
      c.failed ? `${c.failed} failed` : null,
    ].filter(Boolean);
    if (countBits.length) parts.push(`Missions: ${countBits.join(" · ")}.`);
    if (d.customer_ops) {
      parts.push(`Cases: ${d.customer_ops.open} open, ${d.customer_ops.human_required} need human, ${d.customer_ops.resolved} resolved.`);
    }
    if (d.agents.length) {
      parts.push(`Team: ${d.agents.map((a) => `${a.name} (${a.missions_active} active)`).join(", ")}.`);
    }
    if (d.health) parts.push(`Health ${d.health.score} — ${d.health.label}.`);
    if (d.needs_you) parts.push(`${d.needs_you} judgment${d.needs_you === 1 ? "" : "s"} in your queue.`);
    return { answer: parts.join(" "), citations: d.citations };
  }

  if (departments && (q.includes("healthy") || q.includes("health"))) {
    const staffed = departments.departments.filter((d) => d.staffed);
    if (!staffed.length) {
      return {
        answer: "No departments are staffed yet. Run missions or connect Customer Operations to bring the organization online.",
        citations: brief.citations,
      };
    }
    const worst = staffed
      .filter((d) => d.health)
      .sort((a, b) => a.health.score - b.health.score)[0] || null;
    const lines = [
      `${staffed.length} of ${departments.totals.departments} departments staffed. ${departments.totals.needs_you ? `${departments.totals.needs_you} judgment(s) awaiting you.` : "Nothing awaiting you."}`,
      ...staffed.filter((d) => d.health).map((d) => `· ${d.name}: ${d.health.score} ${d.health.label} — ${d.headline}`),
    ];
    if (worst && worst.health.score < 75) {
      lines.push(`Attention: ${worst.name} is ${worst.health.label.toLowerCase()} (${worst.health.score}).`);
    }
    return {
      answer: lines.join("\n"),
      citations: staffed.flatMap((d) => d.citations),
    };
  }

  if (departments && (q.includes("department") || q.includes("organization") || q.includes("org "))) {
    const lines = departments.groups.map((g) => {
      const bits = [`${g.staffed_count}/${g.department_ids.length} staffed`];
      if (g.needs_you) bits.push(`${g.needs_you} awaiting you`);
      return `· ${g.label}: ${bits.join(" · ")}`;
    });
    if (departments.unassigned.mission_count) {
      lines.push(`· Unassigned: ${departments.unassigned.mission_count} mission(s)${departments.unassigned.needs_you ? ` · ${departments.unassigned.needs_you} awaiting you` : ""}`);
    }
    return {
      answer: `Organization — ${departments.totals.staffed} of ${departments.totals.departments} departments staffed:\n${lines.join("\n")}`,
      citations: brief.citations,
    };
  }

  if (q.includes("slept") || q.includes("overnight") || q.includes("what happened")) {
    const lines = brief.highlights.map(
      (h) => `· ${h.title} — ${h.label} (${h.status})`,
    );
    /* `${null}h verified` was reachable the moment the hours were honest about
     * being unmeasured — and honest is now the common case, not the rare one.
     * Unknown gets a sentence here, never an interpolated null, and when hours
     * WERE reported and no grader passed them the answer says that instead of
     * implying nothing ran. */
    const hours = brief.stats.verified_hours != null
      ? `${brief.stats.verified_hours}h verified`
      : brief.stats.verified_hours_withheld_ungraded
        ? `no hours verified — ${brief.stats.verified_hours_withheld_ungraded} completed mission(s) reported hours nothing graded`
        : "no hours verified";
    const body = lines.length
      ? `While you were away: ${hours} across ${brief.stats.completed} completed mission(s). ${brief.stats.stopped_safely ? `${brief.stats.stopped_safely} stopped safely. ` : ""}${brief.stats.awaiting_you ? `${brief.stats.awaiting_you} awaiting you.` : ""}\n\n${lines.join("\n")}`
      : "No missions closed in this window. Link the morning CLI or start a mission.";
    return {
      answer: body,
      citations: brief.citations,
    };
  }

  if (q.includes("stop") || q.includes("why did") || q.includes("engineering")) {
    const stopped = brief.highlights.filter((h) => h.status === "refused" || h.status === "failed");
    if (!stopped.length) {
      return {
        answer: "No missions stopped or failed in this window.",
        citations: brief.citations,
      };
    }
    const lines = stopped.map((h) => `· ${h.title}: ${h.description}`);
    return {
      answer: `Stopped missions:\n${lines.join("\n")}`,
      citations: stopped.flatMap((h) => h.citations),
    };
  }

  if (q.includes("company") || q.includes("workspace")) {
    return {
      answer: `Workspace ${brief.workspace_name || "—"}: ${brief.stats.running} running, ${brief.stats.completed} completed in the last ${brief.window_hours}h, ${brief.stats.awaiting_you} awaiting judgment.`,
      citations: brief.citations,
    };
  }

  if (q.includes("attention") || q.includes("deserve") || q.includes("today")
    || (q.includes("focus") && !q.includes("company"))) {
    const primary = brief.judgment?.primary
      || (brief.pending_decisions?.[0]
        ? {
          title: brief.pending_decisions[0].question,
          twin: brief.pending_decisions[0].twin,
          citations: brief.pending_decisions[0].citations,
          kind: "approval",
        }
        : null);
    const parts = [];
    if (primary) {
      const twinBit = primary.twin?.confident ? ` — Twin recommends ${primary.twin.answer}` : "";
      parts.push(
        primary.kind === "customer_case"
          ? `Customer case: ${String(primary.title).slice(0, 120)}`
          : `Decision: ${String(primary.title).slice(0, 120)}${twinBit}`,
      );
      if (brief.judgment?.count > 1) {
        parts.push(`${brief.judgment.count - 1} more in your judgment queue.`);
      }
    }
    const running = missions.filter((m) => m.status === "running" || m.status === "awaiting_approval");
    if (running.length) parts.push(`${running.length} active mission(s) in Mission Control.`);
    if (!parts.length) parts.push("Nothing urgent. Review completed missions or start new work.");
    return {
      answer: parts.join("\n"),
      citations: primary?.citations || brief.citations,
    };
  }

  if (q.includes("can wait") || q.includes("defer") || q.includes("later")) {
    const judgmentIds = new Set(
      (brief.judgment?.items || []).map((i) => i.mission_id).filter(Boolean),
    );
    const canWait = missions.filter(
      (m) => (m.status === "running" || m.status === "verifying")
        && !judgmentIds.has(m.mission_id),
    );
    if (!canWait.length) {
      return {
        answer: brief.judgment?.count
          ? "Nothing deferred — everything open is in your judgment queue or already closed."
          : "Nothing in flight that needs deferral. Queue is clear.",
        citations: brief.citations,
      };
    }
    const lines = canWait.slice(0, 6).map(
      (m) => `· ${m.title || m.mission_id} — ${m.status} · no founder gate`,
    );
    return {
      answer: `Can wait (Runtime — no founder gate):\n${lines.join("\n")}`,
      citations: canWait.flatMap((m) => m.citations || []),
    };
  }

  if (q.includes("memory") || q.includes("precedent") || q.includes("policy") || q.includes("twin")) {
    if (!memory.length) {
      return { answer: "No organizational memory yet. Answer approval questions to teach the Twin.", citations: {} };
    }
    const lines = memory.slice(0, 5).map((m) => `· ${m.title}`);
    return {
      answer: `Organization memory:\n${lines.join("\n")}`,
      citations: { precedent_count: brief.citations.precedent_count },
    };
  }

  if (q.includes("team") || q.includes("agent")) {
    if (!team.length) {
      return { answer: "No agents with missions yet.", citations: brief.citations };
    }
    const lines = team.map((a) => `· ${a.name} (${a.role}): ${a.mission?.slice(0, 60) || a.status}${a.needs_founder ? " — needs you" : ""}`);
    return {
      answer: `AI team:\n${lines.join("\n")}`,
      citations: team.flatMap((a) => a.citations),
    };
  }

  if (q.includes("customer") || q.includes("support") || q.includes("churn") || q.includes("case")) {
    if (!customer_ops?.stats?.open) {
      return {
        answer: "No open customer cases. Customer Operations is ready when conversations arrive.",
        citations: {},
      };
    }
    const lines = [
      `Customer Operations: ${customer_ops.stats.open} open, ${customer_ops.stats.human_required} need human, ${customer_ops.stats.founder_queue} in founder queue.`,
    ];
    if (customer_ops.intelligence?.recurring_issues?.length) {
      const r = customer_ops.intelligence.recurring_issues[0];
      lines.push(`Recurring: ${r.pattern} (${r.count}×).`);
    }
    if (customer_ops.intelligence?.recommendations?.length) {
      lines.push(`Recommendation: ${customer_ops.intelligence.recommendations[0].text}`);
    }
    return { answer: lines.join("\n"), citations: customer_ops.citations || {} };
  }

  return {
    answer: "Ask about overnight activity, what needs attention, what can wait, team status, departments, company health, customer cases, or organization memory.",
    citations: brief.citations,
  };
}

function emptyQuery(brief) {
  return {
    answer: brief.headline.primary + (brief.headline.secondary ? ` ${brief.headline.secondary}` : ""),
    citations: brief.citations,
  };
}

/**
 * Full OS snapshot for one workspace.
 */
export function buildOSSnapshot({
  workspace,
  missions,
  approvals,
  verdicts = [],
  stepsByMission = {},
  windowHours = 24,
  customerCases = [],
  caseMessages = [],
  agents = [],
  environments = [],
  objectives = [],
  plans = [],
  beliefs = [],
  deliberations = [],
  policies = [],
  /* Observed repositories, so the planner can ground a first verifier in this
     company's own stack rather than in another company's history. */
  repositories = [],
}) {
  // Agents are handed in so headcount comes from hired rows, never from the
  // role catalogue (§38: a workspace with zero hires is NOT STAFFED).
  const customer_ops = buildCustomerOpsDepartment(customerCases, caseMessages, agents);
  const brief = buildMorningBrief({
    workspace,
    missions,
    approvals,
    verdicts,
    stepsByMission,
    windowHours,
    customerOps: customer_ops,
    objectives,
    plans,
    deliberations,
    environments,
  });
  const environmentsById = Object.fromEntries(
    (environments || []).filter((e) => e?.id).map((e) => [e.id, e]),
  );
  const executorTeam = buildTeamView(missions, approvals, stepsByMission, verdicts, brief.judgment);
  const team = mergeAgentsIntoTeam(
    agents,
    executorTeam,
    missions,
    brief.judgment,
    environmentsById,
    // Ledger evidence, so the employee card asks the run derivation the same
    // question the mission card does instead of reading the status column.
    stepsByMission,
  );
  const departments = mergeAgentsIntoDepartments(
    buildDepartments({
      missions,
      stepsByMission,
      judgment: brief.judgment,
      customerOps: customer_ops,
      agents,
    }),
    agents,
  );
  const missionCards = buildMissionControl(missions, stepsByMission, verdicts, approvals);
  const memory = buildOrganizationMemory(approvals, objectives);

  const coLines = customerOpsBriefLines(customer_ops);
  if (coLines.length && brief.headline) {
    brief.customer_ops_summary = coLines.join(" ");
    brief.stats.founder_customer_queue = customer_ops.stats.founder_queue;
  }

  const assembled = {
    brief,
    team,
    departments,
    agents: agents.filter((a) => isHireReadyForTeam(a)),
    environments: (environments || []).map((e) => publicEnvironment(e)),
    missions: missionCards,
    // The management layer's own state, handed back beside the work it manages.
    // A Super Agent reads its objectives from the SAME single snapshot call the
    // founder's dashboard reads — there is no second view of the company.
    objectives: (objectives || []).map((o) => publicObjective(
      o,
      (plans || []).find((p) => p?.objective_id === o.id) || null,
    )),
    /* Whether that layer is running AT ALL, beside the objectives it owns.
     * Per-objective `last_tick_at` cannot answer it: "never" reads the same for
     * a ten-second-old objective and a scheduler that died three weeks ago, and
     * the scheduler is a GitHub Actions cron whose own comments say it can stop
     * silently. Company-level, derived from the rows already loaded. */
    management: managementLiveness(objectives),
    /* THE FOUNDER'S OWN RULES, as rows rather than as a regex over memory.
     * `PoliciesView` filtered `snapshot.memory` for the words "policy" and
     * "precedent" and rendered the matches, so the Policies screen and the
     * Memory screen showed the same things and neither was a rule. These are
     * Policy rows, and `super-agent-tick.js` reads the same ones before it
     * delegates — one list, one meaning. */
    policies: (policies || []).map((p) => ({
      id: p.id,
      kind: p.kind,
      params: p.params || {},
      note: p.note || null,
      status: p.status || "active",
      created_by: p.created_by || null,
      created_date: p.created_date || null,
      retired_at: p.retired_at || null,
      description: describePolicy(p),
    })),
    memory,
    customer_ops,
    /* WHAT THIS COMPANY IS BUILT OUT OF, as observed rather than as guessed.
     * Read by `deriveDoneWhen` for a company with no verified history yet — the
     * founder's FIRST objective, which until now went out with no verifier at all
     * and therefore could not close on evidence. Only fields the observation
     * actually established: a repository registered by name alone carries nulls,
     * and nulls derive nothing. */
    repositories: (repositories || []).map((r) => ({
      id: r.id,
      full_name: r.full_name || null,
      language: r.language ?? null,
      framework: r.framework ?? null,
      package_manager: r.package_manager ?? null,
      has_tests: r.has_tests ?? null,
    })),
    judgment: brief.judgment,
    /* THE ONE METRIC THE COMPANY SAYS IT RUNS ON, finally derived somewhere.
     *
     * `brief.stats.verified_hours` is the same hours arithmetic in a different
     * shape and stays where it is — the morning screen reads it — but it is a
     * headline number with no denominator, no repudiation term and no name that
     * matches the metric the strategy documents talk about. This block carries
     * both halves: hours an independent grader passed AND the work that was
     * verified and then taken back, each with the rows it came from.
     *
     * Every field inside is `null` when no row produced it. The regret rate the
     * pricing thesis actually needs — a customer repudiating a billed hour
     * inside seven days — is UNKNOWN here and will stay UNKNOWN until something
     * records one. Rendering that as 0% would have been the most flattering
     * number in the product and the least earned (§38). */
    vuh: buildVUH({ missions, stepsByMission, verdicts, objectives, approvals }),
    generated_at: brief.generated_at,
  };

  /* THE COMPANY BRAIN'S READ-ONLY VIEW, assembled last because it reads the
   * snapshot the lines above just built.
   *
   * It is computed here rather than in a second endpoint for the reason this
   * whole file exists: there is ONE view of the company, and a Brain with a
   * private one would be wrong exactly when the founder was looking at
   * something else. It decides nothing and writes nothing — `brainView` is the
   * inert half of the layer, safe on a surface that is merely being looked at.
   *
   * With no Belief or Deliberation rows loaded (an undeployed entity, a fresh
   * workspace) it still reports what the live rows say and UNKNOWN for the
   * rest, which is why it is unconditional: a section that vanishes when the
   * company has learned nothing is a section that cannot say "nothing has been
   * learned yet".
   *
   * Imported lazily-by-position rather than at the top of the file only in the
   * sense that this is the last thing computed; the dependency is one-way
   * (brain reads brief, never the reverse) and there is no cycle. */
  assembled.brain = brainView({
    snapshot: assembled,
    workspace,
    beliefs,
    deliberations,
    approvals,
  });

  return assembled;
}
