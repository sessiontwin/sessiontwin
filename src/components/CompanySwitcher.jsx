import { Link } from "react-router-dom";
import { useEffect, useRef, useState } from "react";
import { devBypassEnabled } from "../lib/dev-bypass.js";
import "../styles/company-switcher.css";

const DOT_COLORS = [
  "var(--twin-accent)",
  "var(--ok)",
  "oklch(0.56 0.12 70)",
  "oklch(0.55 0.14 280)",
];

export default function CompanySwitcher({
  workspaces = [],
  value,
  onChange,
  statsFor,
  connectionLabelFor,
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => {
      if (rootRef.current && !rootRef.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, [open]);

  if (!workspaces.length || !onChange) return null;

  const active = workspaces.find((w) => w.id === value) || workspaces[0];
  const activeStats = statsFor?.(active) || null;
  const activeConn = connectionLabelFor?.(active) || null;
  const connIncomplete = activeConn === "Setup incomplete";

  return (
    <div className={`company-switcher${open ? " open" : ""}`} ref={rootRef}>
      <button
        type="button"
        className="company-trigger"
        aria-expanded={open}
        aria-haspopup="listbox"
        onClick={(e) => { e.stopPropagation(); setOpen((v) => !v); }}
      >
        <span
          className="company-dot"
          style={{ background: DOT_COLORS[workspaces.indexOf(active) % DOT_COLORS.length] }}
          aria-hidden="true"
        />
        <span className="company-trigger-text">
          <span className="company-trigger-name">{active?.name || "Workspace"}</span>
          {(activeConn || activeStats) && (
            <span className={`company-trigger-stats${connIncomplete ? " incomplete" : ""}`}>
              {activeConn || activeStats}
            </span>
          )}
        </span>
        <span className="company-chevron" aria-hidden="true">▼</span>
      </button>
      <div className="company-menu" role="listbox" aria-label="Switch company">
        {workspaces.map((ws, i) => {
          const stats = statsFor?.(ws);
          const conn = connectionLabelFor?.(ws);
          const isActive = ws.id === active?.id;
          const incomplete = conn === "Setup incomplete";
          return (
            <button
              type="button"
              key={ws.id}
              role="option"
              aria-selected={isActive}
              className={`company-option${isActive ? " active" : ""}`}
              onClick={() => {
                onChange(ws.id);
                setOpen(false);
              }}
            >
              <span
                className="company-dot"
                style={{ background: DOT_COLORS[i % DOT_COLORS.length] }}
                aria-hidden="true"
              />
              <span className="company-meta">
                <span className="company-name">{ws.name}</span>
                {conn && <span className={`company-conn${incomplete ? " incomplete" : ""}`}>{conn}</span>}
                {stats && !conn && <span className="company-stats">{stats}</span>}
                {stats && conn && conn !== "Setup incomplete" && (
                  <span className="company-stats">{stats}</span>
                )}
              </span>
            </button>
          );
        })}
        <div className="company-menu-footer">
          <Link
            to="/settings#health"
            className="company-menu-action"
            onClick={() => setOpen(false)}
          >
            Connections setup
          </Link>
          {/* No door into a form that always refuses. The Supabase plane — the
            * only live plane — serves no workspace `create`; a session resolves
            * to one company by email. Only the local preview's demo store makes
            * a second company, so the door exists there and nowhere else, and a
            * production build drops it (`import.meta.env.DEV` folds to false). */}
          {import.meta.env.DEV && devBypassEnabled() && (
            <Link
              to="/onboarding?force=1"
              className="company-menu-action company-menu-action--primary"
              onClick={() => setOpen(false)}
            >
              + Add company
            </Link>
          )}
        </div>
      </div>
    </div>
  );
}
