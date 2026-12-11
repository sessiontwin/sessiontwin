import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { requireAuth, getWorkspaceId } from "../lib/session.js";
import { invoke } from "../lib/api.js";
import { approvalWorkspace, requesterSentence } from "../lib/approve-mac.js";
import "../styles/settings.css";

/**
 * CONNECT A MAC BY THE CODE ON ITS SCREEN.
 *
 * `morning connect` on the Mac prints a code and this page's address
 * (`/settings?pair=<code>`). The user opens it signed in and TYPES the code them
 * machine shows; the page asks the plane
 * which machine is waiting under that code, shows what approving grants — the
 * sentences come from the plane (`DEVICE_CODE_GRANT`), not from this file —
 * and sends their decision. Only the company's owner is offered the buttons, and
 * the plane refuses everyone else regardless (owner-only, browser only).
 *
 * WHAT THIS PAGE DOES NOT SAY: that the Mac is connected. Approving hands
 * nothing over by itself; the Mac collects its credential on its next check,
 * and only if `morning connect` is still running there. So the page says
 * "approved" and tells them how to check the Mac — never "connected".
 *
 * THE LINK DOES NOT CARRY THE CODE IN (security audit 2026-11-13, SEC-12).
 * The `pair` value used to pre-fill the field, so a link anyone can mail them —
 * with a code THEIR machine is waiting under — was one "Check code", one
 * "Approve" from handing them the company's machine credential. The `pair`
 * parameter now only opens this page; the field starts empty, and the code
 * must be read off their own machine's screen.
 *
 * Served on /settings (an existing SPA shell on every host) and chosen by the
 * `pair` query parameter in App.jsx, so no new static route was needed.
 */
/* The plane's word for a code the user already approved or denied (F175). Its
 * sentence says which and when; the waiting card — both buttons — goes, so a
 * second press after a lost answer cannot look like a fresh choice. */
const DECIDED = "device_code_already_decided";

