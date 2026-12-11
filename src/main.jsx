import { Component, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import App from "./App.jsx";
import { initPwa } from "./lib/pwa.js";
import "./styles/fonts.css";
/* shell.css / app.css load only on product pages — global shell .brand rules
   would break the original landing logo. */

/* Nested shells are served as /login/index.html (Base44 has no _redirects).
   Strip that suffix so React Router still matches /login. */
(function normalizeSpaShellPath() {
  const { pathname, search, hash } = window.location;
  if (!/\/index\.html$/i.test(pathname)) return;
  const clean = pathname.replace(/\/index\.html$/i, "") || "/";
  window.history.replaceState(null, "", clean + search + hash);
})();

/* Home-screen install. Registers the app-shell worker on production builds and
   removes any leftover worker in dev, so dev never serves a stale bundle. It
   caches build output only — never company state. Failure is swallowed inside
   initPwa(); the app must render whether or not this succeeds. */
initPwa();

/**
 * The last error the page saw outside React's render path.
 *
 * A rejected promise or a listener throw does not reach an error boundary, and
 * nothing else in this SPA was listening — the only trace was a devtools
 * console the founder does not have open. Kept so the crash panel below can
 * quote something a human can repeat back to us.
 */
const runtimeErrors = [];
function recordRuntimeError(where, err) {
  const text = err && err.stack ? String(err.stack) : String(err?.message || err || "");
  runtimeErrors.push(`${where}: ${text}`.slice(0, 2000));
  if (runtimeErrors.length > 5) runtimeErrors.shift();
}
window.addEventListener("error", (e) => recordRuntimeError("error", e?.error || e?.message));
window.addEventListener("unhandledrejection", (e) => recordRuntimeError("unhandledrejection", e?.reason));

/**
 * ONE RENDER THROW USED TO BLANK THE WHOLE PRODUCT.
 *
 * React unmounts the entire tree when a render throws and no boundary catches
 * it. There was no boundary at any level, so any unexpected shape in a
 * snapshot row — every /os view maps over server-supplied arrays and reads
 * nested fields off them — replaced the founder's company with a white page:
 * no message, no retry, and no artifact anyone could act on.
 *
 * This panel is deliberately plain and deliberately unhelpful about causes it
 * does not know. §38: it says what happened and what was NOT decided, quotes
 * the error verbatim so it can be repeated back to us, and offers the one
 * action that is honestly available.
 */
class RootErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    recordRuntimeError("render", error);
    if (info?.componentStack) runtimeErrors.push(String(info.componentStack).slice(0, 2000));
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const detail = [String(error?.stack || error?.message || error), ...runtimeErrors]
      .filter(Boolean)
      .join("\n\n");
    return (
      <div role="alert" style={{ padding: "32px 24px", maxWidth: 720, margin: "0 auto", lineHeight: 1.5 }}>
        <h1 style={{ fontSize: 20, margin: "0 0 8px" }}>This screen stopped.</h1>
        <p style={{ margin: "0 0 16px" }}>
          The page hit an error it could not render past. Nothing was changed by this,
          and nothing here is a statement about your company — the screen never finished
          reading it.
        </p>
        <button type="button" onClick={() => window.location.reload()}>
          Reload
        </button>
        <p style={{ margin: "16px 0 4px", fontSize: 12, opacity: 0.7 }}>
          Send us this, verbatim:
        </p>
        <pre style={{ whiteSpace: "pre-wrap", fontSize: 11, overflowX: "auto" }}>{detail}</pre>
      </div>
    );
  }
}

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <RootErrorBoundary>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </RootErrorBoundary>
  </StrictMode>,
);
