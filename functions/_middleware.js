/**
 * Site-wide door. Unauthorized requests never receive the landing, login,
 * company, or any static file. Password lives in SITE_GATE_PASSWORD (Pages
 * secret) — not in this file.
 *
 * The door answers documents with a password page and assets with a bodyless
 * 404 — see assetRequest() for why those must not be the same answer.
 */
const COOKIE = "st_site_ok";
const MAX_AGE = 60 * 60 * 24 * 30;

/**
 * THE HEADERS THE APP SENDS, ON THE ANSWERS THIS DOOR WRITES ITSELF.
 *
 * `public/_headers` puts a CSP, X-Frame-Options, nosniff and a Referrer-Policy
 * on every STATIC response — and Cloudflare applies `_headers` to static
 * assets only, never to a Response a Pages Function builds. So everything this
 * file answers on its own (the password page, the wrong-password page, the
 * bodyless 404 for a gated asset, the 503 when no password is configured, the
 * 303 after the password) went out with a cache-control header and nothing
 * else: the one page on the site that takes a password could be framed by any
 * origin (audit 2026-09-28).
 *
 * The values are the `/*` block of `public/_headers`, copied rather than
 * approximated. test/the-site-gate-answers-like-the-app.test.js reads both
 * and fails the moment they differ, so a CSP change made in one place and not
 * the other goes red instead of leaving the door on an older policy.
 *
 * NO SUPABASE ORIGIN, ON PURPOSE (SEC-36). Both copies are the safe default:
 * the build stamps the project's exact origin into dist/_headers only
 * (bin/deployed-csp.js), because only the build knows it. The answers this
 * file writes — the door, its 401/404/503, its redirects — connect nowhere
 * (GATE_KEEPS_THE_HASH only edits a form field), so they need no plane.
 */
export const SECURITY_HEADERS = Object.freeze({
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self' 'sha256-n0vh/RcFTDU6gJO92Q9gCNX0ux82gJc2tCLKaOD1mes=' 'sha256-r5SkvDtHfdRJl3degeAfCozxp1v/xUsCTXwTKUSnKgE=' 'sha256-FaLHqiR96fekjsYQjbQFCw0Fb2ywA+9rtV2VTI2J+Xo='; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self' https://mcp.sessiontwin.ai http://127.0.0.1:19234; media-src 'self'; worker-src 'self'; manifest-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()",
});

/**
 * A WRONG PASSWORD IS A 401, AND IT IS NOT ANSWERED AT ONCE.
 *
 * It answered 200 — the same status as the page asking for the password — so
 * nothing between the visitor and this function (a log, a WAF counter, a
 * monitoring rule) could tell a failed attempt from a page view. And it
 * answered as fast as SHA-256 runs, so a script could try passwords as fast as
 * the network carried them.
 *
 * The delay is FIXED, not proportional, and it is paid only by a wrong answer:
 * a visitor who types the right password never waits. It is a speed bump for
 * one connection, not a limit — it does nothing against many connections in
 * parallel. A per-IP attempt limit needs state this function does not have (no
 * KV or rate-limiting binding is configured for this Pages project); the
 * Cloudflare rate-limiting rule that belongs in front of `/__gate` is written
 * up where the founder decides on it, not simulated here with a per-isolate
 * counter that would reset whenever Cloudflare moved the request.
 */
export const WRONG_PASSWORD_DELAY_MS = 400;

/**
 * THE DELAY DOUBLES PER WRONG ATTEMPT — FOR A CLIENT THAT KEEPS ITS COOKIE
 * (security audit 2026-11-13, SEC-26 remainder).
 *
 * There is still no store here: no wrangler config, no KV, no rate-limiting
 * binding on this Pages project. So the count of wrong attempts travels in a
 * cookie this function signs (`st_gate_try`): HMAC-SHA256 keyed by the salt
 * (or, on a local unsalted runner, by the password) over the count, the time
 * it was issued and the client's address as Cloudflare reports it
 * (CF-Connecting-IP). A forged, expired (ATTEMPT_WINDOW_S), or other-address
 * counter reads as zero, never as a reason to wait less.
 *
 * WHAT THIS ENFORCES, AND WHAT IT DOES NOT — said here so nobody reads it as a
 * rate limit:
 *   · enforced: a browser, or any client that keeps its cookie jar, waits
 *     400ms, 800ms, 1.6s … up to MAX_ATTEMPT_DELAY_MS before each further
 *     wrong answer within the window. A right password is never delayed and
 *     clears the counter.
 *   · NOT enforced: a client that drops the cookie starts at the base 400ms
 *     on every attempt, and parallel connections each pay only their own
 *     delay. Nothing here limits attempts per IP. That needs state outside
 *     this function: a Cloudflare rate-limiting rule on POST /__gate (or a KV
 *     / rate-limit binding this project does not have) is still REQUIRED.
 */
