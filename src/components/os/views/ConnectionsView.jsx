import { useState } from "react";
import {
  connectionsOauthToolRows,
  connectorStatusPill,
} from "../../../lib/github-connector-status.js";
import { companyMacState, executionWorkerStatus } from "../../../lib/company-mac-state.js";
import { archiveEnvironment } from "../../../lib/os-api.js";

const LAUNCHD_CMD = "morning watch install";
const WATCH_CMD = "morning watch";

const TIP_GITHUB = {
  connected: false,
  key: "not_configured",
  label: "Not on tip yet",
  detail: "No GitHub connection is kept. Sign-in with GitHub (onboarding) lists your repositories once, then the token is revoked — register owner/name below for mission routing.",
  action: null,
};

const TIP_GMAIL = {
  connected: false,
  key: "not_configured",
  label: "Not on tip yet",
  detail: "Gmail OAuth + CX cases are not on Supabase tip yet.",
  action: null,
};

/** Supabase tip / deferred: GitHub and Gmail are not on this plane. Never invent Connected. */
export function oauthToolsDeferred(health, platform) {
  const w = health?.workspace || health || {};
  return String(platform || health?.platform || w.platform || "").toLowerCase() === "supabase"
    || health?.deferred === true;
}

/**
 * GitHub/Gmail rows. Deferral and not_configured never render Connected
 * and never expose an OAuth action.
 */
export function connectionsGithubGmail(health, platform) {
  if (oauthToolsDeferred(health, platform)) {
    return { github: { ...TIP_GITHUB }, gmail: { ...TIP_GMAIL } };
  }
  return connectionsOauthToolRows(health);
}

/** Connected is only legal when the helper actually labelled the row Connected. */
export function toolRowConnected(status) {
  if (!status || status.connected !== true) return false;
  const label = String(status.label || "");
  if (/not on tip|not_configured|not configured|broken|expired|reconnect/i.test(label)) return false;
  return label === "Connected";
}

/**
 * The Execution Worker rows, one per environment (or one "This Mac" row when
 * the workspace has none). Pure — no JSX — so a suite can run it.
 *
 * `key` is separate from the visible `name`: environments are unique per
 * machine_fingerprint, not per label, so several rows on one Mac share the
 * hostname label. Keying by name made React drop or mis-assign those rows.
 *
 * EVERY ROW STAYS; OLD ONES ARE MARKED, NOT DROPPED (2026-09-28). Setup listed
 * every environment that ever reported — about 25 rows, fixtures like
 * "nulldiag", "diag", "harness-probe" and "seed" among them — each offering
 * "Reconnect". Each row now carries `older`: true when its last heartbeat
 * (`last_seen_at`) is 14+ days old or was never recorded. The view folds
 * those under "N older machines", which still lists them on demand. The
 * current Mac is never folded: a row whose status is not Paused (it is
 * reporting now) is recent whatever its date says, and when no row is recent
 * the most recently seen one stays in view, so the page never shows a company
 * with machines as a company with none.
 */
export function workerRowsFor(w, environments, onConnectCli, statusFor, nowMs = Date.now()) {
  if ((environments || []).length) {
    const windowMs = RECENT_MACHINE_DAYS * 24 * 60 * 60 * 1000;
    const rows = environments.map((e, i) => {
      const st = statusFor(w, e);
      const name = e.label || "This machine";
      const seenMs = Date.parse(e.last_seen_at || "");
      const quietMs = Number.isFinite(seenMs) ? nowMs - seenMs : null;
      const reportingNow = st.statusLabel === "Operational" || st.statusLabel === "Degraded";
      return {
        name,
        ...st,
        envId: e.id || null,
        key: e.id ? `env:${e.id}`
          : e.machine_fingerprint ? `fp:${e.machine_fingerprint}`
            : `name:${name}#${i}`,
        used: "Employees assigned to this computer",
        action: st.statusLabel === "Operational" ? null : "Reconnect",
        onAction: st.statusLabel === "Operational" ? null : onConnectCli,
        seenMs: Number.isFinite(seenMs) ? seenMs : null,
        older: !reportingNow && (quietMs == null || quietMs >= windowMs),
      };
    });
    if (rows.every((r) => r.older)) {
      let newest = null;
      for (const r of rows) {
        if (r.seenMs != null && (newest == null || r.seenMs > newest.seenMs)) newest = r;
      }
      (newest || rows[0]).older = false;
    }
    return rows;
  }
  const st = statusFor(w, null);
  return [{
    name: "This machine",
    ...st,
    key: "this-mac",
    used: "Claude Code (default) · Cursor Blocked until proven live · Codex and Gemini not governed",
    action: st.statusLabel === "Operational"
      ? null
      : (w.cli_linked ? "Reconnect" : "Connect this machine"),
    onAction: st.statusLabel === "Operational"
      ? null
      : onConnectCli,
    older: false,
  }];
}

