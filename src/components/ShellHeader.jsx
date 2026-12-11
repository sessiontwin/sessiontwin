import { Link } from "react-router-dom";
import { useEffect, useState } from "react";
import { connect } from "../lib/connect.js";
import { signOut } from "../lib/session.js";
import { needsYouCount } from "../lib/os-presentation.js";
import CompanySwitcher from "./CompanySwitcher.jsx";
import "../styles/company-switcher.css";

export default function ShellHeader({
  workspaceName,
  workspaces,
  workspaceId,
  onWorkspaceChange,
  workspaceStatsFor,
  connectionLabelFor,
  showDashboard = true,
  showLegacyDashboard = false,
  showSettings = true,
  right = null,
  judgment = null,
}) {
  const [email, setEmail] = useState("");
  const [client, setClient] = useState(null);
  const needsYou = needsYouCount(judgment);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const link = await connect();
      if (cancelled || link.mode !== "live" || !link.client) return;
      setClient(link.client);
      try {
        const me = await link.client.auth.me();
        if (!cancelled) setEmail(me?.email || "");
      } catch { /* ignore */ }
    })();
    return () => { cancelled = true; };
  }, []);

  return (
    <header className="shell-header">
      <Link className="brand" to="/">sessiontwin</Link>
      {workspaces?.length && onWorkspaceChange ? (
        <CompanySwitcher
          workspaces={workspaces}
          value={workspaceId}
          onChange={onWorkspaceChange}
          statsFor={workspaceStatsFor}
          connectionLabelFor={connectionLabelFor}
        />
      ) : workspaceName ? (
        <span className="mono" style={{ marginLeft: 12, color: "var(--muted-foreground)", fontSize: 13 }}>
          {workspaceName}
        </span>
      ) : null}
      <div className="spacer" />
      {needsYou > 0 && (
        <Link
          className="needs-you-link"
          to="/os?section=decisions"
          aria-label={`${needsYou} need you`}
        >
          Needs You
          <span className="badge">{needsYou}</span>
        </Link>
      )}
      {showDashboard && <Link to="/os">Company OS</Link>}
      {showSettings && <Link className="btn" to="/settings" style={{ marginLeft: 8 }}>Settings</Link>}
      {right}
      {email && (
        <span className="mono" style={{ marginLeft: 12, color: "var(--muted-foreground)" }}>{email}</span>
      )}
      {client && (
        <button type="button" className="btn" style={{ marginLeft: 8 }} onClick={() => signOut(client)}>
          Sign out
        </button>
      )}
    </header>
  );
}
