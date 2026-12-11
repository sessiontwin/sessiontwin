/**
 * The management layer, as words a founder reads — THE-COMPANY.md §9, §12, §14.
 *
 * §9 is the whole reason this file exists, and it is one sentence:
 *
 *     An AI Employee owns WORK. A Super Agent owns an OUTCOME.
 *
 * Everything below keeps those two apart. A manager card never carries a
 * mission, a status or a tool — it carries objectives. The people are shown
 * beside it, explicitly as the employees its plan steps NAME, so the founder
 * can see that the manager delegates rather than works.
 *
 * WHY THERE IS NO ROSTER OF SUPER AGENTS
 *
 * `DEPARTMENT_REGISTRY` lists eighteen departments and `superAgentUri()` will
 * happily mint a manager URI for every one of them. Rendering that list would
 * be eighteen managers the company never had — the exact fabricated staffing
 * §12 and §38 forbid, in the management layer instead of the workforce. So a
 * Super Agent appears on this surface for one reason only: a REAL Objective row
 * in this workspace names it in `owner_super_agent`. No objective, no manager.
 *
 * Two consequences, both deliberate:
 *
 *   · A department with no objective shows nothing here. That is NOT STAFFED,
 *     said by absence, and the view says it in words.
 *   · An objective with no `owner_super_agent` is not evidence of a manager. It
 *     is an UNMANAGED OUTCOME, and `unmanagedObjectives()` reports it as one
 *     rather than inventing an owner for it.
 *
 * ONE OTHER WAY A MANAGER MAY APPEAR — AND WHY IT IS NOT THE ROSTER
 *
 * A HIRED PERSON who leads a department (`outcome_owner` + `leads_department_id`,
 * Model C) also produces a card, before any objective exists. That is not the
 * eighteen-department roster returning: the difference is that a registry entry
 * is a seat this company may never have filled, while a lead is an `Agent` row
 * the founder created by pressing Hire. Refusing to show them is the mirror-image
 * fiction — a company that hired someone to run Social being told Social has
 * nobody. Their card owns nothing and says so (`NOT_MANAGING`); it never borrows
 * another department's objectives, and no card is ever minted from a URI alone.
 * docs/SOCIAL-SUPER-AGENT.md §2.
 *
 * AND NO SECOND "NEEDS YOU" COUNT
 *
 * `buildJudgmentQueue` is the one queue (§17), and its docstring forbids a
 * parallel count. This module reads it through `needsYouObjectiveIds` and never
 * counts blocked objectives for itself — a manager that needs a human is a row
 * in that queue, not a badge invented here.
 *
 * Base44 cutover step 2 (2026-08-30): `leadPersonFromObjectives` now comes
 * from the first-class `./outcome-ownership.js` copy. `super-agent.js` stays
 * on base44/shared — it is the 1,600-line management-layer pure-function
 * engine (imports done-when-vocabulary.js, machine-claim.js, twin.js), not a
 * presentation constant; see the cutover-step-2 report.
 */
import { superAgentUri } from "../../base44/shared/super-agent.js";
import { deptLabel } from "./os-presentation.js";
import { NOT_STAFFED, UNKNOWN, hiredEmployees, realText } from "./honest-display.js";
import { leadPersonFromObjectives } from "./outcome-ownership.js";
import {
  NOT_STARTED,
  isTerminalObjective,
  needsYouObjectiveIds,
  objectiveProgress,
  superAgentId,
  superAgentNameFromUri,
} from "./objective-presentation.js";

/** What the founder reads for a manager that owns nothing. */
export const NOT_MANAGING = "Owns no outcome in this snapshot";

/** A department-less manager is company-wide, not "Unassigned". */
export const COMPANY_WIDE = "Company-wide";

