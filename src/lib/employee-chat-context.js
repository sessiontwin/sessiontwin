/**
 * Wave 3 — honest context + composer drafts for People · Chat.
 * Only facts already on team / judgment / case / mission cards.
 */

import { deptLabel, executorLabel, reportedRunLine } from "./os-presentation.js";
import { shouldPollMission } from "./mission-liveness.js";

/**
 * Snapshot facts for the selected employee — never invents screen/routines.
 * @returns {{
 *   name: string,
 *   department: string,
 *   mission: string|null,
 *   missionId: string|null,
 *   needsYou: boolean,
 *   executor: string|null,
 *   runLine: string|null,
 *   facts: { label: string, value: string }[],
 * }}
 */
export function employeeContextFacts(agent) {
  if (!agent) {
    return {
      name: "Employee",
      department: "",
      mission: null,
      missionId: null,
      needsYou: false,
      executor: null,
      runLine: null,
      facts: [],
    };
  }
  const name = agent.name || agent.display_name || "Employee";
  const department = deptLabel(agent.department_id) || "";
  const mission = agent.mission ? String(agent.mission) : null;
  const missionId = agent.mission_id || null;
  const needsYou = Boolean(agent.needs_founder);
  const executor = executorLabel(agent) || null;
  /* A card that reported no state (every card the Supabase plane's
   * `teamFromAgents` builds) has none to show: Unknown, not the "Offline"
   * `missionHonestyLine` falls back to — that said Offline about a hire whose
   * mission was running, beside a Chat header that said Unknown (§38). */
  const runLine = reportedRunLine(agent) || null;
  const facts = [];
  if (runLine) facts.push({ label: "State", value: runLine });
  if (mission) facts.push({ label: "Mission", value: mission });
  if (needsYou) facts.push({ label: "Needs you", value: "Judgment waiting" });
  // Was "Executor". The employee card, the People list and the office row all
  // call this same value "Using" — so two screens named one fact with two
  // words, and the one the founder reads while talking to their employee was
  // the machine word.
  if (executor) facts.push({ label: "Using", value: executor });
  if (department) facts.push({ label: "Department", value: department });
  return { name, department, mission, missionId, needsYou, executor, runLine, facts };
}

/**
 * Should People · Chat stop watching this mission?
 *
 * The watch polls `mission_detail` every MISSION_POLL_MS and, before this,
 * never stopped: the final line moved `lastText`, the effect re-ran and a new
 * interval kept asking about a mission that could no longer move — and a
 * cancelled or abandoned mission, which `formatMissionReport` has no line for,
 * was polled for as long as the tab stayed open.
 *
 * Settled when the report is final (`done`), or when the mission's status is
 * one `mission-liveness.js` calls settled. ONE exception: a `completed` row
 * with no verdict read yet is still watched, because the plane closes a
 * mission before verify grades it (`supabase/functions/report/index.ts:17`)
 * and the verdict is the line the user is waiting for. A failed read (no detail, or
 * an error) is ignorance, not a settled mission, so it is never a stop.
 *
 * @param {object|null} detail mission_detail answer
 * @param {{done?: boolean}|null} report `formatMissionReport(detail)`
 * @returns {boolean} true when the watch must clear its interval for good
 */
export function chatWatchSettled(detail, report) {
  if (!detail || detail.error) return false;
  if (report?.done === true) return true;
  const status = String(detail.mission?.status || detail.card?.status || "").trim().toLowerCase();
  if (!status || shouldPollMission({ status })) return false;
  if (status === "completed" && !detail.verdict) return false;
  return true;
}

/* Every draft* below ends as a QUESTION (audit F15, 2026-09-29). A draft is a
 * composer pre-fill, and Send queues anything that reads as an instruction as
 * a machine mission with the sentence as its goal — "About “Pay vendor”:
 * Approve $40" and "Welcome Jordan — say hello and tell me…" each reserved a
 * run the user never wrote. The trailing "?" is `shouldQueueClaudeWork`'s own
 * question marker; graded by
 * test/product-written-chat-text-is-a-question-not-a-work-order.test.js. */
export function draftFromDecision(d) {
  if (!d) return "";
  const title = String(d.title || "this decision").trim();
  const body = String(d.summary || d.decision?.why || "").trim().slice(0, 240);
  return body
    ? `About “${title}”: ${body} — what do you need from me?`
    : `About “${title}” — what do you need from me?`;
}

export function draftFromMission(mission, owner) {
  const goal = String(
    mission?.goal || mission?.title || mission?.mission || owner?.mission || "this mission",
  ).trim().slice(0, 200);
  const name = owner?.name?.split(" ")[0] || "you";
  return `About mission “${goal}”: what is the status, and what do you need from me, ${name}?`;
}

export function draftFromCase(caseRow) {
  if (!caseRow) return "";
  const num = caseRow.case_number || "case";
  const subject = String(caseRow.subject || "customer case").trim().slice(0, 160);
  const customer = caseRow.customer_name ? ` (${caseRow.customer_name})` : "";
  return `About ${num}${customer}: “${subject}” — what should we do next?`;
}

export function draftHireHello(agent) {
  const name = agent?.display_name || agent?.name || "there";
  const first = String(name).split(" ")[0];
  return `Welcome ${first} — what do you need to start?`;
}