export const ATTEMPT_COOKIE = "st_gate_try";
export const ATTEMPT_WINDOW_S = 15 * 60;
export const MAX_ATTEMPT_DELAY_MS = 12_800;

/** The wait before answering the (n+1)th wrong attempt, n wrong ones already seen. */
export function attemptDelayMs(n) {
  const k = Number.isInteger(n) && n > 0 ? Math.min(n, 16) : 0;
  return Math.min(WRONG_PASSWORD_DELAY_MS * 2 ** k, MAX_ATTEMPT_DELAY_MS);
}

function clientKey(request) {
  return String(request.headers.get("cf-connecting-ip") || "").trim() || "no-client-address";
}

async function attemptMac(n, issued, client, secret, salt) {
  const enc = new TextEncoder();
  const keyMaterial = salt || `sessiontwin.gate-attempts.unsalted:${secret}`;
  const key = await crypto.subtle.importKey("raw", enc.encode(keyMaterial), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, enc.encode(`sessiontwin.gate-attempts.v1:${n}:${issued}:${client}`)));
}

async function attemptCookie(n, client, secret, salt, secure) {
  const issued = Math.floor(Date.now() / 1000);
  const mac = await attemptMac(n, issued, client, secret, salt);
  return `${ATTEMPT_COOKIE}=${n}.${issued}.${mac}; Path=/__gate; HttpOnly; SameSite=Strict; Max-Age=${ATTEMPT_WINDOW_S}${secure ? "; Secure" : ""}`;
}

/** How many wrong attempts this client's signed counter says it has made. Anything unverifiable is 0. */
export async function attemptsSoFar(cookieHeader, client, secret, salt = "") {
  const m = /^(\d{1,3})\.(\d{1,12})\.([0-9a-f]{64})$/.exec(cookieValue(cookieHeader, ATTEMPT_COOKIE));
  if (!m) return 0;
  const n = Number(m[1]);
  const issued = Number(m[2]);
  const age = Math.floor(Date.now() / 1000) - issued;
  if (!(age >= 0 && age <= ATTEMPT_WINDOW_S)) return 0;
  return safeEqual(m[3], await attemptMac(n, issued, client, secret, salt)) ? n : 0;
}

/**
 * A SALT SHORTER THAN 16 BYTES IS NO SALT (SEC-26 remainder).
 *
 * The salt is the HMAC key the cookie is minted with. A short one —
 * `x`, `prod`, a date — can be searched offline by anyone who knows the
 * password and holds one cookie, which is the attack the salt exists to stop.
 * So under SITE_GATE_SALT_MIN_BYTES (UTF-8 bytes, after trimming) it is treated
 * exactly as unset: production fails CLOSED with the same 503, and a local
 * runner falls back to the legacy recipe. It is never "used anyway".
 */
export const SITE_GATE_SALT_MIN_BYTES = 16;

export function usableSalt(raw) {
  const s = String(raw || "").trim();
  return new TextEncoder().encode(s).length >= SITE_GATE_SALT_MIN_BYTES ? s : "";
}

