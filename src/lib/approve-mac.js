/**
 * The approval page's decisions, kept out of JSX so a suite can run them.
 *
 * The page is where the founder approves a Mac that ran `morning connect`:
 * the Mac printed a user code and the URL `/settings?pair=<code>`, the user opens
 * it signed in, sees the machine's name and what approving grants, and
 * approves or denies. The plane decides (`device_code_lookup` /
 * `device_code_approve` / `device_code_deny`, owner-only); this file only
 * decides what to show.
 */

/** The query parameter the plane's `verification_uri_complete` carries. */
export const PAIR_PARAM = "pair";

/** True when this /settings load is an approval, not the Settings page. */
export function isPairingSearch(search) {
  try {
    return new URLSearchParams(String(search || "")).has(PAIR_PARAM);
  } catch {
    return false;
  }
}

/**
 * The code a link carries, as the Mac printed it (ABCD-EFGH), or "" when the
 * link carried nothing usable. Never a guess: a value that is not eight
 * letters of the code alphabet is dropped, not repaired.
 *
 * NOT used to pre-fill the approval field (security audit 2026-11-13,
 * SEC-12): a link is something anyone can send them, so the code must be typed
 * from their own machine's screen. Kept as the parser of the link's shape.
 */
export function codeFromSearch(search) {
  let raw = "";
  try {
    raw = new URLSearchParams(String(search || "")).get(PAIR_PARAM) || "";
  } catch {
    return "";
  }
  const s = raw.toUpperCase().replace(/[\s-]/g, "");
  if (!/^[BCDFGHJKLMNPQRSTVWXZ]{8}$/.test(s)) return "";
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}

/** The companies this person owns, by the rule the plane's owner gate uses. */
export function ownedWorkspaces(list, email) {
  const me = String(email || "").trim().toLowerCase();
  if (!me) return [];
  return (Array.isArray(list) ? list : []).filter(
    (w) => String(w?.owner_email || "").trim().toLowerCase() === me,
  );
}

/**
 * Which owned company the approval goes to: the one the user last had open, when
 * the user owns it, else the first the user owns. Null when the user owns none — the page
 * then says only the owner can connect a Mac, and offers no button.
 */
export function approvalWorkspace(list, email, remembered) {
  const owned = ownedWorkspaces(list, email);
  if (!owned.length) return null;
  return owned.find((w) => w.id === remembered) || owned[0];
}

/**
 * The client families the plane reduces a user-agent to
 * (`supabase/functions/_shared/device-code.ts` REQUESTER_AGENT_FAMILIES), in
 * words the user reads. A word the plane did not send is shown as "an unrecognised
 * client", never guessed.
 */
export const AGENT_FAMILY_WORDS = Object.freeze({
  morning: "the morning CLI",
  node: "a Node.js program (what morning connect uses)",
  deno: "a Deno program",
  curl: "curl",
  python: "a Python program",
  go: "a Go program",
  browser: "a web browser",
  other: "an unrecognised client",
});

/** Two letters to a country name the user reads; the letters when no name is known. */
export function countryName(code, locale) {
  const c = String(code || "").trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9]$/.test(c)) return "";
  if (c === "T1") return "the Tor network";
  try {
    const name = new Intl.DisplayNames(locale ? [locale] : undefined, { type: "region" }).of(c);
    return name && name !== c ? name : c;
  } catch {
    return c;
  }
}

/**
 * "Requested from <country>, <client>, <n> minutes ago" — what the request
 * that is waiting reported about itself (SEC-12). Each part the plane did not
 * record says so; nothing is filled in. Null when there is no requester at all
 * (a plane from before this field).
 */
export function requesterSentence(requester, nowMs = Date.now(), locale) {
  if (!requester || typeof requester !== "object") return null;
  const country = countryName(requester.country, locale) || "an unrecorded country";
  const agent = requester.agent == null
    ? "an unrecorded client"
    : (AGENT_FAMILY_WORDS[requester.agent] || AGENT_FAMILY_WORDS.other);
  const at = Date.parse(String(requester.requested_at || ""));
  let when = "at an unrecorded time";
  if (Number.isFinite(at)) {
    const minutes = Math.max(0, Math.floor((Number(nowMs) - at) / 60000));
    when = minutes === 0 ? "less than a minute ago" : minutes === 1 ? "1 minute ago" : `${minutes} minutes ago`;
  }
  return `Requested from ${country}, ${agent}, ${when}`;
}
