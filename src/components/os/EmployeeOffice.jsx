/**
 * FICTION / ORPHAN — D5.5. Employee Office — vision openOffice() as React.
 * Spec: public/vision/ultimate-vision-organized.html (brief-spine drill-down).
 * Not mounted by OS.runtime.jsx (EmployeeDetailView is the live path).
 * Do not ship as a product surface.
 */
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { fetchMissionDetail } from "../../lib/os-api.js";
import { decisionOptions, optionLabel } from "../../lib/os-ui.js";
import { ACTIVITY_LABELS, departmentMeta } from "../../lib/departments.js";
import { AgentCharacter, glowForCard, activityOf } from "../AgentCharacter.jsx";
import { environmentLabel, executorLabel } from "../../lib/os-presentation.js";
import { measuredPercent, UNKNOWN } from "../../lib/honest-display.js";

const BACK_LABELS = {
  brief: "← Morning Brief",
  company: "← Headquarters",
  team: "← Team",
  departments: "← Departments",
  health: "← Company Health",
};

function spineHeadline(agent) {
  return agent.needs_founder
    ? `${agent.name} needs a judgment.`
    : `${agent.name} ran autonomously.`;
}

function spineSubtitle(agent, deptName, activity) {
  const label = ACTIVITY_LABELS[activity] || activity;
  if (agent.needs_founder) {
    return `${deptName} · judgment queued · ${label}`;
  }
  return `${agent.mission || "No active mission"} · ${label}`;
}

