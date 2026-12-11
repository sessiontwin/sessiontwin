import { AgentCharacter, glowForCard, activityOf } from "../../AgentCharacter.jsx";
import {
  displayStateLabel,
  employeeState,
  isUrgentDecision,
  needsYouCount,
  relativeTime,
  deptLabel,
  missionHonestyLine,
  missionHonestyWords,
  overviewEmployeeGlance,
} from "../../../lib/os-presentation.js";
import { managementLine } from "../../../lib/super-agent-presentation.js";
import { UNKNOWN, NOT_STAFFED } from "../../../lib/honest-display.js";
import { companyMacState } from "../../../lib/company-mac-state.js";
import { isTerminalMission } from "../../../lib/machine-claim.js";
import { decisionHeadline } from "../../../lib/decision-presentation.js";
import {
  MISSIONS,
  AGENTS,
  APPROVALS,
  countSurface,
} from "./collection-wholeness.js";

function watchingSentence(health) {
  const mac = companyMacState(health);
  if (mac.id !== "operational") return "";
  return mac.detail;
}
import WorkerShiftBanner from "../WorkerShiftBanner.jsx";
import EvidenceDownload from "../EvidenceDownload.jsx";
import { cardReportedState } from "./DailyBriefView.jsx";

function charAgent(card) {
  return {
    id: card.agent_id || card.executor_id || card.name,
    name: card.name,
    activity: activityOf(card),
    glow: glowForCard(card),
  };
}

/**
 * The heading over the activity list — a claim that reads its own evidence.
 *
 * "No linked worker" is a statement about the MACHINE layer, and it was derived
 * entirely from employee cards: `working === 0 && waiting === 0`. A workspace
 * with a genuinely online worker and zero hires was therefore told it had no
 * worker, which is the opposite of true, and a workspace whose health had never
 * answered got the same sentence as one that had answered "not connected".
 *
 * `company-mac-state.js` is the one module that reads connection_health, and it
 * already owns the whole vocabulary — including `id: "unknown"` for "this Mac
 * has not been measured". So a claim about the machine now comes from the
 * machine, and when the machine is fine the heading says something the employee
 * cards CAN support: staffing (§12 / honest-display.NOT_STAFFED).
 *
 * @returns {string}
 */
export function activityHeadline({
  working = 0,
  waiting = 0,
  organizationRunning = false,
  health = null,
  hiredCount = 0,
  stateReported = true,
} = {}) {
  if (working > 0 || organizationRunning) return "Your company is working";

  /* THE MACHINE BEFORE THE STAFFING WORDS. `waiting` was checked first, so a
   * count of cards that merely FELL BACK to "waiting" (no run_state, no
   * activity — every card the Supabase plane builds) headed an operational
   * Mac with "Waiting for machine", and an unmeasured one with the same
   * sentence. The caller now counts only cards that reported a state
   * (`cardReportedState`), and a machine sentence comes from the machine
   * layer before any card count is consulted. */
  const mac = companyMacState(health);
  // Machine-layer claims, from the machine layer.
  if (mac.id === "unknown") return `Worker state · ${UNKNOWN}`;
  if (mac.id === "not_connected") return "No connected machine";
  if (mac.id === "paused") return "Worker off shift";
  if (mac.id === "degraded") return "Worker degraded";

  /* A ZERO FROM CARDS THAT NEVER REPORTED IS NOT A COUNT (audit F122, the
   * Brief's `floorHeadline` / `stateReported` guard). Hires exist, and not one
   * of them carried run_state, activity or needs_founder — every card
   * `teamFromAgents` builds on the Supabase plane — so `working === 0` here is
   * the absence of a measurement. "Nobody is working right now" over that
   * zero sat on the same page as "1 mission keeps running without you." The
   * caller passes `stateReported`; left out, the pre-guard shape holds. */
  if (hiredCount > 0 && !stateReported) return `Who is working · ${UNKNOWN}`;

  if (waiting > 0) return "Waiting for machine";

  // The machine answered and it is fine — so the reason nothing is moving is a
  // staffing fact, and that is what the employee cards can actually support.
  return hiredCount > 0 ? "Nobody is working right now" : NOT_STAFFED;
}

