/**
 * MAY THIS BROWSER BE BOUNCED TO `/__local_live`, OR USE A BEARER IT LEFT? (E1)
 *
 * Only on a dev server that opted into the injection (scripts/dev-plane.mjs (localLiveInject):
 * SESSIONTWIN_LOCAL_LIVE=1, and never the office `npm run selfhost` starts).
 * vite.config.js defines `import.meta.env.VITE_STWIN_LOCAL_LIVE` from that same
 * decision. Everywhere else — the self-host office, a plain `npm run dev`, every
 * production build — a signed-out `/os` goes to /login, and a service bearer an
 * earlier office left in localStorage is not used.
 *
 * Written so a production build folds it to `false` (DEV is a literal there)
 * and so node, where `import.meta.env` does not exist, answers false instead of
 * throwing.
 */
export function localLiveAllowed() {
  const env = import.meta.env;
  if (!env || !env.DEV) return false;
  return import.meta.env.VITE_STWIN_LOCAL_LIVE === "1";
}
