/**
 * FICTION / not a product route — D5.5.
 * App.jsx hard-redirects /app → /os. Kept as labelled archive; do not remount
 * as a competing product shell.
 */
import { Link, useSearchParams } from "react-router-dom";
import { useEffect, useMemo, useRef, useState } from "react";
import { connect } from "../lib/connect.js";
import { bindSessionUser, ensureWorkspace, getWorkspaceId } from "../lib/session.js";
import { invoke } from "../lib/api.js";
import { fetchBrief } from "../lib/os-api.js";
import FounderChatBubble from "../components/FounderChatBubble.jsx";
import ConnectionChecklist, { isConnectionSetupIncomplete } from "../components/ConnectionChecklist.jsx";
import { liveStore, demoStore, exhibitStore } from "../lib/store.js";
import { publicClient, APP_ID } from "../lib/public-read.js";
import { DEMO_SCRIPT } from "../lib/demo-script.js";
import FixtureDisclosureBanner from "../components/FixtureDisclosureBanner.jsx";
import "../styles/runtime.css";
import "../styles/founder-chat.css";
import "../styles/connection-checklist.css";

const GLYPH = {
  plan: "◆", read: "›", think: "~", edit: "±", test: "⋯",
  command: "$", verify: "✓", approval: "?", note: "•", refuse: "✕",
};

const STATUS = {
  running: "working", verifying: "verifying", awaiting_approval: "needs you",
  completed: "completed", refused: "refused",
};