/**
 * WHAT FINISHED — and how much of it anybody actually graded.
 *
 * Measured on the live plane 2026-09-03: 284 missions, 59 carrying a verdict;
 * of 81 completed, 46 are UNVERIFIED. So the state this founder is MOST LIKELY
 * looking at is "finished, ungraded" — and until this function existed the home
 * screen said `${completed} completed` in a 12.5px sub-line and stopped there.
 * A founder reading "81 completed" concludes 81 things worked. 35 of them were
 * graded. That gap is the single largest §38 exposure on the screen: not an
 * invented number, but a real number under a word the reader completes wrongly.
 *
 * NO NEW DERIVATION AND NO NEW VOCABULARY. Terminal-ness comes from
 * `isTerminalMission` (machine-claim.js — the one list of closed statuses,
 * including `inconclusive`) unioned with the run word `missionHonestyWords`
 * already produced, because a Brief highlight card carries `run_state` and no
 * `status` while a raw mission row carries the reverse. The grade word is
 * `verified_label` and nothing else — the same field the mission card prints,
 * pinned for four states by
 * `test/a-founders-45-unverified-missions-read-that-way-on-chat-card-and-close.test.js`.
 *
 * `unverified` is a SUBTRACTION, deliberately: everything terminal that carries
 * neither PASS nor FAIL. That folds together "no verdict row was ever written"
 * and "the verdict read failed" (`verdict_state_source: "unreadable"`, which
 * `gradeWord` already returns null for), and it should. UNVERIFIED asserts an
 * absence of proof, which is true in both cases; PASS and FAIL are the words
 * that require evidence, and neither is being claimed here.
 *
 * `run_failed` is kept SEPARATE from `fail` on purpose. §21: a worker writing
 * `completed` is not a verdict, and symmetrically a worker writing `failed` is
 * not a verdict either — it is a fact about the run. It belongs to "what is
 * wrong", not to the graded tally, and promoting it to FAIL would attribute a
 * judgment nobody made.
 *
 * @param {object[]|null|undefined} missions rows that ARRIVED — absent means unread
 * @returns {{measured: boolean, finished: number|null, pass: number,
 *            fail: number, unverified: number, run_failed: number}}
 */
export function finishedOutcomes(missions) {
  if (!Array.isArray(missions)) {
    return { measured: false, finished: null, pass: 0, fail: 0, unverified: 0, run_failed: 0 };
  }
  let finished = 0;
  let pass = 0;
  let fail = 0;
  let runFailed = 0;
  for (const row of missions) {
    const card = row || {};
    const words = missionHonestyWords(card);
    const over = isTerminalMission(card)
      || words.state === "done"
      || words.state === "inconclusive";
    if (!over) continue;
    finished += 1;
    if (words.verified_label === "PASS") pass += 1;
    else if (words.verified_label === "FAIL") fail += 1;
    if (["failed", "refused"].includes(String(card.status || ""))) runFailed += 1;
  }
  return { measured: true, finished, pass, fail, unverified: finished - pass - fail, run_failed: runFailed };
}

/**
 * The one sentence over the finished tally. Pure, so it can be executed.
 *
 * `cut` is the missions read having been windowed or capped — every count above
 * is then a FLOOR, and the sentence may not read as a total. Same word and same
 * treatment as the glance grid immediately above it.
 */
export function finishedLine(outcome, cut = false) {
  if (!outcome || !outcome.measured) {
    return `Finished work is ${UNKNOWN} — the missions read did not come back.`;
  }
  const scope = cut ? " shown" : "";
  if (outcome.finished === 0) {
    return cut
      ? "Nothing has finished in the missions shown, and that read was cut."
      : "Nothing has finished yet.";
  }
  if (outcome.unverified === 0) {
    return outcome.finished === 1
      ? `The one mission that finished${scope} carries a verdict.`
      : `All ${outcome.finished} finished missions${scope} carry a verdict.`;
  }
  const noun = outcome.finished === 1 ? "mission" : "missions";
  const verb = outcome.unverified === 1 ? "carries" : "carry";
  return `${outcome.unverified} of ${outcome.finished} finished ${noun}${scope} ${verb} no verdict.`
    + " Finished is not verified — nobody graded them.";
}

