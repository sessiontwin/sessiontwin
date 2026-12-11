/**
 * Connected accounts — what is offered, what is real, and where the key lives.
 *
 * docs/SOCIAL-SUPER-AGENT.md §5.3 · §6 · §12.4.
 *
 * WHY THERE IS NO PER-NETWORK OAUTH HERE. §6 chose an aggregator for the MVP
 * for exactly this reason: "founder Connect stays one click per network;
 * app-review for TikTok/LinkedIn/X is not the MVP." The founder links their pages
 * with the publisher and gives this product one key. Running five OAuth apps —
 * each with its own review, redirect, and refresh worker — to reach the same
 * place would be the cathedral GO.md warns about.
 *
 * A previous draft of this file carried a full signed-state OAuth flow with no
 * token exchange behind it: a Connect button that returned 501, and a tested
 * library nothing called. That is a vacuous check wearing a security jacket, so
 * it was removed rather than left to look like progress. When §8's direct
 * Meta/LinkedIn adapters land they bring their own flow, modelled on
 * `base44/shared/gmail-oauth.js` — which already carries the two properties
 * that matter (state secret fails closed, redirect chosen by the server, never
 * by the caller).
 *
 * WHAT DID NOT CHANGE: nothing here can produce a Connected without a stored
 * credential, and the credential is never in the clear and never in a browser
 * payload.
 */

/** §5.3 — the buttons, in the order the founder sees them. */
export const CONNECTABLE_NETWORKS = Object.freeze([
  "linkedin",
  "instagram",
  "facebook",
  "x",
] as const);

function envGet(key: string): string | undefined {
  try {
    // deno-lint-ignore no-explicit-any
    const d = (globalThis as any).Deno;
    if (d?.env?.get) return d.env.get(key);
  } catch { /* not Deno */ }
  // deno-lint-ignore no-explicit-any
  return (globalThis as any).process?.env?.[key];
}

/**
 * The secret that encrypts publisher keys at rest. Throws rather than
 * defaulting — an operator who has not set it cannot connect anything, which is
 * the correct failure. A dev fallback here would mean every deployment that
 * forgot the variable stores customer credentials under a key in the source.
 */
export function accountSecret(): string {
  const secret = String(
    envGet("SOCIAL_ACCOUNT_SECRET") || envGet("ENCRYPTION_SECRET") || "",
  ).trim();
  if (!secret) {
    throw new Error("Operator must set SOCIAL_ACCOUNT_SECRET before an account can be connected");
  }
  return secret;
}

/**
 * What each button may say before any row exists.
 *
 * `configured` is now a property of the DEPLOYMENT (is there a publisher at
 * all), not of a per-network OAuth app. X keeps its own sentence because §8
 * says its API is paid and a founder who cannot connect it deserves the actual
 * reason rather than a generic one.
 *
 * @param publisherReady whether this deployment has a publisher configured
 */
export function networkConfig(network: string, publisherReady: boolean) {
  const id = String(network || "").trim().toLowerCase();
  if (!publisherReady) {
    return {
      network: id,
      configured: false,
      blocked_reason: "No publisher is configured on this deployment — nothing can be connected yet.",
    };
  }
  if (id === "x") {
    return {
      network: id,
      configured: true,
      blocked_reason: "X needs a paid API — it works only if your publisher key covers it.",
    };
  }
  return { network: id, configured: true, blocked_reason: null };
}

/** Every connect button, with its honest state. Never all-green by default. */
export function connectableNetworks(publisherReady: boolean) {
  return CONNECTABLE_NETWORKS.map((n) => networkConfig(n, publisherReady));
}

/**
 * What the browser may see of an account row.
 *
 * The credential never leaves the server, and `connected` is reported only when
 * one is actually on record — a status column read back without that check
 * would let a bad write show a Connected button with nothing behind it.
 */
export function publicSocialAccount(row: Record<string, unknown>) {
  const hasToken = Boolean(String(row?.token_ciphertext || "").trim());
  const claims = String(row?.status || "disconnected");
  return {
    network: row.network,
    display_name: row.display_name || null,
    status: claims === "connected" && !hasToken ? "disconnected" : claims,
    token_expires_at: row.token_expires_at || null,
    adapter: row.adapter || "none",
    connected_at: row.connected_at || null,
    disconnected_reason: row.disconnected_reason || null,
  };
}

/* ── credential at rest ─────────────────────────────────────────────────── */

function b64url(input: Uint8Array): string {
  let bin = "";
  for (const b of input) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlDec(str: string): Uint8Array {
  const pad = str.length % 4 === 0 ? "" : "=".repeat(4 - (str.length % 4));
  const bin = atob(str.replace(/-/g, "+").replace(/_/g, "/") + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * AES-GCM under a key derived from the operator secret.
 *
 * §6 says tokens are "encrypted at rest, workspace-scoped". This is the whole
 * of that promise, so it is deliberately small enough to read: a random 12-byte
 * nonce per credential, prepended to the ciphertext. There is no code path that
 * stores a credential in the clear.
 */
async function aesKey(): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(accountSecret()));
  return crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export async function encryptToken(plaintext: string): Promise<string> {
  const value = String(plaintext ?? "");
  if (!value) throw new Error("refusing to store an empty credential");
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, await aesKey(), new TextEncoder().encode(value)),
  );
  const out = new Uint8Array(nonce.length + sealed.length);
  out.set(nonce, 0);
  out.set(sealed, nonce.length);
  return b64url(out);
}

export async function decryptToken(ciphertext: unknown): Promise<string> {
  const raw = b64urlDec(String(ciphertext || ""));
  if (raw.length <= 12) throw new Error("credential is not readable");
  const opened = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: raw.slice(0, 12) },
    await aesKey(),
    raw.slice(12),
  );
  return new TextDecoder().decode(opened);
}