export default function EmployeeOffice({
  open,
  agent,
  judgmentItem,
  fromView,
  client,
  workspaceId,
  approving,
  starting = false,
  onClose,
  onApprove,
  onAskElena,
  onDefer,
  onStartMachine,
}) {
  const [detail, setDetail] = useState(null);
  const [loadErr, setLoadErr] = useState("");
  const [loading, setLoading] = useState(false);
  const [startGoal, setStartGoal] = useState("");
  const [startRepo, setStartRepo] = useState("");

  useEffect(() => {
    if (!open || !agent) return;
    setStartGoal(agent.mission || agent.primary_mission_goal || "");
    setStartRepo(agent.repo || "");
  }, [open, agent?.executor_id, agent?.mission, agent?.repo, agent?.primary_mission_goal]);

  useEffect(() => {
    if (!open || !agent?.mission_id || !client || !workspaceId) {
      setDetail(null);
      return undefined;
    }
    let cancelled = false;
    (async () => {
      setLoading(true);
      setLoadErr("");
      try {
        const data = await fetchMissionDetail(client, workspaceId, agent.mission_id);
        if (!cancelled) setDetail(data);
      } catch (e) {
        if (!cancelled) setLoadErr(e.message || "Could not load mission");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [open, agent?.mission_id, client, workspaceId]);

  if (!agent) {
    return <div className={`office${open ? " open" : ""}`} aria-hidden="true" />;
  }

  const dept = agent.department_id ? departmentMeta(agent.department_id) : null;
  const deptName = dept?.name || "Unassigned";
  const activity = activityOf(agent);
  const statusCls = agent.needs_founder ? "alert" : "live";
  const statusLabel = agent.needs_founder
    ? "Needs you"
    : (ACTIVITY_LABELS[activity] || activity);
  const steps = detail?.steps || [];
  const evidenceRows = steps.slice(-8).reverse();
  const rec = judgmentItem?.twin?.confident
    ? `Twin recommends ${judgmentItem.twin.answer} — ${judgmentItem.twin.reason}`
    : (judgmentItem?.twin?.reason
      || judgmentItem?.summary
      || agent.recent
      || "Organization handling next steps.");
  const decisionTitle = judgmentItem?.title || agent.mission || "Current mission";
  const agentId = agent.agent_id || agent.id || null;

  return (
    <div className={`office${open ? " open" : ""}`} role="dialog" aria-label={`${agent.name} office`}>
      <button type="button" className="office-back" onClick={onClose}>
        {BACK_LABELS[fromView] || "← Back"}
      </button>
      <div className="office-inner">
        <div className="brief-spine">
          <div className="who-row">
            <AgentCharacter
              agent={{
                id: agent.agent_id || agent.executor_id || agent.name,
                name: agent.name,
                activity,
                glow: glowForCard(agent),
              }}
              size="sm"
              showLabel={false}
            />
            <div className="who-meta">
              <div className="who-name">{agent.name}</div>
              <div className="who-role">{agent.role} · {deptName}</div>
              <span className={`who-status ${statusCls}`}>{statusLabel}</span>
            </div>
          </div>

          <h1 className="hero-title">
            {spineHeadline(agent)}
            <br />
            <span>{spineSubtitle(agent, deptName, activity)}</span>
          </h1>
          <p className="since">
            Mission · {agent.status}
            {agent.step_count != null ? ` · ${agent.step_count} ledger steps` : ""}
            {measuredPercent(agent, "confidence").measured
              ? ` · confidence ${measuredPercent(agent, "confidence").text}`
              : ""}
          </p>
          <p className="elena"><b>Elena</b> — {rec}</p>

          {typeof onStartMachine === "function" && (
            <div className="spine-decision" style={{ marginBottom: 20 }}>
              <p className="spine-decision-meta">
                Runs on · {environmentLabel(agent)} · Using · {executorLabel(agent)}
              </p>
              <h2 className="spine-decision-title">Start on your machine</h2>
              <p className="spine-decision-desc">
                Queues work for this employee&apos;s environment and tool. Keep the linked worker online.
              </p>
              <label htmlFor="machine-goal" style={{ display: "block", fontSize: 12, marginBottom: 6 }}>Goal</label>
              <textarea
                id="machine-goal"
                value={startGoal}
                onChange={(e) => setStartGoal(e.target.value)}
                rows={3}
                style={{ width: "100%", marginBottom: 10 }}
                placeholder="What should the linked machine do?"
              />
              <label htmlFor="machine-repo" style={{ display: "block", fontSize: 12, marginBottom: 6 }}>Repo (optional, owner/name)</label>
              <input
                id="machine-repo"
                value={startRepo}
                onChange={(e) => setStartRepo(e.target.value)}
                style={{ width: "100%", marginBottom: 12 }}
                placeholder="acme/billing"
              />
              <div className="spine-actions">
                <button
                  type="button"
                  className="btn btn-gold"
                  disabled={starting || !startGoal.trim()}
                  onClick={() => onStartMachine({
                    agent_id: agentId,
                    goal: startGoal.trim(),
                    repo: startRepo.trim() || null,
                  })}
                >
                  {starting ? "Starting…" : "Start →"}
                </button>
              </div>
              <p className="spine-hint">Ready until the machine claims · Working with evidence · Completed when Runtime verifies</p>
            </div>
          )}

          {agent.needs_founder && judgmentItem ? (
            <div className="spine-decision">
              <p className="spine-decision-meta">
                {deptName} · {agent.role}
                {judgmentItem.risk ? ` · ${judgmentItem.risk} risk` : ""}
              </p>
              <h2 className="spine-decision-title">{decisionTitle}</h2>
              <p className="spine-decision-desc">{rec}</p>
              <div className="spine-actions">
                {judgmentItem.kind === "approval" && decisionOptions(judgmentItem).map((opt) => (
                  <button
                    type="button"
                    key={opt}
                    className={opt === "approve" ? "btn btn-gold" : "btn"}
                    disabled={approving === judgmentItem.approval_id}
                    onClick={() => onApprove(judgmentItem.approval_id, opt)}
                  >
                    {approving === judgmentItem.approval_id ? "…" : optionLabel(opt)}
                  </button>
                ))}
                {typeof onAskElena === "function" && (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => onAskElena(`Explain the judgment for ${agent.name}: ${decisionTitle}`)}
                  >
                    Ask Elena
                  </button>
                )}
                <button type="button" className="btn" onClick={onDefer || onClose}>Can wait</button>
              </div>
              <p className="spine-hint">Evidence and context below · nothing else needs you first</p>
            </div>
          ) : (
            <div className="relief">
              <h2>Nothing needs you from {agent.name}.</h2>
              <p>{agent.mission || "No active mission"} · organization handling next steps.</p>
            </div>
          )}

          <details className="spine-section" open={Boolean(agent.needs_founder)}>
            <summary>
              <span>
                <span className="spine-count">{evidenceRows.length || (agent.last_step ? 1 : 0)}</span>
                Evidence
              </span>
            </summary>
            <div className="spine-body">
              {loading && <p>Loading ledger…</p>}
              {loadErr && <p className="err">{loadErr}</p>}
              {!loading && !evidenceRows.length && agent.last_step && (
                <div className="artifact-list">
                  <div className="artifact-row">
                    <span className="artifact-icon">📄</span>
                    <div>
                      <div className="artifact-name">{agent.last_step.title || "Latest step"}</div>
                      <div className="artifact-sub">{agent.last_step.kind || "ledger"}</div>
                    </div>
                  </div>
                </div>
              )}
              {evidenceRows.length > 0 && (
                <div className="artifact-list">
                  {evidenceRows.map((s) => (
                    <div className="artifact-row" key={s.id || s.seq}>
                      <span className="artifact-icon">📄</span>
                      <div>
                        <div className="artifact-name">{s.title || s.kind}</div>
                        <div className="artifact-sub">
                          {s.kind}
                          {s.detail ? ` · ${String(s.detail).slice(0, 120)}` : ""}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
              {!loading && !evidenceRows.length && !agent.last_step && (
                <p>No artifacts in the ledger yet.</p>
              )}
              {agent.mission_id && (
                <p style={{ marginTop: 16 }}>
                  <Link className="btn" to={`/os?view=missions&id=${encodeURIComponent(agent.mission_id)}`}>Open mission</Link>
                </p>
              )}
            </div>
          </details>

          <details className="spine-section">
            <summary>
              <span>
                {/* `|| 1` INVENTED A MISSION. An employee with no mission count
                    was shown as having one, because `0 || 1` is 1 and so is
                    `undefined || 1`. A count nobody measured is Unknown; a
                    measured zero is zero, and the two are different facts. */}
                <span className="spine-count">
                  {Number.isFinite(agent.missions_total) ? agent.missions_total : UNKNOWN}
                </span>
                Mission progress
              </span>
            </summary>
            <div className="spine-body">
              <p>{agent.mission || "No goal on record."}</p>
              <div className="stat-grid" style={{ marginTop: 14 }}>
                <div className="stat-cell">
                  <div className="stat-val">{Number.isFinite(agent.missions_active) ? agent.missions_active : UNKNOWN}</div>
                  <div className="stat-label">Active</div>
                </div>
                <div className="stat-cell">
                  <div className="stat-val">{Number.isFinite(agent.missions_total) ? agent.missions_total : UNKNOWN}</div>
                  <div className="stat-label">Total</div>
                </div>
                <div className="stat-cell">
                  <div className="stat-val">{measuredPercent(agent, "confidence").text}</div>
                  <div className="stat-label">Confidence</div>
                </div>
              </div>
            </div>
          </details>

          <details className="spine-section">
            <summary>
              <span>
                {/* A LITERAL ZERO IN THE MARKUP. Not a value that was read
                    and found to be zero — a character typed into the template,
                    which renders the same confident "0" whatever the company
                    actually holds. There is no people count on this card, so
                    the honest answer is that there is no number here. */}
                <span className="spine-count">{UNKNOWN}</span>
                People
              </span>
            </summary>
            <div className="spine-body">
              <p>Relationship edges appear when Runtime records handoffs. None derived yet.</p>
            </div>
          </details>

          <details className="spine-section">
            <summary>
              <span>
                <span className="spine-count">{agent.recent ? 1 : 0}</span>
                Memory
              </span>
            </summary>
            <div className="spine-body">
              {agent.recent
                ? <div className="mem-list"><div className="mem-row">{agent.recent}</div></div>
                : <p>No folded memory for this agent yet.</p>}
            </div>
          </details>
        </div>
      </div>
    </div>
  );
}
