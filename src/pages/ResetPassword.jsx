import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useEffect, useState } from "react";
import { connect } from "../lib/connect.js";
import { safeNext } from "../lib/safe-url.js";
import { founderAuthNext } from "../lib/founder-home.js";
import "../styles/shell.css";
import "../styles/app.css";

function randomPassword() {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Legacy Base44 reset emails still land here. Prefer /magic for SessionTwin links.
 * Like /magic, we do not auto-consume on mount — email scanners burn one-time tokens.
 */
export default function ResetPassword() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const resetToken = params.get("reset_token") || params.get("token") || params.get("resetToken") || "";
  const next = founderAuthNext(
    params.get("next") || sessionStorage.getItem("stwin_magic_next") || "/os",
    safeNext,
  );
  const emailHint = sessionStorage.getItem("stwin_magic_email") || "";
  const [status, setStatus] = useState("");
  const [err, setErr] = useState("");
  const [manual, setManual] = useState(false);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    document.title = "Magic link — sessiontwin";
    if (!resetToken) {
      setStatus("This page completes a magic link from your email.");
      setErr("No token in the URL. Request a new magic link from Sign in.");
      return;
    }
    setReady(true);
    setStatus(emailHint
      ? "Confirm to finish signing in on this device."
      : "Almost there — pick a password to finish signing in.");
    setManual(!emailHint);
  }, [resetToken, emailHint]);

  async function consume() {
    if (!resetToken || busy) return;
    setBusy(true);
    setErr("");
    setStatus("Signing you in…");
    try {
      const link = await connect();
      if (link.mode === "live") {
        navigate(next, { replace: true });
        return;
      }
      if (!link.client) {
        setErr(link.why || "Could not reach the backend");
        setBusy(false);
        return;
      }
      if (!emailHint) {
        setManual(true);
        setStatus("Almost there — pick a password to finish signing in.");
        setBusy(false);
        return;
      }
      const pw = randomPassword();
      await link.client.auth.resetPassword({ resetToken, newPassword: pw });
      await link.client.auth.loginViaEmailPassword(emailHint, pw);
      sessionStorage.removeItem("stwin_magic_email");
      sessionStorage.removeItem("stwin_magic_next");
      navigate(next, { replace: true });
    } catch (e) {
      setErr(e?.response?.data?.message || e?.message || String(e));
      setBusy(false);
    }
  }

  return (
    <>
      <header className="shell-header">
        <Link className="brand" to="/">sessiontwin</Link>
      </header>
      <main style={{ maxWidth: 440, margin: "48px auto", padding: "0 20px" }}>
        <div className="card">
          <h1>Finish signing in</h1>
          <p className="lead">{status || "One click to open your workspace."}</p>
          {ready && !manual && !err && (
            <button type="button" className="btn btn-primary" style={{ width: "100%" }}
              disabled={busy} onClick={consume}>
              {busy ? "Signing in…" : "Continue to SessionTwin"}
            </button>
          )}
          {manual && (
            <>
              <label htmlFor="password">Choose a password</label>
              <input id="password" type="password" autoComplete="new-password" minLength={8}
                value={password} onChange={(ev) => setPassword(ev.target.value)} />
              <button type="button" className="btn btn-primary" style={{ width: "100%" }}
                disabled={busy}
                onClick={async () => {
                  if (password.length < 8) return setErr("Use at least 8 characters");
                  setBusy(true);
                  try {
                    const link = await connect();
                    await link.client.auth.resetPassword({ resetToken, newPassword: password });
                    setStatus("Password updated. Continue on the sign-in page.");
                    navigate(`/login?next=${encodeURIComponent(next)}`);
                  } catch (e) {
                    setErr(e?.message || String(e));
                    setBusy(false);
                  }
                }}>
                Finish sign-in
              </button>
            </>
          )}
          {err && <p className="err">{err}</p>}
          {ready && (
            <p className="mono" style={{ marginTop: 16, color: "var(--muted-foreground)", fontSize: 12 }}>
              We wait for your click so email security scanners cannot burn the link.
            </p>
          )}
        </div>
      </main>
    </>
  );
}