/* A machine not heard from in this many days folds under a disclosure.
 * Declared after workerRowsFor, inside the slice the suites evaluate. */
export const RECENT_MACHINE_DAYS = 14;

/** The disclosure's own words; "machine" agrees with its count. */
export function olderMachinesSummary(count) {
  return `${count} older machine${count === 1 ? "" : "s"} (not seen for ${RECENT_MACHINE_DAYS}+ days)`;
}

function statusPill(connected, stale, overrideLabel) {
  if (overrideLabel) {
    return connectorStatusPill({ connected, label: overrideLabel }, { stale });
  }
  if (stale) return { className: "pill warn", label: "Stale" };
  if (connected) return { className: "pill ok", label: "Connected" };
  return { className: "pill warn", label: "Not connected" };
}

function ConnRows({ rows }) {
  return (
    <div className="panel">
      {rows.map((r) => {
        const pill = statusPill(r.connected, r.stale, r.statusLabel);
        return (
          <div className="conn-row" key={r.key || r.name}>
            <div>
              <h3>{r.name}</h3>
              <p>{r.detail}</p>
              <p style={{ marginTop: 6, fontSize: 12 }}>Used by · {r.used}</p>
            </div>
            <div style={{ textAlign: "right" }}>
              <div className={pill.className}>{pill.label}</div>
              {r.action && r.onAction && (
                <div style={{ marginTop: 8 }}>
                  <button type="button" className="btn btn-secondary btn-sm" onClick={r.onAction}>
                    {r.action}
                  </button>
                </div>
              )}
              {r.archive && r.onArchive && (
                <div style={{ marginTop: 8 }}>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    data-action="archive-machine"
                    disabled={Boolean(r.archiving)}
                    onClick={r.onArchive}
                    aria-label={`Archive ${r.name}`}
                  >
                    {r.archiving ? "Archiving…" : r.archive}
                  </button>
                </div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/* `onCopied` used to fire unconditionally — outside the `if` when the
 * clipboard API is absent, and inside `.catch(() => null)` when the write was
 * rejected. Its callers raise a toast asserting the watch/launchd command is
 * on the clipboard, on the one screen that decides whether their Mac ever
 * connects. If the write failed the user pastes something else into a terminal and
 * debugs the wrong thing, because the product told them it had worked.
 *
 * The honest shape already exists in MachineToolConnectors.copy(): await, and
 * only claim success on success. `onFailed` lets the caller say what actually
 * happened instead of staying silent. */
async function copyText(text, onCopied, onFailed) {
  if (!navigator?.clipboard?.writeText) {
    onFailed?.(text);
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    onCopied?.(text);
  } catch {
    onFailed?.(text);
  }
}

/**
 * THE DOOR A FOUNDER OPENS WHEN THEIR COMPANY LOOKS BROKEN.
 *
 * This used to be one unconditional `if (!health)` whose whole body was a
 * kicker, a title and the word "Loading" — no button, no link, nothing that
 * could change the outcome. `useWorkspaceHealth` returned `null` for a read
 * that FAILED, so the page a founder reaches to find out why nothing is
 * running told them, forever, that it was still trying. §38: a failed read is
 * Unknown, never a progress state — and §4 of the standing prompt: an honest
 * refusal with no working affordance is still a dead end.
 *
 * `healthState` is the hook's third state: "failed" means the read came back
 * and came back broken; "absent" (or nothing) means it has not answered yet.
 * The two say different sentences and both offer a way out.
 */
function HealthUnreadable({ healthState, onRetryHealth, retryingHealth, onConnectCli }) {
  const failed = healthState === "failed";
  return (
    <div className="connections-page">
      <p className="page-kicker">Setup</p>
      <h1 className="page-title">This machine.</h1>
      <div className="panel panel-pad" role={failed ? "alert" : undefined}>
        {failed ? (
          <>
            <p className="page-sub" data-health-state="failed">
              Connection health is <strong>Unknown</strong> — the read to the company
              failed. Nothing on this page has been measured, so this is not a
              report that your machine is disconnected. It is a report that we could
              not ask.
            </p>
            <p className="brief-hint">
              Everything below — GitHub, Gmail, this machine, your registered
              repositories — is hidden rather than guessed at.
            </p>
          </>
        ) : (
          <p className="page-sub" data-health-state="absent">
            Reading connection health from the company. Nothing has been measured
            yet — no state below is being claimed.
          </p>
        )}
        <div style={{ marginTop: 12, display: "flex", gap: 8, flexWrap: "wrap" }}>
          {onRetryHealth && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              data-action="retry-health"
              onClick={onRetryHealth}
              disabled={Boolean(retryingHealth)}
            >
              {retryingHealth ? "Reading…" : "Retry"}
            </button>
          )}
          {onConnectCli && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              data-action="open-setup"
              onClick={onConnectCli}
            >
              Open the setup guide
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export default function ConnectionsView({
  health,
  healthState = null,
  onRetryHealth = null,
  retryingHealth = false,
  /* NOT `= []`. `workspace/index.ts` omits `environments` when that read failed
   * (`...(!environmentsErr ? { environments } : {})`), and omits it for no other
   * reason. A default of `[]` converts that deliberate silence into "you have no
   * machines" — §38. Absent stays absent, and says so below. Same for
   * `repositories`, whose list read has its own failure path in the shell. */
  environments = null,
  platform = null,
  repositories = null,
  onRegisterRepo = null,
  onRetireRepo = null,
  onConnectGitHub,
  onConnectGmail,
  onConnectCli,
  onCopyWatchHint,
  onCopyFailed,
  /* The plane to archive an older machine on. Absent, no Archive is drawn —
   * a button with nothing behind it is a dead end with a label on it. */
  client = null,
  workspaceId = null,
}) {
  const [repoDraft, setRepoDraft] = useState("");
  const [repoBusy, setRepoBusy] = useState(false);
  const [repoMsg, setRepoMsg] = useState("");
  const [repoErr, setRepoErr] = useState("");
  const [retiringId, setRetiringId] = useState(null);
  const [retireErr, setRetireErr] = useState("");
  const [archivingEnv, setArchivingEnv] = useState(null);
  const [archivedEnvs, setArchivedEnvs] = useState([]);
  const [archiveMsg, setArchiveMsg] = useState("");
  const [archiveErr, setArchiveErr] = useState("");

  if (!health) {
    return (
      <HealthUnreadable
        healthState={healthState}
        onRetryHealth={onRetryHealth}
        retryingHealth={retryingHealth}
        onConnectCli={onConnectCli}
      />
    );
  }

  const w = health.workspace || health;
  const mac = companyMacState(health);
  const supabaseTip = oauthToolsDeferred(health, platform);
  const { github: githubStatus, gmail: gmailStatus } = connectionsGithubGmail(health, platform);
  const workerOnline = Boolean(w.worker_online)
    || (environments || []).some((e) => e.status === "online");

  const tools = [
    {
      name: "GitHub",
      connected: toolRowConnected(githubStatus),
      statusLabel: githubStatus.label,
      stale: false,
      detail: githubStatus.detail,
      used: "Engineering · hired agents",
      action: supabaseTip ? null : githubStatus.action,
      onAction: (!supabaseTip && githubStatus.action) ? onConnectGitHub : null,
    },
    {
      name: "Gmail",
      connected: toolRowConnected(gmailStatus),
      statusLabel: gmailStatus.label,
      stale: false,
      detail: gmailStatus.detail,
      used: "Customer Ops",
      action: supabaseTip ? null : gmailStatus.action,
      onAction: (!supabaseTip && gmailStatus.action) ? onConnectGmail : null,
    },
  ];

  const copyWatch = () => copyText(WATCH_CMD, onCopyWatchHint, onCopyFailed);
  const copyLaunchd = () => copyText(LAUNCHD_CMD, onCopyWatchHint, onCopyFailed);

  const workerRows = workerRowsFor(w, environments, onConnectCli, executionWorkerStatus);
  const recentWorkerRows = workerRows.filter((r) => !r.older);
  /* ARCHIVE, OFFERED ONLY WHERE IT CAN LAND (2026-10-10). The folded rows are
   * the machines not heard from in two weeks — fixtures and old Macs. The
   * plane's `archive_environment` takes one off every list Setup reads, soft
   * and reversible (`restore_environment`); nothing here offered it, so the
   * fold only ever grew. Owner-only on the plane: a member who presses it
   * gets the plane's refusal, printed as sent. A row the plane archived drops
   * out here at once; the next read of the company agrees, because the list
   * it sends reads `archived_at is null`. The rows in view are never offered
   * it — the current Mac is in view by construction. */
  const canArchive = Boolean(client && workspaceId)
    && String(platform || client?.platform || "").toLowerCase() === "supabase";
  const doArchive = async (r) => {
    setArchivingEnv(r.envId);
    setArchiveErr("");
    setArchiveMsg("");
    const res = await archiveEnvironment(client, workspaceId, r.envId);
    if (res.ok) {
      setArchivedEnvs((prev) => [...prev, r.envId]);
      setArchiveMsg(`${r.name}: ${res.note || "archived — the plane sent no note"}`);
    } else {
      setArchiveErr(`${r.name}: ${res.error}`);
    }
    setArchivingEnv(null);
  };
  const olderWorkerRows = workerRows
    .filter((r) => r.older && !(r.envId && archivedEnvs.includes(r.envId)))
    .map((r) => (canArchive && r.envId
      ? { ...r, archive: "Archive", archiving: archivingEnv === r.envId, onArchive: () => doArchive(r) }
      : r));

  /* Retire, not delete — the Edge flips status to "retired" and keeps the row,
   * so a mission that cites this owner/name still resolves a real name. On
   * success the parent refreshes the active list and the row simply drops out.
   * A member who reaches this is refused owner-only on the Edge; the button is
   * offered on the same Supabase plane register lives on. */
  const doRetire = async (r) => {
    if (!onRetireRepo || !r) return;
    const id = r.id || r.full_name;
    setRetiringId(id);
    setRetireErr("");
    try {
      const res = await onRetireRepo(r);
      if (res?.error) throw new Error(res.error);
    } catch (ex) {
      setRetireErr(`${r.full_name}: ${ex?.message || "retire failed"}`);
    } finally {
      setRetiringId(null);
    }
  };

  const submitRepo = async (e) => {
    e.preventDefault();
    if (!onRegisterRepo || !repoDraft.trim()) return;
    setRepoBusy(true);
    setRepoErr("");
    setRepoMsg("");
    try {
      const res = await onRegisterRepo(repoDraft.trim());
      if (res?.error) throw new Error(res.error);
      setRepoMsg(`Registered ${res?.repository?.full_name || repoDraft.trim()}`);
      setRepoDraft("");
    } catch (ex) {
      setRepoErr(ex?.message || "register failed");
    } finally {
      setRepoBusy(false);
    }
  };

  return (
    <div className="connections-page">
      <p className="page-kicker">Setup</p>
      <h1 className="page-title">This machine.</h1>
      <p className="page-sub">
        {mac.detail}
        {" "}Tokens stay on your Claude bill. Memory and Policies sit under this door.
      </p>

      {!workerOnline && (
        <div className="section">
          <div className="panel panel-pad">
            <h2 className="section-title" style={{ marginTop: 0 }}>This machine is not online</h2>
            <p className="brief-hint" style={{ margin: "8px 0 14px" }}>
              {w.cli_linked
                ? "Work paused — this machine is offline. Reconnect from setup."
                : "This machine is not connected yet."}
            </p>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              <button type="button" className="btn btn-primary btn-sm" onClick={onConnectCli}>
                {w.cli_linked ? "Reconnect" : "Connect this machine"}
              </button>
            </div>
            <details style={{ marginTop: 12 }}>
              <summary>Classic Terminal (escape hatch)</summary>
              <p className="page-sub" style={{ marginTop: 8, fontSize: 12 }}>
                <button type="button" className="btn btn-secondary btn-sm" onClick={copyWatch}>
                  Copy the command that keeps this machine online
                </button>
                {" "}
                <button type="button" className="btn btn-secondary btn-sm" onClick={copyLaunchd}>
                  Copy the install command (stays online after a restart)
                </button>
              </p>
            </details>
          </div>
        </div>
      )}

      <div className="section">
        <div className="section-head">
          <h2 className="section-title">This machine</h2>
        </div>
        <ConnRows rows={recentWorkerRows} />
        {olderWorkerRows.length > 0 && (
          <details data-older-machines={olderWorkerRows.length} style={{ marginTop: 12 }}>
            <summary>{olderMachinesSummary(olderWorkerRows.length)}</summary>
            <ConnRows rows={olderWorkerRows} />
          </details>
        )}
        {archiveMsg && (
          <p className="brief-hint" data-archive-note="true" style={{ marginTop: 10 }}>{archiveMsg}</p>
        )}
        {archiveErr && (
          <p className="brief-hint" role="alert" style={{ marginTop: 10, color: "var(--danger, #b00)" }}>{archiveErr}</p>
        )}
        {!Array.isArray(environments) && (
          <p className="brief-hint" data-environments-state="unknown" style={{ marginTop: 10 }}>
            The list of machines is <strong>Unknown</strong> — the company did not send
            it, which is what it does when that read failed. The row above is
            derived from connection health alone; this page is not claiming you
            have no other machine.
          </p>
        )}
        {workerOnline && (
          <p className="page-sub" style={{ marginTop: 10, fontSize: 12 }}>
            Stay on after login:
            {" "}
            <code>{LAUNCHD_CMD}</code>
            {" "}
            <button type="button" className="btn btn-ghost btn-sm" onClick={copyLaunchd}>
              Copy
            </button>
          </p>
        )}
      </div>

      <div className="section">
        <div className="section-head">
          <h2 className="section-title">Tools</h2>
        </div>
        <ConnRows rows={tools} />
      </div>

      {supabaseTip && onRegisterRepo && (
        <div className="section">
          <div className="section-head">
            <h2 className="section-title">Repositories</h2>
          </div>
          <div className="panel panel-pad">
            <p className="brief-hint" style={{ marginTop: 0 }}>
              Register owner/name for mission routing. No GitHub connection is kept — sign-in with GitHub on the setup page lists names once.
            </p>
            {!Array.isArray(repositories) && (
              <p className="brief-hint" data-repos-state="unknown" style={{ marginTop: 0 }}>
                Registered repositories: <strong>Unknown</strong> — that list has
                not been read, so none is being reported as absent.
              </p>
            )}
            {(repositories || []).length > 0 && (
              <ul className="list-clean" style={{ marginBottom: 12 }}>
                {repositories.map((r) => {
                  const id = r.id || r.full_name;
                  return (
                    <li
                      key={id}
                      style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}
                    >
                      <span>{r.full_name}</span>
                      {onRetireRepo && (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => doRetire(r)}
                          disabled={retiringId === id}
                          aria-label={`Retire ${r.full_name}`}
                        >
                          {retiringId === id ? "Retiring…" : "Retire"}
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            {retireErr && (
              <p className="brief-hint" style={{ marginTop: 8, color: "var(--danger, #b00)" }}>{retireErr}</p>
            )}
            <form onSubmit={submitRepo} style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
              <input
                aria-label="Repository owner/name"
                placeholder="owner/name"
                value={repoDraft}
                onChange={(ev) => setRepoDraft(ev.target.value)}
                disabled={repoBusy}
              />
              <button type="submit" className="btn btn-secondary btn-sm" disabled={repoBusy || !repoDraft.trim()}>
                {repoBusy ? "Registering…" : "Register repo"}
              </button>
            </form>
            {repoMsg && <p className="brief-hint" style={{ marginTop: 8 }}>{repoMsg}</p>}
            {repoErr && <p className="brief-hint" style={{ marginTop: 8, color: "var(--danger, #b00)" }}>{repoErr}</p>}
          </div>
        </div>
      )}
    </div>
  );
}
