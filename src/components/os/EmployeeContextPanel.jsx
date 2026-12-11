/**
 * Right-rail employee context when People · Chat is active.
 * Facts only — no fiction screen / routines.
 */
import { employeeContextFacts } from "../../lib/employee-chat-context.js";

export default function EmployeeContextPanel({
  agent,
  onOpenEmployee,
  onOpenMission,
}) {
  if (!agent) return null;
  const ctx = employeeContextFacts(agent);
  if (!ctx.facts.length) {
    return (
      <div className="employee-context-panel" aria-label={`${ctx.name} context`}>
        <div className="employee-context-panel-head">
          <h3>{ctx.name}</h3>
          <p>No live mission facts in this window.</p>
        </div>
        {onOpenEmployee && (
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => onOpenEmployee(agent)}>
            Open card
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="employee-context-panel" aria-label={`${ctx.name} context`}>
      <div className="employee-context-panel-head">
        <h3>{ctx.name}</h3>
        <p>Live context · from company snapshot</p>
      </div>
      <dl className="employee-context-facts">
        {ctx.facts.map((f) => (
          <div key={f.label}>
            <dt>{f.label}</dt>
            <dd>{f.value}</dd>
          </div>
        ))}
      </dl>
      <div className="employee-context-actions">
        {onOpenEmployee && (
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => onOpenEmployee(agent)}>
            Open card
          </button>
        )}
        {ctx.missionId && onOpenMission && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => onOpenMission(ctx.missionId)}>
            Open mission
          </button>
        )}
      </div>
    </div>
  );
}
