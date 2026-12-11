import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(fileURLToPath(import.meta.url));
import { isFictionSurface, FOUNDER_HOME } from "./src/lib/founder-home.js";
import { devPlaneTarget, devTokenDoor, localLiveInject as localLiveDecision } from "./scripts/dev-plane.mjs";

/** Load KEY=value from ~/.morning/sessiontwin-service.env (no export of secrets). */
function readMorningServiceEnv() {
  const path = join(homedir(), ".morning", "sessiontwin-service.env");
  if (!existsSync(path)) return null;
  const out = {};
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const i = t.indexOf("=");
    if (i < 0) continue;
    const k = t.slice(0, i).trim();
    let v = t.slice(i + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    out[k] = v;
  }
  return out;
}

/**
 * DEV-only: GET /__local_live injects service/CLI bearer into localStorage and
 * redirects to /os — so founder can see the real company without Auth login.
 * Production builds never include this middleware.
 *
 * OPT-IN, AND NEVER IN THE SELF-HOST OFFICE (2026-10-29, E1). It used to be
 * registered on every dev server, so the office `npm run selfhost` starts
 * handed the operator's service bearer to any browser that asked. Whether it
 * is allowed is scripts/dev-plane.mjs localLiveInject()'s decision (LOCAL_LIVE below).
 *
 * ALWAYS REGISTERED; IT REFUSES INSIDE (2026-10-29). Vite 8 stamps the shared
 * dependency cache (node_modules/.vite) with a hash over the plugin NAMES. When
 * this plugin was registered only when opted in, an opted-in dev server and the
 * office computed different hashes, and two started from one checkout threw
 * each other's cache away — 504 "Outdated Optimize Dep" and a blank page.
 * So the plugin list never depends on the environment: refused, `/__local_live`
 * answers 404 naming why, and nothing is read from ~/.morning.
 * Guarded by test/every-dev-server-shares-one-dependency-cache.test.js.
 */
function localLiveInject(decision) {
  return {
    name: "local-live-inject",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = String(req.url || "").split("?")[0];
        if (path !== "/__local_live") return next();
        if (decision?.allowed !== true) {
          res.statusCode = 404;
          res.setHeader("Content-Type", "text/plain; charset=utf-8");
          res.setHeader("Cache-Control", "no-store");
          res.end(`/__local_live is refused on this dev server: ${decision?.why || "no decision was made"}\n`);
          return;
        }
        const env = readMorningServiceEnv();
        const token = String(env?.SESSIONTWIN_SERVICE_TOKEN || env?.MORNING_CLI_TOKEN || "").trim();
        const ws = String(env?.SESSIONTWIN_WORKSPACE_ID || "").trim();
        if (!token || !(token.startsWith("stsa_") || token.startsWith("stwin_"))) {
          res.statusCode = 503;
          res.setHeader("Content-Type", "text/plain; charset=utf-8");
          res.end(
            "local live inject: missing SESSIONTWIN_SERVICE_TOKEN in ~/.morning/sessiontwin-service.env",
          );
          return;
        }
        const email = String(env?.SESSIONTWIN_FOUNDER_EMAIL || "founder@local.dev").trim();
        // Same-origin proxy path — never embed cloud secrets in the HTML beyond the bearer.
        const apiBase = "/functions/v1";
        let nextPath = "/os";
        try {
          const q = new URL(req.url || "", "http://localhost").searchParams.get("next");
          if (q && q.startsWith("/") && !q.startsWith("//") && !q.includes("://")) nextPath = q;
        } catch { /* keep /os */ }
        const html = `<!doctype html><meta charset="utf-8"><title>Local live…</title>
<script>
try {
  localStorage.setItem("stwin_supabase_bearer", ${JSON.stringify(token)});
  localStorage.setItem("stwin_supabase_api_base", ${JSON.stringify(apiBase)});
  localStorage.setItem("stwin_session_email", ${JSON.stringify(email.toLowerCase())});
  ${ws ? `localStorage.setItem("stwin_workspace_id", ${JSON.stringify(ws)});` : ""}
} catch (e) { document.body.textContent = String(e); throw e; }
location.replace(${JSON.stringify(nextPath)});
</script>`;
        res.statusCode = 200;
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.setHeader("Cache-Control", "no-store");
        res.end(html);
      });
    },
  };
}

/** D5.5 — public/vision HTML is a design archive. Do not serve it as the company. */
function fictionSurfaceRedirect() {
  const bounce = (req, res, next) => {
    const path = String(req.url || "").split("?")[0];
    if (!isFictionSurface(path)) return next();
    res.statusCode = 302;
    res.setHeader("Location", FOUNDER_HOME);
    res.end();
  };
  return {
    name: "fiction-surface-redirect",
    configureServer(server) {
      server.middlewares.use(bounce);
    },
    configurePreviewServer(server) {
      server.middlewares.use(bounce);
    },
  };
}

