/**
 * THE DEPLOYED CSP NAMES THE SIGN-IN PLANE, NOT A WILDCARD (SEC-36,
 * security audit 2026-11-13).
 *
 * THE DEFECT. `public/_headers` allowed `connect-src https://*.supabase.co`:
 * any Supabase project on the internet, because the file is static and did not
 * know which project this build talks to. A script that got onto a page (an
 * injected dependency, an XSS) could post what it read to a Supabase project
 * of its own, and the CSP would let it.
 *
 * THE BUILD ALREADY KNOWS. The SPA reads `VITE_SUPABASE_URL` (and an absolute
 * `VITE_SUPABASE_FUNCTIONS_URL`, when one is set) at BUILD time
 * (src/lib/supabase-os-client.js), and a deploy build refuses without them
 * (bin/build-env-check.js). So `bin/prepare.js` calls `stampDeployedHeaders`
 * after the Vite build: `dist/_headers` gets exactly those origins inserted
 * into `connect-src`, after `'self'`, and nothing else changes.
 *
 * `public/_headers` itself — and the copy in functions/_middleware.js, whose
 * own pages (the password door, its 404s and redirects) connect nowhere —
 * carries the SAFE DEFAULT: no Supabase origin at all. A build with no plane
 * ships that default: it cannot sign anyone in anyway, and it never widens to
 * `*`. The production project ref is never written into tracked source; it
 * reaches dist/ only from the build's own settings.
 *
 * WHAT THE SPA CONNECTS TO, MEASURED 2026-11-16 (`grep -rn "fetch(\|new
 * WebSocket\|EventSource\|\.channel(" src web`): its own origin; the Supabase
 * project (auth, PostgREST and /functions/v1, all on VITE_SUPABASE_URL's
 * origin); https://mcp.sessiontwin.ai/health; the companion on
 * http://127.0.0.1:19234. Nothing subscribes to Supabase Realtime (no
 * `.channel(` anywhere), so `wss://<ref>.supabase.co` is NOT added: a CSP
 * that allows an origin nothing requests describes an intention, not the app.
 * Stripe and GitHub OAuth are navigations, not connections; connect-src does
 * not govern them.
 *
 * HOW THIS COULD STOP BEING A CHECK (rule 11), AND WHAT STOPS THAT. A setting
 * that is itself a wildcard (`https://*.supabase.co`), a bare scheme, not a
 * URL, or plain http to anything but this machine is REFUSED, never stamped:
 * a deploy build throws, a plain build warns and ships the default. After
 * stamping, the policy is re-read and any wildcard or scheme-only source in
 * connect-src throws, whatever put it there. And every Supabase project URL
 * that a shipped chunk carries must be in connect-src, or a deploy build
 * throws — so a plane the CSP forgot (the browser would refuse every sign-in)
 * is caught at build time, not by a customer.
 */
import { readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { buildSetting } from "./bundle-worker.js";

/** The settings the SPA connects with, in the order they are read. */
export const PLANE_SETTINGS = ["VITE_SUPABASE_URL", "VITE_SUPABASE_FUNCTIONS_URL"];

/** A Supabase project origin as it appears in a built chunk (global). */
const PROJECT_URL_IN_CHUNK = /https:\/\/[a-z0-9]{20}\.supabase\.co\b/g;

/**
 * One setting's value → its origin, or why it may not be stamped.
 * A relative value (`/functions/v1`, the dev proxy) is same-origin: nothing to add.
 * @returns {{ origin: string } | { refused: string } | null}
 */
export function planeOrigin(raw) {
  const s = String(raw ?? "").trim();
  if (!s || s.startsWith("/")) return null;
  if (s.includes("*")) return { refused: `${JSON.stringify(s)} is a wildcard` };
  let u;
  try { u = new URL(s); } catch { return { refused: `${JSON.stringify(s)} is not a URL` }; }
  if (u.username || u.password) return { refused: `${JSON.stringify(s)} carries credentials` };
  if (!u.hostname) return { refused: `${JSON.stringify(s)} names no host` };
  const local = /^(localhost|127\.0\.0\.1)$/i.test(u.hostname);
  if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) {
    return { refused: `${JSON.stringify(s)} is ${u.protocol} — only https (or http on this machine) is stamped` };
  }
  if (!/^[a-z0-9.-]+$/i.test(u.hostname)) return { refused: `${JSON.stringify(s)} has a host this stamp does not write into a policy` };
  return { origin: u.origin };
}

/**
 * The origins this build's SPA connects to for its plane, read the way the
 * Vite build reads them (environment first, then the .env files).
 * @returns {{ origins: string[], refused: string[] }}
 */
