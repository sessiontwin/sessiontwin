import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useEffect, useState } from "react";
import { requireAuth, getWorkspaceId } from "../lib/session.js";
import { confirmCheckout } from "../lib/os-api.js";
import { billingFailureCopy } from "../lib/billing-failure-copy.js";
import "../styles/shell.css";
import "../styles/app.css";

export default function BillingSuccess() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const sessionId = params.get("session_id");
  const workspaceId = params.get("workspace_id") || getWorkspaceId();
  const [title, setTitle] = useState("Confirming payment…");
  const [msg, setMsg] = useState("One moment — we're activating Pro for your workspace.");
  const [pill, setPill] = useState("confirming");
  const [err, setErr] = useState("");
  const [cta, setCta] = useState(null);

  /* The tab says what the heading says — never the success word before the
   * outcome is known. The heading starts neutral and only the success branch
   * sets the success word, so the tab can only claim it on that branch too. */
  useEffect(() => { document.title = `${title} — sessiontwin`; }, [title]);

  useEffect(() => {
    if (!sessionId) {
      setPill("unknown");
      setTitle("Missing payment reference");
      setMsg("Return to Settings and try checkout again.");
      setErr("No session_id in the URL.");
      return;
    }
    if (!workspaceId) {
      navigate(`/login?next=${encodeURIComponent("/billing-success" + location.search)}`, { replace: true });
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const { client } = await requireAuth(location.href);
        // A 409 session_already_redeemed over a pro plan is the webhook having
        // won the race, and resolves here as Pro (audit F102).
        await confirmCheckout(client, workspaceId, sessionId);
        if (cancelled) return;
        setPill("pro");
        setTitle("You're on Pro");
        // Legal audit L-20 (2026-11-13): the verifier runs the project's own
        // tests on the computer that ran the work and was escaped 2026-08-25,
        // so "independent" overstated it. Same limit as legal/security.html.
        setMsg("Pro plan active this month. Started runs are metered; a run is called verified only on the verifier's recorded verdict, never on the worker's own report. The verifier runs the project's own tests on the computer that ran the work, so a verified run is only as honest as those tests. Model usage still bills to your Anthropic account — we keep the evidence.");
        setCta({ to: "/os", label: "Open Company OS" });
      } catch (e) {
        if (cancelled || e.message === "redirecting to sign in") return;
        // Worded from what the plane answered (billing-failure-copy.js): no
        // webhook "in a few seconds" is promised, and where a later Stripe
        // event could still move the plan the page says UNKNOWN, not never.
        const copy = billingFailureCopy(e, sessionId);
        setPill(copy.pill);
        setTitle(copy.title);
        setMsg(copy.message);
        setErr(e?.message || "");
        setCta({ to: "/settings", label: "Check Settings" });
      }
    })();
    return () => { cancelled = true; };
  }, [sessionId, workspaceId, navigate]);

  return (
    <>
      <header className="shell-header">
        <Link className="brand" to="/os">sessiontwin</Link>
      </header>
      <div className="wrap">
        <div className="card" style={{ textAlign: "center", maxWidth: 480, margin: "40px auto" }}>
          <span className={`pill${pill === "pro" ? " pro" : ""}`}>{pill}</span>
          <h1>{title}</h1>
          <p className="lead">{msg}</p>
          {cta && <Link className="btn btn-primary" to={cta.to}>{cta.label}</Link>}
          {err && <p className="err">{err}</p>}
        </div>
      </div>
    </>
  );
}