/**
 * How much of this manager's work has actually been PROVED.
 *
 * Summed from `objectiveProgress`, which reads `steps_verified` / `steps_total`
 * off the payload and computes nothing. A step reaches `verified` only on an
 * independent Verdict, so this is the only count on the surface that is allowed
 * to read as done — and it is never a percentage (see objective-presentation's
 * first refusal: a plan that never ran must not look like 0% of something in
 * motion).
 *
 * Three distinct answers, and conflating any two of them would be a fiction:
 *   · no plan row was read at all           → UNKNOWN
 *   · plans exist but produced no mission    → NOT STARTED
 *   · work ran                               → "n of m verified"
 */
export function superAgentProgress(objectives) {
  const list = Array.isArray(objectives) ? objectives : [];
  let verified = 0;
  let total = 0;
  let missions = 0;
  let knownPlans = 0;
  let unknownPlans = 0;

  for (const objective of list) {
    const progress = objectiveProgress(objective);
    if (!progress.known) {
      unknownPlans += 1;
      continue;
    }
    knownPlans += 1;
    verified += progress.verified;
    total += progress.total;
    missions += progress.missions;
  }

  if (knownPlans === 0) {
    return { known: false, started: false, verified: null, total: null, unknownPlans, text: UNKNOWN };
  }
  const caveat = unknownPlans > 0 ? ` · ${unknownPlans} plan(s) not in this snapshot` : "";
  if (missions === 0) {
    return { known: true, started: false, verified, total, unknownPlans, text: NOT_STARTED };
  }
  return {
    known: true,
    started: true,
    verified,
    total,
    unknownPlans,
    text: `${verified} of ${total} verified${caveat}`,
  };
}

/**
 * The one step this manager currently has in flight, or null.
 *
 * `delegated` alone is a claim the Super Agent wrote down; a `mission_id` is a
 * fact the mission funnel produced. Both are required, for the same reason
 * `objectiveState` refuses to animate Working without a mission.
 */
export function superAgentInFlight(objectives) {
  for (const objective of Array.isArray(objectives) ? objectives : []) {
    for (const step of Array.isArray(objective?.plan) ? objective.plan : []) {
      if (String(step?.status || "") === "delegated" && step?.mission_id) {
        return {
          objectiveId: objective.id,
          missionId: step.mission_id,
          title: realText(step.title, step.goal, objective.statement) || UNKNOWN,
        };
      }
    }
  }
  return null;
}

/**
 * `.st` class for a manager. `working` is claimed only with a mission in
 * flight; a manager with nothing open is `offline`, which is honest — it is not
 * managing anything, and a green dot would say otherwise.
 */
export function superAgentState(card) {
  if (!card) return "offline";
  if (card.needsYou > 0) return "blocked";
  if (card.open === 0) return "offline";
  if (card.inFlight) return "working";
  return "waiting";
}

const STATE_WORD = Object.freeze({
  working: "Work in flight",
  waiting: "Between passes",
  blocked: "Needs you",
  offline: "Nothing open",
});

export function superAgentStateLabel(card) {
  const state = superAgentState(card);
  // "Between passes" would say the manager has been round at least once. A
  // manager with nothing on record has not, and NOT STARTED is the word for it.
  if (state === "waiting" && !card?.lastPassAt) return NOT_STARTED;
  return STATE_WORD[state] || UNKNOWN;
}

/**
 * The one sentence the founder needs about a manager: what is it doing?
 *
 * Never "complete", never "done", never a percentage. The only positive claim
 * it makes is that a named step is in flight, and that claim is backed by a
 * mission id. Everything else is a description of absence.
 */
export function superAgentDoing(card) {
  if (!card) return UNKNOWN;
  if (card.needsYou > 0) return "Waiting on you — it has no move it is allowed to make.";
  if (card.owned === 0) return NOT_MANAGING;
  if (card.open === 0) return "Nothing open. Every outcome it owned has closed.";
  if (card.inFlight) return `Delegated — ${card.inFlight.title}`;
  if (!card.lastPassAt) return "Has not run yet. No pass has been recorded on anything it owns.";
  return "Between passes. Nothing is delegated right now.";
}

