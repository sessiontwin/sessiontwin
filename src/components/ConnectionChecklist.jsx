import { Link } from "react-router-dom";
import { devBypassEnabled } from "../lib/dev-bypass.js";
import "../styles/connection-checklist.css";
import {
  isConnectionSetupIncomplete,
  connectionProgress,
} from "../lib/connection-checklist-logic.js";

export { isConnectionSetupIncomplete, connectionProgress };

const STEPS = [
  {
    id: "cli",
    label: "Connect this machine",
    detail: (w) => (w.cli_linked ? "This machine is approved" : "Connect this machine from setup"),
    href: "/onboarding/setup",
    altHref: "/onboarding/setup",
    done: (w) => w.cli_linked,
    required: true,
  },
  {
    id: "watch",
    label: "Keep the company online",
    detail: (w) => (w.worker_online
      ? "This machine is online — work can start"
      : w.worker_stale
        ? "Connection is weak — reconnect this machine"
        : "Work paused — this machine is offline"),
    href: "/onboarding/setup",
    sectionHint: "connections",
    done: (w) => w.worker_online,
    required: true,
    after: (w) => w.cli_linked,
  },
  {
    id: "github",
    label: "Connect GitHub",
    detail: (w) => (w.github_connected && w.github_login ? w.github_login : "Connect with GitHub"),
    href: "/settings#git",
    done: (w) => w.github_connected,
    required: false,
  },
  {
    id: "gmail",
    label: "Connect Gmail",
    detail: (w) => (w.gmail_connected && w.gmail_address ? w.gmail_address : "Connect with Google"),
    href: "/settings#mail",
    done: (w) => w.gmail_connected,
    required: false,
  },
  {
    id: "machine_tools",
    label: "Connect Claude / Cursor",
    detail: (w) => {
      const ready = [
        w.claude_code_connected && "Claude Code",
        w.cursor_connected && "Cursor",
      ].filter(Boolean);
      return ready.length
        ? ready.join(" · ")
        : "Connect with Claude Code (your own key). Cursor is Blocked until proven live. Codex and Gemini are not governed — not available.";
    },
    href: "/settings#tools",
    done: (w) => w.any_machine_tool_connected,
    required: false,
    after: (w) => w.cli_linked,
  },
  {
    id: "repos",
    label: "Pick a repository",
    detail: (w) => (w.repos_registered > 0 ? `${w.repos_registered} repo(s)` : "Pick from your GitHub list"),
    href: "/settings#git",
    done: (w) => w.repos_registered > 0,
    required: false,
    after: (w) => w.github_connected,
  },
];

export default function ConnectionChecklist({
  health,
  compact = false,
  workspaceName,
  className = "",
}) {
  const w = health?.workspace;
  if (!w) return null;

  const steps = STEPS.filter((s) => !s.after || s.after(w));
  const progress = connectionProgress(health);
  const complete = !isConnectionSetupIncomplete(health)
    && steps.filter((s) => s.required).every((s) => s.done(w));

  if (compact && complete && w.repos_registered > 0) return null;

  return (
    <div className={`connection-checklist${compact ? " connection-checklist--compact" : ""}${className ? ` ${className}` : ""}`}>
      {!compact && (
        <div className="connection-checklist-head">
          <div>
            <span className="pill">Connections</span>
            <h2 className="connection-checklist-title">
              {workspaceName ? `${workspaceName} · ` : ""}Setup checklist
            </h2>
            <p className="connection-checklist-lead">
              Each company has its own CLI token, GitHub, Gmail, and repos.
            </p>
          </div>
          <span className="connection-checklist-progress">
            {progress.done}/{progress.total} done
          </span>
        </div>
      )}
      {compact && !complete && (
        <p className="connection-checklist-compact-msg">
          Finish connecting this company to start recording evidence.
        </p>
      )}
      <ol className="connection-steps">
        {steps.map((step, i) => {
          const done = step.done(w);
          const href = !done && step.id === "cli" && !w.cli_linked ? step.altHref : step.href;
          return (
            <li key={step.id} className={`connection-step${done ? " done" : ""}${step.required && !done ? " required" : ""}`}>
              <span className="connection-step-num" aria-hidden="true">{done ? "✓" : i + 1}</span>
              <div className="connection-step-body">
                <span className="connection-step-label">{step.label}</span>
                <span className="connection-step-detail">{step.detail(w)}</span>
              </div>
              {!done && (
                <Link to={href} className="btn connection-step-action">
                  {step.id === "cli" ? "Set up" : step.id === "watch" ? "How" : "Connect"}
                </Link>
              )}
            </li>
          );
        })}
      </ol>
      {!compact && (
        <p className="connection-checklist-foot">
          <Link to="/onboarding/setup">Guided setup wizard</Link>
          {/* Only where a second company can be made: the local preview's demo
            * store. The Supabase plane serves no workspace `create`, so on it
            * this link led to a form that always refused. */}
          {import.meta.env.DEV && devBypassEnabled() && (
            <>
              {" · "}
              <Link to="/onboarding?force=1">Add another company</Link>
            </>
          )}
        </p>
      )}
      {compact && !complete && (
        <Link to="/settings#health" className="btn btn-primary connection-checklist-cta">
          Open connections
        </Link>
      )}
    </div>
  );
}
