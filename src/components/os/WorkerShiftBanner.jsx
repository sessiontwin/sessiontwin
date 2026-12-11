import { companyMacState } from "../../lib/company-mac-state.js";

/**
 * Honest Mac state on /os. One sentence. One door.
 * Needs You is not this banner — that is buildJudgmentQueue.
 */
function ShiftDoor({ label, onConnectMac, onOpenConnections }) {
  const go = onConnectMac || onOpenConnections;
  if (!go) return null;
  return (
    <button type="button" className="btn btn-secondary btn-sm" onClick={go}>
      {label}
    </button>
  );
}

export default function WorkerShiftBanner({
  health,
  onConnectMac,
  onOpenConnections,
  className = "",
}) {
  const state = companyMacState(health);
  if (state.id === "unknown" || state.id === "operational") return null;

  const door = state.id === "paused" || state.id === "degraded"
    ? "Reconnect"
    : "Connect this machine";

  return (
    <div className={`worker-shift-banner warn ${className}`.trim()} role="status">
      <div>
        <strong>{state.label}</strong>
        <p>{state.detail}</p>
      </div>
      <ShiftDoor
        label={door}
        onConnectMac={onConnectMac}
        onOpenConnections={onOpenConnections}
      />
    </div>
  );
}