/**
 * The employees this manager's plan steps actually name.
 *
 * Three outcomes, exactly as `objectiveStaff` draws them: a step with no
 * `agent_id` is NOT STAFFED, an `agent_id` this snapshot cannot resolve to a
 * hired row is UNKNOWN, and only a hired row is a person. Saying NOT STAFFED
 * for an id we merely failed to resolve would be a fabrication in the other
 * direction — telling the founder nobody is on work somebody is on.
 */
function delegatedPeople(objectives, team) {
  const wanted = new Set();
  for (const objective of objectives) {
    for (const step of Array.isArray(objective?.plan) ? objective.plan : []) {
      if (step?.agent_id) wanted.add(step.agent_id);
    }
  }
  const employees = hiredEmployees(team, null).filter((e) => wanted.has(e.agent_id));
  const named = new Set(employees.map((e) => e.agent_id));
  return {
    employees,
    unresolved: [...wanted].filter((id) => !named.has(id)).length,
  };
}

function newestIso(values) {
  let best = null;
  for (const value of values) {
    if (!value) continue;
    const t = new Date(value).getTime();
    if (Number.isNaN(t)) continue;
    if (best == null || t > new Date(best).getTime()) best = value;
  }
  return best;
}

/**
 * The hired lead of a department, from the roster rather than from an Objective.
 *
 * `leadPersonFromObjectives` can only see a lead an objective was stamped with,
 * which means the person is invisible until work exists and stays invisible on
 * objectives created before the user was hired. The Agent row is the earlier and
 * more durable fact, so it is consulted first. Still never invents anyone: only
 * a card with `hired: true` and the ownership flag counts.
 *
 * @param {object[]} team snapshot.team cards
 * @param {string|null} departmentId
 */
export function leadPersonFromTeam(team, departmentId) {
  const dept = String(departmentId || "").trim();
  if (!dept) return null;
  const card = hiredEmployees(team, null).find((e) => (
    e.outcome_owner === true
    && String(e.leads_department_id || "").trim() === dept
  ));
  if (!card) return null;
  return {
    agent_id: card.agent_id,
    display_name: card.name || card.display_name || card.agent_id,
    role_title: card.role || card.role_title || null,
  };
}

function superAgentCard(uri, objectives, needs, team) {
  const id = superAgentId(uri);
  const departmentId = id && id !== "company" ? id : null;
  const owned = objectives.length;
  const openObjectives = objectives.filter((o) => !isTerminalObjective(o));
  const needsYouIds = objectives.map((o) => o.id).filter((oid) => needs.has(oid));
  const { employees, unresolved } = delegatedPeople(objectives, team);
  const lastPassAt = newestIso(objectives.map((o) => o.last_tick_at));
  const lead = leadPersonFromTeam(team, departmentId)
    || leadPersonFromObjectives(objectives, team);

  const card = {
    uri,
    id,
    name: lead?.display_name
      ? `${lead.display_name} · ${departmentId ? deptLabel(departmentId) : COMPANY_WIDE}`
      : superAgentNameFromUri(uri),
    systemName: superAgentNameFromUri(uri),
    lead: lead
      ? {
        agent_id: lead.agent_id,
        display_name: lead.display_name,
        role_title: lead.role_title,
      }
      : null,
    leadStaffed: Boolean(lead),
    departmentId,
    departmentLabel: departmentId ? deptLabel(departmentId) : COMPANY_WIDE,
    objectives,
    owned,
    open: openObjectives.length,
    needsYou: needsYouIds.length,
    needsYouIds: new Set(needsYouIds),
    progress: superAgentProgress(objectives),
    inFlight: superAgentInFlight(openObjectives),
    lastPassAt,
    employees,
    // Ids named by a step that this snapshot cannot resolve to a hired row.
    unresolvedAssignees: unresolved,
    staffed: employees.length > 0,
    staffingLabel: employees.length > 0 ? null : NOT_STAFFED,
  };
  card.state = superAgentState(card);
  card.stateLabel = superAgentStateLabel(card);
  card.doing = superAgentDoing(card);
  return card;
}

