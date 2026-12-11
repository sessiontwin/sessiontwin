/**
 * The static site's link to the Base44 plane — REFUSED since 2026-09-17.
 *
 * Until then `connect()` dynamically imported the @base44/sdk module from a
 * third-party CDN on every call, and the landing called it on every visit, so every stranger
 * who opened / made a request to a third-party CDN for the SDK of a plane this
 * product has left (the retired Base44 plane; the SPA's login is `/login`,
 * not app.base44.com).
 *
 * Decision #3 in docs/open/DECISIONS-2026-09-06.md asked whether any visitor
 * was still served by that path. The repository answers: no test, no doc and
 * no route names one. So this module no longer loads anything. It answers
 * every caller with `mode: "demo"` and a NAMED reason, the same shape callers
 * already handled when the CDN was unreachable — which is what the refusal
 * replaces, not a new failure mode.
 *
 * The constants stay exported: bin/judge-check.js reads APP_ID from this file
 * to address the legacy plane's public exhibit, and that check is not this
 * change's to break.
 */

export const APP_ID = "6a67eb677d268c9b2fc9b23e";
export const AUTH_HOST = "https://app.base44.com";
export const API_HOST = "https://base44.app";

export const REFUSAL =
  "refused: the Base44 plane is superseded — web/connect.js no longer loads its SDK " +
  "(docs/open/landing-still-loads-the-abandoned-sdk.md)";

/** Absolute URL back into this site after auth. Kept for the legacy helpers below. */
export function returnUrl(pathAndQuery) {
  return new URL(pathAndQuery || "/app", window.location.href).toString();
}

/** Where the legacy plane's hosted login lived. Nothing on this site links to it. */
export function platformLoginUrl(nextPath) {
  const from = returnUrl(nextPath);
  return `${AUTH_HOST}/login?from_url=${encodeURIComponent(from)}&app_id=${APP_ID}`;
}

/**
 * Never loads a client. Never touches the network.
 *
 * @returns {Promise<{mode: "demo", client: null, login: null, why: string}>}
 */
export async function connect() {
  return { mode: "demo", client: null, login: null, why: REFUSAL };
}
