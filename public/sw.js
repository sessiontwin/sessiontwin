/*
 * SessionTwin service worker — app shell only.
 *
 * WHAT THIS IS FOR: it makes /os installable to a phone home screen. That is
 * the whole job.
 *
 * WHAT THIS IS NOT, and must never quietly become:
 *   - offline capability. There is none. Navigations go to the network and
 *     nothing is served from cache when the network is gone; the browser shows
 *     its own error, which is the truth.
 *   - background sync. Not implemented.
 *   - push / notifications. Not implemented here. (Push is a separate slice and
 *     is not proven; do not add a `push` listener to this file to imply it is.)
 *
 * THE HONESTY BOUND (THE-COMPANY.md §38, docs/NOW.md §3): company state is
 * never cached. A Brief, a Needs You count, a mission status or a health probe
 * replayed from disk is a lie about the company at the moment the founder is
 * looking — and refusing to lie is the product. So everything under
 * `/functions/` and every cross-origin request (Supabase included) is passed
 * straight through, untouched, uncached. `test/an-installed-app-does-not-cache-
 * the-company.test.js` lifts the policy block below and executes it, so this
 * paragraph is not a promise — it is pinned.
 *
 * Only immutable build output is cached: Vite's content-hashed /assets/,
 * /fonts/, /icons/ and the manifest. Content-hashed names mean a cache hit can
 * never be a stale version of a *different* deploy — a new deploy asks for new
 * filenames.
 *
 * Classic (non-module) worker on purpose: module service workers are recent on
 * Safari, and iOS is the platform this exists for.
 */

/* eslint-env serviceworker */

const SHELL_CACHE = "stwin-shell-v1";

/* --- BEGIN cache policy (lifted verbatim and executed by the test) --- */
/**
 * Company state — anything whose answer is only true at the moment it is asked.
 * Cross-origin covers the Supabase project host; `/functions/` covers the Edge
 * functions the SPA proxies to on the same origin.
 * @param {URL} url
 */
function isCompanyState(url) {
  if (url.origin !== self.location.origin) return true;
  return url.pathname === "/functions" || url.pathname.startsWith("/functions/");
}

/**
 * Immutable build output. Safe to serve from cache because the filename changes
 * when the bytes change.
 * @param {URL} url
 */
function isShellAsset(url) {
  if (isCompanyState(url)) return false;
  if (url.pathname === "/manifest.webmanifest") return true;
  return url.pathname.startsWith("/assets/")
    || url.pathname.startsWith("/fonts/")
    || url.pathname.startsWith("/icons/");
}
/* --- END cache policy --- */

self.addEventListener("install", () => {
  // Nothing is precached: the shell's filenames are content-hashed per build,
  // so there is no fixed list to warm. Take over immediately so a deploy is not
  // held behind an old worker.
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(names.filter((n) => n !== SHELL_CACHE).map((n) => caches.delete(n)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return; // unparseable — let the network deal with it
  }

  // Company state: no interception at all. Not cached, not read from cache,
  // not even wrapped — the request goes to the network exactly as issued.
  if (isCompanyState(url)) return;

  // Navigations (the SPA shells at /os, /settings, …): network, always. No
  // cache fallback, so a deploy is picked up on the next load and an offline
  // phone gets an honest browser error instead of yesterday's app.
  if (request.mode === "navigate") return;

  if (!isShellAsset(url)) return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      const hit = await cache.match(request);
      if (hit) return hit;
      const response = await fetch(request);
      if (response && response.status === 200 && response.type === "basic") {
        cache.put(request, response.clone());
      }
      return response;
    })(),
  );
});

/* ---------------------------------------------------------------------------
 * PUSH — the buzz for Needs You.
 *
 * The payload is composed by supabase/functions/_shared/web-push.ts and carries
 * only what the approval already says. This listener renders it and adds
 * nothing: no `actions` array, because a notification button that answered an
 * approval would be a second door onto the founder's judgement, and there is
 * one door (THE-COMPANY.md §7). A tap OPENS /os?view=needs-you.
 *
 * Nothing here caches. A notification is not a Verdict and not a page.
 * ------------------------------------------------------------------------- */