/**
 * Local copy of the production site gate. Production uses functions/_middleware.js.
 * Only arms when SITE_GATE_PASSWORD is set — everyday `npm run dev` stays open.
 */
function siteGate() {
  return {
    name: "site-gate",
    configureServer(server) {
      const secret = String(process.env.SITE_GATE_PASSWORD || "").trim();
      if (!secret) return;
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url || "/", "http://localhost");
        const cookies = String(req.headers.cookie || "");
        const unlocked = cookies.split(";").some((part) => part.trim().startsWith("st_site_ok="));
        if (req.method === "POST" && url.pathname === "/__gate") {
          const chunks = [];
          for await (const c of req) chunks.push(c);
          const body = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
          if (body.get("password") === secret) {
            res.statusCode = 303;
            res.setHeader("set-cookie", "st_site_ok=1; Path=/; HttpOnly; SameSite=Lax");
            res.setHeader("location", "/");
            res.end();
            return;
          }
          res.statusCode = 200;
          res.setHeader("content-type", "text/html; charset=utf-8");
          res.end("<!doctype html><meta charset=utf-8><title>sessiontwin</title><p>That password does not open this door.</p><p><a href=/>Back</a></p>");
          return;
        }
        if (unlocked) return next();
        // Same rule as functions/_middleware.js: an asset must never receive
        // the password PAGE, because <video>/<img>/@font-face fail silently on
        // an HTML body at 200. Loud 404 instead.
        //
        // AND "SAME RULE" HAS TO BE THE SAME RULE. This anchored on the whole
        // pathname, so `/assets/index.js/` and `/brand/hero.mp4.` — two of the
        // paths production now answers 404 — were still handed the password
        // page here at 200. A dev server that disagrees with the door is where
        // "it worked locally" comes from, and this file's own comment claimed
        // the parity it did not have. Measured 2026-09-18 by running both
        // predicates over the same inputs. Trailing slashes and trailing dots
        // are stripped and the LAST SEGMENT is judged, exactly as the middleware
        // does it.
        const seg = url.pathname.replace(/\/+$/, "").split("/").pop().replace(/\.+$/, "");
        const dot = seg.lastIndexOf(".");
        if (dot > 0 && !/^html?$/i.test(seg.slice(dot + 1))) {
          res.statusCode = 404;
          res.setHeader("content-type", "text/plain; charset=utf-8");
          res.setHeader("X-Robots-Tag", "noindex, nofollow");
          res.end("Not found.");
          return;
        }
        res.statusCode = 200;
        res.setHeader("content-type", "text/html; charset=utf-8");
        res.setHeader("X-Robots-Tag", "noindex, nofollow");
        res.end(`<!doctype html><meta charset=utf-8><meta name=robots content="noindex,nofollow"><title>sessiontwin</title>
<style>html,body{margin:0;background:#f3eee3;color:#0c0a08}body{min-height:100svh;display:grid;place-items:center;font:400 17px/1.4 ui-sans-serif,system-ui,sans-serif}main{width:min(420px,calc(100vw - 48px))}h1{margin:0;font:400 72px/.84 Impact,"Arial Black",sans-serif}p{color:#5c564c}label{display:block;margin:36px 0 8px;color:#5c564c}input{width:100%;border:0;border-bottom:1px solid #0c0a08;background:transparent;padding:10px 0 14px;font:400 18px/1.3 ui-sans-serif,system-ui,sans-serif}button{width:100%;margin-top:28px;min-height:52px;background:#0c0a08;color:#f3eee3;border:0}</style>
<main><h1>Come in.</h1><p>This office is closed to the street.</p>
<form method=post action="/__gate"><label for=password>Password</label>
<input id=password name=password type=password required autofocus>
<button type=submit>Come in</button></form></main>`);
      });
    },
  };
}

/** Live `/` is the v4 landing, not the React shell. */
function landingAtRoot() {
  return {
    name: "landing-at-root",
    configureServer(server) {
      const file = join(ROOT, "public", "clearline-landing-v4.html");
      server.middlewares.use((req, res, next) => {
        const path = String(req.url || "").split("?")[0];
        if (req.method !== "GET" && req.method !== "HEAD") return next();
        if (path !== "/" && path !== "/index.html") return next();
        if (!existsSync(file)) return next();
        res.statusCode = 200;
        res.setHeader("content-type", "text/html; charset=utf-8");
        res.end(readFileSync(file));
      });
    },
  };
}