/**
 * Every Super Agent this company can prove it has, newest need first.
 *
 * @param {object} input
 * @param {object[]} input.objectives  snapshot.objectives (publicObjective rows)
 * @param {object}   input.judgment    snapshot.judgment — the ONE queue
 * @param {object[]} input.team        snapshot.team
 * @returns {object[]} manager cards
 */
export function buildSuperAgents({ objectives, judgment, team } = {}) {
  const rows = Array.isArray(objectives) ? objectives : [];
  const needs = needsYouObjectiveIds(judgment);
  const grouped = new Map();

  for (const objective of rows) {
    if (!objective?.id) continue;
    const uri = String(objective.owner_super_agent || "").trim();
    // No manager on record is not a manager. It goes to unmanagedObjectives().
    if (!uri) continue;
    if (!grouped.has(uri)) grouped.set(uri, []);
    grouped.get(uri).push(objective);
  }

  // A hired lead whose department has no objective yet is still a real person
  // running that department. The user gets a card owning nothing — not a card
  // borrowed from a URI, and never one per registry seat.
  for (const card of hiredEmployees(team, null)) {
    if (card.outcome_owner !== true) continue;
    const dept = String(card.leads_department_id || "").trim();
    if (!dept) continue;
    const uri = superAgentUri(dept);
    if (!grouped.has(uri)) grouped.set(uri, []);
  }

  return [...grouped.entries()]
    .map(([uri, owned]) => superAgentCard(uri, owned, needs, team))
    .sort((a, b) => {
      if (a.needsYou !== b.needsYou) return b.needsYou - a.needsYou;
      if (a.open !== b.open) return b.open - a.open;
      return a.name.localeCompare(b.name);
    });
}

/**
 * Does this row RECORD a manager at all — present as a key, even if null?
 *
 * The Supabase plane's `objectives` table has no `owner_super_agent` column,
 * and the snapshot reads it with `select("*")`, so a plane row arrives without
 * the key. That is "not recorded on this plane" (UNKNOWN, §38) — never "no
 * manager". The dev twin's `publicObjective` always sends the key, null when
 * nobody owns the outcome, and that null IS a recorded absence.
 */
export function recordsManager(objective) {
  return Boolean(objective) && typeof objective === "object"
    && Object.prototype.hasOwnProperty.call(objective, "owner_super_agent");
}

/**
 * Outcomes nobody is managing.
 *
 * `create_objective` always stamps a manager, so this list should be empty —
 * which is exactly why it is rendered rather than filtered away. An objective
 * that lost its owner is a management failure the founder must be able to see,
 * and silently dropping it from the Super Agents surface would hide it.
 *
 * Only a row that records the key can have lost its owner. A plane row, which
 * has nowhere to record one, is not listed: calling a stranger's first
 * objective a management failure would be a claim the plane cannot back.
 */
export function unmanagedObjectives(objectives) {
  return (Array.isArray(objectives) ? objectives : [])
    .filter((o) => o?.id && recordsManager(o) && !String(o.owner_super_agent || "").trim());
}

/** Find one manager by URI in a built list. */
export function findSuperAgent(cards, uri) {
  if (!uri) return null;
  return (Array.isArray(cards) ? cards : []).find((c) => c.uri === uri) || null;
}

/* ── is anyone running the management layer at all ─────────────────────────── */

/** Coarse "3 minutes ago" / "2 hours ago" / "4 days ago". */
function ago(ms) {
  if (!Number.isFinite(ms)) return null;
  const m = Math.floor(ms / 60000);
  if (m < 1) return "less than a minute ago";
  if (m < 60) return `${m} minute${m === 1 ? "" : "s"} ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? "" : "s"} ago`;
  const d = Math.floor(h / 24);
  return `${d} day${d === 1 ? "" : "s"} ago`;
}

