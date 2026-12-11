import { devBypassEnabled } from "./dev-bypass.js";
import { localLiveAllowed } from "./local-live.js";
import {
  createSupabaseOsClient,
  createSupabaseAuthOsClient,
  supabaseOsConfigured,
  supabaseProjectConfigured,
  supabaseFunctionsBase,
  authDidNotAnswer,
} from "./supabase-os-client.js";

export const APP_ID = "6a67eb677d268c9b2fc9b23e";
export const AUTH_HOST = "https://app.base44.com";
export const API_HOST = "https://base44.app";

/** Why `connect()` answers demo when Supabase is not configured. */
export const REFUSAL =
  "refused: this build talks to the Supabase control plane, and it is not configured here. "
  + "The Base44 plane is superseded and this app no longer loads its SDK "
  + "(docs/open/landing-still-loads-the-abandoned-sdk.md). Set the Supabase project "
  + "variables, or sign in on a deploy that has them.";

/** Vite dev server (localhost / 127.0.0.1). */
export function isLocalDev() {
  if (typeof window === "undefined") return false;
  const h = window.location.hostname;
  return h === "localhost" || h === "127.0.0.1";
}

/**
 * May /login offer "Dev: paste access token"? Only on a developer's dev server:
 * `dev` is import.meta.env.DEV (false in every production build, hosted or
 * self-served), `door` is import.meta.env.VITE_STWIN_DEV_TOKEN_DOOR, which
 * vite.config.js leaves empty for the self-host office (scripts/dev-plane.mjs
 * devTokenDoor), and `host` must be this machine. Any other value is "no".
 */
export function devTokenDoorShown({ dev, door, host } = {}) {
  if (dev !== true) return false;
  if (door !== "1") return false;
  return host === "localhost" || host === "127.0.0.1";
}

/**
 * Localhost + Vite DEV + pasted/injected CLI/service bearer (`stsa_` / `stwin_`).
 * Lets founder open `/os` with real Edge data without Supabase Auth login.
 * Never true in production builds.
 */
export function localLiveBearerEnabled() {
  if (typeof window === "undefined") return false;
  if (!import.meta.env.DEV) return false;
  // Only where the injection is on (E1): a service bearer an earlier office
  // left in this browser is not a session in the self-host office.
  if (!localLiveAllowed()) return false;
  if (!isLocalDev()) return false;
  let token = "";
  try {
    token = String(localStorage.getItem("stwin_supabase_bearer") || "").trim();
  } catch {
    return false;
  }
  return token.startsWith("stsa_") || token.startsWith("stwin_");
}


/** Absolute URL back into this site after auth. */
export function returnUrl(pathAndQuery) {
  return new URL(pathAndQuery || "/os", window.location.href).toString();
}

/** Platform login (email/password + Google) when we intentionally leave our page. */
export function platformLoginUrl(nextPath) {
  const from = returnUrl(nextPath);
  return `${AUTH_HOST}/login?from_url=${encodeURIComponent(from)}&app_id=${APP_ID}`;
}

/**
 * @returns {Promise<{mode: "live"|"demo", client: any|null, login: (() => void)|null, why: string, unreachable?: boolean}>}
 */
export async function connect() {
  // `import.meta.env.DEV` is written first on purpose. Vite replaces it with a
  // literal `false` in production, so this whole branch — and the dynamic
  // import inside it — is eliminated and `dev-client.js` (which carries the
  // local demo company) is never emitted as a chunk at all. Testing only
  // `devBypassEnabled()` is not enough: it is an opaque call, so the bundler
  // must keep the chunk around even though the branch can never run.
  // devBypassEnabled() already implies DEV, so this is not a behaviour change.
  if (import.meta.env.DEV && devBypassEnabled()) {
    const { createDevClient } = await import("./dev-client.js");
    const client = createDevClient();
    return {
      mode: "live",
      client,
      login: () => {},
      why: "local preview (auth skipped)",
    };
  }

  // Localhost founder path: service/CLI bearer injected into localStorage
  // (see vite `__local_live`). Takes priority over Auth so /os opens without login.
  if (localLiveBearerEnabled()) {
    try {
      const apiBase =
        (typeof window !== "undefined" && localStorage.getItem("stwin_supabase_api_base")) ||
        supabaseFunctionsBase() ||
        "/functions/v1";
      const client = createSupabaseOsClient({ apiBase: String(apiBase).replace(/\/$/, "") });
      const me = await client.auth.me();
      return {
        mode: "live",
        client,
        login: () => {},
        why: `local live bearer as ${me.email}`,
      };
    } catch (e) {
      return {
        mode: "demo",
        client: null,
        login: null,
        why: `local live bearer failed: ${e.message}`,
      };
    }
  }

  // Prefer Supabase Auth when the Vite project is pointed at the control plane.
  if (supabaseProjectConfigured()) {
    try {
      const client = createSupabaseAuthOsClient();
      const authed = await client.auth.isAuthenticated();
      if (authed) {
        const me = await client.auth.me();
        return {
          mode: "live",
          client,
          login: () => {},
          why: `supabase auth as ${me.email}`,
        };
      }
      return {
        mode: "demo",
        client,
        login: () => {},
        why: "not signed in (supabase)",
      };
    } catch (e) {
      return {
        mode: "demo",
        client: null,
        login: null,
        why: `supabase auth client failed: ${e.message}`,
        /* The server never decided about this browser's session (no answer,
         * or a gateway 5xx): requireAuth must not read that as signed out. */
        unreachable: authDidNotAnswer(e),
      };
    }
  }

  // Legacy: pasted CLI/service bearer talking to Edge.
  if (supabaseOsConfigured()) {
    try {
      const client = createSupabaseOsClient();
      return {
        mode: "live",
        client,
        login: () => {},
        why: `supabase edge as ${(await client.auth.me()).email}`,
      };
    } catch (e) {
      return {
        mode: "demo",
        client: null,
        login: null,
        why: `supabase client failed: ${e.message}`,
      };
    }
  }

  /* THE LAST CALL TO THE SUPERSEDED PLANE, REMOVED 2026-09-17.
   *
   * What stood here built the Base44 SDK and asked base44.app whether anyone
   * was signed in, whenever Supabase was not configured. The landing stopped
   * doing that on the same day (web/connect.js is a refusal with a named
   * reason, docs/open/landing-still-loads-the-abandoned-sdk.md); the app kept
   * doing it, which is why `public/_headers` still had to allow
   * https://base44.app in connect-src — a CSP entry describing a request to a
   * plane nobody operates.
   *
   * A plane that is not configured is not a plane. This says so, by name, and
   * touches no network: `mode: "demo"` is what the caller already handles for
   * "nothing live to talk to", and `why` is the sentence a founder or an
   * engineer reads instead of a silent failure against a dead host. The
   * legacy helpers above (APP_ID, AUTH_HOST, platformLoginUrl) stay exported
   * and unused by this path — base44/ still ships as the retired plane, and
   * deleting its constants is a separate decision from not calling it. */
  return {
    mode: "demo",
    client: null,
    login: null,
    why: REFUSAL,
  };
}
