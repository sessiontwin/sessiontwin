import { useEffect, useState } from "react";
import {
  shouldPollMission,
  missionDetailChanged,
  MISSION_POLL_MS,
  SETTLED_MISSION_STATUSES,
} from "../../../lib/mission-liveness.js";
import { AgentCharacter, glowForCard, activityOf } from "../../AgentCharacter.jsx";
import { fetchMissionDetail } from "../../../lib/os-api.js";
import RetireEmployeeDoor from "./RetireEmployeeControl.jsx";
import {
  employeeState,
  deptLabel,
  executorLabel,
  environmentLabel,
  missionHonestyLine,
  missionState,
  passIsWorkerAttested,
  PASS_WORKER_ATTESTED,
} from "../../../lib/os-presentation.js";
import { writtenDecisionOptions, optionLabel, stepRail } from "../../../lib/os-ui.js";
import { UNKNOWN } from "../../../lib/honest-display.js";
/* ONE DERIVATION, NOT TWO OPINIONS.
 *
 * This screen and the mission page read the same `mission_detail` payload, so
 * they must reach the same word from it. Re-implementing the derivation here is
 * how two surfaces end up disagreeing about one mission — the exact failure
 * `missionHonestyWords` was centralised to end. These helpers belong in
 * `src/lib/os-presentation.js` beside that one; that file is client-lib-hand's,
 * so they are imported from their current home rather than copied. */
import {
  verdictStateOf,
  verdictTone,
  PASS_WHERE_CHECKED,
  verdictReadFailed,
  VERDICT_UNREADABLE_SENTENCE,
  stepsReadFailed,
  stepsSentence,
  stepsTruncated,
  stepsWholeness,
  stepsTruncatedSentence,
} from "./MissionDetailView.jsx";
import { cardReportedState } from "./DailyBriefView.jsx";

/* THE GOAL START QUEUES, OR NULL — NEVER A SYNTHESISED ONE.
 *
 * Start used to fall back to `${agent.name} first work`, so a card with no goal
 * on it (the Supabase plane dropped the hire's goal; a deep link renders a
 * placeholder named "Employee") reserved a real run for a sentence nobody
 * wrote. No goal on record is now no Start: the button is disabled and says
 * why, and the goal it will queue is printed beside it. Audit F16. */
export function startMachineGoal(agent) {
  const goal = String(agent?.primary_mission_goal || agent?.mission || "").trim();
  return goal || null;
}

function charAgent(card) {
  return {
    id: card.agent_id || card.executor_id || card.name,
    name: card.name,
    activity: activityOf(card),
    glow: glowForCard(card),
  };
}

