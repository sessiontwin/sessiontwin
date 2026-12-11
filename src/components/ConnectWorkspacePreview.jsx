import { useEffect, useState } from "react";
import { invoke } from "../lib/api.js";
import { createObjective, fetchOSSnapshot, hireAgent } from "../lib/os-api.js";
import { preferFounderExecutor } from "../lib/machine-tools.js";
import {
  agentsFromSnapshot,
  companyMacState,
  connectDoorRows,
  isEngineeringClaudeEmployee,
} from "../lib/company-mac-state.js";
import { helperDownloadHref, helperOpenHref } from "../lib/macos-helper.js";
import { detectPlatform, helperNotice } from "../lib/this-machine.js";
import { companionDiscovery, matchGithubRepo } from "../lib/companion-discovery.js";
import { livingLoopStatus } from "../lib/living-loop.js";
import { supabaseFunctionsBase } from "../lib/supabase-os-client.js";
import { mergeRepoLists } from "../lib/github-oauth-picker.js";

/**
 * Default connect door:
 *   1. Connect this Mac (the helper shows a code the user approves — no token paste,
 *      and no secret handed to whatever answers on loopback)
 *   2. Pick a GitHub repo
 *   3. One Objective (engineering + target) + one Claude hire if none
 *
 * Classic Terminal remains available via onOpenClassic.
 */

const STEPS = ["computer", "repo", "work", "done"];
const COMPANION_PORT = 19234;

function Pill({ ok, wait, children }) {
  const cls = ok ? "ok" : wait ? "wait" : "";
  return <span className={`pill${cls ? ` ${cls}` : ""}`}>{children}</span>;
}

function companionBase() {
  return `http://127.0.0.1:${COMPANION_PORT}`;
}