/**
 * WHAT IS WRONG — from measurements, and silent about what was not measured.
 *
 * Deliberately NOT sourced from employee cards. `employeeState` returns
 * "blocked" for `needs_founder`, and those rows are already the Judgment queue —
 * counting them here would be a second "needs you" number, which is the exact
 * defect `needsYouCount`'s docstring exists to prevent ("two derivations are how
 * the header says 0 while Overview says 3"). `buildJudgmentQueue` is the one
 * queue; this list must not shadow it.
 *
 * The machine clause covers the case `WorkerShiftBanner` cannot: that banner
 * returns null for BOTH "operational" and "unknown", so a Mac that was never
 * measured produces the same silence as a healthy one. Silence read as health is
 * §38's flattering default, so unknown gets a line here and says it is unknown.
 *
 * @returns {{key: string, text: string}[]} empty means nothing measured is wrong
 */
export function companyProblems({ outcome, health, cut = false } = {}) {
  const out = [];
  const mac = companyMacState(health);
  if (mac.id === "unknown") {
    out.push({ key: "machine_unknown", text: `This machine's state is ${UNKNOWN} — nothing measured it.` });
  } else if (mac.id !== "operational") {
    out.push({ key: `machine_${mac.id}`, text: `${mac.label} — ${mac.detail}` });
  }
  if (!outcome || !outcome.measured) {
    out.push({ key: "missions_unread", text: `What finished is ${UNKNOWN} — the missions read did not come back.` });
    return out;
  }
  const scope = cut ? " shown" : "";
  if (outcome.run_failed > 0) {
    const noun = outcome.run_failed === 1 ? "run" : "runs";
    out.push({
      key: "runs_failed",
      text: `${outcome.run_failed} ${noun}${scope} ended failed or refused.`
        + " That is the worker reporting on itself, not a grader.",
    });
  }
  if (outcome.fail > 0) {
    const noun = outcome.fail === 1 ? "mission" : "missions";
    const verb = outcome.fail === 1 ? "was" : "were";
    out.push({
      key: "graded_fail",
      text: `${outcome.fail} finished ${noun}${scope} ${verb} graded FAIL.`,
    });
  }
  return out;
}

/**
 * WHAT HAPPENS NEXT — quoted, never predicted.
 *
 * This screen cannot see the future and must not sound like it can. Two things
 * are quotable instead: work the producer stamped as still moving, and the
 * `if_nothing` clause a judgment item CARRIES — the item's own statement of what
 * follows from the founder doing nothing, which Daily Brief already prints per
 * card and Overview never did. Nothing here is inferred from a status column.
 *
 * With neither available the answer is UNKNOWN. An empty "all clear" here would
 * be a prediction with no evidence behind it, which is the same class of defect
 * as "The floor is moving." over an unread roster.
 *
 * AND A RUNNING COUNT IS NOT PROGRESS WITHOUT A MAC. A mission moves only while
 * a Mac with a worker on shift claims it, so "keep running without you" is
 * said only when `mac` (the `companyMacState` id) is "operational". Paused,
 * unlinked or degraded: the missions are open and the sentence names what they
 * wait on. Unmeasured: whether they move is UNKNOWN. `mac` left out entirely
 * is the pre-machine call shape (the view always passes it; a test pins that).
 *
 * @returns {string[]}
 */
export function whatHappensNext({ running, runningMeasured, mac, ifNothing = [] } = {}) {
  const lines = [];
  if (!runningMeasured) {
    lines.push(`Whether anything is still running is ${UNKNOWN} — no run state arrived.`);
  } else if (running > 0) {
    const open = `${running} ${running === 1 ? "mission is" : "missions are"} open`;
    if (mac === undefined || mac === "operational") {
      lines.push(`${running} ${running === 1 ? "mission keeps" : "missions keep"} running without you.`);
    } else if (mac === "paused" || mac === "not_connected") {
      lines.push(`${open}, and nothing moves ${running === 1 ? "it" : "them"} until a machine is online.`);
    } else if (mac === "degraded") {
      lines.push(`${open}, and the machine is degraded — nothing is sure to move ${running === 1 ? "it" : "them"} until it is operational.`);
    } else {
      lines.push(`${open}. Whether a machine is online to move ${running === 1 ? "it" : "them"} is ${UNKNOWN}.`);
    }
  } else {
    lines.push("Nothing is running. Nothing moves until something is started.");
  }
  for (const clause of ifNothing) {
    lines.push(`If you do nothing: ${clause}`);
  }
  return lines;
}