export default function ApproveMac() {
  const [client, setClient] = useState(null);
  const [me, setMe] = useState("");
  const [target, setTarget] = useState(undefined); // undefined: not read yet; null: owns none
  /* Empty on purpose: never pre-filled from the URL (SEC-12). */
  const [code, setCode] = useState("");
  const [waiting, setWaiting] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [done, setDone] = useState(null);

  useEffect(() => {
    document.title = "Connect a machine — sessiontwin";
    let cancelled = false;
    (async () => {
      try {
        const auth = await requireAuth(location.pathname + location.search);
        if (cancelled) return;
        setClient(auth.client);
        const email = String(auth.me?.email || "");
        setMe(email);
        const listRes = await invoke(auth.client, "workspace", { action: "list" });
        if (cancelled) return;
        setTarget(approvalWorkspace(listRes?.workspaces || [], email, getWorkspaceId()));
      } catch (e) {
        if (!cancelled) setErr(e?.message || "Could not read your companies.");
      }
    })();
    return () => { cancelled = true; };
  }, []);

  async function lookUp(e) {
    e?.preventDefault?.();
    if (!client || !target || busy) return;
    setBusy(true);
    setErr("");
    setWaiting(null);
    setDone(null);
    try {
      const res = await invoke(client, "workspace", {
        action: "device_code_lookup",
        workspace_id: target.id,
        user_code: code,
      });
      if (res?.error) throw new Error(res.error);
      setWaiting(res);
    } catch (ex) {
      setErr(ex.message || "That code could not be checked.");
    } finally {
      setBusy(false);
    }
  }

  async function decide(approve) {
    if (!client || !target || !waiting || busy) return;
    setBusy(true);
    setErr("");
    try {
      const res = await invoke(client, "workspace", {
        action: approve ? "device_code_approve" : "device_code_deny",
        workspace_id: target.id,
        user_code: waiting.user_code,
      });
      if (res?.error) throw new Error(res.error);
      setDone(res);
      setWaiting(null);
    } catch (ex) {
      if (ex?.data?.reason === DECIDED) setWaiting(null);
      setErr(ex.message || "The decision was not recorded.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="settings-app">
      <div className="settings-card" style={{ maxWidth: 620, margin: "32px auto" }}>
        <div className="settings-row">
          <div>
            <h3>Connect a machine</h3>
            <p>
              On the machine, <code>morning connect</code> printed a code of eight letters.
              Type the code shown on your own machine&apos;s screen — a link cannot fill it in for you.
              If no machine of yours is showing a code, close this page.
            </p>
          </div>
        </div>

        {target === undefined && !err && <p className="settings-row">Reading your companies…</p>}

        {target === null && (
          <p className="settings-row">
            Only a company&apos;s owner can connect a machine to it, and {me || "this account"} owns no company.
            Ask the owner to open this page.
          </p>
        )}

        {target && !done && (
          <form className="settings-row" onSubmit={lookUp}>
            <div style={{ width: "100%" }}>
              <label htmlFor="pair-code" style={{ display: "block", marginBottom: 6 }}>
                Code from the machine — for <strong>{target.name || "your company"}</strong>
              </label>
              <input
                id="pair-code"
                type="text"
                value={code}
                onChange={(e) => { setCode(e.target.value); setWaiting(null); setErr(""); }}
                placeholder="BCDF-GHJK"
                autoComplete="off"
                spellCheck={false}
                style={{ width: "100%", maxWidth: 220, fontFamily: "var(--mono)", letterSpacing: "0.08em" }}
              />
              <div className="settings-actions" style={{ marginTop: 10 }}>
                <button type="submit" className="btn btn-secondary" disabled={busy || !code.trim()}>
                  Check code
                </button>
              </div>
            </div>
          </form>
        )}

        {waiting && (
          <div className="settings-row" data-pairing-waiting>
            <div style={{ width: "100%" }}>
              <p>
                A machine calling itself <strong>{waiting.machine_label || "(no name given)"}</strong> is
                waiting under code <code>{waiting.user_code}</code>
                {waiting.requested_at ? <>, asked at {new Date(waiting.requested_at).toLocaleTimeString()}</> : null}
                {waiting.expires_at ? <> — the code expires at {new Date(waiting.expires_at).toLocaleTimeString()}</> : null}.
              </p>
              {requesterSentence(waiting.requester) ? (
                <p data-pairing-requester>
                  {requesterSentence(waiting.requester)} — as the request reported it.
                  If that is not where you are, or not the machine you just used, press Deny.
                </p>
              ) : null}
              {waiting.company ? (
                <p data-pairing-company>
                  Approving connects it to <strong>{waiting.company}</strong>.
                </p>
              ) : null}
              <p style={{ color: "var(--muted)", fontSize: 13 }}>
                That name is what the machine reported about itself; anyone can name a machine anything.
                If you did not run <code>morning connect</code> yourself a moment ago, press Deny.
              </p>
              <p style={{ marginTop: 12, fontWeight: 600 }}>What approving grants</p>
              <ul data-pairing-grants>
                {(waiting.grants || []).map((line) => <li key={line}>{line}</li>)}
              </ul>
              <div className="settings-actions" style={{ marginTop: 12 }}>
                <button type="button" className="btn btn-primary" disabled={busy} onClick={() => decide(true)}>
                  Approve this machine
                </button>
                <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => decide(false)}>
                  Deny
                </button>
              </div>
            </div>
          </div>
        )}

        {done && (
          <div className="settings-row" data-pairing-decided={done.decision}>
            <div>
              {/* The plane's own sentence. "Approved" is not "connected": the
                * Mac collects its credential on its next check. */}
              <p className="ok-msg">{done.note}</p>
              {done.decision === "approved" && (
                <p>
                  On the machine, <code>morning connect</code> says when it has the credential.
                  Then run <code>morning doctor</code> there to check the link.
                </p>
              )}
            </div>
          </div>
        )}

        {err && <p className="err settings-row">{err}</p>}

        <p className="settings-row" style={{ fontSize: 13 }}>
          <Link to="/settings#connections">Settings → Connections</Link> shows whether a machine is linked and can cut it off.
        </p>
      </div>
    </main>
  );
}
