import { relativeTime, displayStateLabel, employeeState } from "../../../lib/os-presentation.js";
import {
  objectiveDepartment,
  objectiveProgress,
  objectiveState,
  objectiveStatusLabel,
  objectiveWaitingOn,
} from "../../../lib/objective-presentation.js";
import { NOT_STAFFED, UNKNOWN, realText } from "../../../lib/honest-display.js";

/**
 * ONE MANAGER, OPENED — the "on request" half of progressive disclosure (§15).
 *
 * The card said which manager, which department and what it is doing. This says
 * what it owns and who is carrying the work, and it keeps §9's distinction
 * visible the whole way down: the OUTCOMES are the manager's, the PEOPLE are
 * the employees its plan steps name, and the manager is not one of them.
 *
 * It renders no completion the company cannot prove. "Verified work" counts
 * only plan steps an independent Verdict closed; a manager with nothing proved
 * reads NOT STARTED or UNKNOWN, and neither ever becomes a percentage.
 */
export default function SuperAgentDetailView({
  superAgent,
  missionEvidence,
  onBack,
  onOpenObjective,
  onOpenEmployee,
  onChatEmployee,
}) {
  if (!superAgent) {
    return (
      <>
        <button type="button" className="back" onClick={onBack}>← Super Agents</button>
        <p className="page-sub">
          That Super Agent is not managing anything in this company&apos;s current
          snapshot.
        </p>
      </>
    );
  }

  const a = superAgent;
  const owned = Array.isArray(a.objectives) ? a.objectives : [];
  const lead = a.leadStaffed && a.lead?.agent_id ? a.lead : null;

  return (
    <div className="superagent-detail">
      <button type="button" className="back" onClick={onBack}>← Super Agents</button>
      <p className="page-kicker">{a.departmentLabel} · Super Agent</p>
      <h1 className="page-title">{a.name}</h1>
      <p className="page-sub">{a.doing}</p>

      {lead && onChatEmployee && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 16 }}>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => onChatEmployee(lead, {
              draft: `About ${a.departmentLabel} outcomes: what do you need from me?`,
              from: "Super Agent",
            })}
          >
            Chat with {lead.display_name?.split(" ")[0] || "lead"}
          </button>
        </div>
      )}

      <div className="section panel panel-pad">
        <dl className="kv">
          <dt>Department</dt>
          <dd>{a.departmentLabel}</dd>
          <dt>Owns</dt>
          <dd>{`${a.open} open of ${a.owned}`}</dd>
          <dt>Verified work</dt>
          <dd>{a.progress.text}</dd>
          <dt>Needs you</dt>
          <dd>
            {a.needsYou > 0
              ? `${a.needsYou} in Needs You`
              : "Nothing. It has not asked for you."}
          </dd>
          <dt>Last pass</dt>
          <dd>
            {a.lastPassAt
              ? `${relativeTime(a.lastPassAt)} ago`
              : "Never — it has not looked at anything it owns yet"}
          </dd>
        </dl>
      </div>

      <div className="section">
        <div className="section-head">
          <h2 className="section-title">Outcomes it owns</h2>
          {a.needsYou > 0 && (
            <span className="section-count">{`${a.needsYou} need you`}</span>
          )}
        </div>
        <div className="panel mission-list">
          {owned.length === 0 ? (
            <div className="panel-pad">
              <p className="brief-empty">
                Nothing. A manager with no outcome is not managing.
              </p>
            </div>
          ) : owned.map((o) => {
            const progress = objectiveProgress(o, missionEvidence);
            return (
              <button
                type="button"
                className="mission-row"
                key={o.id}
                onClick={() => onOpenObjective?.(o.id)}
              >
                <div className="mission-main">
                  <div className="mission-top">
                    <h3>{realText(o.statement) || "Untitled objective"}</h3>
                    <div className="decision-pills">
                      {a.needsYouIds?.has?.(o.id) && (
                        <span className="pill danger">Needs you</span>
                      )}
                      <span className={`st ${objectiveState(o, missionEvidence)}`}>
                        <i />{objectiveStatusLabel(o)}
                      </span>
                    </div>
                  </div>
                  <div className="owner">
                    {objectiveDepartment(o)}
                    {o.horizon ? ` · ${o.horizon}` : ""}
                  </div>
                  <p className="blurb">{objectiveWaitingOn(o, missionEvidence)}</p>
                </div>
                <div className="mission-side">
                  <div>
                    {/* Not "Verified": the value names its worker-attested
                      * PASSes (audit v2 F4). */}
                    <span>Progress</span>
                    <strong className={progress.started ? "" : "unmeasured"}>
                      {progress.text}
                    </strong>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      <div className="section">
        <div className="section-head">
          <h2 className="section-title">Who is carrying the work</h2>
        </div>
        <div className="panel">
          <div className="panel-pad">
            <p className="brief-hint" style={{ margin: 0 }}>
              The manager does no work. These are the employees its plan steps
              name — they own the work, it owns the outcome.
            </p>
          </div>
          {a.employees.length === 0 ? (
            <div className="panel-pad">
              <p className="brief-empty">
                {NOT_STAFFED}. No plan step names a hired employee yet.
              </p>
            </div>
          ) : (
            <div className="people-list">
              {a.employees.map((e) => (
                <div className="people-row" key={e.agent_id}>
                  <button
                    type="button"
                    className="people-body"
                    style={{
                      display: "block", width: "100%", textAlign: "left",
                      background: "none", border: 0, padding: 0, color: "inherit", cursor: "pointer",
                    }}
                    onClick={() => onOpenEmployee?.(e)}
                  >
                    <div className="people-top">
                      <div>
                        <div className="name">{e.name}</div>
                        <div className="role">{realText(e.role) || UNKNOWN}</div>
                      </div>
                      <span className={`st ${employeeState(e)}`}>
                        <i />{displayStateLabel(e)}
                      </span>
                    </div>
                  </button>
                  {e.agent_id && onChatEmployee && (
                    <div className="people-row-actions">
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          onChatEmployee(e, { from: "Super Agent" });
                        }}
                      >
                        Chat
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
          {a.unresolvedAssignees > 0 && (
            <div className="panel-pad">
              <p className="brief-hint" style={{ margin: 0 }}>
                {`${UNKNOWN} — ${a.unresolvedAssignees} step(s) name somebody this snapshot cannot resolve to a hired employee. Saying nobody is on that work would be the opposite fabrication.`}
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
