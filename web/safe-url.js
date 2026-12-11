/** Same-origin redirect target — blocks open redirects; strips legacy .html. */
export function safeNext(raw, fallback = "/os") {
  if (raw == null || raw === "") return fallback;
  let s = String(raw).trim();
  // Protocol-relative always inherits attacker host — never allow.
  if (s.startsWith("//")) return fallback;
  if (s.includes("..")) return fallback;

  try {
    // Absolute same-origin URLs (e.g. requireAuth(location.href)) are OK —
    // we collapse them to path+search+hash. Cross-origin absolute URLs fall back.
    const u = new URL(s, location.href);
    if (u.origin !== location.origin) return fallback;
    if (u.username || u.password) return fallback;
    let path = u.pathname + u.search + u.hash;
    path = path.replace(/\.html(?=($|[?#]))/g, "");
    if (path.includes("..")) return fallback;
    if (path === "/index" || path.startsWith("/index?") || path.startsWith("/index#")) {
      path = path.replace(/^\/index/, "") || "/";
    }
    if (path === "/dashboard" || path.startsWith("/dashboard?") || path.startsWith("/dashboard#")) {
      /* keep */
    } else if (path === "/app" || path.startsWith("/app?") || path.startsWith("/app#")) {
      /* keep */
    }
    // The origin check runs on the parsed URL, which really is same-origin, but
    // dot-segment removal can leave a pathname that STARTS WITH "//" —
    // "/.//evil.com" and "/%2e//evil.com" both resolve to "//evil.com", which
    // `location.assign()` treats as scheme-relative. Same post-resolution check
    // as public/sw.js sameOriginPath and the site gate's safeNext.
    if (!path.startsWith("/") || path.startsWith("//")) return fallback;
    return path.slice(0, 500) || fallback;
  } catch {
    return fallback;
  }
}
