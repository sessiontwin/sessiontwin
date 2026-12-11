/**
 * FICTION / not a product route — D5.5.
 * App.jsx hard-redirects /dashboard → /os. This file is kept as labelled
 * archive; Company-tab vision HQ theater is gone. Do not remount as product.
 */
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useEffect, useState } from "react";
import ShellHeader from "../components/ShellHeader.jsx";
import FounderChatCore from "../components/FounderChatCore.jsx";
import FounderChatBubble from "../components/FounderChatBubble.jsx";
import { requireAuth, getWorkspaceId, setWorkspaceId } from "../lib/session.js";
import { invoke } from "../lib/api.js";
import { fetchBrief } from "../lib/os-api.js";
import "../styles/shell.css";
import "../styles/app.css";
import ConnectionChecklist, { isConnectionSetupIncomplete } from "../components/ConnectionChecklist.jsx";
import FixtureDisclosureBanner from "../components/FixtureDisclosureBanner.jsx";
import { useWorkspaceHealth } from "../lib/use-workspace-health.js";
import { usageDisplay, UNKNOWN } from "../lib/honest-display.js";
import "../styles/connection-checklist.css";

export default function Dashboard() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const tabParam = params.get("tab");
  const tab = tabParam === "chat" ? "chat" : "overview";
  const [client, setClient] = useState(null);
  const [ready, setReady] = useState(false);
  const [workspaces, setWorkspaces] = useState([]);
  const [workspaceId, setWsId] = useState("");
  // §38 (usage/revenue): no plan, no limit and no bar exist until billing
  // answers. `{ plan: "free", used: 0, limit: 3 }` as an initial state states
  // a fact about the founder's account that nobody has checked yet.
  const [billing, setBilling] = useState(null);
  const [missions, setMissions] = useState([]);
  const [brief, setBrief] = useState(null);
  const [wsName, setWsName] = useState("");
  const [loadErr, setLoadErr] = useState("");

  const { healthById, connectionLabelFor } = useWorkspaceHealth(client, workspaces);
  const connectionHealth = healthById[workspaceId] || null;

  useEffect(() => {
    document.title = "Dashboard — sessiontwin";
    let cancelled = false;
    (async () => {
      try {
        const auth = await requireAuth("/dashboard");
        if (cancelled) return;
        setClient(auth.client);
        const res = await invoke(auth.client, "workspace", { action: "list" });
        const list = res?.workspaces || [];
        if (!list.length) {
          navigate("/onboarding", { replace: true });
          return;
        }
        setWorkspaces(list);
        const saved = getWorkspaceId();
        const id = (saved && list.some((w) => w.id === saved)) ? saved : list[0].id;
        setWsId(id);
        setWorkspaceId(id);
        setReady(true);
      } catch (e) {
        if (!cancelled && e?.message !== "redirecting to sign in") {
          setLoadErr(e.message || "Could not load dashboard");
        }
      }
    })();
    return () => { cancelled = true; };
  }, [navigate]);

  useEffect(() => {
    if (!client || !workspaceId) return;
    let cancelled = false;
    // A previous workspace's plan is not this workspace's plan.
    setBilling(null);
    (async () => {
      try {
        const current = workspaces.find((w) => w.id === workspaceId) || workspaces[0];
        setWsName(current?.name || "");
        setWorkspaceId(workspaceId);
        const billingRes = await invoke(client, "billing", { action: "status", workspace_id: workspaceId });
        if (cancelled) return;
        setBilling(billingRes || null);
        const missionsRes = await invoke(client, "workspace", { action: "missions", workspace_id: workspaceId });
        if (cancelled) return;
        setMissions(missionsRes?.missions || []);
        try {
          const briefRes = await fetchBrief(client, workspaceId);
          if (!cancelled) setBrief(briefRes);
        } catch {
          if (!cancelled) setBrief(null);
        }
      } catch (e) {
        if (!cancelled) setLoadErr(e.message || "Could not load workspace");
      }
    })();
    return () => { cancelled = true; };
  }, [client, workspaceId, workspaces]);

  if (!ready) {
    return (
      <>
        <header className="shell-header">
          <Link className="brand" to="/">sessiontwin</Link>
        </header>
        <div className="wrap">
          {loadErr ? <p className="err">{loadErr}</p> : <p className="loading">Loading…</p>}
        </div>
      </>
    );
  }

  const usage = usageDisplay(billing);
  const plan = usage?.plan || null;
  const showUpgrade = Boolean(usage && !usage.unlimited && usage.remaining === 0 && usage.priceLabel);
  const awaiting = brief?.stats?.awaiting_you ?? 0;

  const workspaceStatsFor = (ws) => {
    if (ws.id !== workspaceId) return null;
    if (!brief?.stats) return null;
    const s = brief.stats;
    const parts = [];
    // Only name "verified" when the brief carried a measured hour total —
    // never coerce null → 0 (that printed "0h verified" with nothing graded).
    if (s.verified_hours != null && s.verified_hours_source) {
      parts.push(`${s.verified_hours}h verified`);
    }
    if (s.completed != null) parts.push(`${s.completed} completed`);
    if (s.awaiting_you) parts.push(`${s.awaiting_you} awaiting you`);
    return parts.length ? parts.join(" · ") : null;
  };

  const switchWorkspace = (id) => {
    setWsId(id);
    setWorkspaceId(id);
  };

  const setTab = (next) => {
    const nextParams = {};
    if (next === "chat") nextParams.tab = "chat";
    setParams(nextParams);
  };

  return (
    <>
      <FixtureDisclosureBanner surface="/dashboard (legacy)" />
      <ShellHeader
        workspaces={workspaces}
        workspaceId={workspaceId}
        onWorkspaceChange={switchWorkspace}
        workspaceStatsFor={workspaceStatsFor}
        connectionLabelFor={connectionLabelFor}
        showDashboard={false}
        judgment={brief?.judgment}
        right={<span className={`pill${plan === "pro" ? " pro" : ""}`} style={{ marginRight: 8 }}>{plan || UNKNOWN}</span>}
      />
      <div
        className="wrap fc-full-wrap"
        style={{ maxWidth: 960 }}
      >
        <div className="fc-dashboard-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "overview"}
            className={`fc-dashboard-tab${tab === "overview" ? " active" : ""}`}
            onClick={() => setTab("overview")}
          >
            Overview
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "chat"}
            className={`fc-dashboard-tab${tab === "chat" ? " active" : ""}`}
            onClick={() => setTab("chat")}
          >
            Founder Chat{awaiting > 0 ? ` · ${awaiting}` : ""}
          </button>
        </div>

        {tab === "chat" ? (
          <FounderChatCore
            client={client}
            workspaceId={workspaceId}
            initialBrief={brief}
            className="fc-panel fc-panel--full"
            headerSubtitle="Full workspace chat · grounded in ledger"
          />
        ) : (
          <>
        {connectionHealth && isConnectionSetupIncomplete(connectionHealth) && (
          <ConnectionChecklist health={connectionHealth} compact workspaceName={wsName} />
        )}
        {params.get("welcome") === "1" && (
          <div className="card" style={{ marginBottom: 24, borderColor: "var(--twin-accent)" }}>
            <strong>Workspace ready.</strong> Link the morning CLI for overnight work on your Claude — SessionTwin keeps the evidence. Cloud one-file PRs are advanced / allowlisted.
            <div style={{ marginTop: 12 }}>
              <Link className="btn btn-primary" to="/os">Open Company OS →</Link>
            </div>
          </div>
        )}
        <div style={{ display: "flex", alignItems: "flex-end", gap: 16, flexWrap: "wrap", marginBottom: 24 }}>
          <Link className="btn btn-primary" to="/os">Company OS</Link>
          <Link className="btn btn-secondary" to="/app">Runtime</Link>
        </div>

        <div className="card" style={{ marginBottom: 24 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
            <div>
              <div className="mono" style={{ marginBottom: 6 }}>Daily Brief · last 24h</div>
              {brief ? (
                <>
                  <strong style={{ display: "block", marginBottom: 4 }}>{brief.headline?.primary}</strong>
                  {brief.headline?.secondary && (
                    <span style={{ color: "var(--muted-foreground)", fontSize: 14 }}>{brief.headline.secondary}</span>
                  )}
                  {brief.attention?.minutes != null && (
                    <p style={{ margin: "8px 0 0", fontSize: 14 }}>
                      Estimated founder attention: <strong>{brief.attention.minutes} min</strong>
                      {brief.attention.derived ? " · derived" : ""}
                    </p>
                  )}
                  <p className="mono" style={{ margin: "10px 0 0", fontSize: 12, color: "var(--muted-foreground)" }}>
                    {brief.stats?.verified_hours != null && brief.stats?.verified_hours_source
                      ? `${brief.stats.verified_hours}h verified · `
                      : brief.stats?.verified_hours_withheld_ungraded
                        ? `no hours verified · `
                        : ""}
                    {brief.stats?.completed != null ? `${brief.stats.completed} completed · ` : ""}
                    {brief.stats?.awaiting_you != null ? `${brief.stats.awaiting_you} awaiting you` : "awaiting you · unknown"}
                  </p>
                </>
              ) : (
                <>
                  <span style={{ color: "var(--muted-foreground)" }}>No brief yet.</span>
                  <p className="mono" style={{ margin: "8px 0 0", fontSize: 12, color: "var(--muted-foreground)" }}>
                    Settings → CLI token · then <code>morning link</code> · <code>morning run</code>
                  </p>
                </>
              )}
            </div>
            <Link className="btn btn-primary" to="/os?section=brief">Open Daily Brief →</Link>
          </div>
        </div>

        <div className="card" style={{ marginBottom: 24 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
            <div>
              <div className="mono">This month</div>
              <strong>{usage ? usage.summary : `${UNKNOWN} — billing has not answered yet`}</strong>
            </div>
            {showUpgrade && (
              <Link className="btn btn-primary" to="/settings#billing">
                Upgrade to Pro · {usage.priceLabel}
              </Link>
            )}
          </div>
          {usage?.barWidth && <div className="usage-bar"><i style={{ width: usage.barWidth }} /></div>}
          <p className="mono" style={{ margin: "8px 0 0", color: "var(--muted-foreground)" }}>
            Overnight CLI runs bill models to your Anthropic account · we keep the evidence
          </p>
        </div>

        <div className="card">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
            <h1 style={{ fontSize: "1.35rem", margin: 0 }}>Missions</h1>
            <span className="mono">{missions.length}</span>
          </div>
          {!missions.length ? (
            <div className="empty-state">
              <p>No missions yet — this is Mission Control, not the agent chat.</p>
              <p className="mono" style={{ margin: "12px 0", color: "var(--muted-foreground)" }}>
                The agent space is where you type a goal and watch the run.
              </p>
              <Link className="btn btn-primary" to="/os">Open Company OS</Link>
              <Link className="btn" to="/settings#cli" style={{ marginLeft: 8 }}>CLI token</Link>
            </div>
          ) : (
            missions.map((m) => {
              const st = m.status || "running";
              const src = m.source === "cli" ? "cli · verified locally" : "cloud · verified here";
              return (
                <Link key={m.id} className="mission-row" to={`/app?mission=${encodeURIComponent(m.id)}`}>
                  <span className="title">{m.title || m.goal}</span>
                  <span className="mono" style={{ fontSize: 11, color: "var(--muted-foreground)" }}>{src}</span>
                  <span className={`status ${st}`}>{st.replace(/_/g, " ")}</span>
                </Link>
              );
            })
          )}
        </div>
          </>
        )}
      </div>
      {tab !== "chat" && client && workspaceId && (
        <FounderChatBubble
          key={workspaceId}
          client={client}
          workspaceId={workspaceId}
          initialBrief={brief}
          badge={awaiting}
        />
      )}
    </>
  );
}