async function probeCompanion() {
  try {
    const res = await fetch(`${companionBase()}/health`, { method: "GET" });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

function preferExecutor(health) {
  return preferFounderExecutor(health);
}

/**
 * The page's own sentence for why the helper's pairing ended without a link.
 * `/health` → `connect.reason` (morning/lib/device-connect.js names them) only
 * PICKS one of these sentences; nothing the responder says is repeated, and a
 * reason the page does not know gets the general sentence.
 *
 * The re-link command in this sentence and in Confirm's "No page?" line is
 * MAC_RELINK_COMMAND_INSTALLED (src/lib/team-and-workers.js) — where the
 * Connect helper installs the worker, since a bare `morning connect` is not on
 * their PATH (exit 127). It is spelled out rather than imported because
 * test/the-connect-page-names-why-a-mac-did-not-connect.test.js executes these
 * two functions with only the names it binds; equality with the constant is
 * held by test/a-connect-fallback-names-a-command-that-exists.test.js.
 */
function whyThisMacDidNotConnect(reason) {
  const key = String(reason || "");
  if (key === "denied") {
    return "This machine was not connected — you denied it on the approval page, so nothing was stored."
      + " Confirm to try again if that was a mistake";
  }
  if (key === "expired") {
    return "This machine was not connected — the code timed out before it was approved."
      + " Confirm to try again for a new code";
  }
  if (key === "start_failed" || key === "poll_failed") {
    return "This machine was not connected — it could not reach SessionTwin to finish pairing."
      + " Check this machine's internet connection, then Confirm to try again";
  }
  if (key === "store_failed" || key === "answer_lost") {
    return "You approved this machine, but it did not receive the credential, so it is not connected."
      + " The company's machine credential may have been replaced, so your other connected machines may"
      + " need reconnecting too — on each of them, run ~/.sessiontwin/worker/node_modules/.bin/morning connect"
      + " in Terminal and approve its code."
      + " Confirm to try again on this machine";
  }
  return "This machine was not connected — the code was denied, expired, or the helper stopped. Confirm to try again";
}

function toolLabel(health) {
  const raw = String(preferExecutor(health) || "");
  if (/claude/i.test(raw)) return "Claude Code";
  if (/cursor/i.test(raw)) return "Cursor";
  return raw.replace(/^cli:\/\//, "") || "Claude Code";
}

export default function ConnectWorkspacePreview({
  companyName = "",
  client,
  workspaceId,
  isOwner = false,
  health,
  onRefreshHealth,
  onOpenClassic,
  onConnectGitHub,
  /* The Supabase plane's GitHub sign-in offer (`githubSignInOffer`): a button
   * only when the plane said it is configured, otherwise the plane's sentence.
   * null on a plane that has no such status (Base44). */
  githubSignIn = null,
  githubBusy = false,
  /* What the last GitHub sign-in listed — names only, never a token. */
  listedRepos = null,
  /* `listedReposSentence` of that listing: its count, and its cut when the
   * plane stopped at its limit or could not read rows. */
  listedNote = "",
  initialStep,
  onFinish,
}) {
  const [step, setStep] = useState(STEPS.includes(initialStep) ? initialStep : "computer");
  /* The helper download is a macOS file. Said by the page, from the platform
   * its own browser reports — null on macOS (nothing to add). */
  const platformNotice = helperNotice(detectPlatform());
  const [pairing, setPairing] = useState(false);
  const [pairHint, setPairHint] = useState("");
  const [err, setErr] = useState("");
  const [companion, setCompanion] = useState(null);
  const [ghRepos, setGhRepos] = useState([]);
  const [repoBusy, setRepoBusy] = useState(false);
  const [selectedRepo, setSelectedRepo] = useState("");
  const [registeredRepo, setRegisteredRepo] = useState("");
  const [objective, setObjective] = useState("");
  const [target, setTarget] = useState("");
  const [workBusy, setWorkBusy] = useState(false);
  const [doneMsg, setDoneMsg] = useState("");
  /* The objective the first press of Record objective created. Kept so a
   * retry after a refused hire retries the hire only — it used to insert one
   * more objective per press. */
  const [firstObjective, setFirstObjective] = useState(null);
  const [keepOnline, setKeepOnline] = useState(false);
  /* Consent, not a preference: the only posture that can do governed work on a
   * Mac today runs the agent as their own macOS user (an isolated user cannot yet
   * reach the ledger key). The companion asks stwin for it by name only when
   * this is true, so Confirm stays disabled until the user ticks it. */
  const [runAsMe, setRunAsMe] = useState(false);
  const [openHint, setOpenHint] = useState("");
  const [loopSnap, setLoopSnap] = useState(null);

  const stepIndex = STEPS.indexOf(step);
  const brand = companyName.trim() || "Your company";
  const w = health?.workspace || {};
  const mac = companyMacState(health);
  // Helper app vs worker on shift — two measurements, named apart.
  const doorRows = connectDoorRows(companion, mac);
  const computerOk = mac.id === "operational";
  const computerLinked = Boolean(w.cli_linked);
  const gitReady = Boolean(w.github_connected);
  const discovery = companionDiscovery(companion);
  /* Only a repository the plane registered is bound. `selectedRepo` is a
   * pick or a pre-fill (loadGithubRepos proposes an unregistered one), and
   * hire_agent refuses an unregistered repo — so nothing below reads it as
   * bound. */
  const loop = livingLoopStatus({
    health,
    snapshot: loopSnap,
    registeredRepo,
  });
  const claudeFound = Boolean(
    (health?.machine_tools || []).some((t) => t.id === "claude-code" && t.connected)
    || discovery.claudeReady,
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const h = await probeCompanion();
      if (!cancelled) setCompanion(h);
    })();
    const t = setInterval(async () => {
      const h = await probeCompanion();
      if (!cancelled) setCompanion(h);
    }, 4000);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, []);

  useEffect(() => {
    if (!computerOk && !computerLinked) return undefined;
    const t = setInterval(() => {
      onRefreshHealth?.();
    }, 5000);
    return () => clearInterval(t);
  }, [computerOk, computerLinked, onRefreshHealth]);

  /* F254: CONFIRM HANDS NOTHING TO LOOPBACK THAT THE PLANE ISSUED.
   *
   * This used to mint a device pair and POST its exchange_token to whatever
   * answered on 127.0.0.1:19234. Nothing authenticates that responder — its
   * nonce and everything else on /health are its own words — so a process
   * squatting the port (another macOS user, the isolated participant)
   * received a capability that mints their company's CLI token.
   *
   * So Confirm asks the helper to start the device-code pairing the plane
   * already serves (`device_code_start` / `device_code_poll`, the loop
   * `morning connect` runs). The helper opens the approval page with its code
   * on this Mac; the user approves there as the owner, and the
   * credential goes from the plane to the helper. The request carries them
   * ticks and the helper's nonce — nothing a squatter could redeem. The page
   * never shows or approves a code that came over loopback, and every sentence
   * it says here is its own, never the responder's. */
  async function connectMac() {
    if (!client || !workspaceId || !isOwner || pairing) return;
    if (computerOk) {
      setStep("repo");
      return;
    }
    setPairing(true);
    setErr("");
    setPairHint("");
    try {
      const local = await probeCompanion();
      setCompanion(local);
      if (!local?.ok) {
        setPairHint("Open the helper on this machine, then Confirm.");
        throw new Error("This machine is not ready yet — Install or Open the helper");
      }
      if (!local.companion_nonce) {
        throw new Error("Companion is outdated — restart it on this machine");
      }
      const apiBase = String(supabaseFunctionsBase() || "").trim();
      const res = await fetch(`${companionBase()}/connect`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          companion_nonce: local.companion_nonce,
          start_watch: true,
          install_launchd: keepOnline === true,
          run_as_my_user: runAsMe === true,
          ...(apiBase ? { api_base: apiBase } : {}),
        }),
      });
      if (res.status === 404) {
        throw new Error("Companion is outdated — update the helper on this machine (Install), then Confirm");
      }
      // 409: a pairing this helper started is already waiting — wait on it.
      if (!res.ok && res.status !== 409) {
        throw new Error(`The helper on this machine refused to start pairing (${res.status}) — restart it, then Confirm`);
      }
      setPairHint(
        "This machine opened a page in your browser with a code. Approve it there as the company's owner"
        + " — nothing is connected until you do. No page? In Terminal on this machine, run"
        + " ~/.sessiontwin/worker/node_modules/.bin/morning connect and approve the code it prints."
        + " Waiting for this machine…",
      );
      /* The code lives ten minutes. Only the state is read back from the
       * helper; what moves this page on is the plane's own health. */
      let state = "waiting";
      let reason = "";
      for (let i = 0; i < 300 && state === "waiting"; i += 1) {
        await new Promise((r) => setTimeout(r, 2000));
        const now = await probeCompanion();
        state = String(now?.connect?.state || "waiting");
        reason = String(now?.connect?.reason || "");
      }
      if (state === "failed") {
        /* The approval line is over: on start_failed no page ever opened. */
        setPairHint("");
        throw new Error(whyThisMacDidNotConnect(reason));
      }
      if (state !== "linked") {
        throw new Error("No approval arrived for this machine — Confirm to show a new code");
      }
      setPairHint("The helper says this machine is linked. Waiting for it to report to your company…");
      for (let i = 0; i < 12; i += 1) {
        await new Promise((r) => setTimeout(r, 2000));
        await onRefreshHealth?.();
      }
    } catch (e) {
      setErr(e.message || "Connect this machine failed");
    } finally {
      setPairing(false);
    }
  }

  async function loadGithubRepos() {
    if (!client || !workspaceId) return;
    setRepoBusy(true);
    setErr("");
    try {
      const res = await invoke(client, "workspace", {
        action: "list_github_repos",
        workspace_id: workspaceId,
      });
      if (res?.error) throw new Error(res.error);
      const list = mergeRepoLists(res?.repos || [], listedRepos || []);
      setGhRepos(list);
      const proposed = matchGithubRepo(list, companion?.repo_identity);
      const first = proposed || list.find((r) => !r.registered) || list[0];
      // A stranger's list is empty (no GitHub OAuth on this plane): the folder
      // their Mac is already pointed at is the proposal, not a blank field.
      if (first) setSelectedRepo(first.full_name);
      else if (discovery.repoIdentity) setSelectedRepo(discovery.repoIdentity);
    } catch (e) {
      // What GitHub sign-in listed is still theirs to pick from.
      if (listedRepos?.length) setGhRepos(mergeRepoLists([], listedRepos));
      setErr(e.message || "Could not list GitHub repos");
    } finally {
      setRepoBusy(false);
    }
  }

  useEffect(() => {
    if (step === "repo") loadGithubRepos();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, gitReady, workspaceId, listedRepos]);

  async function useSelectedRepo() {
    if (!client || !workspaceId || !selectedRepo || repoBusy) return;
    setRepoBusy(true);
    setErr("");
    try {
      // The branch GitHub listed travels with the name — "main" is not a fact about it.
      const listedBranch = ghRepos.find((r) => r.full_name === selectedRepo)?.default_branch;
      const repoRes = await invoke(client, "workspace", {
        action: "register_repo",
        workspace_id: workspaceId,
        full_name: selectedRepo,
        ...(listedBranch ? { default_branch: listedBranch } : {}),
      });
      if (repoRes?.error) throw new Error(repoRes.error);
      setRegisteredRepo(repoRes.repository?.full_name || selectedRepo);
      await onRefreshHealth?.();
      setStep("work");
    } catch (e) {
      setErr(e.message || "Register repo failed");
    } finally {
      setRepoBusy(false);
    }
  }

  async function persistFirstWork() {
    if (!client || !workspaceId || workBusy) return;
    const statement = objective.trim();
    if (!statement) {
      setErr("State what the company should accomplish.");
      return;
    }
    if (!target.trim()) {
      setErr("When is this done? Add a target.");
      return;
    }
    setWorkBusy(true);
    setErr("");
    let recorded = firstObjective;
    try {
      if (!recorded) {
        const obj = await createObjective(client, workspaceId, {
          statement,
          target: target.trim(),
          department_id: "engineering",
        });
        if (obj?.error) throw new Error(obj.error);
        recorded = { id: obj?.objective_id || obj?.objective?.id || null };
        setFirstObjective(recorded);
      }
      /* AN UNREAD ROSTER IS UNKNOWN, NOT EMPTY (§38).
       *
       * This read was `fetchOSSnapshot(...).catch(() => null)`, and
       * `agentsFromSnapshot` answers `[]` for `null` and for a snapshot with
       * no roster key — the plane omits `agents` on purpose when its agents
       * read fails. Both became "nobody on staff", and the door hired an
       * Engineer the user may already have: a duplicate seat, or a hire the free
       * seat cap refuses behind a Retry that could never succeed.
       *
       * So the roster counts as read only when the `os` answer carries one —
       * `agents`, `team` or `team.agents` as an array, the three shapes
       * `agentsFromSnapshot` reads. Anything else is RosterUnreadError, and
       * nothing is hired. It uses only the names this function already took,
       * so the tests that lift it out still bind it. */
      let snap = null;
      let readFailure = null;
      try {
        snap = await fetchOSSnapshot(client, workspaceId);
      } catch (readErr) {
        readFailure = readErr;
      }
      const rosterRead = Boolean(snap) && (
        Array.isArray(snap.agents) || Array.isArray(snap.team) || Array.isArray(snap.team?.agents)
      );
      if (!rosterRead) {
        const why = readFailure?.message || (snap?.error && String(snap.error)) || "the answer carried no roster";
        const unread = new Error(
          `Your team could not be read (${why}), so nothing was hired — `
          + "an Engineer may already be on staff. Press Retry the hire.",
        );
        unread.name = "RosterUnreadError";
        throw unread;
      }
      const existing = agentsFromSnapshot(snap).some(isEngineeringClaudeEmployee);
      if (!existing) {
        const hired = await hireAgent(client, workspaceId, {
          role_title: "Engineer",
          display_name: "Engineer",
          department_id: "engineering",
          executor_uri: preferExecutor(health),
          repo: registeredRepo || null,
          auto_dispatch: false,
        });
        if (hired?.error) throw new Error(hired.error);
        setDoneMsg("Objective recorded · Engineer hired on Claude Code");
      } else {
        setDoneMsg("Objective recorded · Engineering already staffed");
      }
      const after = await fetchOSSnapshot(client, workspaceId).catch(() => snap);
      setLoopSnap(after);
      setStep("done");
    } catch (e) {
      if (e?.name === "RosterUnreadError") {
        setErr(`Objective recorded. ${e.message}`);
        return;
      }
      setErr(recorded
        ? `Objective recorded, but hiring the engineer failed: ${e.message || "no reason given"}. Press Retry the hire.`
        : (e.message || "Could not record the objective"));
    } finally {
      setWorkBusy(false);
    }
  }

  return (
    <div className="cwp">
      <div className="cwp-banner" role="status">
        Connect this machine. No token paste.
      </div>

      <div className="cwp-progress" aria-hidden="true">
        {STEPS.map((id, i) => (
          <i key={id} className={i <= stepIndex ? "on" : ""} />
        ))}
      </div>

      {err && <p className="onboard-err">{err}</p>}

      {step === "computer" && (
        <>
          <p className="product">sessiontwin</p>
          <h1>Bring this machine in.</h1>
          <p className="sub">
            {brand !== "Your company" ? `${brand}. ` : ""}
            Install the helper. Then Confirm.
          </p>
          <div className="cwp-list">
            <div className="cwp-row">
              <div>
                <h3>{doorRows.helper.title}</h3>
                <p>{doorRows.helper.detail}</p>
              </div>
              <Pill ok={doorRows.helper.ok} wait={!doorRows.helper.ok}>
                {doorRows.helper.label}
              </Pill>
            </div>
            <div className="cwp-row">
              <div>
                <h3>{doorRows.worker.title}</h3>
                <p>{doorRows.worker.detail}</p>
              </div>
              <Pill ok={doorRows.worker.ok} wait={!doorRows.worker.ok}>
                {doorRows.worker.label}
              </Pill>
            </div>
            {discovery.ready && discovery.repoIdentity && (
              <div className="cwp-row">
                <div>
                  <h3>Folder</h3>
                  <p>Proposal — {discovery.repoIdentity}. Not registered until you pick it.</p>
                </div>
                <Pill wait>Proposal</Pill>
              </div>
            )}
            {discovery.ready
              ? discovery.proposals.map((p) => (
                <div className="cwp-row" key={p.uri}>
                  <div>
                    <h3>{p.label}</h3>
                    <p>{p.detail}</p>
                  </div>
                  <Pill ok={p.status === "ready"} wait={p.status !== "ready"}>
                    {p.pill}
                  </Pill>
                </div>
              ))
              : (computerOk || claudeFound) && (
                <div className="cwp-row">
                  <div>
                    <h3>Claude Code</h3>
                    <p>{claudeFound ? "Ready on this machine" : "Not seen yet — sign in locally. Cursor is not ready."}</p>
                  </div>
                  <Pill ok={claudeFound} wait={!claudeFound}>
                    {claudeFound ? "Ready" : "Not yet"}
                  </Pill>
                </div>
              )}
            {discovery.ready && !discovery.claudeOnPath && (
              <div className="cwp-row">
                <div>
                  <h3>Claude Code</h3>
                  <p>Not seen on PATH yet — sign in locally. Cursor stays Blocked.</p>
                </div>
                <Pill wait>Not yet</Pill>
              </div>
            )}
            {/* The worker's own refusal, from /health `watch.last_failure`
              * (morning/lib/companion.js watchReport). Its words are relayed
              * and attributed, never restated as the page's own finding. The
              * heading is the executor the refusal names (read off its why /
              * error), never Claude Code by default. */}
            {discovery.ready && discovery.watchRefusal && (
              <div className="cwp-row cwp-watch-refusal">
                <div>
                  <h3>{discovery.watchRefusal.label || "Worker on this machine"}</h3>
                  <p>The worker on this machine recorded a refusal and claimed nothing. It reports: {discovery.watchRefusal.why}</p>
                  {discovery.watchRefusal.do && (
                    <p>What it says to do: {discovery.watchRefusal.do}</p>
                  )}
                </div>
                <Pill wait>Degraded</Pill>
              </div>
            )}
          </div>
          {pairHint && (
            <p className="step-body" style={{ marginTop: 14 }}>{pairHint}</p>
          )}
          {!companion?.ok && platformNotice && (
            <p className="step-body cwp-platform-notice" role="note" style={{ marginTop: 16, fontWeight: 600 }}>
              {platformNotice}
            </p>
          )}
          {!companion?.ok && (
            <>
              {/* WHAT INSTALL DOWNLOADS, SAID BEFORE THE USER CLICKS IT.
                *
                * Until 2026-09-23 the helper could only start a worker that was
                * already on the Mac, and this block warned that nothing here
                * could connect a stranger's Mac. The download is now one folder:
                * the helper and the worker beside it (morning with stwin bundled,
                * one npm tarball). The helper installs that tarball into
                * ~/.sessiontwin/worker with no network and no admin password,
                * then starts it. What it still does not do is install Node, so
                * that is said FIRST, with the version (the worker's own
                * engines.node floor) and where to get it
                * (test/a-mac-without-node-is-told-where-to-get-it.test.js). The
                * helper's own refusal does not name either yet: connect.sh is
                * byte-pinned to the Developer ID .app bundle, so it changes only with a
                * fresh codesign of that bundle. This paragraph is what a stranger without Node has. */}
              <p className="step-body cwp-node-first" style={{ marginTop: 16 }}>
                Before you install: the helper needs Node.js 22 or newer on this machine, and it does
                not install Node. To check, open Terminal and run <code>node --version</code>.
                If it prints nothing, or a version below 22, install Node.js first from{" "}
                <a href="https://nodejs.org/en/download" target="_blank" rel="noreferrer">
                  https://nodejs.org/en/download
                </a>{" "}
                (the LTS version).
              </p>
              <p className="step-body" style={{ marginTop: 12 }}>
                Install downloads one folder: the helper and the worker it installs.
                Open the helper from inside that folder. The first time, it installs
                the worker into <code>~/.sessiontwin</code> on this machine from the file
                beside it — no network, no admin password.
                From then on the helper keeps this machine connected to your company, and it never sees your tokens.
              </p>
              <div
                className="step-body cwp-gatekeeper"
                style={{
                  marginTop: 12,
                  padding: "12px 14px",
                  borderRadius: 10,
                  border: "1px solid rgba(240, 170, 70, 0.45)",
                  background: "rgba(240, 170, 70, 0.10)",
                }}
              >
                <p style={{ margin: 0, fontWeight: 600 }}>
                  Read this before you download: the helper is unsigned.
                </p>
                {/* What is unsigned is the file in the download — a script,
                  * Connect This Mac.command (bin/bundle-worker.js ships no .app).
                  * This used to blame an unpaid Apple programme. It is paid:
                  * helpers/macos/SessionTwinConnect.app carries our Developer ID
                  * (team 4FVXWCZYTC), and Apple has not reviewed it either.
                  * Neither fact changes what the download is, so the page says
                  * what the download is, and the true reason
                  * (test/the-unsigned-warning-names-the-file-not-a-fee.test.js). */}
                <p style={{ margin: "8px 0 0" }}>
                  The file you open is a script, Connect This Mac.command, and it carries
                  no signature. We do hold an Apple Developer ID, but the helper in this
                  download does not carry it yet, and Apple has not reviewed the file.
                  The first time you open it, macOS will warn you that it
                  cannot check the file for malicious software. That warning is
                  expected. Nothing on this page can make it go away, and we will never
                  ask you to switch macOS protection off for the whole Mac.
                </p>
                <p style={{ margin: "8px 0 0" }}>
                  So do not double-click it the first time.
                  In Finder, right-click → Open (Control-click does the same),
                  then press Open in the dialog.
                  If macOS only offers Done, open
                  System Settings → Privacy & Security and press Open Anyway.
                  After that first time, a double-click works normally.
                </p>
                <p style={{ margin: "8px 0 0" }}>
                  Still refusing? Clear the download flag on that one file yourself,
                  in Terminal:{" "}
                  <code>
                    {'xattr -d com.apple.quarantine ~/Downloads/"SessionTwin Connect/Connect This Mac.command"'}
                  </code>
                  . We never run that for you.
                </p>
              </div>
              <p className="step-body" style={{ marginTop: 12 }}>
                Then come back here and press Confirm.
              </p>
              <div className="onboard-actions" style={{ marginTop: 12 }}>
                <a className="btn btn-secondary" href={helperDownloadHref()} download>
                  Install
                </a>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => {
                    /* Open only works where the SessionTwinConnect.app is
                     * registered. Install downloads no .app, and a .command
                     * cannot register a URL scheme — so the fix is the file. */
                    setOpenHint(
                      "If nothing happened, no SessionTwin Connect app is registered on this machine — Install does not register one. "
                      + "Open “Connect This Mac.command” from the downloaded SessionTwin Connect folder instead (right-click → Open the first time).",
                    );
                    window.location.href = helperOpenHref();
                  }}
                >
                  Open
                </button>
              </div>
              {openHint && (
                <p className="step-body" style={{ marginTop: 12 }}>{openHint}</p>
              )}
            </>
          )}
          {companion?.ok && !computerOk && (
            <label className="step-body cwp-run-as-me" style={{ display: "block", marginTop: 16 }}>
              <input
                type="checkbox"
                checked={runAsMe}
                onChange={(e) => setRunAsMe(e.target.checked)}
              />
              {" "}
              Required to connect this machine — I understand: the agent runs as my own user on this machine, so it can read any file I can.
              Every action it takes still goes through this company's policy and my approvals.
            </label>
          )}
          {companion?.ok && (
            <label className="step-body" style={{ display: "block", marginTop: 16 }}>
              <input
                type="checkbox"
                checked={keepOnline}
                onChange={(e) => setKeepOnline(e.target.checked)}
              />
              {" "}
              Keep the company online after this machine sleeps
            </label>
          )}
          {discovery.keepOnlineFailed && (
            <p className="step-body cwp-keep-online-failed" style={{ marginTop: 8 }}>
              {discovery.keepOnlineFailed}
            </p>
          )}
          <div className="onboard-actions" style={{ marginTop: 20 }}>
            <button
              type="button"
              className="btn btn-primary"
              disabled={pairing || !isOwner || (!computerOk && (!companion?.ok || !runAsMe))}
              onClick={connectMac}
            >
              {computerOk ? "Continue" : pairing ? "Connecting…" : "Confirm"}
            </button>
            <button type="button" className="btn btn-secondary" onClick={onOpenClassic}>
              Classic setup (Terminal)
            </button>
          </div>
          {/* Confirm is off for anyone but the owner, and an off button says
            * why. Three-valued, as the setup page holds it
            * (src/lib/onboarding-setup-read.js): false is a read that named
            * someone else; null is a read that has not landed or failed. The
            * gate itself is the plane's and is unchanged. */}
          {!computerOk && isOwner !== true && (
            <p className="step-body cwp-owner-gate" role="status" style={{ marginTop: 12 }}>
              {isOwner === false
                ? "Confirm is off: only the company's owner can connect a machine. Ask the owner to open this page."
                : "Confirm is off: this page has not been able to read who owns this company, so it cannot tell whether you may connect a machine. Reload the page to read it again."}
            </p>
          )}
          {computerOk && (
            <div className="onboard-actions">
              <button type="button" className="btn btn-secondary" onClick={() => setStep("repo")}>
                Continue to repository
              </button>
            </div>
          )}
        </>
      )}

      {step === "repo" && (
        <>
          <p className="product">sessiontwin</p>
          <h1>Where does the work live?</h1>
          <p className="sub">GitHub, or type owner/name.</p>
          {discovery.repoIdentity && (
            <p className="step-body">
              Proposal from this machine: {discovery.repoIdentity}. Not registered until you confirm.
            </p>
          )}
          {companion?.ok && !discovery.repoIdentity && (
            <p className="step-body cwp-no-origin">
              The folder this machine is using has no GitHub remote named origin, so work
              cannot be matched to a repository here. Add one in that folder
              (git remote add origin https://github.com/owner/name), or type owner/name
              below — the worker only takes missions for a repository whose origin matches.
            </p>
          )}
          {ghRepos.length > 0 && (
            <div className="cwp-repos">
              {ghRepos.map((r) => (
                <button
                  key={r.full_name}
                  type="button"
                  className={`cwp-repo${selectedRepo === r.full_name ? " selected" : ""}`}
                  onClick={() => setSelectedRepo(r.full_name)}
                >
                  {r.full_name}
                  <small>
                    {r.registered ? "Already registered" : r.private === true ? "Private" : r.private === false ? "Public" : ""}
                    {r.description ? ` · ${r.description}` : ""}
                  </small>
                </button>
              ))}
            </div>
          )}
          {listedNote && <p className="step-body">GitHub sign-in: {listedNote}</p>}
          {repoBusy && !ghRepos.length && <p className="step-body">Loading repos…</p>}
          {!gitReady && onConnectGitHub && (!githubSignIn || githubSignIn.kind === "button") && (
            <div className="onboard-actions" style={{ marginTop: 12 }}>
              <button
                type="button"
                className="btn btn-primary"
                disabled={githubBusy}
                onClick={onConnectGitHub}
              >
                {githubBusy ? "Opening GitHub…" : githubSignIn ? githubSignIn.label : "Continue with GitHub"}
              </button>
              {githubSignIn?.sentence && <p className="step-body">{githubSignIn.sentence}</p>}
            </div>
          )}
          {/* No button whose availability nobody measured: not configured,
              not yet known, or unreadable is said in words instead. */}
          {githubSignIn && githubSignIn.kind !== "button" && (
            <p className="step-body gh-signin-off" style={{ marginTop: 12 }}>{githubSignIn.sentence}</p>
          )}
          <p className="f5-or">or</p>
          <div className="field" style={{ marginTop: 16 }}>
            <label htmlFor="cwp-repo-manual">owner/name</label>
            <input
              id="cwp-repo-manual"
              className="field-input"
              value={selectedRepo}
              onChange={(e) => setSelectedRepo(e.target.value)}
              placeholder="acme/app"
              autoComplete="off"
            />
          </div>
          <div className="onboard-actions" style={{ marginTop: 20 }}>
            <button
              type="button"
              className="btn btn-primary"
              disabled={repoBusy || !selectedRepo.trim()}
              onClick={useSelectedRepo}
            >
              {repoBusy ? "Registering…" : "Use this repo"}
            </button>
            {discovery.repoIdentity && (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setSelectedRepo(discovery.repoIdentity)}
              >
                Use proposed repo
              </button>
            )}
            <button type="button" className="btn btn-secondary" onClick={loadGithubRepos}>
              Refresh list
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                /* Without a repo means without one: the pre-fill is dropped,
                 * so the hire is not refused for a repo the user never registered. */
                setSelectedRepo("");
                setStep("work");
              }}
            >
              Skip — objective without a repo
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => setStep("computer")}>
              Back
            </button>
          </div>
        </>
      )}

      {step === "work" && (
        <>
          <p className="product">sessiontwin</p>
          <h1>First job.</h1>
          <p className="sub">One objective. Cursor stays Blocked until it is proven live.</p>
          <div className="cwp-hire">
            <h2>Engineering</h2>
            <div className="cwp-chips">
              <span className="cwp-chip">{toolLabel(health)}</span>
              <span className="cwp-chip">{registeredRepo || "repo later"}</span>
              <span className="cwp-chip">This machine</span>
            </div>
          </div>
          <div className="field" style={{ marginTop: 16 }}>
            <label htmlFor="cwp-objective">What should the company accomplish?</label>
            <textarea
              id="cwp-objective"
              className="field-input cwp-textarea"
              value={objective}
              readOnly={Boolean(firstObjective)}
              onChange={(e) => setObjective(e.target.value)}
              placeholder="Ship the billing fix"
            />
          </div>
          <div className="field" style={{ marginTop: 12 }}>
            <label htmlFor="cwp-target">Done when</label>
            <input
              id="cwp-target"
              className="field-input"
              value={target}
              readOnly={Boolean(firstObjective)}
              onChange={(e) => setTarget(e.target.value)}
              placeholder="tests pass"
            />
          </div>
          <div className="onboard-actions" style={{ marginTop: 20 }}>
            <button
              type="button"
              className="btn btn-primary"
              disabled={workBusy}
              onClick={persistFirstWork}
            >
              {workBusy ? "Recording…" : firstObjective ? "Retry the hire" : "Record objective"}
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => setStep("repo")}>
              Back
            </button>
          </div>
        </>
      )}

      {step === "done" && (
        <>
          <p className="product">sessiontwin</p>
          <h1>The company is ready.</h1>
          <p className="sub">{doneMsg || `${brand} has an objective.`}</p>
          <div className="cwp-employee">
            <h3>Engineering</h3>
            <p>{objective.trim() || "First objective"}</p>
            <div className="cwp-bar" aria-hidden="true"><span /></div>
            <ul className="cwp-steps">
              <li className="done">Objective recorded</li>
              <li className={computerOk ? "done" : ""}>
                {computerOk ? "This machine can take work" : mac.detail}
              </li>
              <li className={loop.briefReady ? "done" : ""}>
                {loop.briefReady ? "Brief has a Verdict" : "Brief is empty until a Verdict exists"}
              </li>
              <li className={loop.needsYou ? "done" : ""}>
                {loop.needsYou ? "Needs you — judgment queue" : "Needs you is empty"}
              </li>
            </ul>
          </div>
          <div className="cwp-list" style={{ marginTop: 14 }}>
            <div className="cwp-row">
              <div>
                <h3>Living loop</h3>
                <p>{loop.detail}</p>
              </div>
              <Pill ok={loop.pill === "ok"} wait={loop.pill !== "ok"}>
                {loop.label}
              </Pill>
            </div>
            <div className="cwp-row">
              <div><h3>{doorRows.worker.title}</h3><p>{doorRows.worker.detail}</p></div>
              <Pill ok={doorRows.worker.ok} wait={!doorRows.worker.ok}>
                {doorRows.worker.label}
              </Pill>
            </div>
            <div className="cwp-row">
              <div><h3>Repository</h3><p>{registeredRepo || "None yet"}</p></div>
              <Pill ok={Boolean(registeredRepo)} wait={!registeredRepo}>
                {registeredRepo ? "Bound" : "Not bound"}
              </Pill>
            </div>
          </div>
          <div className="onboard-foot-actions">
            <button type="button" className="btn btn-primary btn-block" onClick={onFinish}>
              Open Company OS
            </button>
            <div className="onboard-actions">
              <button type="button" className="btn btn-secondary" onClick={onOpenClassic}>
                Classic setup (Terminal)
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
