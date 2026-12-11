/**
 * WHICH PLANE THIS MACHINE TALKS TO — CONFIGURATION, NEVER A DEFAULT.
 *
 * Until 2026-10-24 lib/cloud.js said
 *
 *     process.env.MORNING_SUPABASE_REF || "<the production project ref>"
 *
 * and lib/companion.js said it again in a comment. A stranger who cloned this
 * repository, ran `morning link` or `morning connect` and set nothing was
 * pointed at the hosted product's database without being told — and the open
 * source tree would have carried that ref as the answer to "where does my work
 * go". The maintainer decision of 2026-10-24 (Apache-2.0 release) is that the
 * production ref is never a default anywhere.
 *
 * So the plane is configuration, read at CALL time (not captured at module
 * load), from exactly these places, first one wins:
 *
 *   1. the machine's link, cloud.json `api_base` — written by `morning link`
 *      and `morning connect` (callers pass it in; this module never reads it,
 *      so the precedence at each call site stays the one it had)
 *   2. MORNING_API_BASE   — a full functions URL
 *   3. MORNING_SUPABASE_REF — a Supabase project ref, giving
 *      https://<ref>.supabase.co/functions/v1
 *   4. plane.json beside package.json — written into a DISTRIBUTION by whoever
 *      builds it (the hosted product's worker bundle names its own plane this
 *      way, so its ref lives in the build, not in either source tree). Never
 *      read in hosted mode: a hosted worker's plane is its environment only
 *      (lib/hosted.js, audit v2 M8).
 *
 * None of them set ⇒ `configuredPlane()` is null and every caller REFUSES BY
 * NAME with `PLANE_FIX` (rule 7). A setting that is present but malformed is
 * refused the same way, naming the setting — never skipped in favour of the
 * next source (rule 11: a bad value must not quietly become a different plane).
 */
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export const PACKAGED_PLANE_FILE = join(dirname(fileURLToPath(import.meta.url)), "..", "plane.json");

/**
 * The exact fix, in one place, for every refusal that has no plane.
 *
 * It names BOTH ways in (ruling R4, 2026-10-25), hosted first because most
 * readers are hosted: the Connect download from the office's Settings carries a
 * plane.json naming its plane (sessiontwin bin/bundle-worker.js), so a hosted
 * customer sets nothing; a self-hoster names their own plane. Until then this
 * sentence offered only the settings, which a hosted customer has no way to
 * know and should never need. It names no hosted address: the same sentence
 * reaches a self-hoster, who must not be pointed at the hosted product
 * (test/an-office-address-is-the-office-this-machine-is-linked-to.test.js).
 */
export const PLANE_FIX = "hosted: install the worker from the Connect download in your office's Settings "
  + "(Connect this machine → Install) — it carries a plane.json naming its plane, so nothing needs setting; "
  + "self-hosted: morning connect --api <functions URL> (your plane's), "
  + "or set MORNING_SUPABASE_REF=<project-ref> or MORNING_API_BASE=<functions URL>";

/** "no plane is configured for <what> — <fix>" */
export function planeNotConfiguredText(what = "this machine") {
  return `no plane is configured for ${what} — ${PLANE_FIX}`;
}

/** A Supabase project ref is one DNS label. Anything else is refused, not built into a URL. */
const REF_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const LOOPBACK_RE = /^(localhost|127\.0\.0\.1)$/i;

/**
 * The ref MORNING_SUPABASE_REF names, trimmed and lowercased; "" when unset.
 * @returns {{ ref: string } | { error: string }}
 */
export function supabaseRefSetting(env = process.env) {
  const raw = String(env?.MORNING_SUPABASE_REF ?? "").trim().toLowerCase();
  if (!raw) return { ref: "" };
  if (!REF_RE.test(raw)) {
    return { error: `MORNING_SUPABASE_REF=${JSON.stringify(raw)} is not a project ref (one DNS label, a-z 0-9 -) — ${PLANE_FIX}` };
  }
  return { ref: raw };
}

