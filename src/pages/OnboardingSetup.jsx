import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useEffect, useState } from "react";
import { bindSessionUser, getWorkspaceId, requireAuth } from "../lib/session.js";
import { invoke } from "../lib/api.js";
import { readSetupCompany } from "../lib/onboarding-setup-read.js";
import { loadSetupCompany, rereadHealth } from "../lib/onboarding-setup-load.js";
import {
  createObjective,
  fetchGithubOAuthStatus,
  fetchGithubRepos,
  startGithubOAuth,
} from "../lib/os-api.js";
import {
  clearListedRepos,
  githubSignInOffer,
  listedReposSentence,
  peekListedRepos,
  savePendingGithubOAuth,
} from "../lib/github-oauth-picker.js";
import { FIRST_OBJECTIVE_PATH, firstObjectivePath } from "../lib/founder-home.js";
import { COMPANY_ONE_SENTENCE, COMPANY_WHO_PAYS } from "../lib/customer-company.js";
import { canMintCliToken, companyMacState } from "../lib/company-mac-state.js";
import { devBypassEnabled } from "../lib/dev-bypass.js";
import MachineToolConnectors from "../components/MachineToolConnectors.jsx";
import ConnectWorkspacePreview from "../components/ConnectWorkspacePreview.jsx";
import FormationChrome from "../components/FormationChrome.jsx";
import "../styles/onboarding.css";
import "../styles/formation-v4.css";

/** Rows of the token picker drawn at once; the rest are reached by typing. */
const PICKER_SHOWN = 40;

/** `order_moved` from the plane: a repository arrived on two pages, so one
 *  pushed while the list was read may be on none (audit F226). */
const ORDER_MOVED_NOTE =
  "A repository was pushed while GitHub was listing, so one may be missing — list again to be sure.";

/**
 * ONE HEALTH RE-READ, AND IT NEVER THROWS — defined in
 * src/lib/onboarding-setup-load.js so the first read on load goes through it
 * too; exported from here as before.
 */
export { rereadHealth };

/**
 * Keep re-reading until this Mac is measured Operational. The poll used to
 * stop the moment `cli_linked` was true — a linked Mac whose worker is offline
 * then stayed "offline" on this page until a reload. A failed re-read keeps
 * it running too: the last answer is not a measurement of now.
 */
export function healthPollWanted(health, healthErr) {
  return Boolean(healthErr) || companyMacState(health).id !== "operational";
}

/**
 * THIS MAC, AS THE PAGE MAY STATE IT. companyMacState, except that a failed
 * re-read is Unknown: the last answer is not a measurement of now.
 */
export function setupMac(health, healthErr) {
  if (healthErr) {
    return {
      id: "unknown",
      label: "Unknown",
      detail: "This machine's status was not re-read.",
      pill: "warn",
    };
  }
  return companyMacState(health);
}

/**
 * WHAT CLASSIC SETUP SAYS ABOUT STARTING WORK — three states, not two.
 *
 * `shadow = !canForm` folded every Mac that was not Operational into "This
 * Mac is offline", and companyMacState(null) — the page before any read, or a
 * read that failed — is `unknown`: "This Mac has not been measured." So a Mac
 * nobody had measured was called offline. Now: unmeasured says its detail and
 * that whether work can start is not known; only a Mac measured offline
 * (`paused`) is called offline; a Mac measured not connected or degraded says
 * what was measured.
 *
 * "You can name the company" only where a rename exists: the Supabase plane
 * has none (workspace/index.ts inserts name "Company"; Onboarding.jsx refuses
 * the name form there), and an unread client is not known to have one.
 *
 * "Your objective is saved" only after createObjective answered without an
 * error — `objectiveSaved` — never on the Mac's state alone.
 *
 * @returns {{ objective: string, footer: string|null }}
 */
export function setupSays({ mac, objectiveSaved, platform }) {
  const canName = Boolean(platform) && String(platform).toLowerCase() !== "supabase";
  const youCan = canName ? "You can name the company and record objectives" : "You can record objectives";
  const block = "that is a real block, not a step you can skip.";
  const id = mac?.id;
  const detail = String(mac?.detail || "This machine has not been measured.");
  if (id === "operational") {
    return {
      objective: `${objectiveSaved ? "Your objective is saved. " : ""}This machine is online, so the company can start on this shortly.`,
      footer: null,
    };
  }
  if (id === "paused") {
    return {
      objective: objectiveSaved
        ? `Your objective is saved. Nothing can start while this machine is offline — ${block}`
        : `Record an objective now; nothing can start while this machine is offline — ${block}`,
      footer: `This machine is offline. ${youCan}, but no work can start yet. That is a real block — not a step you can skip.`,
    };
  }
  if (id === "not_connected") {
    return {
      objective: objectiveSaved
        ? `Your objective is saved. Nothing can start until this machine is connected — ${block}`
        : `Record an objective now; nothing can start until this machine is connected — ${block}`,
      footer: `${detail} ${youCan}, but no work can start yet. That is a real block — not a step you can skip.`,
    };
  }
  if (id === "degraded") {
    return {
      objective: `${objectiveSaved ? "Your objective is saved." : "Record an objective now."} ${detail} This machine is not Operational yet.`,
      footer: `${detail} ${youCan}; this machine is not Operational yet.`,
    };
  }
  return {
    objective: `${objectiveSaved ? "Your objective is saved." : "Record an objective now."} ${detail} Whether work can start is not known until it is.`,
    footer: `${detail} ${youCan}; whether work can start is not known until this machine is measured.`,
  };
}

/**
 * THE REPOSITORY PILL SAYS WHAT GITHUB ANSWERED, NOT WHAT WAS COUNTED.
 *
 * It said "Observed" whenever `repos_registered > 0`. `register_repo` keeps
 * the row with `observed_at` NULL when GitHub could not read it (private with
 * no token, rate-limited, unreachable) — registered by name only. So
 * "Observed" needs a registered row that carries `observed_at`. `rows` is null
 * when the rows were never read: then it is only "Registered", because "not
 * read" would be a claim about an answer nobody fetched.
 */
