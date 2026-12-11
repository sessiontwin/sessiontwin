/** Trusted origins for Company OS host ↔ vision iframe messaging. */
export function isTrustedOsMessage(
  ev,
  expectedSource,
  {
    origin = typeof location !== "undefined" ? location.origin : "",
    sourceWindow = null,
  } = {},
) {
  if (!ev || !ev.data) return false;
  if (origin && ev.origin !== origin) return false;
  // Fail closed: without a bound iframe window, same-origin strangers can forge.
  if (!sourceWindow) return false;
  if (ev.source !== sourceWindow) return false;
  return ev.data.source === expectedSource;
}

/**
 * The exact origin to post to. There is no `"*"` fallback (security audit
 * 2026-11-13, SEC-39): with no origin known, a message to `"*"` goes to
 * whatever document the target window holds by then. Refused loudly instead.
 */
export function osPostTargetOrigin(origin = typeof location !== "undefined" ? location.origin : "") {
  const o = String(origin || "").trim();
  if (!o || o === "*") throw new Error("osPostTargetOrigin: no exact target origin — refusing to post to \"*\"");
  return o;
}
