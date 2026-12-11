/**
 * Same-origin path redirect for auth flows (Deno + browser-safe logic).
 * Rejects protocol-relative URLs (//evil.com), absolute URLs, and ..
 *
 * D2.2 — Company OS is the only home. Legacy /app and /dashboard bookmarks
 * (and bare "dashboard" / "app" from older landing CTAs) resolve to /os here,
 * so post-auth never lands on a second product for one hop.
 */

export function safeNextPath(raw, fallback = "/os") {
  if (raw == null || raw === "") return fallback;
  let s = String(raw).trim();
  s = s.replace(/\.html(?=($|[?#]))/g, "");
  if (s === "dashboard" || s === "./dashboard") s = "/dashboard";
  if (s === "app" || s === "./app") s = "/app";
  // Reject traversal before URL resolution normalizes it away (e.g. ../x → /x).
  if (s.includes("..")) return fallback;

  try {
    const base = "https://safe.invalid";
    const u = new URL(s, `${base}/`);
    // //evil.com and https://… leave our dummy origin
    if (u.origin !== base) return fallback;
    if (u.username || u.password) return fallback;
    let path = u.pathname + u.search + u.hash;
    if (path.includes("..")) return fallback;
    if (path === "/index" || path.startsWith("/index?") || path.startsWith("/index#")) {
      path = path.replace(/^\/index/, "") || "/";
    }
    // Dot-segment removal can leave a pathname that STARTS WITH "//"
    // ("/.//evil.com" -> "//evil.com"), which location.assign() treats as
    // scheme-relative. Same post-resolution check as web/safe-url.js.
    if (!path.startsWith("/") || path.startsWith("//")) return fallback;
    path = path.slice(0, 500) || fallback;
    return remapLegacyHome(path) || path;
  } catch {
    return fallback;
  }
}

/**
 * @param {string} path pathname + search + hash
 * @returns {string|null} /os destination, or null if not a legacy home
 */
function remapLegacyHome(path) {
  const qAt = path.indexOf("?");
  const hAt = path.indexOf("#");
  let end = path.length;
  if (qAt >= 0) end = Math.min(end, qAt);
  if (hAt >= 0) end = Math.min(end, hAt);
  const bare = path.slice(0, end) || "/";
  if (bare !== "/app" && bare !== "/dashboard") return null;
  if (bare === "/app" && qAt >= 0) {
    const search = path.slice(qAt + 1, hAt >= 0 ? hAt : undefined);
    const params = new URLSearchParams(search);
    const mission = String(params.get("mission") || "").trim();
    if (mission) {
      const hash = hAt >= 0 ? path.slice(hAt) : "";
      return `/os?view=missions&id=${encodeURIComponent(mission.slice(0, 200))}${hash}`;
    }
  }
  const hash = hAt >= 0 ? path.slice(hAt) : "";
  return `/os${hash}`;
}
