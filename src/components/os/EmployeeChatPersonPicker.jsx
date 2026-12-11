import { useEffect, useMemo, useRef, useState } from "react";
import { AgentCharacter, glowForCard, activityOf } from "../AgentCharacter.jsx";
import { deptLabel, reportedEmployeeState, reportedRunLine } from "../../lib/os-presentation.js";
import { agentKey, filterChatRoster, sortChatRoster } from "../../lib/employee-chat-quality.js";
import { hiredEmployees } from "../../lib/honest-display.js";

function charAgent(card) {
  return {
    id: agentKey(card) || "agent",
    name: card?.name || "Employee",
    activity: activityOf(card),
    glow: glowForCard(card),
  };
}

/**
 * ⌘K / Ctrl+K — jump to an employee Chat thread.
 */
export default function EmployeeChatPersonPicker({
  open,
  team = [],
  unreadKeys = new Set(),
  onClose,
  onPick,
}) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef(null);
  const listRef = useRef(null);

  const rows = useMemo(() => {
    // The hired team only, as People and Chat list it (audit F17).
    const sorted = sortChatRoster(hiredEmployees(team), { unreadKeys });
    return filterChatRoster(sorted, query);
  }, [team, unreadKeys, query]);

  useEffect(() => {
    if (!open) return undefined;
    setQuery("");
    setActive(0);
    const t = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(t);
  }, [open]);

  useEffect(() => {
    setActive((i) => (rows.length ? Math.min(i, rows.length - 1) : 0));
  }, [rows.length]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose?.();
        return;
      }
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setActive((i) => (rows.length ? (i + 1) % rows.length : 0));
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setActive((i) => (rows.length ? (i - 1 + rows.length) % rows.length : 0));
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        const hit = rows[active];
        if (hit) onPick?.(hit);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, rows, active, onClose, onPick]);

  useEffect(() => {
    if (!open || !listRef.current) return;
    const el = listRef.current.querySelector(`[data-picker-index="${active}"]`);
    el?.scrollIntoView?.({ block: "nearest" });
  }, [active, open]);

  if (!open) return null;

  return (
    <div
      className="employee-chat-picker-overlay"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <div
        className="employee-chat-picker"
        role="dialog"
        aria-modal="true"
        aria-label="Open employee chat"
      >
        <div className="employee-chat-picker-head">
          <p className="employee-chat-picker-kicker">Chat person</p>
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search name, role, mission…"
            aria-label="Search employees for chat"
            autoComplete="off"
          />
          <p className="employee-chat-picker-hint">↑↓ to move · Enter to open · Esc to close</p>
        </div>
        <ul className="employee-chat-picker-list" role="listbox" aria-label="Employees" ref={listRef}>
          {rows.length === 0 ? (
            <li className="employee-chat-picker-empty">No matching employees.</li>
          ) : rows.map((e, i) => {
            const key = agentKey(e);
            // A card that reported no state gets the unknown dot and an
            // Unknown run line — not employeeState's offline/waiting fallback,
            // which People · Chat's header beside this picker never says (§38).
            const st = reportedEmployeeState(e);
            const unread = unreadKeys.has(key);
            return (
              <li key={key} role="presentation">
                <button
                  type="button"
                  role="option"
                  aria-selected={i === active}
                  data-picker-index={i}
                  className={`employee-chat-picker-row${i === active ? " active" : ""}`}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => onPick?.(e)}
                >
                  <AgentCharacter agent={charAgent(e)} size="sm" showLabel={false} />
                  <div className="employee-chat-picker-copy">
                    <div className="who">
                      {e.name}
                      {e.needs_founder ? <span className="employee-chat-badge warn">Needs you</span> : null}
                      {unread ? <span className="employee-chat-badge">Unread</span> : null}
                    </div>
                    <div className="what">
                      {e.mission || e.role || deptLabel(e.department_id)} · {reportedRunLine(e)}
                    </div>
                  </div>
                  <span className={`st ${st}`} aria-hidden="true"><i /></span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
