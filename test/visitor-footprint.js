/**
 * What a visitor's browser is made to do BEFORE the user has done anything.
 *
 * This measures the ARTIFACT, not the source: it serves dist/ — the tree
 * `wrangler pages deploy dist` ships — behind the shipped
 * functions/_middleware.js (the real `onRequest`, imported, not a copy), with
 * the `/*` block of dist/_headers applied the way Cloudflare Pages applies it,
 * and the 200-rewrites of dist/_redirects. Then a real Chromium opens each
 * surface in a fresh context, touches nothing, and reports:
 *
 *   · every request to an origin other than the page's own — recorded and
 *     ABORTED, so nothing this test does ever reaches a live plane;
 *   · every cookie in the jar, with its flags;
 *   · every localStorage / sessionStorage key, every IndexedDB database,
 *     every Cache Storage name, every service-worker registration;
 *   · every CSP violation — a third-party load the policy refused is still a
 *     load the page TRIED, and a later policy change would let it through.
 *
 * Not a test file itself (no `.test.js`). The browser comes from
 * test/browser-harness.js, whose rule this keeps: a missing browser is a
 * HARNESS FAILURE, thrown, never a silent skip.
 *
 * What this cannot see: anything Cloudflare's edge adds that is not in dist/
 * or functions/ — a zone-level RUM injection, the NEL / Report-To headers,
 * a managed robots.txt. Those are measured against the live site by GET, and
 * recorded in the legal review, not here.
 */
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { join, extname, normalize } from "node:path";

import { DIST, ROOT } from "./built-dist.js";
import { freePort, launchBrowser } from "./browser-harness.js";

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".riv": "application/octet-stream",
  ".wasm": "application/wasm",
  ".txt": "text/plain; charset=utf-8",
};

/** Cloudflare _headers: an unindented path line, then indented "Name: value" lines. */
export function parsePagesHeaders(text) {
  const blocks = [];
  let cur = null;
  for (const raw of text.split("\n")) {
    if (!raw.trim() || raw.trim().startsWith("#")) continue;
    if (!/^\s/.test(raw)) { cur = { path: raw.trim(), headers: {} }; blocks.push(cur); continue; }
    const i = raw.indexOf(":");
    if (!cur || i <= 0) throw new Error(`malformed _headers line: ${raw}`);
    cur.headers[raw.slice(0, i).trim()] = raw.slice(i + 1).trim();
  }
  return blocks;
}

function pathMatches(pattern, pathname) {
  if (pattern.endsWith("/*")) return pathname.startsWith(pattern.slice(0, -1));
  return pattern === pathname;
}

/** The 200-rewrites of dist/_redirects (`/login  /login/index.html  200`). */
function parseRewrites(text) {
  const out = new Map();
  for (const line of text.split("\n")) {
    const parts = line.trim().split(/\s+/);
    if (parts.length === 3 && parts[2] === "200") out.set(parts[0], parts[1]);
  }
  return out;
}

async function fileOr404(pathname) {
  const safe = normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, "");
  const candidates = [join(DIST, safe)];
  if (!extname(safe)) candidates.push(join(DIST, safe, "index.html"));
  for (const file of candidates) {
    try {
      const s = await stat(file);
      if (s.isFile()) return { status: 200, file };
    } catch { /* next */ }
  }
  return { status: 404, file: join(DIST, "404.html") };
}

/**
 * A local stand-in for Cloudflare Pages: the shipped middleware in front of
 * dist/, with the shipped _headers and _redirects. `password` is a value this
 * test invents; it is not the site's.
 */
export async function startPagesLike({ password }) {
  const { onRequest } = await import(join(ROOT, "functions/_middleware.js"));
  const headerBlocks = parsePagesHeaders(await readFile(join(DIST, "_headers"), "utf8"));
  const rewrites = parseRewrites(await readFile(join(DIST, "_redirects"), "utf8"));
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;

  async function staticResponse(url) {
    const target = rewrites.get(url.pathname) || url.pathname;
    const { status, file } = await fileOr404(target);
    const headers = new Headers({ "content-type": TYPES[extname(file).toLowerCase()] || "application/octet-stream" });
    for (const block of headerBlocks) {
      if (!pathMatches(block.path, url.pathname)) continue;
      for (const [k, v] of Object.entries(block.headers)) headers.set(k, v);
    }
    return new Response(await readFile(file), { status, headers });
  }

  const server = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = chunks.length ? Buffer.concat(chunks) : undefined;
      const url = new URL(req.url, origin);
      const request = new Request(url, {
        method: req.method,
        headers: Object.entries(req.headers).filter(([, v]) => typeof v === "string"),
        body: req.method === "GET" || req.method === "HEAD" ? undefined : body,
      });
      const answer = await onRequest({
        request,
        env: { SITE_GATE_PASSWORD: password },
        next: () => staticResponse(url),
      });
      const out = {};
      answer.headers.forEach((v, k) => { out[k] = v; });
      res.writeHead(answer.status, out);
      res.end(Buffer.from(await answer.arrayBuffer()));
    } catch (e) {
      res.writeHead(500, { "content-type": "text/plain" });
      res.end(String(e?.stack || e));
    }
  });
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  return { origin, close: () => new Promise((resolve) => server.close(resolve)) };
}