/* WHICH PLANE THE DEV PROXY FORWARDS TO IS CONFIGURATION, NOT SOURCE.
 *
 * Until 2026-10-24 the target below was the hosted product's own Supabase
 * project, written into this file. Every clone's `npm run dev` therefore sent
 * its `/functions/v1` calls to that one project, whoever ran it. The decision
 * is now scripts/dev-plane.mjs, over what this machine says:
 *
 *   SESSIONTWIN_DEV_PLANE_URL  set by `npm run selfhost` — loopback, or a refusal
 *   VITE_SUPABASE_URL          env or .env / .env.local (see .env.example)
 *   .selfhost/plane.json       a self-host RUNNING here (its office pid alive)
 *   nothing                    no proxy; /functions/v1 answers 503 naming the fix
 *
 * The hosted product sets VITE_SUPABASE_URL in its own .env.local and in its
 * build environment, as it already does for the build. */
function readSelfhostPlane() {
  const file = join(ROOT, ".selfhost", "plane.json");
  if (!existsSync(file)) return { plane: null, alive: false };
  let plane = null;
  try { plane = JSON.parse(readFileSync(file, "utf8")); } catch { plane = { api_url: "(unreadable plane.json)" }; }
  const pid = Number(plane?.office_pid);
  let alive = false;
  if (Number.isInteger(pid) && pid > 0) {
    try { process.kill(pid, 0); alive = true; } catch (e) { alive = e?.code === "EPERM"; }
  }
  return { plane, alive };
}

const SELFHOST = readSelfhostPlane();
const DEV_PLANE = devPlaneTarget({
  devPlaneUrl: process.env.SESSIONTWIN_DEV_PLANE_URL,
  viteSupabaseUrl: process.env.VITE_SUPABASE_URL || loadEnv("development", ROOT, "VITE_").VITE_SUPABASE_URL || "",
  selfhostPlane: SELFHOST.plane,
  officeAlive: SELFHOST.alive,
});

function devFunctionsProxy() {
  if (!DEV_PLANE.target) return {};
  return {
    "/functions/v1": {
      target: DEV_PLANE.target,
      changeOrigin: true,
      secure: DEV_PLANE.secure,
    },
  };
}

/** With no plane, a relative /functions/v1 call is refused by name (503),
 * never answered by the SPA fallback's index.html at 200. */
function devPlaneRefusal() {
  return {
    name: "dev-plane-refusal",
    configureServer(server) {
      if (DEV_PLANE.target) return;
      server.config.logger.warn(`vite: /functions/v1 is NOT proxied — ${DEV_PLANE.refusal}`);
      server.middlewares.use((req, res, next) => {
        const path = String(req.url || "").split("?")[0];
        if (path !== "/functions/v1" && !path.startsWith("/functions/v1/")) return next();
        res.statusCode = 503;
        res.setHeader("content-type", "text/plain; charset=utf-8");
        res.end(`dev server: /functions/v1 is not proxied — ${DEV_PLANE.refusal}\n`);
      });
    },
  };
}

/* E1: one decision for the middleware AND the SPA's bounce to it. The SPA
 * reads `import.meta.env.VITE_STWIN_LOCAL_LIVE` (src/lib/local-live.js); it is
 * defined here from the same answer, so it can never point a signed-out browser
 * at a `/__local_live` this server does not serve. */
const LOCAL_LIVE = localLiveDecision(process.env);
/* "Dev: paste access token" on /login: never in the self-host office
 * (scripts/dev-plane.mjs devTokenDoor; src/lib/connect.js devTokenDoorShown). */
const DEV_TOKEN_DOOR = devTokenDoor(process.env);

export default defineConfig({
  plugins: [react(), devPlaneRefusal(), fictionSurfaceRedirect(), localLiveInject(LOCAL_LIVE), siteGate(), landingAtRoot()],
  define: {
    "import.meta.env.VITE_STWIN_LOCAL_LIVE": JSON.stringify(LOCAL_LIVE.allowed ? "1" : ""),
    "import.meta.env.VITE_STWIN_DEV_TOKEN_DOOR": JSON.stringify(DEV_TOKEN_DOOR.shown ? "1" : ""),
  },
  publicDir: "public",
  build: {
    outDir: "dist",
    emptyOutDir: true,
    // The size warning is not silenced. The four heaviest /os views and the
    // department templates are lazy chunks (OS.runtime.jsx); the main chunk
    // is measured by test/the-office-does-not-ship-every-room-on-first-paint.
    // dist/ is published to Cloudflare Pages. A source map ships the full
    // unminified app (~3 MB) — every component, comment and internal API shape
    // — to anyone who asks for the .map. No runtime behaviour depends on it.
    sourcemap: false,
  },
  server: {
    port: 8787,
    // Local SPA → Edge without waiting on CORS deploy (same-origin proxy).
    // The key "/functions/v1": is built in devFunctionsProxy() above, from
    // scripts/dev-plane.mjs; with no plane named the dev server proxies
    // nothing and devPlaneRefusal() answers 503 naming the fix.
    proxy: devFunctionsProxy(),
  },
});