/** Company pulse — stats + who's working. Judgment lives in Daily Brief. */
export default function OverviewView({
  brief,
  team,
  missions,
  judgment,
  founderName,
  health,
  management,
  dataLimits,
  onOpenConnections,
  onConnectMac,
  onOpenDecisions,
  onOpenEmployee,
  onChatEmployee,
  onOpenEmployees,
  onOpenBrief,
  onOpenSuperAgents,
  client,
  workspaceId,
}) {
  const queue = judgment || brief?.judgment;
  const items = Array.isArray(queue?.items) ? queue.items : [];
  const needsYou = needsYouCount(queue);
  const urgent = items.filter(isUrgentDecision);
  const stats = brief?.stats || {};
  const people = overviewEmployeeGlance(team);
  const emps = people.hired;
  /* Only a card that REPORTED a state is counted. `employeeState` falls back to
   * "waiting"/"offline" when a card carries neither run_state nor activity —
   * every card the Supabase plane's `teamFromAgents` builds — and counting
   * that fallback headed an operational Mac with "Waiting for machine". Same
   * guard the Brief uses (`cardReportedState`, DailyBriefView.jsx). */
  const reported = emps.filter(cardReportedState);
  const working = reported.filter((e) => ["working", "reviewing"].includes(employeeState(e))).length;
  const waiting = reported.filter((e) => employeeState(e) === "waiting" || employeeState(e) === "blocked").length;
  const missionList = missions || [];
  // Prefer the brief's one derivation. If it is absent, count stamped run_state
  // only — never invent "running" from a bare status column (G4 / Wave 2 residual).
  const activeM = stats.running != null
    ? stats.running
    : missionList.filter((m) => m.run_state === "working" || m.run_state === "starting").length;
  const completedM = stats.completed != null
    ? stats.completed
    : missionList.filter((m) => m.run_state === "completed" || m.status === "completed").length;
  /* `missions` is ABSENT when the read failed and an empty ARRAY when the
   * company genuinely has none — workspace/index.ts writes the key only on
   * `!missionsErr`, and os-brief-edge states the contract in its own doc
   * comment: "Missing collections are omitted (not empty-claimed). Empty
   * loaded arrays are facts."
   *
   * `missions || []` collapsed that distinction, so a failed SELECT rendered
   * as the measured claim "0 missions · 0 completed" about their company. The
   * tile immediately to the right already does this correctly for needsYou.
   * An empty array still counts as 0 — that is a fact. Absent stays Unknown. */
  const missionsMeasured = Array.isArray(missions);
  const missionTotal = missionsMeasured ? missionList.length : null;

  /* AND A READ THAT SUCCEEDED IS NOT A READ THAT RETURNED EVERYTHING.
   *
   * The three numbers below are the ones the founder reads most often in the
   * whole product, and every one of them was `list.length` printed under a noun
   * that claimed it was a total. The Edge caps missions at 80, agents at 80 and
   * approvals at 40 (`OS_BRIEF_CAPS`), the browser can ask for a time window on
   * top of that, and `data_limits` has reported both scissors by name since
   * 2026-08-30 — `missions_truncated_by: ["window", "cap"]` and its siblings.
   * Nothing on this screen read them, so a company with 140 missions was shown
   * the number 80 under the word "missions" on its home screen.
   *
   * `question` is the total that is NOT on the wire, said in words, because that
   * is the whole content of the correction: the count stays, and stops being
   * described as something it is not.
   *
   * NEEDS YOU IS AN APPROVALS COUNT, AND THAT IS MEASURED, NOT ASSUMED.
   * `workspace/index.ts:5014` builds the queue with
   * `judgmentFromApprovals(approvalRowsRaw, …)` and writes the very same array
   * to `snapRows.approvals`, which is what `approvals_*` describes. So a cut
   * approvals read is a cut judgment queue, and `needsYou` and `urgent.length`
   * are floors — including the reassuring half, "N can wait". */
  const missionsCount = countSurface({
    dataLimits,
    key: MISSIONS,
    shown: missionTotal,
    noun: "mission",
    nounPlural: "missions",
    source: "missions",
    question: "How many missions this company has",
    unknownWord: UNKNOWN,
  });
  const peopleCount = countSurface({
    dataLimits,
    key: AGENTS,
    shown: people.count,
    noun: "employee",
    nounPlural: "employees",
    source: "roster",
    note: "this number is the hired rows inside it",
    question: "How many people this company has hired",
    unknownWord: UNKNOWN,
  });
  const decisionsCount = countSurface({
    dataLimits,
    key: APPROVALS,
    shown: needsYou,
    noun: "decision",
    nounPlural: "decisions",
    source: "approvals",
    note: "Needs You is built from those rows and nothing else",
    question: "How many decisions are waiting on you",
    unknownWord: UNKNOWN,
  });
  /* One pill and one sentence for the whole grid, not three of each. Each tile
   * still names its own state in `data-wholeness`, but a reader is interrupted
   * once. */
  const glanceCut = [missionsCount, peopleCount, decisionsCount].filter((c) => c.cut);

  const alive = managementLine(management);

  /* THE FIVE QUESTIONS, and which of them this screen could not answer before.
   *
   * what finished · what is happening · what needs me · what is wrong ·
   * what happens next. Two and three were already here (the activity list and
   * the Needs You door). One, four and five were not: "completed" lived in a
   * 12.5px sub-line with no word about whether anything graded it, and neither
   * "what is wrong" nor "what happens next" existed on the home screen at all.
   *
   * `runningMeasured` is the SAME condition the missions tile already uses to
   * decide whether it may print a running count, lifted to a name so the two
   * places cannot drift into disagreeing about whether run state arrived. */
  const runningMeasured = stats.running != null || missionList.some((m) => m.run_state);
  const outcome = finishedOutcomes(missions);
  const finished = finishedLine(outcome, missionsCount.cut);
  const problems = companyProblems({ outcome, health, cut: missionsCount.cut });
  /* Quoted from the item, never composed here. `if_nothing` is written by the
   * producer; `decisionHeadline().fallback` is the same clause lifted out of a
   * welded runtime-gate title. Three at most — this is the home screen, and the
   * rest are one click away in the Brief. */
  const ifNothing = items
    .map((it) => it?.decision?.if_nothing || decisionHeadline(it).fallback)
    .filter((clause) => typeof clause === "string" && clause.trim())
    .slice(0, 3);
  const nextLines = whatHappensNext({
    running: activeM,
    runningMeasured,
    mac: companyMacState(health).id,
    ifNothing,
  });

  const activity = emps
    .filter((e) => e.mission || e.last_step || e.needs_founder)
    .slice(0, 5);

  const name = founderName || "Founder";
  const watching = watchingSentence(health);

  return (
    <>
      <WorkerShiftBanner health={health} onOpenConnections={onOpenConnections} onConnectMac={onConnectMac} />
      <p className="page-kicker">Brief · Overview</p>
      <h1 className="page-title">Glance.</h1>
      <p className="page-sub">
        {watching ? `${watching} ` : ""}
        Overview is not a door any more — Brief is the floor. This page is what a deep link into it still shows. Complexity does not move onto the home screen.
        {onOpenBrief ? (
          <>
            {" "}
            <button type="button" className="section-link" onClick={onOpenBrief}>
              Daily Brief →
            </button>
          </>
        ) : null}
      </p>

      <div
        className={`section management-liveness tone-${alive.tone}`}
        data-management-state={management?.state || "unknown"}
        data-stale={management?.state === "stale" ? "true" : "false"}
        data-blocked-on-ops={alive.blocked_on_ops ? "true" : "false"}
      >
        <div className="panel panel-pad" role="status" aria-live="polite">
          <p className="brief-empty" style={{ margin: 0 }}>{alive.label}</p>
          <p className="brief-hint" style={{ margin: "8px 0 0" }}>
            {alive.detail}
            {onOpenSuperAgents ? (
              <>
                {" "}
                <button type="button" className="section-link" onClick={onOpenSuperAgents}>
                  Super Agents →
                </button>
              </>
            ) : null}
          </p>
        </div>
      </div>

      {needsYou > 0 && (
        <div className="section" data-question="what-needs-me">
          <button
            type="button"
            className="panel panel-pad overview-decide-cta"
            data-decisions-wholeness={decisionsCount.wholeness}
            onClick={onOpenBrief || onOpenDecisions}
          >
            {/* "At least" is the whole correction, and it is two words. A cut
              * approvals read means the queue this button counts is itself a
              * window, so `needsYou` is a floor — and the version of this
              * sentence that reads as a total is the one that lets their close
              * the laptop on a decision that was never shown to them. */}
            <strong>
              {decisionsCount.cut
                ? (needsYou === 1 ? "At least 1 item needs you" : `At least ${needsYou} items need you`)
                : (needsYou === 1 ? "1 item needs you" : `${needsYou} items need you`)}
            </strong>
            <span>
              {urgent.length
                ? (decisionsCount.cut ? `at least ${urgent.length} urgent · ` : `${urgent.length} urgent · `)
                : ""}
              Open Daily Brief →
            </span>
          </button>
        </div>
      )}

      <div className="section">
        {/* The warning rides in the heading, not under the tiles: `.section-head`
          * is already a space-between flex, so the pill sits opposite the title
          * and ABOVE the numbers — the same class, the same word and the same
          * placement as the mission page. One vocabulary for one defect. */}
        <div className="section-head">
          <h2 className="section-title">Company at a glance</h2>
          {glanceCut.length > 0 && (
            <span className="pill warn" data-glance-truncated="true">Truncated</span>
          )}
        </div>
        {/* Before the numbers, never after them. A reader has to be told a count
          * is a floor before the user reads it, and a footnote under a glance grid is
          * read after the conclusion has already been drawn — if at all. */}
        {glanceCut.map((c) => (
          <p
            key={c.wholeness + c.sentence}
            data-glance-truncated="true"
            style={{ margin: "0 0 10px", color: "var(--warn)", fontSize: 13.5, fontWeight: 550 }}
          >
            {c.sentence}
          </p>
        ))}
        <div className="glance">
          <div className="glance-item" data-wholeness={missionsCount.wholeness}>
            <p className={`n${missionTotal == null ? " unmeasured" : ""}`}>
              {missionTotal ?? UNKNOWN}
            </p>
            {/* The label is where the lie was. The number is real — it is the
              * count of rows that arrived — and calling it "missions" made it a
              * claim about the company instead of a claim about the payload. */}
            <p className="l">{missionsCount.cut ? "missions shown" : "missions"}</p>
            <p className="d">
              {!missionsMeasured
                ? "Missions could not be read"
                : (runningMeasured
                  ? `${activeM} running · ${completedM} marked done`
                  : `running unknown · ${completedM} marked done`)
                  /* Both halves are counted over the rows that arrived, so on a
                   * cut list both are floors too — including `completed`, which
                   * is the half a founder reads as reassurance. */
                  + (missionsCount.cut ? " · of those shown" : "")}
            </p>
          </div>
          <div className="glance-item" data-wholeness={decisionsCount.wholeness}>
            <p className={`n${needsYou == null ? " unmeasured" : ""}`}>{needsYou ?? UNKNOWN}</p>
            <p className="l">{decisionsCount.cut ? "Needs you · shown" : "Needs you"}</p>
            <p className="d">
              {needsYou == null
                ? "Judgment has not answered"
                /* "N can wait" is the dangerous half: it is a subtraction of two
                 * floors, so on a cut queue it is not even a floor. It is named
                 * as shown-only rather than printed as a verdict on their evening. */
                : `${urgent.length} urgent · ${Math.max(0, needsYou - urgent.length)} can wait`
                  + (decisionsCount.cut ? " · of those shown" : "")}
            </p>
          </div>
          <div className="glance-item" data-wholeness={peopleCount.wholeness}>
            <p className="n">{people.numberText}</p>
            {/* `numberText` is NOT_STAFFED rather than a digit when nobody is
              * hired, and NOT_MEASURED when the read failed — both are words, not
              * counts, and neither becomes a floor. Only a real headcount does. */}
            <p className="l">
              {peopleCount.cut && people.count > 0 ? "employees shown" : "employees"}
            </p>
            <p className="d">
              {people.detail}
              {peopleCount.cut && people.count > 0 ? " · of those shown" : ""}
            </p>
          </div>
        </div>
      </div>

      {/* QUESTION 1 — WHAT FINISHED.
        * Directly under the tile that prints "N completed", because that is the
        * word this section exists to finish. Existing classes only: `section`,
        * `section-head`, `section-title`, `panel panel-pad`, `pill`. The /os look
        * is founder-locked (working-memory 2026-09-02: "Tokens / look not
        * restyled"), so this adds content in the page's own vocabulary and
        * introduces no class the stylesheet does not already own. */}
      <div className="section" data-question="what-finished">
        <div className="section-head">
          <h2 className="section-title">What finished</h2>
          {outcome.measured && outcome.unverified > 0 && (
            <span className="pill warn" data-finished-unverified="true">Unverified</span>
          )}
        </div>
        <div className="panel panel-pad">
          <p
            className="brief-empty"
            style={{ margin: 0 }}
            data-finished-measured={outcome.measured ? "true" : "false"}
          >
            {finished}
          </p>
          {outcome.measured && outcome.finished > 0 && (
            <p className="brief-hint" style={{ margin: "8px 0 0" }} data-finished-breakdown="true">
              {`${outcome.pass} PASS · ${outcome.fail} FAIL · ${outcome.unverified} UNVERIFIED`}
            </p>
          )}
        </div>
      </div>

      <div className="section" data-question="what-is-happening">
        <div className="section-head">
          <h2 className="section-title">
            {activityHeadline({
              working,
              waiting,
              organizationRunning: Boolean(brief?.organization_running),
              health,
              hiredCount: emps.length,
              stateReported: reported.length > 0,
            })}
          </h2>
          <button type="button" className="section-link" onClick={onOpenEmployees}>
            People →
          </button>
        </div>
        <div className="activity-list">
          {activity.length === 0 ? (
            <div className="panel-pad">
              <p style={{ margin: 0, color: "var(--muted)" }}>
                {brief?.organization_running
                  ? "Missions are running — open People for employee detail."
                  : "No active employee work. Connect a machine in Settings and keep it online, then Hire or start an objective."}
              </p>
            </div>
          ) : activity.map((a) => {
            const words = missionHonestyWords(a);
            const what = a.mission
              ? (words.verified_label ? `${a.mission} · ${words.verified_label}` : a.mission)
              : (a.last_step?.title || missionHonestyLine(a));
            return (
            <div className="activity-row activity-row--actions" key={a.agent_id || a.executor_id}>
              <button
                type="button"
                className="activity-row-main"
                onClick={() => onOpenEmployee(a)}
              >
                <AgentCharacter agent={charAgent(a)} size="sm" showLabel={false} />
                <div className="activity-copy">
                  <div className="who">{a.name}</div>
                  <div className="what">
                    {what}
                    {a.department_id ? ` · ${deptLabel(a.department_id)}` : ""}
                  </div>
                </div>
                <div className="when">
                  {relativeTime(a.last_step?.at || a.updated_at)
                    || (cardReportedState(a) ? displayStateLabel(a) : UNKNOWN)}
                </div>
              </button>
              {onChatEmployee && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm activity-row-chat"
                  onClick={() => onChatEmployee(a, {
                    draft: a.mission
                      ? `About “${String(a.mission).slice(0, 160)}”: what do you need from me?`
                      : "",
                    from: "Overview",
                  })}
                >
                  Chat
                </button>
              )}
            </div>
            );
          })}
        </div>
      </div>

      {/* QUESTION 4 — WHAT IS WRONG.
        * Renders only when something measured IS wrong. An always-present "all
        * clear" would be the fabrication: an empty list here means nothing this
        * screen measures came back wrong, which is not the same as the company
        * being fine, and §38 does not let a component say the second one. When
        * the machine was never measured, that unknown appears in the list as an
        * unknown — see `companyProblems`. */}
      {problems.length > 0 && (
        <div className="section" data-question="what-is-wrong">
          <div className="section-head">
            <h2 className="section-title">What is wrong</h2>
          </div>
          <div className="panel panel-pad">
            {problems.map((p) => (
              <p
                key={p.key}
                className="brief-empty"
                data-problem={p.key}
                style={{ margin: "0 0 6px", color: "var(--warn)" }}
              >
                {p.text}
              </p>
            ))}
          </div>
        </div>
      )}

      {/* QUESTION 5 — WHAT HAPPENS NEXT.
        * Quoted, never predicted. Every line is either the producer's run state
        * or an item's own `if_nothing` clause; nothing here is inferred. */}
      <div className="section" data-question="what-happens-next">
        <div className="section-head">
          <h2 className="section-title">What happens next</h2>
          {onOpenBrief ? (
            <button type="button" className="section-link" onClick={onOpenBrief}>
              Daily Brief →
            </button>
          ) : null}
        </div>
        <div className="panel panel-pad">
          {nextLines.map((line) => (
            <p key={line} className="brief-empty" style={{ margin: "0 0 6px" }}>
              {line}
            </p>
          ))}
        </div>
      </div>

      <EvidenceDownload client={client} workspaceId={workspaceId} />
    </>
  );
}