export default function Runtime() {
  const [params] = useSearchParams();
  const [mode, setMode] = useState("boot");
  const [store, setStore] = useState(null);
  const [client, setClient] = useState(null);
  const [workspace, setWorkspace] = useState(null);
  const [why, setWhy] = useState("");
  const [exhibit, setExhibit] = useState(null);
  const [goal, setGoal] = useState("");
  const [repo, setRepo] = useState("");
  const [path, setPath] = useState("");
  const [showCloud, setShowCloud] = useState(false);
  const [cliCmd, setCliCmd] = useState("");
  const [cliMsg, setCliMsg] = useState("");
  const [cliBusy, setCliBusy] = useState(false);
  const [state, setState] = useState({ mission: null, steps: [], approval: null, twin: null });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [answering, setAnswering] = useState(false);
  const [brief, setBrief] = useState(null);
  const [connectionHealth, setConnectionHealth] = useState(null);
  const mainRef = useRef(null);
  const pinned = useRef(true);
  const inputRef = useRef(null);

  useEffect(() => {
    document.title = "sessiontwin — agent";
    let cancelled = false;
    let unsub = null;
    (async () => {
      const wantDemo = params.get("demo") === "1";
      // SDK loads from CDN — never hang the product surface forever.
      const link = await Promise.race([
        connect(),
        new Promise((resolve) => {
          setTimeout(() => resolve({
            mode: "demo",
            client: null,
            login: null,
            why: "auth check timed out — try Sign in",
          }), 12000);
        }),
      ]);
      if (cancelled) return;
      setWhy(link.why || "");

      // Signed-in path must never fall through to a scripted replay — that felt
      // like "login didn't stick".
      if (link.mode === "live" && link.client) {
        try {
          const me = await link.client.auth.me();
          bindSessionUser(me?.email);
          const ws = await ensureWorkspace(link.client);
          if (cancelled) return;
          setClient(link.client);
          setWorkspace(ws);
          const nextStore = liveStore(link.client);
          setStore(nextStore);
          setMode("live");
          unsub = nextStore.on((st) => { if (!cancelled) setState(st); });
          setState(nextStore.state());
          const missionId = params.get("mission");
          if (missionId && nextStore.resume) {
            try { await nextStore.resume(missionId); }
            catch (e) { if (!cancelled) setError(e.message); }
          }
        } catch (e) {
          if (cancelled) return;
          if (/redirecting/i.test(e?.message || "")) return;
          setMode("gate");
          setError(e?.message || "Signed in, but workspace could not load.");
        }
        return;
      }

      // Signed-out: optional public exhibit, optional ?demo=1, else a clear gate.
      try {
        const probe = exhibitStore(publicClient(APP_ID));
        const nextExhibit = await probe.load().catch(() => null);
        if (nextExhibit && !wantDemo) {
          if (cancelled) return;
          setExhibit(nextExhibit);
          setStore(probe);
          setMode("exhibit");
          unsub = probe.on((st) => { if (!cancelled) setState(st); });
          setState(probe.state());
          return;
        }
      } catch { /* ignore */ }

      if (wantDemo) {
        const nextStore = demoStore(DEMO_SCRIPT);
        if (cancelled) return;
        setStore(nextStore);
        setMode("replay");
        unsub = nextStore.on((st) => { if (!cancelled) setState(st); });
        setState(nextStore.state());
        return;
      }

      if (!cancelled) setMode("gate");
    })();
    return () => {
      cancelled = true;
      if (typeof unsub === "function") unsub();
    };
  }, [params]);

  useEffect(() => {
    if (mode !== "live" || !client || !workspace?.id) return undefined;
    let cancelled = false;
    fetchBrief(client, workspace.id)
      .then((b) => { if (!cancelled) setBrief(b); })
      .catch(() => { if (!cancelled) setBrief(null); });
    return () => { cancelled = true; };
  }, [mode, client, workspace?.id]);

  useEffect(() => {
    if (mode !== "live" || !client || !workspace?.id) return undefined;
    let cancelled = false;
    invoke(client, "workspace", { action: "connection_health", workspace_id: workspace.id })
      .then((h) => { if (!cancelled) setConnectionHealth(h); })
      .catch(() => { if (!cancelled) setConnectionHealth(null); });
    return () => { cancelled = true; };
  }, [mode, client, workspace?.id]);

  useEffect(() => {
    const main = mainRef.current;
    if (!main) return;
    const mark = () => {
      pinned.current = main.scrollHeight - main.scrollTop - main.clientHeight < 90;
    };
    for (const ev of ["wheel", "touchmove", "keydown"]) {
      main.addEventListener(ev, mark, { passive: true });
    }
    return () => {
      for (const ev of ["wheel", "touchmove", "keydown"]) {
        main.removeEventListener(ev, mark);
      }
    };
  }, []);

  useEffect(() => {
    const main = mainRef.current;
    if (main && pinned.current) main.scrollTop = main.scrollHeight;
  }, [state.steps, state.approval, state.twin, state.mission?.status]);

  const cloudReady = Boolean(repo.trim() && path.trim() && goal.trim());

  async function mintCliToken() {
    if (!client || !workspace?.id || cliBusy) return;
    setCliBusy(true);
    setCliMsg("");
    setError("");
    try {
      const res = await invoke(client, "workspace", {
        action: "create_cli_token",
        workspace_id: workspace.id,
      });
      if (res?.error) throw new Error(res.error);
      setCliCmd(`morning link --token ${res.token} --workspace ${workspace.id}`);
      setCliMsg("Copy the command now — the token is shown once.");
      const h = await invoke(client, "workspace", {
        action: "connection_health",
        workspace_id: workspace.id,
      });
      setConnectionHealth(h);
    } catch (e) {
      setError(e.message || String(e));
    } finally {
      setCliBusy(false);
    }
  }

  async function startCloud() {
    const g = goal.trim();
    const r = repo.trim();
    const p = path.trim();
    if (!g || !r || !p || !store || mode !== "live" || busy) return;
    setBusy(true);
    setError("");
    try {
      await store.start(g, exhibit ?? undefined, {
        workspace_id: workspace?.id || getWorkspaceId(),
        repo: r,
        path: p,
      });
      setGoal("");
    } catch (e) {
      setError(e.message || String(e));
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.style.height = "auto";
    }
  }

  async function answer(approvalId, choice) {
    if (!store || answering) return;
    setAnswering(true);
    try {
      await store.answer(approvalId, choice);
    } catch (e) {
      setError(e.message || String(e));
    } finally {
      setAnswering(false);
    }
  }

  const status = state.mission?.status || "idle";
  const statusLabel = STATUS[status] || "idle";
  const composerEnabled = mode === "live" && !busy && showCloud;
  const hint = useMemo(() => {
    if (mode === "live") {
      return (
        <>
          <b style={{ color: "var(--ok)" }}>Live</b> · {why || "signed in"}
          {" · "}<Link to="/settings#cli">morning CLI</Link>
          {" · "}<Link to="/os">Mission Control</Link>
        </>
      );
    }
    if (mode === "exhibit") {
      return (
        <>
          <b>Public exhibit</b>
          {" · "}<Link to="/login?next=/app">sign in for your workspace →</Link>
        </>
      );
    }
    if (mode === "gate") {
      return (
        <>
          <b>Sign in required</b>
          {" · "}sessions persist in this browser after magic link / Google / password
        </>
      );
    }
    if (mode === "boot") return <>Starting…</>;
    return (
      <>
        <b>Replay</b> · scripted demo only (<code>?demo=1</code>)
        {" · "}<Link to="/login?next=/app">sign in →</Link>
      </>
    );
  }, [mode, why]);

  const attempts = (state.steps || []).filter((s) => s.failed).length + 1;
  const asks = (state.steps || []).filter((s) => s.kind === "approval").length + (state.twin ? 1 : 0);
  const sessionEmail = why?.startsWith("signed in as ") ? why.slice("signed in as ".length) : "";
  const isOwner = Boolean(
    workspace?.owner_email
    && sessionEmail
    && workspace.owner_email.toLowerCase() === sessionEmail.toLowerCase(),
  );

  return (
    <div className="runtime-root">
      <a className="skip" href="#main">Skip to content</a>
      <FixtureDisclosureBanner surface="/app (operator Runtime)" />
      <header>
        <Link className="brand" to="/">
          sessiontwin <span>· {workspace?.name || "agent"}</span>
        </Link>
        <div className="pill" data-s={status}>
          <span className="pip" />
          <span>{statusLabel}</span>
        </div>
        <span className="mono" style={{ marginLeft: 8, fontSize: 11, opacity: 0.65 }}>
          Operator console
        </span>
        <nav className="legal-nav" aria-label="Product">
          <Link to="/os">Company OS</Link>
          {" · "}
          <Link to="/os">Missions</Link>
          {" · "}
          <Link to="/settings#health">Connections</Link>
        </nav>
      </header>

      <main id="main" ref={mainRef}>
        <div className="wrap">
          {!state.mission && mode === "live" && (
            <div className="hero">
              {connectionHealth && isConnectionSetupIncomplete(connectionHealth) && (
                <ConnectionChecklist health={connectionHealth} compact workspaceName={workspace?.name} />
              )}
              <h1>
                Work on <span className="ul">your repo</span><br />
                <span className="quiet">Not a cloud puzzle.</span>
              </h1>
              <p className="lede">
                Overnight runs happen on <em>your</em> machine: the{" "}
                <strong>morning</strong> CLI with your Anthropic or Cursor tokens.
                SessionTwin is identity, billing, and the evidence ledger — not a fake fixer in this tab.
              </p>

              <ol className="real-steps">
                <li>
                  <span className="n">1</span>
                  <div>
                    <strong>Link this workspace</strong>
                    <p>Mint a CLI token (shown once), then run the command on your machine.</p>
                    <button type="button" className="btn-inline" disabled={!client || cliBusy}
                      onClick={mintCliToken}>
                      {cliBusy ? "Minting…" : "Create CLI token"}
                    </button>
                    {cliCmd && (
                      <pre className="cmd">{cliCmd}</pre>
                    )}
                    {cliMsg && <p className="ok-line">{cliMsg}</p>}
                    {!isOwner && workspace && (
                      <p className="fine">Only the workspace owner can mint a token — ask them, or open Settings.</p>
                    )}
                  </div>
                </li>
                <li>
                  <span className="n">2</span>
                  <div>
                    <strong>Run inside the repository</strong>
                    <pre className="cmd">{`cd <your-repo-path>
morning run "fix the bug you care about"`}</pre>
                    <p className="fine">
                      That edits files locally, verifies locally (<code>cli://local</code>), and syncs evidence here.
                    </p>
                  </div>
                </li>
                <li>
                  <span className="n">3</span>
                  <div>
                    <strong>Watch evidence in Mission Control</strong>
                    <p>
                      Open <Link to="/os">Missions</Link> after the run. This screen resumes a mission via{" "}
                      <code>?mission=…</code> — it does not invent work on a repo you never attached.
                    </p>
                  </div>
                </li>
              </ol>

              <details className="cloud-adv" open={showCloud}
                onToggle={(ev) => setShowCloud(ev.currentTarget.open)}>
                <summary>Advanced · cloud PR on one GitHub file</summary>
                <p>
                  Backend path that opens a PR and waits on that repo&apos;s CI. Requires the platform{" "}
                  <code>GITHUB_TOKEN</code> to already see the repo — not your personal GitHub login yet.
                  One file only. This is not overnight BYOK.
                </p>
                <label>
                  Repository <span className="fine">(owner/name)</span>
                  <input value={repo} onChange={(e) => setRepo(e.target.value)}
                    placeholder="acme/billing" autoComplete="off" />
                </label>
                <label>
                  File path
                  <input value={path} onChange={(e) => setPath(e.target.value)}
                    placeholder="src/tax.js" autoComplete="off" />
                </label>
                <label>
                  Goal
                  <textarea
                    ref={inputRef}
                    rows={2}
                    value={goal}
                    onChange={(e) => setGoal(e.target.value)}
                    placeholder="Fix tax rounding — round at the total, not per line."
                  />
                </label>
                <button type="button" className="btn-inline solid"
                  disabled={!cloudReady || busy}
                  onClick={startCloud}>
                  {busy ? "Starting…" : "Start cloud repo mission"}
                </button>
              </details>
            </div>
          )}

          {!state.mission && mode === "gate" && (
            <div className="hero">
              <h1>
                Sign in to <span className="ul">your</span> workspace
              </h1>
              <p className="lede">
                Missions, CLI tokens, and billing stay with your account.
                Another user on this browser cannot see your workspace.
              </p>
              <p style={{ marginTop: 20 }}>
                <Link className="btn-inline solid" to="/login?next=/app">Sign in →</Link>
              </p>
              {error && <p className="fine" style={{ color: "var(--bad)", marginTop: 16 }}>{error}</p>}
            </div>
          )}

          {!state.mission && (mode === "exhibit" || mode === "replay") && (
            <div className="hero">
              <h1>
                {mode === "exhibit" ? "A mission that really ran" : "Replay — not a real run"}
              </h1>
              <p className="lede">
                {mode === "exhibit"
                  ? "Signed steps from a published mission. Sign in to run morning on your own repo."
                  : "Scripted demo (?demo=1). It never touched a repository."}
              </p>
              <p style={{ marginTop: 16 }}>
                <Link to="/login?next=/app">Sign in for the real product →</Link>
              </p>
            </div>
          )}

          {mode === "boot" && (
            <div className="hero">
              <p className="lede">Checking your session…</p>
            </div>
          )}

          {state.mission && (
            <>
              <div className="msg you">
                <div className="who">you</div>
                <div className="bubble">
                  {state.mission.goal}
                  {state.mission.repo && state.mission.path ? (
                    <div className="fine" style={{ marginTop: 8 }}>
                      {state.mission.repo} · {state.mission.path}
                    </div>
                  ) : null}
                </div>
              </div>
              <div className="msg">
                <div className="who">sessiontwin</div>
                <div className="live">
                  <div className="live-head">
                    <span>
                      {state.mission.source === "cli"
                        ? "cli · your machine"
                        : state.mission.repo
                          ? "cloud · github pr"
                          : "cloud"}
                    </span>
                    <span className="grow" />
                    <span>{state.steps.length} step{state.steps.length === 1 ? "" : "s"}</span>
                  </div>
                  <div className="steps" role="log" aria-live="polite">
                    {state.steps.map((s, i) => {
                      const cls = s.failed ? " failed" : (s.passed || s.completed) ? " passed" : "";
                      const code = s.payload?.code !== undefined || (!s.payload && s.kind === "edit");
                      return (
                        <div key={s.id || i} className={`step${cls}`} data-k={s.kind || "note"}>
                          <div className="glyph">{GLYPH[s.kind] || "•"}</div>
                          <div className="body">
                            <div className="t">{s.title || s.kind}</div>
                            {s.detail ? <div className={`d${code ? " code" : ""}`}>{s.detail}</div> : null}
                          </div>
                        </div>
                      );
                    })}
                    {(status === "running" || status === "verifying") && (
                      <div className="working">
                        <div className="bar"><i /></div>
                        <span>{status === "verifying" ? "verifying" : "working"}</span>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </>
          )}

          {state.approval && (
            <div className="ask">
              <div className="top">
                <div className="tag">needs your judgement</div>
                <h3>{state.approval.question}</h3>
                <p className="why">
                  {state.approval.why || "No policy rule covers this, and there is no precedent to follow."}
                </p>
              </div>
              <div className="acts">
                <button type="button" disabled={answering}
                  onClick={() => answer(state.approval.id, state.approval.options?.[0] ?? "approve")}>
                  {state.approval.options?.[0] ?? "approve"}
                </button>
                <button type="button" disabled={answering}
                  onClick={() => answer(state.approval.id, state.approval.options?.[1] ?? "deny")}>
                  {state.approval.options?.[1] ?? "deny"}
                </button>
              </div>
            </div>
          )}

          {state.twin && (
            <div className="twin">
              <div className="tag">approvals memory</div>
              <p>
                {state.twin.will_answer_next_time
                  ? "Next time I'll answer this one for you."
                  : "Learning how you decide this."}
              </p>
              {/* `label`, never `pattern`. The pattern is the Twin's matching
                  key: lowercased so the fold works, and carrying the
                  angle-bracket tokens listed in shared/twin.js PATTERN_TOKENS,
                  which are matcher syntax. This box rendered it verbatim. */}
              <div className="pat">
                {state.twin.label} → {state.twin.would_answer}<br />{state.twin.reason}
              </div>
              <div className="meter">
                <i style={{ width: `${Math.min(100, Math.round(((state.twin.agreed || 0) / 3) * 100))}%` }} />
              </div>
            </div>
          )}

          {status === "completed" && state.mission && (
            <div className="done">
              <div className="big">
                {state.mission.source === "cli" ? "Run finished on your machine." : "Mission completed."}
              </div>
              <div className="sub">
                {state.steps.length} steps · {attempts} attempt{attempts === 1 ? "" : "s"} · {asks} approval{asks === 1 ? "" : "s"}
                {"\n"}
                {state.mission.source === "cli"
                  ? "Evidence from your machine · verified locally (cli://local)."
                  : state.mission.repo
                    ? `Cloud PR path · CI is the bar for ${state.mission.repo}.`
                    : "Every step signed. Verified by a process that did not write the code."}
              </div>
            </div>
          )}

          {error && (
            <div className="msg">
              <div className="who">error</div>
              <div className="bubble">
                {error}
                {/upgrade|limit|free/i.test(error) && (
                  <>{" "}<Link to="/settings#billing">Upgrade to Pro →</Link></>
                )}
              </div>
            </div>
          )}
        </div>
      </main>

      <footer>
        {mode === "live" && showCloud && !state.mission ? (
          <div className="composer">
            <textarea
              rows={1}
              placeholder="Set owner/name + file path above, then start the cloud PR mission"
              value={goal}
              disabled={!composerEnabled}
              aria-label="Cloud mission goal"
              onChange={(ev) => {
                setGoal(ev.target.value);
                const el = ev.target;
                el.style.height = "auto";
                el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
              }}
              onKeyDown={(ev) => {
                if (ev.key === "Enter" && !ev.shiftKey) {
                  ev.preventDefault();
                  startCloud();
                }
              }}
            />
            <button type="button" aria-label="Start cloud repo mission"
              disabled={!cloudReady || busy}
              onClick={startCloud}>
              ↑
            </button>
          </div>
        ) : (
          <div className="composer composer-quiet">
            <p>
              {mode === "live"
                ? "Primary product: morning CLI on your repo — not a free-text cloud agent without a repository."
                : mode === "gate"
                  ? "Sign in so this browser keeps your session and workspace only."
                  : mode === "boot"
                    ? "Checking whether this browser already has your session…"
                    : mode === "exhibit"
                      ? "Public exhibit — sign in for your own workspace."
                      : "Demo / replay only — sign in for a real run."}
            </p>
          </div>
        )}
        <div className="hint">{hint}</div>
        <p className="hint">
          Cloud PR missions use our AI provider + platform GitHub access. Morning runs use your tokens.
          See the <a href="/legal/privacy-policy.html">Privacy Policy</a> and{" "}
          <a href="/legal/terms.html">Terms</a>.
        </p>
      </footer>
      {mode === "live" && client && workspace?.id && (
        <FounderChatBubble
          client={client}
          workspaceId={workspace.id}
          initialBrief={brief}
          badge={brief?.stats?.awaiting_you ?? 0}
        />
      )}
    </div>
  );
}