/** Everything one surface did to a fresh browser before any action. */
async function footprintOf(browser, origin, path, cookies) {
  const context = await browser.newContext({ serviceWorkers: "allow" });
  if (cookies.length) await context.addCookies(cookies);
  const offOrigin = [];
  await context.route("**/*", (route) => {
    const u = route.request().url();
    if (u.startsWith(`${origin}/`) || u.startsWith("data:") || u.startsWith("blob:")) return route.continue();
    const r = route.request();
    offOrigin.push({ url: u, type: r.resourceType(), method: r.method(), body: r.postData() || "" });
    return route.abort();
  });
  const page = await context.newPage();
  await page.addInitScript(() => {
    window.__cspViolations = [];
    document.addEventListener("securitypolicyviolation", (e) => {
      window.__cspViolations.push({ blocked: e.blockedURI, directive: e.violatedDirective });
    });
  });
  const response = await page.goto(`${origin}${path}`, { waitUntil: "load", timeout: 60_000 });
  await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
  await page.waitForTimeout(1500);
  const inPage = await page.evaluate(async () => {
    const keys = (s) => { try { return Object.keys(s).sort(); } catch { return ["<unreadable>"]; } };
    let idb = [];
    try { idb = (await indexedDB.databases()).map((d) => d.name).sort(); } catch { idb = ["<unreadable>"]; }
    let caches_ = [];
    try { caches_ = (await caches.keys()).sort(); } catch { caches_ = []; }
    let sw = [];
    try { sw = (await navigator.serviceWorker.getRegistrations()).map((r) => r.scope); } catch { sw = []; }
    return {
      localStorage: keys(localStorage),
      sessionStorage: keys(sessionStorage),
      indexedDB: idb,
      cacheStorage: caches_,
      serviceWorkers: sw,
      csp: window.__cspViolations || [],
      documentCookie: document.cookie,
    };
  });
  const jar = (await context.cookies()).map((c) => ({ name: c.name, httpOnly: c.httpOnly, sameSite: c.sameSite }));
  await context.close();
  return { path, status: response?.status() ?? 0, offOrigin, cookies: jar, ...inPage };
}

/** The surfaces a visitor can open by URL without signing in. */
export const SURFACES = [
  "/", "/login", "/onboarding", "/os", "/formation", "/app", "/dashboard",
  "/settings", "/magic", "/reset-password", "/web/ledger",
  "/legal/cookies.html", "/legal/privacy-policy.html", "/no-such-room",
];

/**
 * Measure every surface twice: as a stranger who meets the site gate, and as
 * a visitor who already holds the gate cookie (the state after the user typed the
 * password — the one cookie the user chose to receive).
 */
export async function measureVisitorFootprint({ surfaces = SURFACES, launch = launchBrowser } = {}) {
  const password = "footprint-test-only-not-the-site-password";
  const site = await startPagesLike({ password });
  let browser = null;
  try {
    browser = await launch();
    const { gateToken } = await import(join(ROOT, "functions/_middleware.js"));
    const gateCookie = [{
      name: "st_site_ok", value: await gateToken(password), url: site.origin,
      httpOnly: true, sameSite: "Lax",
    }];
    const atTheGate = [];
    const pastTheGate = [];
    for (const path of surfaces) atTheGate.push(await footprintOf(browser, site.origin, path, []));
    for (const path of surfaces) pastTheGate.push(await footprintOf(browser, site.origin, path, gateCookie));
    return { origin: site.origin, atTheGate, pastTheGate };
  } finally {
    await browser?.close().catch(() => {});
    await site.close();
  }
}