export function repoPill(health, rows) {
  const w = health?.workspace;
  if (!w) return { label: "Unknown", ok: false };
  if (Number(w.repos_registered || 0) > 0) {
    if (Array.isArray(rows) && rows.some((r) => r && r.observed_at)) return { label: "Observed", ok: true };
    return { label: Array.isArray(rows) ? "Registered — not read" : "Registered", ok: false };
  }
  return { label: w.github_connected ? "Register a repo" : "Not connected", ok: false };
}

/** The row `register_repo` answered, folded into the rows already read. Rows
 *  never read stay unread unless this one was observed. */
function withRepoRow(rows, row) {
  if (!row || !row.full_name) return rows;
  if (!Array.isArray(rows)) return row.observed_at ? [row] : rows;
  return [row, ...rows.filter((r) => r?.full_name !== row.full_name)];
}

/**
 * Collect the company: this Mac + repo + one Objective.
 * Companion is the default door. Classic Terminal is an escape hatch (?classic=1).
 * Skip is honest shadow mode — not Continue by another name.
 */
export default function OnboardingSetup() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const classicMode = params.get("classic") === "1";
  const [client, setClient] = useState(null);
  const [workspaceId, setWsId] = useState("");
  const [wsName, setWsName] = useState("");
  /* Three-valued: null until the company read answers, and null again when it
   * fails — "you are not the owner" is only ever a measured false (F124). */
  const [isOwner, setIsOwner] = useState(null);
  /* False until the company read has answered once. Before that, `isOwner`
   * is null because nothing has been read YET — not because a read failed —
   * and the connect door would say "this page has not been able to read who
   * owns this company … Reload the page" over a read still in flight (truth
   * check 2026-10-12 #3, measured on the empty fixture from first paint until
   * the read landed). So the door waits for the answer, and says it is
   * reading. */
  const [ownerAnswered, setOwnerAnswered] = useState(false);
  const [loadErr, setLoadErr] = useState("");
  const [loadTick, setLoadTick] = useState(0);
  const [cliCmd, setCliCmd] = useState("");
  const [cliBusy, setCliBusy] = useState(false);
  const [gitToken, setGitToken] = useState("");
  const [repoName, setRepoName] = useState("");
  const [gitBusy, setGitBusy] = useState(false);
  const [mailBusy, setMailBusy] = useState(false);
  const [health, setHealth] = useState(null);
  /* The last health re-read that failed, said as such — never folded into the
   * previous answer, never thrown out of a poll. */
  const [healthErr, setHealthErr] = useState("");
  const [err, setErr] = useState("");
  const [gitOk, setGitOk] = useState("");
  const [mailOk, setMailOk] = useState("");
  const [repoUnderstanding, setRepoUnderstanding] = useState(null);
  /* The registered rows `list_repos` answered — null until it has. */
  const [repoRows, setRepoRows] = useState(null);
  const [ghRepos, setGhRepos] = useState([]);
  const [pickedRepo, setPickedRepo] = useState("");
  /* The Supabase plane's picker. `listToken` lives only between paste and the
   * one request that uses it. `tokenRepos` is null until GitHub has answered —
   * never [] for "not asked", because [] is what GitHub says when a token can
   * see nothing, and the two must not look alike. */
  const [listToken, setListToken] = useState("");
  const [tokenRepos, setTokenRepos] = useState(null);
  // `gitBusy` keeps the GitHub actions mutually exclusive; this says WHICH one
  // is running, so no button's busy label names work that is not happening.
  const [listing, setListing] = useState(false);
  /* GitHub sign-in on the Supabase plane (A3). `githubStatus` is null until
   * the plane has said whether GITHUB_CLIENT_ID / _SECRET are set — the
   * button is drawn only on a measured yes. `oauthListed` is what the last
   * sign-in listed (names only), read once from this tab's sessionStorage. */
  const [githubStatus, setGithubStatus] = useState(null);
  const [oauthListed] = useState(() => peekListedRepos());
  const [firstObjective, setFirstObjective] = useState("");
  const [firstTarget, setFirstTarget] = useState("");
  const [objectiveBusy, setObjectiveBusy] = useState(false);
  /* True only once createObjective answered without an error — the one thing
   * that makes "Your objective is saved" a measurement. */
  const [objectiveSaved, setObjectiveSaved] = useState(false);

  function setClassic(on) {
    const next = new URLSearchParams(params);
    next.delete("preview");
    if (on) next.set("classic", "1");
    else next.delete("classic");
    setParams(next, { replace: true });
  }

  useEffect(() => {
    document.title = "Set up company — sessiontwin";
    let cancelled = false;
    (async () => {
      let auth;
      try {
        auth = await requireAuth("/onboarding/setup");
      } catch {
        /* requireAuth throws only as it redirects to sign in. */
        return;
      }
      if (cancelled) return;
      setLoadErr("");
      try {
        bindSessionUser(auth.me?.email);
        setClient(auth.client);
        const me = await auth.client.auth.me();
        /* A failed company read is said, with a Retry — never swallowed into
         * "Ask the workspace owner" for the owner themselves (F124). The first
         * health read is NOT the company read: it goes through rereadHealth,
         * so a 503 there is Unknown health (healthErr), the poll re-reads it,
         * and list_repos is read whatever it answered. */
        const read = await readSetupCompany(invoke, auth.client, {
          savedWorkspaceId: getWorkspaceId(),
          meEmail: me?.email,
        });
        await loadSetupCompany(invoke, auth.client, read, {
          isCancelled: () => cancelled,
          onNoCompany: () => navigate("/onboarding", { replace: true }),
          setWsId,
          setIsOwner,
          onOwnerAnswered: () => setOwnerAnswered(true),
          setLoadErr,
          setWsName,
          setHealth,
          setHealthErr,
          setRepoRows,
          setRepoUnderstanding,
        });
      } catch (ex) {
        if (!cancelled) {
          setLoadErr(`Your company could not be read just now — ${ex?.message || "no answer"}`);
          /* A read that threw has answered too: the door shows, with the
           * owner unknown and the error and Retry above it. */
          setOwnerAnswered(true);
        }
      }
    })();
    return () => { cancelled = true; };
  }, [navigate, loadTick]);

  useEffect(() => {
    if (!client || !workspaceId || !isOwner || client.platform !== "supabase") return undefined;
    let cancelled = false;
    fetchGithubOAuthStatus(client, workspaceId)
      .then((res) => { if (!cancelled) setGithubStatus(res || { error: "no answer" }); })
      .catch((e) => { if (!cancelled) setGithubStatus({ error: e?.message || "status unreadable", reason: e?.data?.reason }); });
    return () => { cancelled = true; };
  }, [client, workspaceId, isOwner]);

  /* What GitHub sign-in listed comes back ONCE: it fills the classic picker's
   * list here and the default door's through `listedRepos`, then leaves
   * sessionStorage. */
  useEffect(() => {
    if (!oauthListed) return;
    clearListedRepos();
    setTokenRepos(oauthListed.repos);
    setGitOk(oauthListed.repos.length
      ? `GitHub sign-in: ${listedReposSentence(oauthListed)} Pick one to fill owner/name.`
        + (oauthListed.order_moved ? ` ${ORDER_MOVED_NOTE}` : "")
      : "GitHub listed no repositories for this sign-in. Type owner/name.");
  }, [oauthListed]);

  const pollWanted = healthPollWanted(health, healthErr);
  useEffect(() => {
    if (!client || !workspaceId || !pollWanted) return undefined;
    const t = setInterval(() => { refreshHealth(); }, 5000);
    return () => clearInterval(t);
  }, [client, workspaceId, pollWanted]);

  /** Re-read health. Never throws; answers whether it read. */
  async function refreshHealth() {
    if (!client || !workspaceId) return false;
    return rereadHealth(invoke, client, workspaceId, {
      onHealth: (h) => {
        setHealth(h);
        setHealthErr("");
      },
      onError: setHealthErr,
    });
  }

  /* After an action that succeeded, the re-read is its own question: a failed
   * one reads "Status not re-read", never as a failure of the action. */
  async function rereadAfterAction() {
    try {
      await refreshHealth();
    } catch (ex) {
      setHealthErr(ex?.message || "no answer");
    }
  }

  async function mintCli() {
    if (!client || !workspaceId || cliBusy || !isOwner) return;
    setCliBusy(true);
    setErr("");
    try {
      const res = await invoke(client, "workspace", {
        action: "create_cli_token",
        workspace_id: workspaceId,
      });
      if (res?.error) throw new Error(res.error);
      setCliCmd(
        `morning link --token ${res.token} --workspace ${workspaceId}\n`
        + `# Keep this machine online (pick one):\n`
        + `morning watch\n`
        + `# or: morning watch install --repo <your-repo-path>`,
      );
      await rereadAfterAction();
    } catch (ex) {
      setErr(ex.message);
    } finally {
      setCliBusy(false);
    }
  }

  async function startGitHubOAuth() {
    if (!client || !isOwner || gitBusy) return;
    setGitBusy(true);
    setErr("");
    setGitOk("");
    try {
      if (client.platform === "supabase") {
        const res = await startGithubOAuth(client, workspaceId);
        if (res?.error) throw new Error(res.error);
        if (!res?.auth_url || !res?.state) throw new Error("GitHub sign-in did not start — nothing was sent to GitHub.");
        if (!savePendingGithubOAuth({ state: res.state, workspaceId, returnTo: "/onboarding/setup" })) {
          throw new Error("This browser would not keep the sign-in for the trip to GitHub (private mode?). Type owner/name instead.");
        }
        window.location.href = res.auth_url;
        return;
      }
      sessionStorage.setItem("st_oauth_return", "/onboarding/setup");
      const res = await invoke(client, "github-oauth", {
        action: "start",
        workspace_id: workspaceId,
        origin: window.location.origin,
      });
      if (res?.error) throw new Error(res.error);
      if (!res?.auth_url) throw new Error("GitHub connect is not ready yet — try again in a moment");
      window.location.href = res.auth_url;
    } catch (ex) {
      setErr(ex.message || "Could not open GitHub");
      setGitBusy(false);
    }
  }

  async function connectGitPat(e) {
    e.preventDefault();
    if (!client || !isOwner || gitBusy) return;
    setGitBusy(true);
    setErr("");
    setGitOk("");
    try {
      const res = await invoke(client, "workspace", {
        action: "connect_github",
        workspace_id: workspaceId,
        token: gitToken.trim(),
      });
      if (res?.error) throw new Error(res.error);
      setGitToken("");
      setGitOk(`Connected as ${res.connection?.github_login || "GitHub user"} (PAT).`);
      await rereadAfterAction();
    } catch (ex) {
      setErr(ex.message);
    } finally {
      setGitBusy(false);
    }
  }

  async function registerRepo(e) {
    e.preventDefault();
    if (!client || !isOwner || gitBusy || !repoName.trim()) return;
    setGitBusy(true);
    setErr("");
    setGitOk("");
    try {
      const repoRes = await invoke(client, "workspace", {
        action: "register_repo",
        workspace_id: workspaceId,
        full_name: repoName.trim(),
      });
      if (repoRes?.error) throw new Error(repoRes.error);
      setRepoName("");
      setRepoUnderstanding(repoRes.repository || null);
      setRepoRows((prev) => withRepoRow(prev, repoRes.repository));
      const bits = [
        repoRes.repository?.language,
        repoRes.repository?.framework,
        repoRes.repository?.package_manager,
      ].filter(Boolean);
      setGitOk(
        bits.length
          ? `Registered · observed ${bits.join(", ")}.`
          : `Registered ${repoRes.repository?.full_name || "repo"}.`,
      );
      await rereadAfterAction();
    } catch (ex) {
      setErr(ex.message);
    } finally {
      setGitBusy(false);
    }
  }

  async function loadGithubRepos() {
    if (!client || !workspaceId || gitBusy) return;
    setGitBusy(true);
    setErr("");
    try {
      const res = await invoke(client, "workspace", {
        action: "list_github_repos",
        workspace_id: workspaceId,
      });
      if (res?.error) throw new Error(res.error);
      setGhRepos(res?.repos || []);
      const first = (res?.repos || []).find((r) => !r.registered) || (res?.repos || [])[0];
      if (first) {
        setPickedRepo(first.full_name);
        setRepoName(first.full_name);
      }
      setGitOk(res?.repos?.length
        ? `Loaded ${res.repos.length} repo(s) from GitHub${res.github_login ? ` · ${res.github_login}` : ""}.`
        : "No repos returned from GitHub.");
    } catch (ex) {
      setErr(ex.message);
    } finally {
      setGitBusy(false);
    }
  }

  /* THE LIST, ON THE PLANE WITHOUT GITHUB SIGN-IN. `list_github_repos` there
   * can only echo what is already registered, so this asks GitHub with a token
   * the user pastes (`github_repos`, `_shared/github-repos-edge.ts`). Picking fills
   * the owner/name field; registering is still their press of the same button as
   * typing. The token is cleared whatever GitHub answered — a mistyped one is
   * pasted again rather than kept. */
  async function listReposWithToken(e) {
    e.preventDefault();
    if (!client || !workspaceId || !isOwner || gitBusy || !listToken.trim()) return;
    setGitBusy(true);
    setListing(true);
    setErr("");
    setGitOk("");
    try {
      const res = await fetchGithubRepos(client, workspaceId, listToken.trim());
      if (res?.error) throw new Error(res.error);
      /* An answer with no `repos` array is not "GitHub listed nothing" — that
       * sentence is reserved for a list GitHub actually sent empty. */
      if (!Array.isArray(res?.repos)) {
        throw new Error("The server answered, but not with a list of repositories. Nothing was saved — try again, or type owner/name.");
      }
      const list = res.repos;
      setTokenRepos(list);
      const unreadable = Number(res?.unreadable) || 0;
      const notShown = unreadable
        ? ` ${unreadable} more ${unreadable === 1 ? "row" : "rows"} had no readable owner/name and ${unreadable === 1 ? "is" : "are"} not shown.`
        : "";
      if (list.length) {
        setGitOk(
          `GitHub listed ${list.length} ${list.length === 1 ? "repository" : "repositories"} this token can see`
          + (res?.truncated ? ` — the ${list.length} most recently pushed; there may be more` : "")
          + `. Pick one to fill owner/name.${notShown}`
          + (res?.order_moved ? ` ${ORDER_MOVED_NOTE}` : ""),
        );
      } else if (unreadable) {
        setGitOk(`GitHub answered, but none of its rows had a readable owner/name.${notShown} Type owner/name.`);
      } else {
        setGitOk("GitHub listed no repositories for this token. Check what the token may see, or type owner/name.");
      }
    } catch (ex) {
      setTokenRepos(null);
      setErr(ex.message || "GitHub repositories could not be listed — type owner/name instead.");
    } finally {
      setListToken("");
      setListing(false);
      setGitBusy(false);
    }
  }

  async function connectGmail() {
    if (!client || !isOwner || mailBusy) return;
    setMailBusy(true);
    setErr("");
    setMailOk("");
    try {
      sessionStorage.setItem("st_oauth_return", "/onboarding/setup");
      const oauth = await invoke(client, "gmail-oauth", {
        action: "start",
        workspace_id: workspaceId,
        origin: window.location.origin,
        return_to: "/onboarding/setup",
      });
      if (oauth?.auth_url) {
        window.location.href = oauth.auth_url;
        return;
      }
      if (oauth?.url) {
        window.location.href = oauth.url;
        return;
      }
      if (oauth?.error) throw new Error(oauth.error);
      throw new Error("Gmail is not on tip yet — Customer Ops stays Not staffed.");
    } catch (ex) {
      setErr(ex.message || "Gmail connect failed — try Settings → Mail");
    } finally {
      setMailBusy(false);
    }
  }

  async function recordFirstObjective(e) {
    e?.preventDefault?.();
    if (!client || !workspaceId || objectiveBusy) return;
    const statement = firstObjective.trim();
    if (!statement) {
      navigate(firstObjectivePath({ shadow: !canForm }));
      return;
    }
    /* VALIDATION BEFORE BUSY, AND A `finally` BEHIND IT.
     *
     * The missing-target check used to sit INSIDE the try, after
     * `setObjectiveBusy(true)`, and returned early. Only the catch cleared the
     * flag, so that one path left it stuck at true — and the submit button is
     * `disabled={objectiveBusy || …}` with the label `{objectiveBusy ?
     * "Recording…" : …}`, and this function's own first line is
     * `if (… || objectiveBusy) return;`.
     *
     * So the last thing setup asks a new founder for became a trap: the user reads
     * "When is this done? Add a target.", types the target, and the button is
     * now greyed out saying "Recording…" while nothing is recording and the
     * handler refuses to run. Only a reload recovers. Validation is not work,
     * so it happens before the flag; and no future early return can strand it,
     * because clearing it is in a `finally`. */
    if (!firstTarget.trim()) {
      setErr("When is this done? Add a target.");
      return;
    }
    setObjectiveBusy(true);
    setErr("");
    try {
      const res = await createObjective(client, workspaceId, {
        statement,
        target: firstTarget.trim(),
        department_id: "engineering",
      });
      if (res?.error) throw new Error(res.error);
      setObjectiveSaved(true);
      /* WITH THE SHADOW FLAG WHEN THE USER HAS NO MACHINE. `/os` bounces a workspace
       * whose `cli_linked` is false straight back to this page unless the URL
       * carries `shadow` — so the one real thing the user can do without a Mac
       * produced no visible result at all. See firstObjectivePath. */
      navigate(firstObjectivePath({ shadow: !canForm }));
    } catch (ex) {
      setErr(ex.message || "Could not record objective");
    } finally {
      setObjectiveBusy(false);
    }
  }

  /* Which control plane answered. `github-oauth` and `gmail-oauth` are Base44
   * edge functions with no Supabase deployment, so every flow that starts with
   * one is offered only where it can finish. Same discriminator Settings uses. */
  const isSupabase = client?.platform === "supabase";
  const githubOffer = githubSignInOffer(githubStatus);
  const w = health?.workspace;
  const cliReady = Boolean(w?.cli_linked);
  const workerReady = Boolean(w?.worker_online);
  const gitReady = Boolean(w?.github_connected);
  const repoReady = (w?.repos_registered || 0) > 0;
  const repo = repoPill(health, repoRows);
  const gmailReady = Boolean(w?.gmail_connected);
  const mac = setupMac(health, healthErr);
  // Same clearance as the companion door. A beating watch on the wrong repo
  // is On shift, not Ready to run.
  const canForm = mac.id === "operational";
  const says = setupSays({ mac, objectiveSaved, platform: client?.platform });
  /* A token can see hundreds of repositories. The owner/name field doubles as
   * the filter, and the list says how many it is not showing rather than
   * stopping quietly at the cut. */
  const repoQuery = repoName.trim().toLowerCase();
  const tokenMatches = (tokenRepos || []).filter(
    (r) => !repoQuery || String(r.full_name).toLowerCase().includes(repoQuery),
  );
  const tokenShown = tokenMatches.slice(0, PICKER_SHOWN);

  return (
    <div className="f4 connect-on">
      <FormationChrome
        step={classicMode ? "Classic" : "Connect"}
        extra={(
          <>
            <button
              type="button"
              className="f4-quiet"
              onClick={() => setClassic(!classicMode)}
            >
              {classicMode ? "Connect this machine" : "Classic setup (Terminal)"}
            </button>
            <Link
              className="f4-quiet"
              to="/os?shadow=1"
              title="The office without a connected machine or repo — not the product path"
            >
              Look around (no machine)
            </Link>
          </>
        )}
      />

      <main className={`f4-rail${classicMode ? " wide" : ""}`}>
        <div>
          {loadErr && (
            <div className="onboard-err" role="alert">
              <p>{loadErr}</p>
              <button type="button" className="btn btn-secondary" onClick={() => setLoadTick((t) => t + 1)}>
                Retry
              </button>
            </div>
          )}
          {!classicMode && !ownerAnswered ? (
            <p className="step-body setup-reading-company" role="status">
              Reading your company…
            </p>
          ) : !classicMode ? (
            <ConnectWorkspacePreview
              companyName={wsName}
              client={client}
              workspaceId={workspaceId}
              isOwner={isOwner}
              health={health}
              onRefreshHealth={refreshHealth}
              onOpenClassic={() => setClassic(true)}
              /* ConnectWorkspacePreview renders "Connect with GitHub" only when
                 handed a handler. On a plane with no `github-oauth` function it
                 is handed none — the manual owner/name field beside it is the
                 door that works here. */
              onConnectGitHub={!isSupabase || githubOffer.kind === "button" ? startGitHubOAuth : undefined}
              githubSignIn={isSupabase ? githubOffer : null}
              githubBusy={gitBusy}
              listedRepos={oauthListed?.repos || null}
              listedNote={oauthListed ? listedReposSentence(oauthListed) : ""}
              initialStep={oauthListed ? "repo" : undefined}
              onFinish={() => navigate(firstObjectivePath({ shadow: !canForm }))}
            />
          ) : (
            <>
          <p className="product">sessiontwin</p>
          <h1>Connect, then state an Objective</h1>
          <p className="sub">
            {COMPANY_ONE_SENTENCE}
          </p>
          <p className="sub">
            {wsName ? `${wsName} — ` : ""}
            {COMPANY_WHO_PAYS}
            {" "}
            This machine online, or one Connections step, then the first Objective.
            GitHub, Gmail, and Stripe are not accomplished by opening this page.
          </p>
          <p className="step-body" style={{ marginTop: -12, marginBottom: 20 }}>
            Classic Terminal path (escape hatch). Prefer{" "}
            <button type="button" className="linkish" onClick={() => setClassic(false)}>
              Connect this machine
            </button>
            .
          </p>

          <div className="onboard-steps">
            <section className={`onboard-step${cliReady ? " done" : ""}`}>
              <div className="step-head">
                <h2 className="step-title">1 · Link this computer</h2>
                <span className={`pill${cliReady && workerReady && !healthErr ? " ok" : ""}`}>
                  {healthErr
                    ? "Unknown"
                    : cliReady && workerReady ? "Online" : cliReady ? "Linked · not online yet" : "Required"}
                </span>
              </div>
              {healthErr && (
                <p className="step-body" role="status">
                  Status not re-read — {healthErr}. This machine shows as Unknown until it answers.
                </p>
              )}
              <p className="step-body">
                Create a one-time link so work can run on this machine. Online only
                appears after health says this machine checked in — creating a token alone is not enough.
              </p>
              {isOwner === false && (
                <p className="step-body">Ask the workspace owner to create the link token.</p>
              )}
              {isOwner && !cliReady && canMintCliToken(client?.platform) && (
                <div className="onboard-actions">
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={cliBusy}
                    onClick={mintCli}
                  >
                    {cliBusy ? "Creating…" : "Create link token"}
                  </button>
                </div>
              )}
              {isOwner && !cliReady && !canMintCliToken(client?.platform) && (
                <p className="step-body">
                  This plane cannot mint a terminal token. Use Connect this machine.
                </p>
              )}
              {isOwner && cliReady && !workerReady && (
                <div className="onboard-actions">
                  <Link className="btn btn-primary" to="/settings#connections">
                    Open Connections
                  </Link>
                  {canMintCliToken(client?.platform) && (
                    <button
                      type="button"
                      className="btn btn-secondary"
                      disabled={cliBusy}
                      onClick={mintCli}
                    >
                      {cliBusy ? "Creating…" : "Rotate link token"}
                    </button>
                  )}
                </div>
              )}
              {isOwner && cliReady && workerReady && canMintCliToken(client?.platform) && (
                <div className="onboard-actions">
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={cliBusy}
                    onClick={mintCli}
                  >
                    {cliBusy ? "Creating…" : "Rotate link token"}
                  </button>
                </div>
              )}
              {cliCmd && (
                <>
                  <p className="step-body" style={{ marginTop: 12 }}>
                    Run this once on the machine — token shown only here:
                  </p>
                  <pre className="onboard-code">{cliCmd}</pre>
                </>
              )}
              {cliReady && !cliCmd && w?.cli_token_prefix && (
                <p className="onboard-ok">
                  Token active · {w.cli_token_prefix}
                  {workerReady ? " · this machine is online" : " · bring this machine online so work can start"}
                </p>
              )}
              {/* WHERE THE WORKER COMES FROM, FOR SOMEONE WHO HAS ONLY THIS PAGE.
                *
                * This said `cd morning && npm install && npm link` — `cd` into a
                * private repository a stranger cannot obtain (both repos are
                * `private: true`, UNLICENSED; bin/can-a-stranger-run-the-worker.js).
                * The one path a stranger can follow is the Connect download: the
                * helper and the worker tarball in one folder, which installs the
                * worker into ~/.sessiontwin on this Mac (ConnectWorkspacePreview,
                * bin/bundle-worker.js). So this names that door and says what it
                * does not do, rather than printing a terminal command for a
                * checkout nobody outside this company has. */}
              <details style={{ marginTop: 12 }}>
                <summary>Machine commands (optional detail)</summary>
                <p className="step-body" style={{ marginTop: 8 }}>
                  <strong>Where the worker comes from.</strong>{" "}
                  The worker is not published anywhere you can install it from a terminal.
                  It comes inside the Connect download: open{" "}
                  <button type="button" className="linkish" onClick={() => setClassic(false)}>
                    Connect this machine
                  </button>
                  , press Install, and open the helper from the downloaded folder. The first
                  time, it installs the worker into <code>~/.sessiontwin</code> on this machine.
                  It needs Node.js 22 or newer already on this machine — it does not install Node.
                  To check, run <code>node --version</code> in Terminal; if it prints nothing
                  or a version below 22, install Node.js first from{" "}
                  <a href="https://nodejs.org/en/download" target="_blank" rel="noreferrer">
                    https://nodejs.org/en/download
                  </a>
                  .
                </p>
                <p className="step-body">
                  Health turns green only when this machine checks in.
                </p>
              </details>
            </section>

            <section className={`onboard-step${gitReady && repoReady ? " done" : ""}`}>
              <div className="step-head">
                <h2 className="step-title">GitHub + repository (optional)</h2>
                <span className={`pill${repo.ok ? " ok" : ""}`}>
                  {repo.label}
                </span>
              </div>
              <p className="step-body">
                Not required for the 15-minute path. Authorize only when you mean to;
                this screen does not invent a GitHub login.
                {gitReady && w?.github_login ? ` Signed in as ${w.github_login}.` : ""}
              </p>
              {isOwner && (
                <>
                  {/* `github-oauth` is a Base44 edge function; supabase/functions
                      has no such deployment. Offering "Connect with GitHub" on
                      this plane sent the browser at a 404 and returned "Could
                      not open GitHub" — a button that cannot work, dressed as
                      one that can. The way out is named instead, and the
                      register-by-name form below (which `register_repo` really
                      does serve here) is the door that stays open. */}
                  {isSupabase ? (
                    <>
                      {/* Drawn only on a measured yes from `github_oauth_status`;
                          otherwise the plane's own reason is said and there is
                          no button to press. */}
                      {githubOffer.kind === "button" ? (
                        <div className="onboard-actions">
                          <button
                            type="button"
                            className="btn btn-primary"
                            disabled={gitBusy}
                            onClick={startGitHubOAuth}
                          >
                            {gitBusy && !listing ? "Opening GitHub…" : githubOffer.label}
                          </button>
                          <p className="step-body">{githubOffer.sentence}</p>
                        </div>
                      ) : (
                        <p className="step-body gh-signin-off">{githubOffer.sentence}</p>
                      )}
                      <p className="step-body">
                        Mission routing needs the repository name, not an authorization. Without
                        signing in, paste a GitHub token below to choose from a list, or type{" "}
                        <code>owner/name</code>.
                      </p>
                      <form className="onboard-form" onSubmit={listReposWithToken} style={{ marginTop: 8 }}>
                        <div className="field">
                          <label htmlFor="gh-list-token">GitHub token (fine-grained, read-only)</label>
                          <input
                            id="gh-list-token"
                            className="field-input"
                            type="password"
                            placeholder="github_pat_…"
                            value={listToken}
                            onChange={(ev) => setListToken(ev.target.value)}
                            autoComplete="off"
                          />
                        </div>
                        {/* Where the token goes, said plainly: it passes through
                            this plane's `workspace` function on its way to GitHub.
                            "Not saved" is scoped to what this product controls — a
                            browser's password manager is the browser's. */}
                        <p className="step-body">
                          Sent through the sessiontwin server to GitHub for this one listing, then
                          cleared from this page. sessiontwin does not save it.
                        </p>
                        <button
                          className="btn btn-secondary btn-block"
                          type="submit"
                          disabled={gitBusy || !listToken.trim()}
                        >
                          {listing ? "Listing…" : "List my repositories"}
                        </button>
                      </form>
                    </>
                  ) : (
                    <div className="onboard-actions">
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={gitBusy}
                        onClick={startGitHubOAuth}
                      >
                        {gitBusy ? "Opening GitHub…" : gitReady ? "Reconnect with GitHub" : "Connect with GitHub"}
                      </button>
                    </div>
                  )}
                  {gitReady && !isSupabase && (
                    <>
                      <div className="onboard-actions" style={{ marginTop: 12 }}>
                        <button
                          type="button"
                          className="btn btn-secondary"
                          disabled={gitBusy}
                          onClick={loadGithubRepos}
                        >
                          {gitBusy ? "Loading…" : "Load my GitHub repos"}
                        </button>
                      </div>
                      {ghRepos.length > 0 && (
                        <div className="cwp-repos" style={{ marginTop: 12 }}>
                          {ghRepos.slice(0, 40).map((r) => (
                            <button
                              key={r.full_name}
                              type="button"
                              className={`cwp-repo${pickedRepo === r.full_name ? " selected" : ""}`}
                              onClick={() => {
                                setPickedRepo(r.full_name);
                                setRepoName(r.full_name);
                              }}
                            >
                              {r.full_name}
                              <small>
                                {r.registered ? "Registered" : r.private ? "Private" : "Public"}
                              </small>
                            </button>
                          ))}
                          <button
                            type="button"
                            className="btn btn-primary btn-block"
                            disabled={gitBusy || !pickedRepo}
                            onClick={async () => {
                              if (!pickedRepo || !client || !isOwner || gitBusy) return;
                              setGitBusy(true);
                              setErr("");
                              setGitOk("");
                              try {
                                /* The branch GitHub listed travels with the name: a
                                 * private repository cannot be observed without a
                                 * token, and "main" is not a fact about it. */
                                const listedBranch = ghRepos.find((r) => r.full_name === pickedRepo)?.default_branch;
                                const repoRes = await invoke(client, "workspace", {
                                  action: "register_repo",
                                  workspace_id: workspaceId,
                                  full_name: pickedRepo,
                                  ...(listedBranch ? { default_branch: listedBranch } : {}),
                                });
                                if (repoRes?.error) throw new Error(repoRes.error);
                                setRepoUnderstanding(repoRes.repository || null);
                                setRepoRows((prev) => withRepoRow(prev, repoRes.repository));
                                setGitOk(`Registered ${repoRes.repository?.full_name || pickedRepo}.`);
                                setGhRepos((prev) => prev.map((r) => (
                                  r.full_name === pickedRepo ? { ...r, registered: true } : r
                                )));
                                await rereadAfterAction();
                              } catch (ex) {
                                setErr(ex.message);
                              } finally {
                                setGitBusy(false);
                              }
                            }}
                          >
                            Use this repository
                          </button>
                        </div>
                      )}
                    </>
                  )}
                  {/* Lifted out of the `gitReady` branch: `register_repo` is
                      served on both planes and needs no GitHub session, so on
                      Supabase — where there is no session to have — this is the
                      only repo door, and it must not be hidden behind one. */}
                  {(gitReady || isSupabase) && (
                    <details style={{ marginTop: 12 }} open={isSupabase}>
                      <summary>Register by name</summary>
                      <form className="onboard-form" onSubmit={registerRepo} style={{ marginTop: 8 }}>
                        <div className="field">
                          <label htmlFor="repo-name">owner/name</label>
                          <input
                            id="repo-name"
                            className="field-input"
                            placeholder="acme/my-app"
                            value={repoName}
                            onChange={(ev) => setRepoName(ev.target.value)}
                          />
                        </div>
                        {/* What the pasted token listed, narrowed by what is typed
                            above. Picking fills the field and nothing else — the
                            button below is still the only thing that registers. */}
                        {isSupabase && tokenShown.length > 0 && (
                          <div className="cwp-repos" style={{ marginBottom: 12 }}>
                            {tokenShown.map((r) => (
                              <button
                                key={r.full_name}
                                type="button"
                                className={`cwp-repo${repoName.trim() === r.full_name ? " selected" : ""}`}
                                onClick={() => setRepoName(r.full_name)}
                              >
                                {r.full_name}
                                <small>
                                  {[
                                    r.private === true ? "Private" : r.private === false ? "Public" : "",
                                    r.pushed_at ? `pushed ${r.pushed_at.slice(0, 10)}` : "",
                                  ].filter(Boolean).join(" · ")}
                                </small>
                              </button>
                            ))}
                            {tokenMatches.length > tokenShown.length && (
                              <p className="step-body">
                                Showing {tokenShown.length} of {tokenMatches.length} — type in owner/name to narrow.
                              </p>
                            )}
                          </div>
                        )}
                        {isSupabase && tokenRepos && tokenRepos.length > 0 && tokenMatches.length === 0 && (
                          <p className="step-body">
                            None of the listed repositories matches what is typed. It can still be registered by name.
                          </p>
                        )}
                        <button
                          className="btn btn-secondary btn-block"
                          type="submit"
                          disabled={gitBusy || !repoName.trim()}
                        >
                          {/* The label promises what THIS plane does. On
                               Supabase `register_repo` inserts a name, a default
                               branch and a status — it never fetches the
                               repository and never derives a stack. Saying
                               "observe" there was the product claiming an
                               understanding it does not have, on the first
                               screen a founder ever sees. */}
                          {gitBusy && !listing
                            ? (isSupabase ? "Registering…" : "Observing…")
                            : (isSupabase ? "Register repository" : "Register + observe")}
                        </button>
                      </form>
                    </details>
                  )}
                  {!gitReady && !isSupabase && devBypassEnabled() && (
                    <details style={{ marginTop: 12 }}>
                      <summary>Dev harness</summary>
                      <form className="onboard-form" onSubmit={connectGitPat} style={{ marginTop: 8 }}>
                        <div className="field">
                          <label htmlFor="gh-token">PAT</label>
                          <input
                            id="gh-token"
                            className="field-input"
                            type="password"
                            placeholder="ghp_…"
                            value={gitToken}
                            onChange={(ev) => setGitToken(ev.target.value)}
                            autoComplete="off"
                          />
                        </div>
                        <button
                          className="btn btn-secondary btn-block"
                          type="submit"
                          disabled={gitBusy || !gitToken.trim()}
                        >
                          Connect with PAT
                        </button>
                      </form>
                    </details>
                  )}
                </>
              )}
              {repoReady && (
                <p className="onboard-ok">
                  {w.repos_registered} repo(s) registered
                  {repoUnderstanding?.language ? ` · ${repoUnderstanding.language}` : ""}
                  {repoUnderstanding?.framework ? ` · ${repoUnderstanding.framework}` : ""}
                </p>
              )}
              {gitOk && <p className="onboard-ok">{gitOk}</p>}
            </section>

            <section className={`onboard-step${gmailReady ? " done" : ""}`}>
              <div className="step-head">
                <h2 className="step-title">Gmail (optional — not a live step)</h2>
                <span className={`pill${gmailReady ? " ok" : ""}`}>
                  {gmailReady ? "Connected" : "Not staffed"}
                </span>
              </div>
              <p className="step-body">
                Customer Ops stays Not staffed until an inbox is actually connected.
                Gmail is not a required onboarding step and is not live from this screen.
              </p>
              {/* Same as GitHub above: `gmail-oauth` is not deployed on this
                  plane, so the button could only ever fail. Not staffed is the
                  honest state and it is already the pill. */}
              {isOwner && !gmailReady && isSupabase && (
                <p className="step-body">
                  Gmail sign-in is not on this control plane. Customer Ops stays Not staffed.
                </p>
              )}
              {isOwner && !gmailReady && !isSupabase && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={mailBusy}
                  onClick={connectGmail}
                >
                  {mailBusy ? "Opening Google…" : "Connect with Google"}
                </button>
              )}
              {gmailReady && (
                <p className="onboard-ok">Gmail connected{w?.gmail_address ? ` · ${w.gmail_address}` : ""}</p>
              )}
              {mailOk && <p className="onboard-ok">{mailOk}</p>}
            </section>

            <section className={`onboard-step${health?.workspace?.any_machine_tool_connected ? " done" : ""}`}>
              <div className="step-head">
                <h2 className="step-title">Local tools (optional)</h2>
                <span className={`pill${health?.workspace?.any_machine_tool_connected ? " ok" : ""}`}>
                  {health?.workspace?.any_machine_tool_connected ? "Connected" : "Claude · Cursor · …"}
                </span>
              </div>
              <p className="step-body">
                Not required for the first Objective. Link morning first, then Connect a tool
                if you want one — this page does not invent a connected tool.
              </p>
              <MachineToolConnectors
                health={health}
                compact
                onRefresh={refreshHealth}
              />
            </section>

            <section className={`onboard-step${canForm ? " done" : ""}`}>
              <div className="step-head">
                <h2 className="step-title">2 · First Objective</h2>
                <span className={`pill${canForm ? " ok" : ""}`}>
                  {canForm ? "Ready to run" : "State it now"}
                </span>
              </div>
              <p className="step-body">
                State an outcome. This does not hire anyone and does not start work yet —
                the company picks it up on its own, or comes back to you if it cannot.
                {" "}
                {says.objective}
              </p>
              <form className="onboard-form" onSubmit={recordFirstObjective}>
                <div className="field">
                  <label htmlFor="first-objective">What should the company achieve?</label>
                  <input
                    id="first-objective"
                    value={firstObjective}
                    placeholder="Ship the billing fix"
                    onChange={(ev) => setFirstObjective(ev.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="first-target">Done when</label>
                  <input
                    id="first-target"
                    value={firstTarget}
                    placeholder="tests pass"
                    onChange={(ev) => setFirstTarget(ev.target.value)}
                  />
                </div>
                <button
                  className="btn btn-primary btn-block"
                  type="submit"
                  disabled={objectiveBusy || !firstObjective.trim()}
                >
                  {objectiveBusy ? "Recording…" : "Record objective → Company OS"}
                </button>
              </form>
            </section>
          </div>

          {err && <p className="onboard-err">{err}</p>}

          {says.footer && (
            <p className="step-body" style={{ marginTop: 16 }}>
              {says.footer}
            </p>
          )}

          <div className="onboard-foot-actions">
            <button
              type="button"
              className={canForm ? "btn btn-primary btn-block" : "btn btn-secondary btn-block"}
              data-skip={canForm ? undefined : "shadow"}
              /* Left as it was on purpose: this button's two labels name two
               * different destinations, and "Enter shadow mode" has always meant
               * the OS home rather than the objectives view. Only the paths that
               * land AFTER recording an objective needed the shadow flag. */
              onClick={() => navigate(canForm ? FIRST_OBJECTIVE_PATH : "/os?shadow=1")}
            >
              {canForm ? "Continue to Company OS · first Objective" : "Look around without a machine — not Continue"}
            </button>
            <div className="onboard-actions">
              <Link className="btn btn-secondary" to="/settings#connections">Connections</Link>
              <Link className="btn btn-secondary" to="/formation">Hire later (optional)</Link>
            </div>
          </div>
            </>
          )}
        </div>
      </main>
    </div>
  );
}
