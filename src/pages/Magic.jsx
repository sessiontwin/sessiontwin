import { Link, useSearchParams } from "react-router-dom";
import { useEffect } from "react";
import { safeNext } from "../lib/safe-url.js";
import { founderAuthNext } from "../lib/founder-home.js";
import "../styles/shell.css";
import "../styles/app.css";

/**
 * /magic — THE LANDING FOR A SIGN-IN LINK NO LIVE PLANE MINTS ANY MORE.
 *
 * This page used to confirm a click and then call `auth-link` (action
 * `consume`). `auth-link` is a Base44 edge function; the Supabase control
 * plane has no such function (supabase/functions/ has none), and since
 * 2026-09-17 `connect()` never builds a Base44 client — so the button could
 * only ever fail, after asking the visitor to trust it (security audit
 * 2026-11-13, SEC-39). Supabase Auth returns its session to /login in the URL
 * fragment and never routes here.
 *
 * The route stays so an old link lands on a sentence instead of a 404; the page
 * calls nothing — no plane, no auth client — and reads `?token` only to say
 * whether the visitor arrived with one.
 */
export const MAGIC_NOT_AVAILABLE =
  "This sign-in link is from a sign-in system SessionTwin no longer runs, so it cannot sign you in. Request a new link from Sign in.";

export default function Magic() {
  const [params] = useSearchParams();
  const hadToken = Boolean(params.get("token"));
  const next = founderAuthNext(params.get("next"), safeNext);

  useEffect(() => {
    document.title = "Sign-in link not available — sessiontwin";
  }, []);

  return (
    <>
      <header className="shell-header">
        <Link className="brand" to="/">sessiontwin</Link>
      </header>
      <main style={{ maxWidth: 420, margin: "48px auto", padding: "0 20px" }}>
        <div className="card">
          <h1>This link cannot sign you in</h1>
          <p className="lead">{MAGIC_NOT_AVAILABLE}</p>
          {!hadToken && <p className="err">This link is missing a token as well.</p>}
          <p style={{ marginTop: 16 }}>
            <Link className="btn btn-primary" to={`/login?next=${encodeURIComponent(next)}`}>Go to sign in</Link>
          </p>
        </div>
      </main>
    </>
  );
}