/**
 * The sentence that tells a dead scheduler from a patient one.
 *
 * The founder's whole bargain is that the user can close the laptop. Until this
 * existed the product could not tell their whether the thing the user is trusting is
 * running: every objective said "Never — the Super Agent has not looked at this
 * yet", identically, whether it was stated ten seconds ago or was waiting on a
 * scheduler that had been dead for weeks.
 *
 * Four states, four different things to do about them, and one of them is
 * deliberately not an alarm: a company that has stated no objective has nothing
 * to manage, and reporting silence there as a fault would be the mirror image
 * of the fiction this codebase refuses everywhere else (§38).
 *
 * @param {{state:string, last_tick_at:string|null, age_ms:number|null,
 *          live_objectives:number}|null} management `snapshot.management`
 * @returns {{tone:"ok"|"warn"|"idle"|"unknown", label:string, detail:string, blocked_on_ops?:boolean}}
 */
export function managementLine(management) {
  const m = management && typeof management === "object" ? management : null;
  if (!m || typeof m.state !== "string") {
    return {
      tone: "unknown",
      label: "Management layer — UNKNOWN",
      detail: "This company's snapshot carries no management state. Nothing here is a claim that it is running.",
      blocked_on_ops: false,
    };
  }

  if (m.state === "no_objectives") {
    return {
      tone: "idle",
      label: "Nothing to manage yet",
      detail: "No objective has been stated, so no manager has been asked to do anything. "
        + "This is not evidence that the management layer is running, and not evidence that it is not.",
      blocked_on_ops: false,
    };
  }

  /* `live_objectives: null` is the producer saying the objectives read FAILED —
   * Unknown, not zero. Interpolated, it printed the word "null" in all three
   * sentences below ("null open objectives under management."), the same
   * four-letter word `ago(null)` once printed for the age (audit F20). */
  const counted = Number.isFinite(m.live_objectives);
  const one = m.live_objectives === 1;
  const owned = counted
    ? `${m.live_objectives} open objective${one ? "" : "s"}`
    : `How many open objectives there are is ${UNKNOWN} (the objectives read failed),`;

  if (m.state === "never") {
    return {
      tone: "warn",
      label: "The management layer has never run",
      detail: `${owned} and no tick has ever reached one. If this does not change within a few minutes, `
        + "the clock is not reaching this company. That clock is pg_cron inside the production database — "
        + "it calls advance every 5 minutes. The linked worker (morning watch → machine advance) or an operator "
        + "heartbeat is the secondary ticker. Not a script on this laptop, and not GitHub Actions.",
      blocked_on_ops: true,
    };
  }

  if (m.state === "stale") {
    /* `ago(null)` is null, and a template literal renders that as the word
     * "null". A label must never be built from an age this payload does not
     * carry — the producer says `never` for that now, and this is the second
     * half so no future producer can print it either. */
    const when = ago(m.age_ms);
    return {
      tone: "warn",
      label: when ? `The management layer last ran ${when}` : "The management layer is not reporting a last run",
      detail: (counted
        ? `The machine heartbeat has missed several ticks, so ${owned} ${one ? "has" : "have"} been waiting. `
        : `The machine heartbeat has missed several ticks, so every open objective has been waiting — how many is ${UNKNOWN} (the objectives read failed). `)
        + "This is a dead Super Agent, not a patient one. The clock is pg_cron inside the production database "
        + "(advance every 5 minutes); the linked worker (morning watch → machine advance) or an operator "
        + "heartbeat is the secondary ticker. Look at the heartbeat before you look at the work.",
      blocked_on_ops: true,
    };
  }

  const ranWhen = ago(m.age_ms);
  return {
    tone: "ok",
    label: ranWhen ? `The management layer ran ${ranWhen}` : "The management layer reported a tick with no time on it",
    detail: counted
      ? `${owned} under management.`
      : `How many open objectives are under management is ${UNKNOWN} — the objectives read failed.`,
    blocked_on_ops: false,
  };
}