/**
 * Shown when the payload is missing or unreadable — says only that.
 *
 * It used to say "Needs you · Open Needs You to see the decision." Since
 * 2026-08-21 not every push IS a decision: an achieved objective is an
 * informational push (low urgency, no actions, `objective:<id>` tag). An
 * undecodable one of those would have buzzed them with a decision that does not
 * exist, and sent them to a Needs You queue with nothing in it. A fallback must
 * never name a kind it could not read.
 */
const PUSH_FALLBACK = {
  title: "SessionTwin",
  body: "A notification arrived that this device could not read. Open the company to see what changed.",
};

self.addEventListener("push", (event) => {
  let note = PUSH_FALLBACK;
  try {
    const parsed = event.data ? event.data.json() : null;
    if (parsed && parsed.title) note = parsed;
  } catch {
    // Undecodable payload: show the fallback rather than guess at content.
  }
  event.waitUntil(
    self.registration.showNotification(note.title, {
      body: note.body || "",
      /* No kind is assumed for a payload that could not be read: a stale
       * "approval" tag would REPLACE a real pending decision on their lock
       * screen, and /os is the one door either way. */
      tag: note.tag || "sessiontwin",
      data: note.data || { url: "/os" },
      icon: "/icons/icon-192.png",
      renotify: false,
      requireInteraction: false,
    }),
  );
});

/**
 * The URL a push told us to open, CONFINED TO THIS ORIGIN.
 *
 * `notification.data.url` arrives in the push payload. It was handed straight
 * to `client.navigate()` and `clients.openWindow()`, so anything able to send
 * this subscription a push — a compromised VAPID key, a bug on the sending
 * side, a stolen endpoint — could move the founder's already-open, already
 * signed-in Company OS tab to a page of its choosing. A service worker is the
 * one place where "it needs the server to be compromised first" is not the end
 * of the argument: the tab it redirects is authenticated.
 *
 * Resolved against this origin and required to stay on it, which is the same
 * rule `web/safe-url.js` and the site gate's `safeNext` already apply to every
 * other attacker-reachable destination in this product. A payload that leaves
 * the origin falls back to the page the founder expected anyway.
 */
const SAFE_FALLBACK = "/os?view=needs-you";

function sameOriginPath(raw) {
  const s = String(raw ?? "").trim();
  // An empty value is not a destination: `new URL("", origin)` resolves to the
  // site root, which would silently send a "you have a decision" tap to the
  // landing page instead of the queue it names.
  if (!s) return SAFE_FALLBACK;
  try {
    const u = new URL(s, self.location.origin);
    if (u.origin !== self.location.origin) return SAFE_FALLBACK;
    const path = u.pathname + u.search + u.hash;
    // The origin check is not enough on its own. It runs on the parsed URL,
    // which really is same-origin, but dot-segment removal can leave a pathname
    // that STARTS WITH "//" — "/.//evil.com", "/%2e//evil.com" and
    // "/a/..//evil.com" all resolve to the pathname "//evil.com". Handed to
    // `navigate()` / `openWindow()`, that string is scheme-relative and lands on
    // the host named after the two slashes. The site gate's `safeNext` re-checks
    // the resolved path for exactly this; this is that same post-resolution check.
    if (!path.startsWith("/") || path.startsWith("//")) return SAFE_FALLBACK;
    return path;
  } catch {
    return SAFE_FALLBACK;
  }
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = sameOriginPath(
    (event.notification.data && event.notification.data.url) || SAFE_FALLBACK,
  );
  event.waitUntil(
    (async () => {
      const open = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of open) {
        if (new URL(client.url).origin === self.location.origin) {
          await client.focus();
          if ("navigate" in client) await client.navigate(url);
          return;
        }
      }
      await self.clients.openWindow(url);
    })(),
  );
});
