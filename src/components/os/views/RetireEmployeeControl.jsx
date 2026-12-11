/**
 * The owner's way to let an employee go — and to bring them back.
 *
 * Its own file, not a block inside EmployeeDetailView: that card is measured
 * by suites that drive its ONE effect (the mission poll) by hand
 * (test/the-employee-card-keeps-what-it-read.test.js), and the owner read
 * below is a second, unrelated effect. Kept apart, each is driven alone.
 */
import { useEffect, useState } from "react";
import { fetchViewerIsOwner, retireAgent, restoreAgent } from "../../../lib/os-api.js";

/**
 * LETTING AN EMPLOYEE GO — the owner's control, drawn from its phase alone.
 *
 * A free-plan founder who hired the wrong employee used to meet "Free plan: 1
 * employee" with one way out: pay. The plane's `retire_agent` was the other
 * way, and no screen reached it. This control is that way, in three steps:
 * one press asks, a second press (which names the employee) retires, and the
 * finished step prints the plane's own `note` — never a paraphrase — with the
 * way back (`restore_agent`) one press away, because the note promises it.
 *
 * Stateless so a suite can draw every phase; RetireEmployeeDoor below holds
 * the state. Phases: idle · confirm · busy · done · restoring · restored · refused.
 */
export function RetireEmployeeControl({
  name,
  phase = "idle",
  note = null,
  error = null,
  onAsk,
  onConfirm,
  onCancel,
  onRestore,
}) {
  const who = String(name || "").trim() || "this employee";
  return (
    <div className="section" data-retire-phase={phase}>
      <div className="panel panel-pad">
        {phase === "idle" && (
          <button type="button" className="btn btn-ghost" data-action="retire-employee" onClick={onAsk}>
            Retire employee
          </button>
        )}
        {(phase === "confirm" || phase === "busy") && (
          <>
            <p style={{ margin: "0 0 10px", fontSize: 13.5 }}>
              Retire {who}? They leave the team and their seat opens for a different hire.
              {" "}Nothing is deleted — their missions, chat and grants stay on the record.
            </p>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              <button
                type="button"
                className="btn btn-primary"
                data-action="confirm-retire"
                disabled={phase === "busy"}
                onClick={onConfirm}
              >
                {phase === "busy" ? "Retiring…" : `Yes, retire ${who}`}
              </button>
              <button type="button" className="btn btn-secondary" disabled={phase === "busy"} onClick={onCancel}>
                Cancel
              </button>
            </div>
          </>
        )}
        {(phase === "done" || phase === "restoring") && (
          <>
            <p data-retire-note="true" style={{ margin: "0 0 10px", fontSize: 13.5 }}>
              {note || "Retired. The plane sent no note with its answer."}
            </p>
            <button
              type="button"
              className="btn btn-secondary"
              data-action="restore-employee"
              disabled={phase === "restoring"}
              onClick={onRestore}
            >
              {phase === "restoring" ? "Bringing them back…" : `Bring ${who} back`}
            </button>
            {error && (
              <p role="alert" style={{ margin: "10px 0 0", fontSize: 13.5, color: "var(--danger, #b00)" }}>
                {error}
              </p>
            )}
          </>
        )}
        {phase === "restored" && (
          <p data-restore-note="true" style={{ margin: 0, fontSize: 13.5 }}>
            {note || "Back on the team. The plane sent no note with its answer."}
          </p>
        )}
        {phase === "refused" && (
          <>
            <p role="alert" style={{ margin: "0 0 10px", fontSize: 13.5, color: "var(--danger, #b00)" }}>
              {error}
            </p>
            <button type="button" className="btn btn-secondary" onClick={onCancel}>
              Close
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/**
 * The control, wired: who is looking, and the two plane calls.
 *
 * Offered only to the owner — retiring is owner-only on the plane — and only
 * where the door exists: the Supabase plane serves `retire_agent`; the Base44
 * plane does not, and a button that collects "unknown action" is a dead end
 * with a label on it.
 */
export default function RetireEmployeeDoor({ agent, client, workspaceId, viewerIsOwner }) {
  const [owner, setOwner] = useState(viewerIsOwner === undefined ? null : viewerIsOwner);
  const [retire, setRetire] = useState({ phase: "idle", note: null, error: null, for: null });
  const retireId = agent?.agent_id || null;

  /* WHO IS LOOKING. */
  /* A caller that knows passes `viewerIsOwner`; the live page passes nothing,
   * so the card asks the plane (`fetchViewerIsOwner`, the owner gate's own
   * rule). Until that read answers — and when it fails — the owner is Unknown
   * and nothing is offered: §38, an Unknown is not a yes and not a no. */
  useEffect(() => {
    if (viewerIsOwner !== undefined) {
      setOwner(viewerIsOwner);
      return undefined;
    }
    let cancelled = false;
    setOwner(null);
    fetchViewerIsOwner(client, workspaceId).then((v) => {
      if (!cancelled) setOwner(v);
    });
    return () => {
      cancelled = true;
    };
  }, [client, workspaceId, viewerIsOwner]);

  if (!(owner === true && retireId && client?.platform === "supabase")) return null;

  /* A different employee starts at the first step, without an effect: the
   * state remembers whose it is, and a stale one reads as idle. */
  const state = retire.for === retireId ? retire : { phase: "idle", note: null, error: null };
  const set = (next) => setRetire({ ...next, for: retireId });

  const doRetire = async () => {
    set({ phase: "busy", note: null, error: null });
    const r = await retireAgent(client, workspaceId, retireId);
    set(r.ok
      ? { phase: "done", note: r.note, error: null }
      : { phase: "refused", note: null, error: r.error });
  };
  const doRestore = async () => {
    const retiredNote = state.note;
    set({ phase: "restoring", note: retiredNote, error: null });
    const r = await restoreAgent(client, workspaceId, retireId);
    /* A refused restore leaves them retired, so the retired step stays on
     * screen with the plane's refusal under it — the free plan's own sentence
     * when the seat has been taken since. */
    set(r.ok
      ? { phase: "restored", note: r.note, error: null }
      : { phase: "done", note: retiredNote, error: r.error });
  };

  return (
    <RetireEmployeeControl
      name={agent.name}
      phase={state.phase}
      note={state.note}
      error={state.error}
      onAsk={() => set({ phase: "confirm", note: null, error: null })}
      onConfirm={doRetire}
      onCancel={() => set({ phase: "idle", note: null, error: null })}
      onRestore={doRestore}
    />
  );
}
