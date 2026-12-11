/**
 * DEVICE-CODE PAIRING — a Mac is connected by a code the user approves, not by a
 * token the user pastes (RFC 8628 shape).
 *
 *   `morning connect`  → device_code_start  (no credential: the Mac has none)
 *                      ← device_code (secret, stays on the Mac), user_code,
 *                        verification_uri, expires_in, interval
 *                        (never a verification_uri_complete: SEC-12)
 *   the owner, signed in, opens verification_uri, TYPES the user code the Mac
 *   printed, reads the machine name, and presses Approve
 *   (device_code_approve) or Deny.
 *   `morning connect`  → device_code_poll every `interval` seconds
 *                      ← pending | slow_down | denied | expired | the token, ONCE
 *
 * THERE IS STILL ONE MINTING DOOR. Approval arms the workspace's existing
 * device-pair challenge (`begin_device_pair`) with the device_code's hash as
 * the secret; the poll that finds the pairing approved redeems through the
 * same `redeem_device_pair` path `complete_device_pair` uses. The device_code
 * IS the exchange token, so it is minted by `mintExchangeToken` and hashed by
 * `hashExchangeToken` — the same two functions, not a parallel pair.
 *
 * Pure helpers only. The handler lives in `workspace/index.ts`; the atomic
 * state changes live in migration 20260927120000.
 */
import { sliceChars } from "./char-length.ts";
import { configuredSiteOrigin } from "./site-origin.ts";

/** How long a pairing may wait for them. Same window as the companion pair. */
export { DEVICE_PAIR_TTL_MS as DEVICE_CODE_TTL_MS } from "./device-pair.ts";

/** Seconds the Mac waits between polls; a faster poll is answered slow_down. */
export const DEVICE_CODE_POLL_INTERVAL_S = 5;

/**
 * Polls one pairing may make before it is expired for good. The TTL allows
 * 600 s / 5 s = 120 polls at the stated interval; the cap leaves headroom for
 * clock skew and retries and no more.
 */
export const DEVICE_CODE_MAX_POLLS = 180;

/**
 * Live pending pairings the plane will hold before refusing a new start FROM
 * A SOURCE THAT ALREADY HAS ONE WAITING. A source with nothing waiting is
 * admitted past it, up to twice this number, the hard ceiling (SEC-28,
 * migration 20261115121000): filling the cap no longer turns a first-time Mac
 * away. The bound that keeps one caller from filling it at all is the
 * per-source cap below, fifty times smaller.
 */
export const DEVICE_CODE_MAX_PENDING = 500;

/**
 * Live pending pairings one source (one caller address, stored hashed) may
 * hold. A person re-running `morning connect`, or an office of Macs behind one
 * NAT, fits; an anonymous loop that would fill the global cap does not.
 */
export const DEVICE_CODE_MAX_PENDING_PER_SOURCE = 10;

/**
 * The migration holding `device_pairing_start`'s live definition, named in the
 * operator hint when a plane has no pairing function at all. The hint named
 * 20260927120000 for as long as two later files redefined the function
 * (register M4); a-mac-can-start-pairing-whichever-deployed-first reads the
 * migrations and fails when a later file redefines it and this does not move.
 */
export const DEVICE_PAIRING_START_MIGRATION = "20261115121000";

/**
 * "No function takes these argument names": PostgREST's PGRST202, or
 * Postgres's own undefined_function (42883). What an RPC call meets when the
 * Edge and the migrations were deployed in different orders.
 */
export function isMissingRpcSignature(err: { code?: unknown; message?: unknown } | null | undefined): boolean {
  if (!err) return false;
  const code = String(err.code || "");
  return code === "PGRST202" || code === "42883"
    || /could not find the function/i.test(String(err.message || ""));
}

/** Wrong user codes one signed-in approver may type per window. */
export const DEVICE_CODE_MAX_MISSES = 10;
export const DEVICE_CODE_MISS_WINDOW_S = 15 * 60;

/**
 * RFC 8628 §6.1's suggested alphabet: twenty consonants, no vowels (no words),
 * no 0/O/1/I confusion. Eight of them is 20^8 ≈ 2.56e10.
 */
