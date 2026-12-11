/**
 * WHERE A FINISHED MISSION CAN BE SEEN — THE OFFICE THIS MACHINE IS LINKED TO.
 *
 * MEASURED 2026-10-24, on a self-hosted Company OS (`npm run selfhost` in the
 * sessiontwin repository): a mission claimed from a plane on 127.0.0.1 was
 * verified PASS, and `morning watch` ended with
 *
 *     Dashboard: https://sessiontwin.ai/app?mission=5abba715-…
 *
 * — the hosted product, where that mission does not exist. Three call sites in
 * bin/morning.js hard-coded that address. A self-hoster following it would be
 * sent to someone else's sign-in page for their own work.
 *
 * THE RULE (2026-10-24: every office address morning prints, not only this
 * line — `upgrade`, the token hint, doctor's fix line). The office is:
 *   1. the office recorded with the link (cloud.json `office_url`, which
 *      `morning connect` takes from the plane's own approval page);
 *   2. else MORNING_OFFICE_URL;
 *   3. else the office a distribution's plane.json names, for that same plane;
 * and a loopback plane only ever has a loopback office, and the reverse.
 * With none of those, the hosted office is used ONLY when the plane is the
 * hosted one — its plane lives on the hosted domain. Otherwise there is no
 * address: the line says where to look, and never guesses the hosted product
 * (which used to be the answer for every plane that was not loopback, and for
 * no link at all).
 */
import { configuredPlane, packagedPlane, planeBaseFor } from "./plane.js";

export const HOSTED_OFFICE = "https://sessiontwin.ai";

const LOOPBACK_HOST = /^(127\.0\.0\.1|localhost|\[::1\]|::1)$/i;

export function isLoopbackHttp(raw) {
  try {
    const u = new URL(String(raw || "").trim());
    return (u.protocol === "http:" || u.protocol === "https:") && LOOPBACK_HOST.test(u.hostname);
  } catch {
    return false;
  }
}

/** The origin of the approval page the plane named, or null. */
export function officeOriginOf(verificationUri) {
  try {
    const u = new URL(String(verificationUri || "").trim());
    return u.protocol === "http:" || u.protocol === "https:" ? u.origin : null;
  } catch {
    return null;
  }
}

function originOf(raw) {
  try {
    const u = new URL(String(raw || "").trim());
    return u.protocol === "http:" || u.protocol === "https:" ? u.origin : null;
  } catch {
    return null;
  }
}

const HOSTED_HOST = new URL(HOSTED_OFFICE).hostname;

/** Is this plane on the hosted product's own domain? */
function onHostedDomain(api) {
  try {
    const h = new URL(api).hostname.toLowerCase();
    return h === HOSTED_HOST || h.endsWith(`.${HOSTED_HOST}`);
  } catch {
    return false;
  }
}

/** `raw`'s origin when it may be the office of plane `api`: a loopback office
 *  only for a loopback plane, and https otherwise. Else null. */
function officeOfKind(raw, api) {
  const o = originOf(raw);
  if (!o) return null;
  const local = isLoopbackHttp(api);
  if (isLoopbackHttp(o) !== local) return null;
  if (!local && !o.startsWith("https:")) return null;
  return o;
}

function sameApi(a, b) {
  const n = (x) => String(x || "").trim().replace(/\/+$/, "");
  return Boolean(n(a)) && n(a) === n(b);
}

/**
 * The office a NEW link to plane `api` records as cloud.json `office_url`
 * (2026-10-25). Until then only `morning connect` recorded one, so a Mac paired
 * by the companion's `/pair` (removed 2026-11-13, SEC-05) or linked by
 * `morning link` knew no office, and every office address it printed became a
 * sentence or a refusal.
 *
 *   `office`   the office that made this link — the office `morning link`'s
 *              configuration names for that plane (its one caller today;
 *              `/connect` records its approval page's origin itself, in
 *              lib/device-connect.js);
 *   `previous` the link being replaced: its office is kept for the SAME plane,
 *              so a re-pair with no Origin does not forget it.
 * Only an office of the plane's own kind is recorded (`officeOfKind`).
 * @returns {string|undefined}
 */
