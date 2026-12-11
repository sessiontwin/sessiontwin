import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useEffect, useState } from "react";
import { requireAuth } from "../lib/session.js";
import { invoke } from "../lib/api.js";
import { connect } from "../lib/connect.js";
import { gmailAuthorizeError } from "../lib/gmail-oauth-error.js";
import "../styles/shell.css";
import "../styles/app.css";

export const GMAIL_NOT_ON_THIS_PLANE_TITLE = "Gmail is not connected here";

export default function GmailCallback() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const code = params.get("code");
  const state = params.get("state");
  const oauthError = params.get("error");
  const [title, setTitle] = useState("Connecting Gmail…");
  const [msg, setMsg] = useState("Finishing Google authorization for your workspace.");
  const [pill, setPill] = useState("connecting");
  const [err, setErr] = useState("");
  const [cta, setCta] = useState(null);

  /* The tab says what the heading says — never the success word before the
   * outcome is known. The heading starts neutral and only the success branch
   * sets the success word, so the tab can only claim it on that branch too. */
  useEffect(() => { document.title = `${title} — sessiontwin`; }, [title]);

  useEffect(() => {
    if (oauthError) {
      /* Our sentence, selected by the code — never the URL's own words (the
       * Gmail half of F228). Said at once without a retry door; the door is
       * added once the plane is known, read the way Settings and
       * OnboardingSetup read it: on Supabase, Gmail sign-in is not there. */
      let gone = false;
      const select = (plane) => gmailAuthorizeError(oauthError, plane);
      const said = select({});
      /* Google did not finish, so this attempt connected nothing — the pill
       * says so instead of "connecting" (BACKLOG #80). */
      setPill("not connected");
      setTitle(said.title);
      setMsg(said.sentence);
      setCta({ to: "/settings#mail", label: "Back to Settings" });
      connect()
        .then((link) => {
          /* No client (the auth client failed, or this build has no plane)
           * says nothing about the plane: the door-less sentence stands. A
           * client is read the way Settings reads it. */
          if (gone || !link?.client) return;
          const supabase = link.client.platform === "supabase";
          setMsg(select({ supabase }).sentence);
        })
        .catch(() => { /* plane unknown: the door-less sentence stands */ });
      return () => { gone = true; };
    }
    if (!code || !state) {
      setTitle("Missing authorization data");
      setMsg("Return to Settings and connect Gmail again.");
      setErr("No code or state in the URL.");
      setCta({ to: "/settings#mail", label: "Back to Settings" });
      return;
    }

    /* SEC-39 (security audit 2026-11-13): `gmail-oauth` is a Base44 edge
     * function. supabase/functions/ has none, and a production build's
     * connect() never builds a Base44 client, so in a production build this
     * page calls NOTHING with the code — no sign-in check, no plane — and says
     * Gmail sign-in is not on this control plane. Only the dev server's local
     * preview client (src/lib/dev-client.js) still answers `gmail-oauth`, and
     * even there a Supabase client is refused before the call. */
    const notHere = () => {
      setPill("not connected");
      setTitle(GMAIL_NOT_ON_THIS_PLANE_TITLE);
      setMsg("Gmail sign-in is not on this control plane, so this authorization was not used. Customer Ops stays Not staffed.");
      setCta({ to: "/settings#mail", label: "Back to Settings" });
    };
    if (!import.meta.env.DEV) {
      notHere();
      return;
    }

    let cancelled = false;
    (async () => {
      try {
        const { client } = await requireAuth(location.href);
        if (cancelled) return;
        if (client?.platform === "supabase") {
          notHere();
          return;
        }
        const res = await invoke(client, "gmail-oauth", {
          action: "callback",
          code,
          state,
        });
        if (cancelled) return;
        if (res?.error) throw new Error(res.error);
        setPill("connected");
        setTitle("Gmail connected");
        setMsg(
          res.hint
            || `Email Agent will read ${res.connection?.gmail_address || "your inbox"} on founder instruct.`,
        );
        setCta({ to: "/settings#mail", label: "Back to Settings" });
        setTimeout(() => {
          if (!cancelled) navigate("/settings#mail", { replace: true });
        }, 1800);
      } catch (e) {
        if (cancelled || e.message === "redirecting to sign in") return;
        setTitle("Could not connect Gmail");
        setMsg("Try again from Settings. If this persists, revoke SessionTwin in Google Account security.");
        setErr(e.message);
        setCta({ to: "/settings#mail", label: "Back to Settings" });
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