/**
 * Handing the password PAGE to an asset request is a silent failure, and it
 * cost the landing its hero video for days.
 *
 * `_routes.json` used to be `include:["/*"], exclude:[]`, so this middleware
 * answered EVERY path — including /brand/outpost-hero-loop-v4.mp4 — with the
 * gate HTML at status 200. A <video>, <img> or @font-face that receives an
 * HTML document at 200 does not throw and does not log: it just renders
 * nothing. Devtools showed a row of green 200s.
 *
 * Media is excluded in `_routes.json` now, but an exclude list only covers the
 * paths someone remembered to add. This is the part that holds for the paths
 * nobody remembered: a gated asset gets 404 with no body, so the next one
 * fails LOUDLY. `.html` is deliberately absent — those are documents and must
 * still meet the door.
 *
 * AND THE FIRST VERSION OF "THE PART THAT HOLDS" WAS ITSELF A LIST SOMEBODY
 * HAD TO REMEMBER. It enumerated twenty-six extensions, so every other one —
 * `.riv`, which `src/components/AgentCharacter.jsx` fetches from JavaScript for
 * the avatar animations, and `.command`, which `public/helper/Connect This
 * Mac.command` ships as a download — was classified a DOCUMENT and answered
 * with the password page at 200. Measured 2026-08-27, still open when this
 * audit re-measured it on 2026-09-18: `/brand/avatar.riv → 200 text/html`,
 * `/helper/Connect%20This%20Mac.command → 200 text/html`. The paragraph above
 * names that exact failure and the code below it repeated it one layer along.
 *
 * So the rule is INVERTED, the way `vite.config.js`'s own `siteGate` already
 * writes it: a last segment carrying an extension is an asset unless that
 * extension is `html`/`htm`. A new media format cannot be forgotten, because
 * nothing has to be remembered. A trailing slash or a trailing dot is stripped
 * first — both were measured answering the password page at 200 for a path
 * that is plainly an asset request.
 */
const DOCUMENT_EXTENSIONS = new Set(["html", "htm"]);

function assetRequest(pathname) {
  const trimmed = pathname.replace(/\/+$/, "");
  const last = trimmed.slice(trimmed.lastIndexOf("/") + 1).replace(/\.+$/, "");
  const dot = last.lastIndexOf(".");
  if (dot <= 0) return false;
  return !DOCUMENT_EXTENSIONS.has(last.slice(dot + 1).toLowerCase());
}

/**
 * THE LEGAL PAGES ARE PUBLIC. A directory reviewer (Anthropic's connector
 * review, OpenAI's app review) must open the privacy and terms URLs without
 * the site password; behind the door they were not public at all (connector
 * check 2026-11-08: "_middleware.js:102-160, with no exemption for /legal";
 * "/privacy does not exist as a route"). Only GET/HEAD, only the /legal tree,
 * and the two short URLs redirect INTO that tree — a redirect, not a rewrite,
 * so the pages' relative links (./legal.css, ./terms.html) still resolve.
 * The text of those pages is a draft and is not changed here.
 */
export const LEGAL_SHORT_URLS = Object.freeze({
  "/privacy": "/legal/privacy-policy.html",
  "/terms": "/legal/terms.html",
});

// A plain alphabet and no `..`: an encoded slash or dot segment (`%2f`,
// `..%2f`) is not a legal page and meets the door like any other path.
//
// Every segment is NON-EMPTY (`+`, not `*`); one trailing slash is allowed so
// `/legal/` (the index) stays public. `/legal//..//os` used to pass: the URL
// parser resolves its `..` against the EMPTY segment, leaving `/legal//os`,
// which `*` accepted — and what the platform then serves for `//os` was never
// measured (security audit 2026-11-13, SEC-26 / team note W3).
const LEGAL_PATH = /^\/legal(\/[A-Za-z0-9_.-]+)*\/?$/;

export function publicLegalPath(pathname) {
  // RFC 9116: security.txt must be reachable without the site password, or
  // the vulnerability-disclosure contact it publishes is behind a door.
  if (pathname === "/.well-known/security.txt") return true;
  return LEGAL_PATH.test(pathname) && !pathname.includes("..");
}

/**
 * THE FILES A LEGAL PAGE LOADS FROM OUTSIDE /legal, AND NOTHING ELSE.
 *
 * Every page in public/legal links `../web/fonts.css`, and that stylesheet
 * (as bin/prepare.js writes it into dist/web/) pulls its woff2 files from
 * `/fonts/`. With /legal public and these still behind the door, a reviewer
 * with no cookie got the page and a bodyless 404 for its fonts. The list is
 * exact paths, not a prefix: /web/connect.js and /fonts/OFL.txt still meet
 * the door. test/the-legal-pages-open-without-the-site-password.test.js reads
 * the legal pages and the stylesheet and fails if this list is wider or
 * narrower than what they reference.
 */
const LEGAL_FONT_FILES = [
  "InstrumentSerif-400-italic-latin-ext", "InstrumentSerif-400-italic-latin",
  "InstrumentSerif-400-latin-ext", "InstrumentSerif-400-latin",
  "Inter-400-latin-ext", "Inter-400-latin", "Inter-500-latin-ext", "Inter-500-latin",
  "Inter-600-latin-ext", "Inter-600-latin", "Inter-700-latin-ext", "Inter-700-latin",
  "JetBrainsMono-400-latin-ext", "JetBrainsMono-400-latin",
  "JetBrainsMono-500-latin-ext", "JetBrainsMono-500-latin",
];
export const LEGAL_PAGE_ASSETS = Object.freeze([
  "/web/fonts.css",
  ...LEGAL_FONT_FILES.map((f) => `/fonts/${f}.woff2`),
]);
const LEGAL_PAGE_ASSET_SET = new Set(LEGAL_PAGE_ASSETS);