export const USER_CODE_ALPHABET = "BCDFGHJKLMNPQRSTVWXZ";
export const USER_CODE_LENGTH = 8;

/** Unbiased: bytes ≥ 240 are redrawn, so every letter is equally likely. */
export function mintUserCode(): string {
  let out = "";
  while (out.length < USER_CODE_LENGTH) {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    for (const b of bytes) {
      if (b >= 240) continue;
      out += USER_CODE_ALPHABET[b % USER_CODE_ALPHABET.length];
      if (out.length === USER_CODE_LENGTH) break;
    }
  }
  return out;
}

/**
 * What the user typed, as the database stores it — or "" when it cannot be a code.
 * Case, spaces and the dash are forgiven; a letter outside the alphabet is not
 * silently mapped to one inside it.
 */
export function normalizeUserCode(raw: unknown): string {
  const s = String(raw ?? "").toUpperCase().replace(/[\s-]/g, "");
  if (s.length !== USER_CODE_LENGTH) return "";
  for (const ch of s) if (!USER_CODE_ALPHABET.includes(ch)) return "";
  return s;
}

/**
 * Which caller a start came from — the only thing that tells two anonymous
 * callers apart. Cloudflare's `cf-connecting-ip` first (a client cannot set it
 * through Cloudflare), then `x-real-ip`, then the first `x-forwarded-for` hop.
 * Which of these the hosted gateway sets, and whether it overwrites a
 * client-sent value, is NOT_MEASURED against production; a spoofable header
 * degrades this to the global backstop, never below it. "" when none is
 * present: those callers share one source.
 */
export function pairingSource(headers: Headers): string {
  const first = (name: string) => String(headers.get(name) ?? "").split(",")[0].trim().toLowerCase().slice(0, 64);
  return first("cf-connecting-ip") || first("x-real-ip") || first("x-forwarded-for");
}

/**
 * A code the user has ALREADY decided, named only to the company it concerns — the
 * rule `device_pairing_decide` applies in SQL (20260929140000), for the
 * lookup door that reads the table itself. Approved (or already collected)
 * into this company, or denied by this same approver; anything else is null,
 * so another company's owner typing a used code learns nothing (F175).
 */
export function decidedForHer(
  row: Record<string, unknown> | null | undefined,
  workspaceId: string,
  actor: string,
): "approved" | "denied" | null {
  if (!row) return null;
  const status = String(row.status || "");
  if ((status === "approved" || status === "consumed") && String(row.approved_workspace_id || "") === workspaceId) {
    return "approved";
  }
  if (status === "denied" && String(row.decided_by || "") === actor) return "denied";
  return null;
}

/** ABCD-EFGH, the form printed on the Mac and shown on the page. */
export function formatUserCode(code: string): string {
  return code.length === USER_CODE_LENGTH ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
}

/**
 * The machine's name as the Mac reported it. It is UNTRUSTED (anyone can start
 * a pairing and call their machine anything), so it is shown to them as a
 * label the user checks, never as proof of which machine is asking. Control
 * characters are dropped and the length is capped at the column's limit.
 */
export function sanitizeMachineLabel(raw: unknown): string {
  // deno-lint-ignore no-control-regex
  return sliceChars(String(raw ?? "").replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim(), 64);
}

/**
 * Where the user approves. The SPA serves it on /settings (an existing shell on
 * every host), so no new static route is needed. SITE_URL is sometimes set to
 * a full URL (…/login); only its origin is used.
 *
 * null when SITE_URL is unset or unparseable — there is NO fallback origin
 * (`site-origin.ts`): a pairing link to somebody else's office would carry
 * this Mac's user code there. `device_code_start` refuses by name on null,
 * before anything is written.
 */
export function verificationUri(siteUrl: unknown): string | null {
  const origin = configuredSiteOrigin(siteUrl);
  /* `?pair=` with NO value (SEC-12): it opens the approval page (the SPA
   * routes any `pair` parameter there, `src/lib/approve-mac.js`) with an
   * empty code field, so the user types the code the Mac printed. The plane no
   * longer serves a `verification_uri_complete` with the code prefilled: that
   * link was a one-click phish — anyone could start a pairing under any
   * machine name and send the owner a link on the real origin whose only
   * remaining step was Approve (RFC 8628 §5.4). Making their carry the code
   * from the machine's screen to the page is the check that it is them
   * machine. */
  return origin === null ? null : `${origin}/settings?pair=`;
}

