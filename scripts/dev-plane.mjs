/**
 * WHICH PLANE `npm run dev` FORWARDS /functions/v1 TO — a decision with no
 * side effect, so every branch of it can be watched refusing in a unit test
 * (test/the-dev-proxy-forwards-to-the-project-the-operator-named.test.js and
 * test/a-self-hosted-plane-is-loopback-or-it-is-not-started.test.js).
 *
 * vite.config.js reads the environment and the self-host state file and asks
 * this function what to do. There is NO built-in project: until 2026-10-24
 * the hosted product's own Supabase project was written into vite.config.js
 * as the fallback target, so every clone's dev server sent its edge calls to
 * that one project, whoever ran it.
 *
 * In order, the first that applies:
 *
 *   1. SESSIONTWIN_DEV_PLANE_URL — set by `npm run selfhost` for the office it
 *      starts. It means "the plane on this machine": a loopback http(s) origin
 *      or a THROWN refusal naming the variable. It is never quietly ignored,
 *      because the only reason to set it is to keep calls on this machine.
 *   2. VITE_SUPABASE_URL — the variable the SPA itself reads, from the
 *      environment or the checkout's .env files. An https origin (a hosted
 *      project the operator named), or a loopback origin (a local plane).
 *      Anything else is not used, and the refusal names it.
 *   3. A self-host that is RUNNING here: `.selfhost/plane.json` exists, names a
 *      loopback api_url, and the office process it recorded is alive.
 *      A plane.json whose office is gone is a refusal that says so.
 *   4. Nothing: no proxy, and a refusal naming both variables and the command.
 *
 * Returns { target, secure, source } or { target: null, refusal }.
 */
import { isLoopbackUrl } from "./selfhost/lib.mjs";

const clean = (v) => String(v ?? "").trim().replace(/\/+$/, "");

/** An origin is scheme://host[:port] and nothing after it. */
function isOrigin(v) {
  try {
    const u = new URL(v);
    return (u.protocol === "http:" || u.protocol === "https:") && `${u.protocol}//${u.host}` === v;
  } catch {
    return false;
  }
}

const NOTHING_NAMED =
  "no plane is named: set VITE_SUPABASE_URL (in .env.local, see .env.example) to your Supabase project, " +
  "or run `npm run selfhost` to start one on this machine";

export function devPlaneTarget({ devPlaneUrl, viteSupabaseUrl, selfhostPlane, officeAlive } = {}) {
  const local = clean(devPlaneUrl);
  if (local) {
    if (!isOrigin(local) || !isLoopbackUrl(local)) {
      throw new Error(
        `refusing to start: SESSIONTWIN_DEV_PLANE_URL is ${JSON.stringify(devPlaneUrl)}, which is not a loopback origin on this machine ` +
          "(it is set by `npm run selfhost`; unset it to use VITE_SUPABASE_URL instead)",
      );
    }
    return { target: local, secure: false, source: "SESSIONTWIN_DEV_PLANE_URL" };
  }

  const named = clean(viteSupabaseUrl);
  if (named) {
    if (isOrigin(named) && named.startsWith("https://") && !isLoopbackUrl(named)) {
      return { target: named, secure: true, source: "VITE_SUPABASE_URL" };
    }
    if (isOrigin(named) && isLoopbackUrl(named)) {
      return { target: named, secure: false, source: "VITE_SUPABASE_URL" };
    }
    return {
      target: null,
      refusal: `VITE_SUPABASE_URL is ${JSON.stringify(viteSupabaseUrl)}, which is neither an https origin nor a loopback origin — /functions/v1 is not proxied`,
    };
  }

  if (selfhostPlane) {
    const api = clean(selfhostPlane.api_url);
    if (!isOrigin(api) || !isLoopbackUrl(api)) {
      return {
        target: null,
        refusal: `.selfhost/plane.json names api_url ${JSON.stringify(selfhostPlane.api_url)}, which is not a loopback origin — /functions/v1 is not proxied; run \`npm run selfhost:reset\``,
      };
    }
    if (officeAlive !== true) {
      return {
        target: null,
        refusal: `the self-host on this machine is not running (.selfhost/plane.json is from ${selfhostPlane.started_at || "an earlier start"} and its office process is gone) — run \`npm run selfhost\`, or ${NOTHING_NAMED.replace(/^no plane is named: /, "")}`,
      };
    }
    return { target: api, secure: false, source: ".selfhost/plane.json" };
  }

  return { target: null, refusal: NOTHING_NAMED };
}

