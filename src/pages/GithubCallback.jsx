import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useEffect, useState } from "react";
import { requireAuth } from "../lib/session.js";
import { invoke } from "../lib/api.js";
import { finishGithubOAuth } from "../lib/os-api.js";
import {
  GITHUB_OAUTH_PENDING_KEY,
  callbackStateRefusal,
  githubAuthorizeError,
  listedReposSentence,
  safeReturnPath,
  saveListedRepos,
  takePendingGithubOAuth,
} from "../lib/github-oauth-picker.js";
import "../styles/shell.css";
import "../styles/app.css";

/* The two ways back from a failed callback (BACKLOG #80, GitHub half). On the
 * Supabase plane the sign-in is started by the repository picker on setup, and
 * the Settings block cannot start it again — so a failure goes back to the
 * door that started it. /settings#git stays for the other plane only. */
const SETTINGS_DOOR = { to: "/settings#git", label: "Back to Settings" };
const setupDoor = (back) => ({ to: back || "/onboarding/setup", label: "Back to setup" });

/**
 * Before the plane is known (the URL already says the sign-in failed, and no
 * sign-in check is made to say so): the door this tab started from. Only the
 * Supabase picker writes a pending sign-in, and only the other plane writes
 * `st_oauth_return`. The pending sign-in is PEEKED, not taken — this branch
 * posts nothing, and under <StrictMode> the second run must read it too.
 */
function doorThisTabStartedFrom() {
  let pending = null;
  let otherPlane = false;
  try {
    const raw = sessionStorage.getItem(GITHUB_OAUTH_PENDING_KEY);
    pending = raw ? JSON.parse(raw) : null;
    otherPlane = Boolean(sessionStorage.getItem("st_oauth_return"));
  } catch { /* no storage: neither door is known to have started it */ }
  if (pending && typeof pending === "object") return setupDoor(safeReturnPath(pending.return_to));
  return otherPlane ? SETTINGS_DOOR : setupDoor();
}

/** The sentence's way back names the same door as the button. */
const AGAIN_ON_SETUP = "press Connect GitHub again on setup.";