/**
 * WHAT APPROVING GRANTS — one sentence set, served to the page from the plane
 * so the words cannot drift from the credential they describe. Each clause is
 * a fact about `CLI_TOKEN_SCOPES` / `CLI_TOKEN_OWNER_ACTIONS` in `iam.ts` and
 * about `workspaces.cli_token_hash` being one column.
 */
export const DEVICE_CODE_GRANT = Object.freeze([
  "This machine receives your company's machine credential.",
  "With it, the worker on this machine can read your company's work, start and claim missions, run them on this machine, put questions in your queue, and send back steps, verdicts and evidence.",
  "It cannot invite or remove people, change your plan or billing, approve other machines, or delete the company.",
  "Your company has one machine credential. If another machine is connected now, it stops receiving work once this machine finishes connecting.",
  "You can cut this machine off at any time in Settings → Connections.",
]);

/* ──────────── WHO IS ASKING, AS COARSELY AS IS STILL USEFUL (SEC-12) ──────────── */

/**
 * The approver used to see one thing about the request: the machine label,
 * which the requester chooses. These two add what the REQUEST said about
 * itself — a country and a client family — and `created_at` gives the time,
 * so a code that arrived from another country, or from a script rather than
 * `morning connect`, or twenty minutes before the user sat down, reads as such.
 *
 * Privacy: the raw address is never stored (only `source_hash`, for the cap);
 * the country is two letters; the user-agent is reduced to one word of the
 * closed vocabulary below, never stored verbatim.
 *
 * Trust: both are what the request REPORTED. A user-agent is set by the
 * caller; the country header is set by the edge network in front of the plane
 * (Cloudflare's `cf-ipcountry`), and whether the hosted gateway lets a
 * client-sent value through is NOT_MEASURED against production. The page says
 * "as the request reported it", and these are a reason to Deny, never proof
 * that it is safe to Approve.
 */
export const REQUESTER_COUNTRY_HEADERS = Object.freeze(["cf-ipcountry", "x-vercel-ip-country", "x-country-code"]);

/** ISO 3166-1 alpha-2 (or Cloudflare's T1 for Tor), uppercase; null when absent or unknown ("XX"). */
export function requesterCountry(headers: Headers): string | null {
  for (const name of REQUESTER_COUNTRY_HEADERS) {
    const v = String(headers.get(name) ?? "").trim().toUpperCase();
    if (!v) continue;
    if (v === "XX") return null;
    return /^[A-Z][A-Z0-9]$/.test(v) ? v : null;
  }
  return null;
}

/** The closed vocabulary a user-agent is reduced to. */
export const REQUESTER_AGENT_FAMILIES = Object.freeze([
  "morning",
  "node",
  "deno",
  "curl",
  "python",
  "go",
  "browser",
  "other",
] as const);
export type RequesterAgentFamily = (typeof REQUESTER_AGENT_FAMILIES)[number];

/**
 * One word for the client that sent the request, or null when it sent no
 * user-agent at all. `morning connect` uses Node's fetch, which says `node`
 * unless morning names itself — so `node` is the expected answer today.
 */
export function requesterAgentFamily(userAgent: unknown): RequesterAgentFamily | null {
  const ua = String(userAgent ?? "").trim().toLowerCase();
  if (!ua) return null;
  if (/\bmorning\b/.test(ua)) return "morning";
  if (/^curl\//.test(ua)) return "curl";
  if (/python|aiohttp|httpx/.test(ua)) return "python";
  if (/^go-http-client/.test(ua)) return "go";
  if (/\bdeno\b/.test(ua)) return "deno";
  if (ua === "node" || /^node\b|undici|node-fetch|axios/.test(ua)) return "node";
  if (/^mozilla\//.test(ua)) return "browser";
  return "other";
}
