/**
 * The dev-bypass gate, alone, with no imports.
 *
 * Why this is its own file: production pages (OnboardingSetup, Settings) need
 * to ask "are we in the local demo?". They used to import this from
 * `dev-client.js`, which pulls in `dev-state.js` and a dozen `base44/shared/*`
 * modules. Rollup dropped the dead *calls*, but the demo cast's string
 * literals still landed in the production bundle — a 2026-08-16 audit found
 * "Sarah, Senior Backend Engineer" inside dist/assets/index-*.js on a build
 * meant to contain no fabricated staff at all.
 *
 * The gate itself is what production needs; the demo store is not. Keeping
 * them in separate modules means a production entry point never references
 * the cast, so it cannot be bundled. `dev-client.js` re-exports this, so
 * local-preview callers are unchanged.
 *
 * Guard order matters: `import.meta.env.DEV` is statically replaced with
 * `false` by `vite build`, so this whole body folds to `return false` and the
 * `?demo=1` branch never reaches production.
 */
/**
 * Which fixture the local preview serves. `?demo=1` is the SIMULATED sample
 * company (Northstar Labs, the vision cast); `?demo=empty` is a company with
 * nobody hired, nothing queued, no Mac linked — the founder's own empty
 * states, which the sample fixture can never show (the 2026-09-17 audit §2.8).
 * `null` outside the dev bypass. Reads the URL only; carries no cast.
 *
 * @returns {"sample"|"empty"|null}
 */
export function devFixtureMode() {
  // Node has no import.meta.env at all; the tests that build the dev client
  // there pass `empty` explicitly and must not trip over the DEV read.
  if (typeof window === "undefined" || !import.meta.env?.DEV) return null;
  if (!devBypassEnabled()) return null;
  // The mode outlives the query: /os bounces an unlinked company to
  // /onboarding/setup with a bare path, and the empty company must still be
  // the empty company there — otherwise the bounce silently lands on the
  // sample cast (measured: "Northstar Labs" on setup after ?demo=empty).
  // sessionStorage is per tab; ?demo=1 or ?demo=empty always wins.
  try {
    const asked = new URLSearchParams(window.location.search).get("demo");
    const mode = asked === "empty" ? "empty" : asked === "1" ? "sample" : null;
    if (mode) {
      try { sessionStorage.setItem(FIXTURE_MODE_KEY, mode); } catch { /* private */ }
      return mode;
    }
    const remembered = sessionStorage.getItem(FIXTURE_MODE_KEY);
    if (remembered === "empty") return "empty";
  } catch { /* ignore */ }
  return "sample";
}
const FIXTURE_MODE_KEY = "stwin_dev_fixture_mode";

export function devBypassEnabled() {
  if (!import.meta.env.DEV || typeof window === "undefined") return false;
  // When Vite points at the Supabase control plane, prefer live Auth over the
  // local demo cast — otherwise /os on localhost can never run a real D1.
  // Force demo with ?demo=1 (or ?demo=empty) even when project env is set.
  try {
    const demo = new URLSearchParams(window.location.search).get("demo");
    if (demo === "1" || demo === "empty") {
      return true;
    }
  } catch { /* ignore */ }
  const url = String(import.meta.env?.VITE_SUPABASE_URL || "").trim();
  const anon = String(import.meta.env?.VITE_SUPABASE_ANON_KEY || "").trim();
  if (url && anon) return false;
  const h = window.location.hostname;
  return h === "localhost" || h === "127.0.0.1";
}
