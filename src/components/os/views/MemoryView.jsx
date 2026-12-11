/**
 * Company Memory — THE-COMPANY.md §22 / §38.
 *
 * Every row states when it formed, who decided it, and the row it came from.
 * The line is built by `memoryProvenanceLine`, never assembled here, so a row
 * whose origin is unknown says UNKNOWN in the founder's own words instead of
 * rendering a gap that reads like "nobody".
 *
 * Missing collection → Unknown / not loaded. Never coerce to `[]` — an empty
 * array is a loaded fact ("no earned memory"), not a stand-in for "we did
 * not look". Twin's `will_answer_next_time` is the same shape: a named flag,
 * not a silent default.
 */
import { memoryProvenanceLine } from "../../../lib/honest-display.js";
import CompanySkillsPanel from "../CompanySkillsPanel.jsx";

export const MEMORY_UNKNOWN = "Unknown";
export const MEMORY_NOT_LOADED = "not loaded";

/** Pass the collection or omit it. Never fall back to []. */
export function memoryFromSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== "object") return undefined;
  if (Object.prototype.hasOwnProperty.call(snapshot, "memory")) return snapshot.memory;
  const brief = snapshot.brief;
  if (brief && typeof brief === "object" && Object.prototype.hasOwnProperty.call(brief, "memory")) {
    return brief.memory;
  }
  return undefined;
}

export function memorySurface(memory, dataLimits) {
  const loaded = Array.isArray(memory);
  const limits = dataLimits && typeof dataLimits === "object" ? dataLimits : null;
  const truncated = loaded && limits?.memory_truncated === true;
  if (!loaded) {
    return {
      loaded: false,
      state: "unknown",
      rows: null,
      count: null,
      truncated: false,
      subtitle: "Unknown — memory was not loaded.",
      countLine: "Unknown · not loaded",
      emptyLine: "Unknown. The memory collection was not loaded — not an empty library.",
    };
  }
  const n = memory.length;
  const noun = n === 1 ? "memory" : "memories";
  /* The verified outcomes were never read (audit F174): what loaded is the
   * precedents alone. Named beside the count, and never "No earned memory". */
  if (limits?.memory_partial === true) {
    return {
      loaded: true,
      state: n === 0 ? "partial-empty" : "ready",
      rows: memory,
      count: n,
      truncated: true,
      subtitle: "Precedents only — verified outcomes could not be read, so this is not the whole memory.",
      countLine: `${n} ${noun} · partial`,
      emptyLine: "No precedents loaded, and verified outcomes could not be read. That is not proof the company remembers nothing.",
    };
  }
  const countLine = truncated ? `${n} ${noun} · truncated` : `${n} ${noun}`;
  if (n === 0 && truncated) {
    return {
      loaded: true,
      state: "truncated-empty",
      rows: memory,
      count: 0,
      truncated: true,
      subtitle: "Unknown beyond this window — the memory load was truncated.",
      countLine,
      emptyLine: "This window loaded no memories, and the load was truncated. That is not proof the company remembers nothing.",
    };
  }
  return {
    loaded: true,
    state: n === 0 ? "empty" : "ready",
    rows: memory,
    count: n,
    truncated,
    subtitle: n
      ? "The company is learning how you operate."
      : "No earned memory yet. Answer approval questions to teach the Twin.",
    countLine,
    emptyLine: "Memory appears here when founder decisions create precedents in the company.",
  };
}

/** Only when the row already carries agent_id or mission_id that hits team. */
function resolveMemoryOwner(row, team) {
  const list = team || [];
  if (!list.length || !row) return null;
  const agentId = row.agent_id || row.provenance?.agent_id || null;
  if (agentId) {
    const byAgent = list.find((t) => t.agent_id === agentId || t.id === agentId);
    if (byAgent) return byAgent;
  }
  const missionId = row.mission_id
    || row.provenance?.mission_id
    || (Array.isArray(row.citations) ? row.citations.find((c) => c?.mission_id)?.mission_id : null)
    || null;
  if (missionId) {
    return list.find((t) => t.mission_id === missionId) || null;
  }
  return null;
}

export default function MemoryView({
  memory,
  dataLimits,
  limits,
  snapshot,
  team,
  onChatEmployee,
  client,
  workspaceId,
}) {
  const collection = snapshot && memory === undefined
    ? memoryFromSnapshot(snapshot)
    : memory;
  const surface = memorySurface(collection, dataLimits || limits || snapshot?.data_limits);
  const list = surface.rows;

  return (
    <div className="memory-page">
      <p className="page-kicker">Setup · Memory</p>
      <h1 className="page-title">What it keeps.</h1>
      <p className="page-sub" data-memory-state={surface.state}>
        {surface.subtitle}
      </p>
      {surface.loaded && (
        <p
          className="section-count"
          data-memory-count
          data-memory-truncated={surface.truncated ? "true" : "false"}
        >
          {surface.countLine}
        </p>
      )}
      {!surface.loaded && (
        <p className="section-count" data-memory-count data-memory-state="unknown">
          {surface.countLine}
        </p>
      )}
      <div className="panel">
        {!surface.loaded || !list || list.length === 0 ? (
          <div className="panel-pad">
            <p style={{ margin: 0, color: "var(--muted)" }}>
              {surface.emptyLine}
            </p>
          </div>
        ) : list.map((m, i) => {
          const provenance = memoryProvenanceLine(m);
          const owner = onChatEmployee ? resolveMemoryOwner(m, team) : null;
          return (
            <div className="mem-row" key={i}>
              {/* The ledger's left column — WHEN this formed, from the same
                * provenance line the row already prints (UNKNOWN when it
                * cannot say). Not a new fact; the look's `.ledger b` slot. */}
              <b className="ledger-key">{provenance.formed}</b>
              <div>
                <h3>{m.title}</h3>
                {(m.desc || m.description) && (
                  <p className="mem-quote">“{m.desc || m.description}”</p>
                )}
                <p style={{ marginTop: 8 }}>{m.when || m.type || m.chip || m.stat || ""}</p>
                <p className="mem-prov" title={provenance.text}>
                  Formed <b>{provenance.formed}</b>
                  {" · decided by "}<b>{provenance.decidedBy}</b>
                  {" · from "}<b>{provenance.source}</b>
                </p>
                {owner && onChatEmployee && (
                  <div className="people-row-actions">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => onChatEmployee(owner, {
                        draft: `About memory “${String(m.title || "").slice(0, 120)}”: what should we keep doing?`,
                        from: "Memory",
                      })}
                    >
                      Chat with {owner.name?.split(" ")[0] || "owner"}
                    </button>
                  </div>
                )}
              </div>
              {m.kind && <span className="pill info">{m.kind}</span>}
            </div>
          );
        })}
      </div>

      {/* WHAT IT KEEPS INCLUDES WHAT IT WAS TOLD. The skills are the company's
        * written instructions, and the one place in this product the founder
        * can read one and rule on the version the user read (ACCEPTANCE-23 row 22).
        * Without a client the panel says the list was not loaded rather than
        * drawing an empty one. */}
      <CompanySkillsPanel client={client} workspaceId={workspaceId} />
    </div>
  );
}
