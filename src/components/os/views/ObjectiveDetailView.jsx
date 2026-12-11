import { useState } from "react";
import { relativeTime } from "../../../lib/os-presentation.js";
import {
  objectiveDepartment,
  objectiveProgress,
  objectiveState,
  objectiveStatusLabel,
  objectiveWaitingOn,
  superAgentLabel,
  objectiveEvidenceRows,
  OBJECTIVE_TERMINAL_STATUSES,
} from "../../../lib/objective-presentation.js";
import { realText } from "../../../lib/honest-display.js";
import PlanPanel from "../PlanPanel.jsx";

/**
 * One outcome, opened.
 *
 * This is the "on request" half of progressive disclosure (§15): the card said
 * what the objective is waiting on, and this says how the company intends to
 * get there and what has actually been proved. It shows the PLAN and the
 * EVIDENCE — never the machinery underneath it. A step points at its mission
 * and stops there; the mission surface already exists and is where the founder
 * goes when the user genuinely wants to look inside (§36).
 *
 * A step reads "Verified" only because an independent Verdict said so. Every
 * other closed state reads as what it is.
 */
export default function ObjectiveDetailView({
  objective,
  team,
  missionEvidence,
  needsYou,
  onBack,
  onOpenMission,
  onClarify,
  clarifying,
  onCancel,
  cancelling,
  onChatEmployee,
}) {
  const [targetDraft, setTargetDraft] = useState("");

  if (!objective) {
    return (
      <>
        <button type="button" className="back" onClick={onBack}>← Objectives</button>
        <p className="page-sub">That objective is not in this company&apos;s current snapshot.</p>
      </>
    );
  }

  const st = objectiveState(objective, missionEvidence);
  const progress = objectiveProgress(objective, missionEvidence);
  /* From `outcome_evidence`, the column the close path actually writes. This
   * read `objective.evidence` — an array no migration creates and no writer
   * writes — so the panel printed "Nothing has been proved yet" over objectives
   * closed on real Verdict ids. The same mistake was fixed in os-brief-edge.ts
   * on 2026-08-21; this was the copy that was missed. */
  const evidence = objectiveEvidenceRows(objective);
  const closed = OBJECTIVE_TERMINAL_STATUSES.includes(String(objective.status || ""));
  const needsTarget = !closed && !realText(objective.target);
  const ownerId = objective.owner_agent_id;
  const owner = ownerId
    ? (team || []).find((t) => t.agent_id === ownerId || t.id === ownerId) || null
    : null;

  /* ONE CLICK USED TO END AN OUTCOME FOR GOOD. `cancel_objective` writes the
   * closed status "cancelled", and no action on the plane reopens one
   * (supabase/functions/workspace/index.ts). It also answers every pending plan
   * proposal for this objective with "deny", and it does NOT stop a mission
   * already delegated — that is `cancel_mission`, one mission at a time. The user is
   * told all three before the user presses, the way MissionDetailView's Stop asks. */
  const confirmStop = () => {
    if (typeof window === "undefined" || typeof window.confirm !== "function") return true;
    return window.confirm(
      "Stop this objective?\n\n"
      + "It closes as cancelled and cannot be reopened. The company creates no more work for it.\n\n"
      + "Any plan still waiting for your answer on it is closed as declined.\n\n"
      + "Missions already running for it are NOT stopped from here — open each one and press \"Stop this mission\".",
    );
  };

  return (
    <>
      <button type="button" className="back" onClick={onBack}>← Objectives</button>
      <p className="page-kicker">{objectiveDepartment(objective)} · Objective</p>
      <h1 className="page-title">{realText(objective.statement) || "Untitled objective"}</h1>
      <p className="page-sub">
        {realText(objective.target)
          || "No definition of success yet — say what would be true if this succeeded."}
      </p>

      {needsYou && (
        <div className="panel panel-pad section">
          <p style={{ margin: 0, fontWeight: 600 }}>{objectiveWaitingOn(objective, missionEvidence)}</p>
          <p className="brief-hint" style={{ margin: "6px 0 0" }}>
            This outcome is in Needs You. Naming a target here is what starts it moving again.
          </p>
        </div>
      )}

      {needsTarget && onClarify && (
        <div className="panel panel-pad section">
          <label htmlFor="obj-target" style={{ display: "block", fontWeight: 600, marginBottom: 8 }}>
            What does done look like?
          </label>
          <textarea
            id="obj-target"
            rows={3}
            value={targetDraft}
            onChange={(e) => setTargetDraft(e.target.value)}
            placeholder="e.g. Billing tests pass on main, or every open ticket has a reply"
            style={{ width: "100%", marginBottom: 10 }}
            disabled={clarifying}
          />
          <button
            type="button"
            className="btn btn-primary"
            disabled={clarifying || !targetDraft.trim()}
            onClick={() => onClarify(objective.id, targetDraft.trim())}
          >
            {clarifying ? "Saving…" : "Set target"}
          </button>
        </div>
      )}

      <div className="section panel panel-pad">
        <dl className="kv">
          <dt>Status</dt>
          <dd><span className={`st ${st}`}><i />{objectiveStatusLabel(objective)}</span></dd>
          <dt>Waiting on</dt>
          <dd>{objectiveWaitingOn(objective, missionEvidence)}</dd>
          {/* "Progress", not "Verified work": the value says which of its
            * PASSes are worker-attested (audit v2 F4), and a label reading
            * "Verified" above it would say the opposite. */}
          <dt>Progress</dt>
          <dd>{progress.text}</dd>
          <dt>By when</dt>
          <dd>{realText(objective.horizon) || "No date given"}</dd>
          <dt>Managed by</dt>
          <dd>{superAgentLabel(objective)}</dd>
          <dt>Last managed</dt>
          <dd>
            {/* Three answers, not two. The Supabase plane's objectives table has
              * no last_tick_at column, so its rows arrive without the key: that
              * is not recorded, not "never". A key present and null (the dev
              * twin) is a recorded never. */}
            {objective.last_tick_at
              ? `${relativeTime(objective.last_tick_at)} ago`
              : Object.prototype.hasOwnProperty.call(objective, "last_tick_at")
                ? "Never — the Super Agent has not looked at this yet"
                : "Not recorded on this plane"}
          </dd>
        </dl>
      </div>

      {/* The same evidence the progress line above reads, so the plan cannot
        * say "Unverified" under a "1 of 2 verified" it was never shown. */}
      <PlanPanel
        objective={objective}
        team={team}
        missionEvidence={missionEvidence}
        onOpenMission={onOpenMission}
      />

      <div className="section">
        <div className="section-head">
          <h2 className="section-title">Evidence</h2>
        </div>
        <div className="panel panel-pad">
          {realText(objective.outcome_summary) && (
            <p style={{ margin: "0 0 12px", fontSize: 13.5 }}>{objective.outcome_summary}</p>
          )}
          {evidence.length === 0 ? (
            <p style={{ margin: 0, color: "var(--muted)", fontSize: 13.5 }}>
              Nothing has been proved yet. The company records evidence when a verifier
              rules — never when an agent says it finished.
            </p>
          ) : (
            <ul className="check-list" style={{ margin: 0, maxWidth: "none" }}>
              {evidence.map((e, i) => (
                <li key={`${e.type}-${e.id || i}`}>
                  <span>
                    {e.type}
                    {e.id ? ` ${e.id}` : ""}
                    {e.detail ? ` — ${e.detail}` : ""}
                    {e.observed_at ? ` · ${relativeTime(e.observed_at)} ago` : ""}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {((owner && onChatEmployee) || (!closed && onCancel)) && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          {owner && onChatEmployee && (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => onChatEmployee(owner, {
                draft: `About objective “${realText(objective.statement) || "this outcome"}”: what do you need from me?`,
                from: "Objective",
              })}
            >
              Chat with {owner.name?.split(" ")[0] || "owner"}
            </button>
          )}
          {!closed && onCancel && (
            <button
              type="button"
              className="btn btn-danger"
              disabled={cancelling}
              onClick={() => { if (confirmStop()) onCancel(objective.id); }}
            >
              {cancelling ? "Stopping…" : "Stop this objective"}
            </button>
          )}
        </div>
      )}
    </>
  );
}