export default function EmployeeDetailView({
  agent,
  judgmentItem,
  client,
  workspaceId,
  approving,
  starting,
  onBack,
  onApprove,
  onStartMachine,
  onAskElena,
  onChat,
  onOpenMission,
  /* true / false / null when the caller knows; left undefined (the live page
   * passes nothing) the card asks the plane itself — see WHO IS LOOKING in
   * RetireEmployeeControl.jsx. */
  viewerIsOwner,
}) {
  const [detail, setDetail] = useState(null);
  /* The last read's failure, in the plane's words — "" when the last read
   * answered. Kept apart from `detail` so a failed poll never erases what was
   * already read (audit F19). */
  const [fetchError, setFetchError] = useState("");

  useEffect(() => {
    let cancelled = false;
    let timer = null;
    let skip = 0;
    let failures = 0;
    // A different employee is a different mission: nothing carries over.
    setDetail(null);
    setFetchError("");
    /* Poll while this employee's mission could still move. Without it the
     * step rail below is frozen at mount, so "No Runtime steps recorded yet"
     * stayed on screen for the whole run even once evidence had arrived.
     * Stops the moment the mission settles. */
    /* ONE READ AT A TIME (audit F209, the mission page's guard, ported).
     * mission_detail can take longer than a tick; without this a slow earlier
     * "running" answer landed after a newer "completed" one had already stopped
     * the poll, and this card showed a passed mission as running with nothing
     * left to correct it. A tick that finds a read still out is skipped, so
     * answers arrive in the order they were asked. */
    let inFlight = false;
    const load = async () => {
      if (!client || !workspaceId || !agent?.mission_id) {
        setDetail(null);
        return;
      }
      if (inFlight) return;
      if (skip > 0) { skip -= 1; return; }
      inFlight = true;
      try {
        const d = await fetchMissionDetail(client, workspaceId, agent.mission_id);
        if (cancelled) return;
        failures = 0;
        setFetchError("");
        setDetail((prev) => (missionDetailChanged(prev, d) ? d : prev));
        if (!shouldPollMission(d?.mission) && timer) {
          clearInterval(timer);
          timer = null;
        }
      } catch (e) {
        /* A FAILED READ IS NOT A MISSION THAT NEVER RAN (audit F19). This
         * used to set `detail` to null and stop polling: the steps already on
         * screen vanished, the Progress panel fell to "Nothing has run yet",
         * and nothing ever asked again. The last good read stays, the failure
         * is said beside it, and the poll backs off — one more skipped tick per
         * consecutive failure, capped near a minute — instead of giving up. */
        if (cancelled) return;
        failures += 1;
        skip = Math.min(failures, 11);
        setFetchError(String(e?.message || "").trim() || "mission_detail did not answer");
      } finally {
        inFlight = false;
      }
    };
    load();
    timer = setInterval(load, MISSION_POLL_MS);
    return () => {
      cancelled = true;
      if (timer) clearInterval(timer);
    };
  }, [client, workspaceId, agent?.mission_id]);

  if (!agent) return null;
  /* STATUS FROM WHAT WAS READ, AND UNKNOWN WHEN NOTHING WAS.
   *
   * Once this employee's mission has been read, the mission row decides the
   * word — the same `missionHonestyLine` the mission page prints, so a passed
   * mission is Done here too. Before that, the roster card decides only if it
   * REPORTED a state: the Supabase plane's card carries no run_state and no
   * activity, and `employeeState`'s fallback read it as Offline or Waiting
   * while the mission ran or had passed (§38). */
  const readMission = detail?.mission || null;
  const st = readMission
    ? missionState(readMission)
    : (cardReportedState(agent) ? employeeState(agent) : "unknown");
  const statusLine = readMission
    ? missionHonestyLine(readMission)
    : (st === "unknown" ? UNKNOWN : missionHonestyLine(agent));
  /* Only claim a verdict word when a payload actually came back. On this screen
   * `detail` is null while loading, on a fetch failure AND when the employee has
   * no mission at all — three different situations that share one value, none of
   * which is evidence about a grade. So the row appears only once there is an
   * answer to report, rather than printing UNVERIFIED over a mission this
   * browser never managed to ask about. */
  const vState = detail ? verdictStateOf(detail) : null;
  /* AND A FOURTH SITUATION, WHICH IS NOT ANY OF THOSE THREE: the payload came
   * back and the verdicts read inside it failed. `verdictStateOf` already
   * declines to say UNVERIFIED for it, so the pill reads Unknown — but a bare
   * Unknown here is the same word this screen prints for "a row exists and says
   * nothing", so the line below names which Unknown it is. */
  const vUnreadable = detail ? verdictReadFailed(detail) : false;
  const vTone = verdictTone(vState);
  /* Audit v2 F4: a PASS no separate credential vouches for says so beside the pill. */
  const vWorkerAttested = detail ? passIsWorkerAttested(detail) : false;
  /* THE SAME READ, THE SAME DISTINCTION — see `stepsReadFailed`.
   *
   * This panel's empty state said "Nothing has run yet", which is a claim about
   * the MISSION, and it fired on `detail?.steps?.length` being falsy — true
   * both when the ledger was read and empty AND when the read failed, because
   * the Edge sends `steps: null` for the failure. So a timed-out SELECT told
   * the founder their employee had done nothing. The derivation is imported, not
   * re-implemented, for the reason at the top of this file. */
  const stepsUnreadable = Boolean(detail) && stepsReadFailed(detail);
  const ledgerSteps = !stepsUnreadable && Array.isArray(detail?.steps) ? detail.steps : null;
  const steps = ledgerSteps?.length
    ? ledgerSteps.map((s) => s.title || s.kind || "Step")
    : [];
  /* AND THE SAME LIST, CUT — a successful read that is not the whole story.
   * `steps_truncated` has been on this payload since 2026-08-16 and no screen
   * read it, so a 900-step mission drew 400 rows and called them the run. The
   * predicate is imported for the reason at the top of this file: two screens,
   * one derivation. */
  const stepsCut = !stepsUnreadable && stepsTruncated(detail);
  const stepsWhole = stepsWholeness(detail);
  /* `settled` for the sentence below, from the row this screen already holds.
   * A mission that can still write a step says "not yet"; one that cannot says
   * "never did". Neither may be said when the read failed, and `stepsSentence`
   * checks that first. The terminal list is the liveness module's, so a closed
   * refused or inconclusive mission is not promised steps (audit F22). */
  const missionSettled = SETTLED_MISSION_STATUSES.includes(
    String(detail?.mission?.status || agent.status || "").toLowerCase(),
  );
  /* THE RAIL IS READ BY `stepRail`, THE SAME CALL THE MISSION PAGE MAKES.
   * Counting settled rows here read zero on every Supabase row — the table has
   * no `state` column — so a completed mission read "In progress · Queued ·
   * Queued". `stepRail` says Complete for a settled mission, "Recorded" with a
   * note for a running one, and keeps the old reading (and the cut-list clamp)
   * for rows that do carry state. */
  const rail = stepRail(ledgerSteps, { missionSettled, cut: stepsCut });
  const stepIdx = rail.stepIdx;

  const opts = judgmentItem?.kind === "approval"
    ? writtenDecisionOptions(judgmentItem)
    : [];

  return (
    <>
      <button type="button" className="back" onClick={onBack}>← Employees</button>
      <div className="detail-head">
        <AgentCharacter agent={charAgent(agent)} size="lg" showLabel={false} />
        <div>
          <h1>{agent.name}</h1>
          <p className="sub">{agent.role || "Agent"} · {deptLabel(agent.department_id)}</p>
        </div>
      </div>

      <div className="section panel panel-pad">
        <dl className="kv">
          <dt>Current mission</dt>
          <dd>{agent.mission || "None"}</dd>
          <dt>Status</dt>
          <dd><span className={`st ${st}`}><i />{statusLine}</span></dd>
          {detail && (
            <>
              <dt>Verdict</dt>
              <dd>
                <span className={vTone ? `pill ${vTone}` : "pill"}>{vState || UNKNOWN}</span>
                {/* Founder's ruling 2026-09-23, the mission page's caption,
                  * imported: a bare green PASS here read as SessionTwin having
                  * checked the work. */}
                {vState === "PASS" && <small className="verdict-where"> {PASS_WHERE_CHECKED}</small>}
                {vState === "PASS" && vWorkerAttested && <small className="verdict-attestation"> {PASS_WORKER_ATTESTED}</small>}
                {vState === "UNVERIFIED" && (
                  <span style={{ display: "block", marginTop: 4, color: "var(--muted)", fontSize: 12.5, fontWeight: 400 }}>
                    Nothing has graded this mission. Open it to see what is and
                    is not on record.
                  </span>
                )}
                {vUnreadable && (
                  <span style={{ display: "block", marginTop: 4, color: "var(--muted)", fontSize: 12.5, fontWeight: 400 }}>
                    {VERDICT_UNREADABLE_SENTENCE}
                  </span>
                )}
              </dd>
            </>
          )}
          <dt>Runs on</dt>
          <dd>
            {environmentLabel(agent)}
            {agent.environment_status_label
              ? ` · ${agent.environment_status_label}`
              : ""}
          </dd>
          <dt>Using</dt>
          <dd>{executorLabel(agent)}</dd>
          {/* "Mission id" and its raw UUID used to sit here, in the same list
            * as Current mission / Status / Using — an opaque identifier
            * presented as a fact about a person. The same id is still one
            * click away in "View evidence" below, which is where an
            * identifier belongs: available when you are debugging, absent
            * when you are reading. */}
        </dl>
      </div>

      <div className="section">
        {/* The warning rides in the heading, not under 400 rows: `.section-head`
          * is a space-between flex, so the pill sits opposite the title, above
          * the first row and at the width of the section. Same class, same word
          * and same placement as the mission page — one vocabulary. */}
        <div className="section-head">
          <h2 className="section-title">Progress</h2>
          {stepsCut && (
            <span className="pill warn" data-steps-truncated="true">Truncated</span>
          )}
        </div>
        <div className="panel panel-pad">
          {fetchError ? (
            <p data-read-failed="true" style={{ margin: detail ? "0 0 10px" : 0, color: "var(--muted)", fontSize: 13.5 }}>
              {detail
                ? `The latest read of this mission failed (${fetchError}). What is below is the last read that answered; asking again.`
                : `This mission could not be read (${fetchError}), so what this employee has done is ${UNKNOWN.toLowerCase()}. Asking again.`}
            </p>
          ) : null}
          {fetchError && !detail ? null : stepsUnreadable ? (
            /* A FAILED READ IS NOT AN EMPTY LEDGER. The sentence below says so
             * and carries the plane's own error; it must never be replaced by
             * the "Nothing has run yet" copy underneath, which is a claim
             * about this employee's work. */
            <>
              <p style={{ margin: "0 0 10px", color: "var(--muted)", fontSize: 13.5 }}>
                {stepsSentence(true, missionSettled)}
              </p>
              {detail.steps_error ? (
                <p style={{ margin: 0, color: "var(--muted)", fontSize: 12.5, overflowWrap: "anywhere" }}>
                  The plane reported: <code>{String(detail.steps_error)}</code>
                </p>
              ) : (
                <p style={{ margin: 0, color: "var(--muted)", fontSize: 12.5 }}>
                  No error message came back with the failure, so why the read
                  failed is {UNKNOWN.toLowerCase()} too.
                </p>
              )}
            </>
          ) : ledgerSteps !== null && steps.length === 0 ? (
            /* Read, and empty. The only branch entitled to say nothing was
             * recorded, because it is the only one where somebody looked. */
            <p style={{ margin: 0, color: "var(--muted)", fontSize: 13.5 }}>
              {stepsSentence(false, missionSettled)}
            </p>
          ) : steps.length === 0 ? (
            /* No read at all — no mission, first paint, or a plane with no
             * steps in its payload. Unchanged copy, unchanged behaviour. */
            <p style={{ margin: 0, color: "var(--muted)", fontSize: 13.5 }}>
              Nothing has run yet. Progress appears here once work starts and a
              verifier has something to check.
            </p>
          ) : (
          <>
          {/* Before the rows, never after them: the reader has to be told the
            * list is a window before the user starts counting it. Same sentence as
            * the mission page, from the same function. */}
          {stepsCut && (
            <p
              data-steps-truncated="true"
              style={{ margin: "0 0 10px", color: "var(--warn)", fontSize: 13.5, fontWeight: 550 }}
            >
              {stepsTruncatedSentence(ledgerSteps ? ledgerSteps.length : null, UNKNOWN)}
            </p>
          )}
          {rail.note && (
            <p data-step-state-unreported="true" style={{ margin: "0 0 10px", color: "var(--muted)", fontSize: 13.5 }}>
              {rail.note}
            </p>
          )}
          <div className="progress">
            {steps.map((s, i) => (
              <div
                key={`${s}-${i}`}
                className={`prog-step${i < stepIdx ? " done" : ""}${i === stepIdx ? " current" : ""}`}
              >
                <div className="prog-dot" />
                <div>
                  <div className="label">{s}</div>
                  <div className="hint">
                    {rail.hint(i)}
                  </div>
                </div>
              </div>
            ))}
          </div>
          </>
          )}
          <details className="evidence">
            <summary>View evidence →</summary>
            <pre>{JSON.stringify({
              mission_id: agent.mission_id || null,
              status: agent.status || null,
              activity: agent.activity || null,
              last_step: agent.last_step || null,
              /* `ledgerSteps`, not `detail?.steps`: on a failed read the latter
               * is null, `?? ` fell through to the CARD's count from a
               * different request, and the blob then reported a step count for
               * a ledger this screen never managed to read. `steps_loaded` is
               * carried so a null count is not the ambiguity the panel above
               * just resolved. */
              step_count: ledgerSteps ? ledgerSteps.length : (stepsUnreadable ? null : (agent.step_count ?? null)),
              steps_loaded: detail?.steps_loaded ?? null,
              steps_error: detail?.steps_error ?? null,
              /* AND THE COUNT ABOVE IS ROWS RECEIVED, NOT STEPS TAKEN.
               *
               * On a cut payload `ledgerSteps.length` is the cap (400), and the
               * card fallback beside it is a count from the `os` brief, which
               * applies its OWN per-mission steps cap — so neither branch of
               * `step_count` is entitled to be read as a mission total. The line
               * above is pinned verbatim by
               * `test/a-read-that-failed-is-not-a-measurement.test.js` ("step_count
               * in the evidence blob is null on a failed read"), and that test is
               * spa-test-mender's, not mine, so the correction rides in the two
               * keys below instead of rewriting a guard someone earned: what the
               * plane SAID about cutting, and the total this screen is actually
               * entitled to claim. Unknown, never the cap. Renaming `step_count`
               * to `steps_shown` here is a follow-up that needs that test unpinned
               * first. */
              steps_truncated: detail?.steps_truncated ?? null,
              steps_total: !ledgerSteps
                ? null
                : (stepsWhole === "whole" ? ledgerSteps.length : UNKNOWN),
              judgment: judgmentItem ? { id: judgmentItem.id, kind: judgmentItem.kind } : null,
            }, null, 2)}</pre>
          </details>
        </div>
      </div>

      <div className="decision-actions">
        {judgmentItem?.kind === "approval" && judgmentItem.approval_id && opts.map((opt) => (
          <button
            key={opt}
            type="button"
            className={opt === "approve" ? "btn btn-primary" : "btn btn-secondary"}
            disabled={approving === judgmentItem.approval_id}
            onClick={() => onApprove(judgmentItem.approval_id, opt)}
          >
            {optionLabel(opt)}
          </button>
        ))}
        {agent.mission_id && (
          <button type="button" className="btn btn-secondary" onClick={() => onOpenMission?.(agent.mission_id)}>
            Open mission
          </button>
        )}
        {agent.agent_id && (() => {
          const execUri = String(agent.executor_uri || agent.tool_uri || agent.executor || "");
          const isCli = execUri.startsWith("cli://");
          // CLI employees must always be able to queue machine work — a charter /
          // cloud leftover mission_id must not hide Start (Living Company path).
          const showStart = !agent.mission_id || isCli;
          if (!showStart) return null;
          const goal = startMachineGoal(agent);
          return (
            <>
              <button
                type="button"
                className="btn btn-primary"
                disabled={starting || !goal}
                title={goal ? `Queues: ${goal}` : undefined}
                onClick={() => goal && onStartMachine?.({
                  agent_id: agent.agent_id,
                  goal,
                  executor: isCli ? execUri : undefined,
                  repo: agent.repo || undefined,
                })}
              >
                {starting ? "…" : agent.mission_id ? "Queue on machine" : "Start"}
              </button>
              <span className="hint">
                {goal
                  ? `Queues: ${goal}`
                  : "No goal on record — tell them what to work on in Chat."}
              </span>
            </>
          );
        })()}
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => onChat?.()}
        >
          Chat
        </button>
        <button
          type="button"
          className="btn btn-ghost"
          onClick={() => onAskElena?.(`What is ${agent.name} working on?`)}
        >
          Ask Elena
        </button>
      </div>

      {/* The owner's way to let this employee go (and bring them back). It
        * draws nothing for anyone else, or where the plane has no door. */}
      <RetireEmployeeDoor
        agent={agent}
        client={client}
        workspaceId={workspaceId}
        viewerIsOwner={viewerIsOwner}
      />
    </>
  );
}