export function planeOrigins({ root, env = process.env } = {}) {
  const origins = [];
  const refused = [];
  for (const key of PLANE_SETTINGS) {
    const set = buildSetting({ root, env }, key);
    if (!set) continue;
    const r = planeOrigin(set.v);
    if (!r) continue;
    if (r.refused) refused.push(`${set.from}: ${r.refused}`);
    else if (!origins.includes(r.origin)) origins.push(r.origin);
  }
  return { origins, refused };
}

/** connect-src sources that let the browser reach any host, or any host on a scheme. */
export function connectSrcWildcards(policy) {
  const d = String(policy).split(";").map((p) => p.trim().split(/\s+/)).find(([n]) => n === "connect-src");
  if (!d) return ["(no connect-src directive: default-src governs, and this stamp does not read it)"];
  return d.slice(1).filter((s) => s.includes("*") || /^[a-z][a-z0-9+.-]*:$/i.test(s));
}

/**
 * The `_headers` text with `origins` inserted into every Content-Security-Policy
 * line's connect-src, right after `'self'`. Throws when a policy line has no
 * connect-src or no `'self'` in it — there is no right place to put them.
 */
export function withPlane(headersText, origins) {
  let policies = 0;
  const out = String(headersText).split("\n").map((line) => {
    const m = /^(\s+Content-Security-Policy:\s*)(.*)$/.exec(line);
    if (!m) return line;
    policies += 1;
    if (!origins.length) return line;
    const parts = m[2].split(";");
    const at = parts.findIndex((p) => p.trim().split(/\s+/)[0] === "connect-src");
    if (at < 0) throw new Error(`_headers: a Content-Security-Policy has no connect-src to name the plane in:\n  ${line.trim()}`);
    const words = parts[at].trim().split(/\s+/);
    const self = words.indexOf("'self'");
    if (self < 0) throw new Error(`_headers: connect-src has no 'self' to stamp the plane after:\n  ${parts[at].trim()}`);
    const kept = words.filter((w) => !origins.includes(w));
    kept.splice(kept.indexOf("'self'") + 1, 0, ...origins);
    const lead = parts[at].match(/^\s*/)[0];
    parts[at] = lead + kept.join(" ");
    return m[1] + parts.join(";");
  });
  if (!policies) throw new Error("_headers carries no Content-Security-Policy line — there is no policy to name the plane in");
  return out.join("\n");
}

/** Every Supabase project origin a shipped chunk carries. */
export function chunkPlaneOrigins(dist) {
  const dir = join(dist, "assets");
  if (!existsSync(dir)) return [];
  const seen = new Set();
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".js"))) {
    for (const m of readFileSync(join(dir, f), "utf8").matchAll(PROJECT_URL_IN_CHUNK)) seen.add(m[0]);
  }
  return [...seen].sort();
}

/**
 * Rewrites dist/_headers so connect-src names this build's plane, then
 * re-reads it. `required` (a deploy build) turns every finding into a throw;
 * otherwise findings come back as `warnings` and the default ships.
 * @returns {{ origins: string[], warnings: string[], policy: string }}
 */
export function stampDeployedHeaders({ dist, root, env = process.env, required = false }) {
  const file = join(dist, "_headers");
  if (!existsSync(file)) throw new Error(`${file} does not exist — the build ships no security headers at all`);
  const warnings = [];
  const fail = (msg) => { if (required) throw new Error(`DEPLOY BUILD REFUSED — ${msg}`); warnings.push(msg); };

  const { origins, refused } = planeOrigins({ root, env });
  for (const r of refused) fail(`connect-src: ${r}; it was NOT written into the CSP.`);

  const stamped = withPlane(readFileSync(file, "utf8"), origins);
  writeFileSync(file, stamped);

  const policies = stamped.split("\n").map((l) => /^\s+Content-Security-Policy:\s*(.*)$/.exec(l)?.[1]).filter(Boolean);
  for (const p of policies) {
    const wild = connectSrcWildcards(p);
    if (wild.length) throw new Error(`dist/_headers connect-src allows ${wild.join(" ")} — any host. Refused, whatever wrote it.`);
  }
  const allowed = new Set(policies.flatMap((p) => p.split(";").map((d) => d.trim().split(/\s+/)).find(([n]) => n === "connect-src")?.slice(1) || []));
  const missing = chunkPlaneOrigins(dist).filter((o) => !allowed.has(o));
  if (missing.length) {
    fail(`a shipped chunk calls ${missing.join(" ")}, which dist/_headers connect-src does not allow — the browser would refuse every sign-in. ` +
      `Set VITE_SUPABASE_URL to that project's https://<ref>.supabase.co address in the build's settings.`);
  }
  return { origins, warnings, policy: policies[0] || "" };
}