export async function onRequest(context) {
  const secret = String(context.env?.SITE_GATE_PASSWORD || "").trim();
  // Per-deploy salt (Pages secret). Every cookie minted before it changes
  // stops opening the door, without touching the password. REQUIRED on any
  // host but a local one — see saltRequired() (SEC-26).
  const salt = usableSalt(context.env?.SITE_GATE_SALT);
  // The rotation counter. With a salt set, bumping SITE_GATE_VERSION logs
  // every browser out without choosing a new salt or a new password.
  const version = String(context.env?.SITE_GATE_VERSION || "").trim();
  if (!secret) {
    return new Response("This site is closed.", {
      status: 503,
      headers: noIndex({ "content-type": "text/plain; charset=utf-8" }),
    });
  }

  const url = new URL(context.request.url);
  if (context.request.method === "GET" || context.request.method === "HEAD") {
    const short = LEGAL_SHORT_URLS[url.pathname.replace(/\/$/, "")];
    if (short) return new Response(null, { status: 302, headers: { ...SECURITY_HEADERS, location: short } });
    if (publicLegalPath(url.pathname) || LEGAL_PAGE_ASSET_SET.has(url.pathname)) return context.next();
  }
  /* After the legal exemption: those pages need no cookie, and a reviewer
   * must reach them even while the door is misconfigured. */
  if (!salt && saltRequired(url.hostname)) {
    return new Response(
      "This site is closed: its door is not configured (SITE_GATE_SALT is not set, or is shorter than 16 bytes). No cookie was issued or accepted.",
      { status: 503, headers: noIndex({ "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }) },
    );
  }
  const expected = await gateToken(secret, salt, version);
  const got = cookieValue(context.request.headers.get("cookie") || "", COOKIE);

  if (context.request.method === "POST" && url.pathname === "/__gate") {
    const body = await context.request.formData().catch(() => null);
    const offered = String(body?.get("password") || "");
    const next = safeNext(body?.get("next") || "/");
    if (offered && (await matches(offered, secret, salt, version))) {
      const headers = new Headers(noIndex({ location: next }));
      headers.append("set-cookie", `${COOKIE}=${expected}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${MAX_AGE}${
        url.protocol === "https:" ? "; Secure" : ""
      }`);
      // The attempt counter, if this browser carried one, is spent.
      if (cookieValue(context.request.headers.get("cookie") || "", ATTEMPT_COOKIE)) headers.append("set-cookie", `${ATTEMPT_COOKIE}=; Path=/__gate; HttpOnly; SameSite=Strict; Max-Age=0${
        url.protocol === "https:" ? "; Secure" : ""
      }`);
      return new Response(null, { status: 303, headers });
    }
    const client = clientKey(context.request);
    const prior = await attemptsSoFar(context.request.headers.get("cookie") || "", client, secret, salt);
    await new Promise((resolve) => setTimeout(resolve, attemptDelayMs(prior)));
    const res = gatePage(safeNext(body?.get("next") || url.searchParams.get("next")), true);
    res.headers.append("set-cookie", await attemptCookie(prior + 1, client, secret, salt, url.protocol === "https:"));
    return res;
  }

  if (got && safeEqual(got, expected)) {
    const res = await context.next();
    const headers = new Headers(res.headers);
    headers.set("X-Robots-Tag", "noindex, nofollow");
    return new Response(res.body, { status: res.status, headers });
  }

  if (assetRequest(url.pathname)) {
    return new Response("Not found.", {
      status: 404,
      headers: noIndex({
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store",
      }),
    });
  }

  return gatePage(safeNext(url.pathname + url.search || "/"), false);
}

/**
 * NO SALT, NO DOOR — EXCEPT ON THIS MACHINE (security audit 2026-11-13,
 * SEC-26 / team note W2).
 *
 * Unsalted, the cookie is SHA-256 over a constant and the password: anyone
 * who ever learned the password mints it offline, forever, and nothing
 * rotates it short of a new password. That used to be accepted on purpose so
 * a deploy that forgot the salt locked nobody out. It now fails CLOSED, the
 * same way a missing SITE_GATE_PASSWORD already does (503): a door that
 * silently runs on its weakest recipe is a gate that passes (CLAUDE.md
 * rule 13).
 *
 * How dev is told from prod: by the request's own host. Local development
 * does not run this file — Vite's own `siteGate` (vite.config.js) is the
 * dev server's door — so the only local runner is `wrangler pages dev`, which
 * answers on localhost / 127.0.0.1 / [::1]. Cloudflare routes a request by
 * its real hostname, so a production request cannot present one of these.
 * There is no Pages runtime variable that says "production" (CF_PAGES* are
 * build-time), and an opt-in flag would be a check that ceases to exist when
 * unset (rule 11) — so the default is closed.
 *
 * @param {string} hostname  URL.hostname of the request
 */
export function saltRequired(hostname) {
  const h = String(hostname || "").toLowerCase();
  return !(h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h === "::1");
}

function noIndex(extra = {}) {
  return { ...SECURITY_HEADERS, "X-Robots-Tag": "noindex, nofollow", ...extra };
}

/**
 * Where to send the visitor after the password. Only a same-origin path.
 *
 * `//evil` was already refused. `/\evil` was not, and a browser reads `/\` as
 * `//` — so a crafted link to /__gate could bounce a visitor who typed the
 * right password onto another origin (audit 2026-09-17, S8). Browsers
 * normalise `\` to `/` for special schemes, so (verified):
 *
 *     new URL("/\\evil.com", "https://sessiontwin.ai/__gate").href
 *       === "https://evil.com/"
 *
 * TWO RULES, BOTH KEPT, because they fail in different places:
 *
 *   1. The ALPHABET. A leading slash, then only the characters a path, query or
 *      fragment on this site is made of. Backslashes, control characters,
 *      whitespace, quotes and angle brackets never pass, whatever a future
 *      browser decides they mean — a candidate carrying one falls back to `/`
 *      rather than being cleaned up into something the visitor did not ask for.
 *
 *   2. A PREFIX IS NOT AN ORIGIN (audit 2026-09-18). The candidate is also
 *      RESOLVED, and the resolved origin must be the origin it was resolved
 *      against — what web/safe-url.js already does for the app's own `next`.
 *      The base is a constant rather than the request's own origin because the
 *      answer cannot depend on which host asked. What is returned is the
 *      NORMALISED path, never the raw string, and the self-redirect guard
 *      compares the resolved PATHNAME, so `/__gate?next=/os` no longer walks
 *      around it the way a whole-string comparison let it.
 *
 * Either rule alone admits something the other refuses; the alphabet cannot
 * see that `/__gate?next=/os` is the gate, and the resolver would clean
 * `/o<TAB>s` into `/os` instead of refusing it.
 */
const SAFE_NEXT = /^\/[A-Za-z0-9_./?=&%#-]*$/;
const GATE_ORIGIN = "https://site-gate.invalid";

export function safeNext(raw) {
  const s = String(raw || "").trim();
  if (!s.startsWith("/") || s.startsWith("//") || s.includes("..")) return "/";
  if (!SAFE_NEXT.test(s)) return "/";
  try {
    const u = new URL(s, `${GATE_ORIGIN}/`);
    if (u.origin !== GATE_ORIGIN) return "/";
    if (u.username || u.password) return "/";
    if (u.pathname === "/__gate") return "/";
    const path = u.pathname + u.search + u.hash;
    if (!path.startsWith("/") || path.startsWith("//") || path.includes("..")) return "/";
    /* 4096, not 500: a Supabase session in a fragment (a JWT access token
     * plus a refresh token) runs past 500, and a cut token is no session. */
    return path.slice(0, 4096);
  } catch {
    return "/";
  }
}

function cookieValue(header, name) {
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return "";
}

/**
 * The cookie value.
 *
 * WITH NO SALT it is exactly what it has always been — SHA-256 over
 * `sessiontwin.site-gate.v1:<password>` — so every cookie already in a browser
 * keeps working and a deploy that did not set a salt never locks the founder
 * out. That shape is a static function of the password alone: anyone who
 * learns the password can mint it offline, and it cannot be rotated without
 * changing the password. It is kept only because the alternative is locking
 * everyone out on a deploy nobody configured; setting SITE_GATE_SALT is what
 * ends it.
 *
 * WITH SITE_GATE_SALT SET the value is an HMAC-SHA256 keyed by the salt — a
 * server-side secret the browser never sees — over
 * `sessiontwin.site-gate.v3:<version>:<password>`. Knowing the password is no
 * longer enough to mint a cookie; the key is needed too. Two ways to rotate,
 * neither of which touches the password:
 *
 *   · change SITE_GATE_SALT     — a new key; every cookie dies.
 *   · bump SITE_GATE_VERSION    — same key, new material; every cookie dies.
 *
 * (The v2 recipe this replaced was a plain SHA-256 over `salt:password`, a
 * hash with the salt inside it rather than a MAC keyed by it.)
 *
 * @param {string} secret
 * @param {string} [salt]
 * @param {string} [version]
 */
export async function gateToken(secret, salt = "", version = "") {
  const enc = new TextEncoder();
  if (!salt) {
    const bytes = await crypto.subtle.digest("SHA-256", enc.encode(`sessiontwin.site-gate.v1:${secret}`));
    return hex(bytes);
  }
  const key = await crypto.subtle.importKey("raw", enc.encode(salt), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, enc.encode(`sessiontwin.site-gate.v3:${version || "1"}:${secret}`));
  return hex(mac);
}

function hex(buffer) {
  return [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function matches(offered, secret, salt = "", version = "") {
  return safeEqual(await gateToken(offered, salt, version), await gateToken(secret, salt, version));
}

function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let x = 0;
  for (let i = 0; i < a.length; i += 1) x |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return x === 0;
}

/**
 * THE ONE SCRIPT ON THE GATE PAGE: it keeps a link's fragment.
 *
 * An invite or magic link returns to `/login#access_token=…`. The server never
 * sees a fragment, so the hidden `next` below is only the path, and the POST's
 * 303 used to drop the session — an invitee who had not yet typed the site
 * password landed on /login signed out, with a link that is single-use. This
 * copies `location.hash` onto `next` before the user submits; `safeNext` still
 * decides what may follow the path, and the 303 carries the fragment back.
 * Hashed into script-src here and in public/_headers — no 'unsafe-inline'.
 */
export const GATE_KEEPS_THE_HASH =
  'var h=location.hash,n=document.querySelector(\'input[name="next"]\');if(h&&n&&n.value.indexOf("#")<0)n.value+=h;';

function gatePage(next, wrong) {
  const dest = escapeAttr(next || "/login");
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="theme-color" content="#f3eee3">
<title>sessiontwin</title>
<style>
  html, body { margin: 0; min-height: 100%; background: #f3eee3; color: #0c0a08; }
  body { min-height: 100svh; display: grid; place-items: center; font: 400 17px/1.4 ui-sans-serif, system-ui, sans-serif; }
  main { width: min(420px, calc(100vw - 48px)); }
  h1 { margin: 0; font: 400 72px/.84 Impact, "Arial Black", sans-serif; letter-spacing: .03em; }
  p { margin: 14px 0 0; color: #5c564c; }
  label { display: block; margin: 36px 0 8px; color: #5c564c; }
  input { width: 100%; box-sizing: border-box; background: transparent; border: 0; border-bottom: 1px solid #0c0a08; padding: 10px 0 14px; font: 400 18px/1.3 ui-sans-serif, system-ui, sans-serif; }
  input:focus { outline: none; border-bottom-color: #c4a46a; }
  button { display: block; width: 100%; margin-top: 28px; min-height: 52px; background: #0c0a08; color: #f3eee3; border: 0; font: 400 15px/1 ui-sans-serif, system-ui, sans-serif; letter-spacing: .04em; cursor: pointer; }
  .err { color: #9a2f24; margin-top: 16px; }
</style>
</head>
<body>
<main>
  <h1>Come in.</h1>
  <p>This office is closed to the street.</p>
  <form method="post" action="/__gate" autocomplete="off">
    <input type="hidden" name="next" value="${dest}">
    <label for="password">Password</label>
    <input id="password" name="password" type="password" required autofocus>
    <button type="submit">Come in</button>
    ${wrong ? '<p class="err">That password does not open this door.</p>' : ""}
  </form>
</main>
<script>${GATE_KEEPS_THE_HASH}</script>
</body>
</html>`;
  return new Response(html, {
    status: wrong ? 401 : 200,
    headers: noIndex({
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
    }),
  });
}

function escapeAttr(value) {
  return String(value).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}