/**
 * WHETHER THE DEV SERVER MAY WRITE A SERVICE BEARER INTO A BROWSER (E1).
 *
 * vite.config.js's `/__local_live` reads ~/.morning/sessiontwin-service.env
 * and answers with a page that puts that file's service bearer (`stsa_…`) into
 * the browser's localStorage. Until 2026-10-29 it did so for EVERY request on
 * every dev server, the office `npm run selfhost` starts included — measured
 * that day with a fake bearer in a throwaway HOME: 200, bearer in the body.
 * And src/lib/session.js sent every signed-out `/os` there, so Sign out in the
 * self-host office ended on the operator's service credential (or on a dev-only
 * 503 when the file was absent), never on /login.
 *
 * Decision (2026-10-29, delegated): the self-host office never hands a service
 * credential to a browser, and the injection is something a developer asks
 * for, not something a dev server does by default.
 *
 *   SESSIONTWIN_SELFHOST_OFFICE non-empty → refused, whatever else is set.
 *       `npm run selfhost` sets it for the office (scripts/selfhost/lib.mjs
 *       officeEnv). An operator who exported SESSIONTWIN_LOCAL_LIVE=1 in them
 *       shell does not reopen it.
 *   SESSIONTWIN_LOCAL_LIVE exactly "1"   → allowed (a plain `npm run dev`).
 *   anything else, absent included       → refused. "true", "yes", " 1" do not
 *       opt in: a value that is not the one documented fails closed.
 *
 * One decision, read twice: vite.config.js's middleware serves `/__local_live`
 * only when this says allowed (the plugin is registered on every dev server and
 * refuses inside, 404 naming `why` — a plugin list that varied with the
 * environment split vite's shared dependency cache), and defines `import.meta.env.VITE_STWIN_LOCAL_LIVE` from
 * the same answer, so the SPA bounces a signed-out browser to `/__local_live`
 * only on a server that will serve it — and to /login everywhere else.
 * Guarded by test/the-self-host-door-closes-behind-them.test.js. It lives in
 * this file because vite.config.js already imports it (and the dev-proxy tests
 * copy exactly this file beside the config): a second dev-server decision,
 * not a second module.
 */
export function localLiveInject(env = {}) {
  const selfhost = String(env.SESSIONTWIN_SELFHOST_OFFICE ?? "").trim();
  if (selfhost) {
    return { allowed: false, why: "the self-host office never hands a service credential to a browser (SESSIONTWIN_SELFHOST_OFFICE is set)" };
  }
  if (String(env.SESSIONTWIN_LOCAL_LIVE ?? "") !== "1") {
    return { allowed: false, why: "off unless SESSIONTWIN_LOCAL_LIVE=1 (a plain `npm run dev` that asked for it)" };
  }
  return { allowed: true, why: "SESSIONTWIN_LOCAL_LIVE=1: /__local_live injects ~/.morning/sessiontwin-service.env into this browser" };
}

/**
 * MAY THIS DEV SERVER'S /login OFFER "Dev: paste access token"? (2026-10-29)
 *
 * The stranger walk of 2026-10-29 found the door on the self-host office's
 * login page: that office is vite DEV on localhost, and the door was gated on
 * the hostname alone (src/lib/connect.js isLocalDev). A stranger was offered
 * a developer's tool. Decision (delegated): the door is a developer's, so
 *
 *   SESSIONTWIN_SELFHOST_OFFICE non-empty → not shown (the office
 *       `npm run selfhost` starts; scripts/selfhost/lib.mjs officeEnv);
 *   otherwise                            → shown on a dev server.
 *
 * vite.config.js defines `import.meta.env.VITE_STWIN_DEV_TOKEN_DOOR` from
 * this; src/lib/connect.js devTokenDoorShown() also requires DEV (so no
 * production build, hosted or not, shows it) and a localhost page.
 */
export function devTokenDoor(env = {}) {
  if (String(env.SESSIONTWIN_SELFHOST_OFFICE ?? "").trim()) {
    return { shown: false, why: "the self-host office is not a developer's dev server (SESSIONTWIN_SELFHOST_OFFICE is set)" };
  }
  return { shown: true, why: "a developer's dev server" };
}