export function officeToRecord({ api, office, previous } = {}) {
  const o = officeOfKind(office, api);
  if (o) return o;
  if (previous && sameApi(previous.api_base || previous.api, api)) {
    const kept = officeOfKind(previous.office_url, api);
    if (kept) return kept;
  }
  return undefined;
}

/**
 * The office an EXISTING link should record, learned from this distribution's
 * plane.json (K3, PROD-GATES-2026-10-28 §5 case A).
 *
 * A Mac linked before 2026-10-24 has cloud.json with `api_base` and no
 * `office_url`. A worker from a Connect download carries plane.json naming that
 * plane's office, so `officeFor` finds it — but only while that worker stays
 * installed. Recording it makes the link carry its own office.
 *
 * Answers only when ALL hold, else undefined:
 *   - `meta` is a live link (not revoked) that names a plane and records no
 *     `office_url` at all — an office already recorded is never replaced;
 *   - this package's plane.json names the SAME plane, and an office of that
 *     plane's kind (a loopback office only for a loopback plane, https else);
 *   - `used` is that office — the address the caller just acted on. With
 *     MORNING_OFFICE_URL in force the caller used the environment's office,
 *     and recording plane.json's would outrank their setting next run.
 * MORNING_OFFICE_URL itself is never an answer: it is theirs to change.
 * Never in hosted mode, whose plane is its environment only.
 * @returns {string|undefined}
 */
export function officeToLearn(meta, used, env = process.env, file) {
  if (!meta || typeof meta !== "object" || meta.revoked_at) return undefined;
  if (meta.office_url !== undefined && meta.office_url !== null && meta.office_url !== "") return undefined;
  if (String(env?.MORNING_HOSTED ?? "") === "1") return undefined;
  const api = String(meta.api_base || meta.api || "").trim().replace(/\/+$/, "");
  if (!api) return undefined;
  const p = packagedPlane(file);
  if (!p || p.error || !sameApi(p.api_base, api)) return undefined;
  const o = officeOfKind(p.office_url, api);
  if (!o || o !== originOf(used)) return undefined;
  return o;
}

/**
 * The office of the plane this machine uses, or null when none is known.
 * @param {object|null} cfg the link (cloud.json), if any
 * @returns {null | { url: string, hosted: boolean }}
 */
export function officeFor(cfg, env = process.env) {
  const api = planeBaseFor(cfg, env);
  if (!api) {
    // No plane at all: only an office the user named themselves.
    const o = originOf(env?.MORNING_OFFICE_URL);
    return o ? { url: o, hosted: o === HOSTED_OFFICE } : null;
  }
  const local = isLoopbackHttp(api);
  const plane = configuredPlane(env);
  const declared = [
    cfg?.office_url,
    env?.MORNING_OFFICE_URL,
    plane && !plane.error && plane.api_base === api ? plane.office_url : undefined,
  ];
  for (const raw of declared) {
    const o = officeOfKind(raw, api);
    if (o) return { url: o, hosted: o === HOSTED_OFFICE };
  }
  if (!local && onHostedDomain(api)) return { url: HOSTED_OFFICE, hosted: true };
  return null;
}

/** "<office>/settings", or null. */
export function officeSettingsUrl(cfg, env = process.env) {
  const o = officeFor(cfg, env);
  return o ? `${o.url}/settings` : null;
}

/** Where Settings is, as a phrase: the URL, or the office of the named plane. */
export function settingsPlace(cfg, env = process.env) {
  const url = officeSettingsUrl(cfg, env);
  if (url) return url;
  const api = planeBaseFor(cfg, env);
  return api ? `Settings in the office of the plane ${api}` : "Settings in your office";
}

/** The line printed after a mission: where the user can open it. */
export function missionLinkLine(missionId, cfg, env = process.env) {
  const id = encodeURIComponent(String(missionId));
  const office = officeFor(cfg, env);
  if (office?.hosted) return `Dashboard: ${HOSTED_OFFICE}/app?mission=${id}`;
  if (office) return `Office: ${office.url}/os?view=mission&id=${id}`;
  const api = planeBaseFor(cfg, env);
  if (isLoopbackHttp(api)) {
    return `Office: this machine is linked to a local plane (${api}) — open mission ${missionId} in the office it serves`;
  }
  if (api) return `Office: open mission ${missionId} in the office of the plane ${api}`;
  return `Office: open mission ${missionId} in your office (this machine is not linked to a plane)`;
}