export default function GithubCallback() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const code = params.get("code");
  const state = params.get("state");
  const oauthError = params.get("error");
  const [title, setTitle] = useState("Connecting GitHub…");
  const [msg, setMsg] = useState("Finishing GitHub authorization for your workspace.");
  const [pill, setPill] = useState("connecting");
  const [err, setErr] = useState("");
  const [cta, setCta] = useState(null);

  /* The tab says what the heading says — never the success word before the
   * outcome is known. The heading starts neutral and only the success branch
   * sets the success word, so the tab can only claim it on that branch too. */
  useEffect(() => { document.title = `${title} — sessiontwin`; }, [title]);

  useEffect(() => {
    if (oauthError) {
      /* Our sentence, selected by the code — never the URL's own words (F228). */
      const said = githubAuthorizeError(oauthError);
      const door = doorThisTabStartedFrom();
      /* GitHub did not finish, so this attempt connected nothing. */
      setPill("not connected");
      setTitle(said.title);
      setMsg(door === SETTINGS_DOOR
        ? said.sentence
        : `${said.sentence.split(" — ")[0]} — ${AGAIN_ON_SETUP}`);
      setCta(door);
      return;
    }
    if (!code || !state) {
      const door = doorThisTabStartedFrom();
      setPill("not connected");
      setTitle("Missing authorization data");
      setMsg(door === SETTINGS_DOOR
        ? "Return to Settings and connect GitHub again."
        : `Nothing was listed — ${AGAIN_ON_SETUP}`);
      setErr("No code or state in the URL.");
      setCta(door);
      return;
    }

    let cancelled = false;
    /* Known once the sign-in check answers: which plane, and (Supabase) the
     * door the taken pending sign-in came from. */
    let supabase = null;
    let back = "/onboarding/setup";
    (async () => {
      try {
        const { client } = await requireAuth(location.href);
        supabase = client?.platform === "supabase";
        /* Under <StrictMode> (dev) the first run is cleaned up before this
         * resumes: only the run that survives may take the pending sign-in
         * and post the code — the state is single-use on both sides. */
        if (cancelled) return;
        /* THE SUPABASE PLANE (A3). Sign-in here only LISTS repositories for
         * the picker: the plane exchanges the code, lists, revokes the token
         * and keeps nothing. This tab first checks that GitHub came back with
         * the state it sent; the plane then checks it was minted for this
         * owner, in the last ten minutes, and never used. */
        if (client?.platform === "supabase") {
          const pending = takePendingGithubOAuth();
          const refusal = callbackStateRefusal(pending, state);
          back = pending?.returnTo || "/onboarding/setup";
          if (refusal) {
            if (cancelled) return;
            setPill("not connected");
            setTitle("Could not finish GitHub sign-in");
            setMsg("Nothing was listed and nothing was saved.");
            setErr(refusal);
            setCta({ to: back, label: "Back to setup" });
            return;
          }
          const res = await finishGithubOAuth(client, pending.workspaceId, { code, state });
          if (cancelled) return;
          if (res?.error) throw new Error(res.error);
          if (!Array.isArray(res?.repos)) {
            throw new Error("The server answered, but not with a list of repositories. Nothing was saved.");
          }
          saveListedRepos(res);
          setPill("listed");
          setTitle("GitHub listed your repositories");
          setMsg(listedReposSentence(res)
            + " Pick one on the next screen — nothing is registered until you do. "
            + (res.grant_revoked === true
              ? "The GitHub sign-in was revoked right after listing — sessiontwin no longer holds the “repo” permission."
              : "The GitHub sign-in was not saved; GitHub did not confirm revoking it. "
                + "You can remove sessiontwin under GitHub → Settings → Applications."));
          const next = back.includes("?") ? `${back}&github=listed` : `${back}?github=listed`;
          setCta({ to: next, label: "Continue" });
          setTimeout(() => {
            if (!cancelled) navigate(next, { replace: true });
          }, 1200);
          return;
        }
        const res = await invoke(client, "github-oauth", {
          action: "callback",
          code,
          state,
        });
        if (cancelled) return;
        if (res?.error) throw new Error(res.error);
        setPill("connected");
        setTitle("GitHub connected");
        setMsg(
          res.hint
            || `Signed in as ${res.connection?.github_login || "GitHub"}. Register a repository next.`,
        );
        const next = sessionStorage.getItem("st_oauth_return") || "/settings#git";
        sessionStorage.removeItem("st_oauth_return");
        setCta({ to: next, label: "Continue" });
        setTimeout(() => {
          if (!cancelled) navigate(next, { replace: true });
        }, 1600);
      } catch (e) {
        if (cancelled || e.message === "redirecting to sign in") return;
        /* The plane is known if the sign-in check answered; otherwise the
         * door this tab started from. */
        const door = supabase === true ? setupDoor(back)
          : supabase === false ? SETTINGS_DOOR
            : doorThisTabStartedFrom();
        setPill("not connected");
        setTitle("Could not connect GitHub");
        setMsg(door === SETTINGS_DOOR
          ? "Try again from Settings. If this persists, revoke SessionTwin under GitHub → Settings → Applications."
          : `Nothing reached the repository picker — ${AGAIN_ON_SETUP} If this persists, revoke SessionTwin under GitHub → Settings → Applications.`);
        setErr(e.message);
        setCta(door);
      }
    })();
    return () => { cancelled = true; };
  }, [code, state, oauthError, navigate]);

  return (
    <>
      <header className="shell-header">
        <Link className="brand" to="/os">sessiontwin</Link>
      </header>
      <div className="wrap">
        <div className="card" style={{ textAlign: "center", maxWidth: 480, margin: "40px auto" }}>
          <span className={`pill${pill === "connected" ? " pro" : ""}`}>{pill}</span>
          <h1>{title}</h1>
          <p className="lead">{msg}</p>
          {cta && <Link className="btn btn-primary" to={cta.to}>{cta.label}</Link>}
          {err && <p className="err">{err}</p>}
        </div>
      </div>
    </>
  );
}