/** The configured ref, or "" (unset or malformed — `configuredPlane` says which). */
export function configuredSupabaseRef(env = process.env) {
  return supabaseRefSetting(env).ref || "";
}

/** https anywhere, or http on this machine only. Returns the base without a trailing slash, or null. */
export function normalizeApiBase(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  let u;
  try { u = new URL(s); } catch { return null; }
  if (u.protocol === "https:") return s.replace(/\/+$/, "");
  if (u.protocol === "http:" && LOOPBACK_RE.test(u.hostname)) return s.replace(/\/+$/, "");
  return null;
}

/**
 * plane.json in this package, if a distribution put one there.
 * @returns {null | { api_base: string, office_url?: string } | { error: string }}
 */
export function packagedPlane(file = PACKAGED_PLANE_FILE) {
  let text;
  try { text = readFileSync(file, "utf8"); } catch (e) {
    if (e?.code === "ENOENT") return null;
    return { error: `${file} could not be read (${e?.code || e?.message || e}) — fix or remove it, or ${PLANE_FIX}` };
  }
  let j;
  try { j = JSON.parse(text); } catch {
    return { error: `${file} is not JSON — fix or remove it, or ${PLANE_FIX}` };
  }
  const base = normalizeApiBase(j?.api_base);
  if (!base) return { error: `${file} names no usable api_base (https, or http on this machine) — fix or remove it, or ${PLANE_FIX}` };
  const office = normalizeApiBase(j?.office_url);
  return { api_base: base, ...(office ? { office_url: office } : {}) };
}

/**
 * The plane the configuration names, ignoring any link.
 *
 * @param {object} [env]
 * @param {{ packaged?: boolean, file?: string }} [opts] packaged:false = environment only (hosted mode)
 * @returns {null | { api_base: string, source: string, office_url?: string } | { error: string, source: string }}
 */
export function configuredPlane(env = process.env, { packaged = true, file } = {}) {
  const rawBase = String(env?.MORNING_API_BASE ?? "").trim();
  if (rawBase) {
    const base = normalizeApiBase(rawBase);
    if (!base) {
      return { source: "MORNING_API_BASE", error: `MORNING_API_BASE=${JSON.stringify(rawBase)} is not a plane address (https, or http on this machine) — ${PLANE_FIX}` };
    }
    return { api_base: base, source: "MORNING_API_BASE" };
  }
  const ref = supabaseRefSetting(env);
  if (ref.error) return { source: "MORNING_SUPABASE_REF", error: ref.error };
  if (ref.ref) return { api_base: `https://${ref.ref}.supabase.co/functions/v1`, source: "MORNING_SUPABASE_REF" };
  // Hosted mode (MORNING_HOSTED=1, the same test lib/hosted.js `hostedMode` makes)
  // takes its plane from its own environment only, whoever calls this.
  if (!packaged || String(env?.MORNING_HOSTED ?? "") === "1") return null;
  const p = packagedPlane(file);
  if (!p) return null;
  if (p.error) return { source: "plane.json", error: p.error };
  return { ...p, source: "plane.json" };
}

/** The configured plane's functions base, or "" when none (or a malformed one) is configured. */
export function configuredApiBase(env = process.env, opts) {
  const p = configuredPlane(env, opts);
  return p && !p.error ? p.api_base : "";
}

/** Why `configuredApiBase` is "" — the sentence a refusal prints. */
export function planeProblem(env = process.env, opts, what) {
  const p = configuredPlane(env, opts);
  if (p?.error) return p.error;
  if (!p) return planeNotConfiguredText(what);
  return null;
}

/**
 * The plane a LINKED call goes to: the link first (cloud.json), then the
 * configuration. "" means there is none — the caller refuses with `planeProblem`.
 */
export function planeBaseFor(cfg, env = process.env, extra = "") {
  const linked = String(cfg?.api_base || cfg?.api || extra || "").trim();
  if (linked) return linked.replace(/\/+$/, "");
  return configuredApiBase(env);
}
