/**
 * The publisher. §8 — one interface, one MVP implementation, vendor in a row.
 *
 * The vendor chosen for MVP is **Ayrshare** (documented here so the choice is
 * not folklore): a single key-per-workspace API that posts to LinkedIn, Meta
 * and X without this product needing its own app review on each platform. §6
 * calls the aggregator "a replaceable adapter" — so the interface, not the
 * vendor, is the thing being committed to. Direct Meta/LinkedIn adapters land
 * behind this same function later.
 *
 * What this file refuses to do: pretend. `resolveAdapter` returns null when no
 * publisher is configured, and the caller turns that into Blocked. There is no
 * branch anywhere below that returns `ok: true` without a real response body,
 * so no configuration mistake can produce a Live post.
 */
import type { AdapterFn, AdapterResult } from "./social-publish-edge.ts";
import { decryptToken } from "./social-account-edge.ts";

const AYRSHARE_ENDPOINT = "https://api.ayrshare.com/api/post";

function envGet(key: string): string | undefined {
  try {
    // deno-lint-ignore no-explicit-any
    const d = (globalThis as any).Deno;
    if (d?.env?.get) return d.env.get(key);
  } catch { /* not Deno */ }
  // deno-lint-ignore no-explicit-any
  return (globalThis as any).process?.env?.[key];
}

export function publisherConfigured(): boolean {
  return Boolean(String(envGet("AYRSHARE_API_KEY") || "").trim());
}

/** The sentence a founder gets when this deployment has no publisher at all. */
export const NO_PUBLISHER =
  "No publisher is configured on this deployment, so nothing can go out. The post stays scheduled.";

/**
 * Ayrshare's response, read strictly.
 *
 * `id` and a URL or nothing. A 200 whose body carries neither is `ok: null` —
 * the request went somewhere and we do not know what happened, which is exactly
 * what Unknown means (§4). Rounding it to success is the failure mode this
 * whole track is written against.
 */
export function readAyrshareResponse(status: number, payload: unknown): AdapterResult {
  const bodyObj = (payload && typeof payload === "object" ? payload : {}) as Record<string, unknown>;
  if (status === 401 || status === 403) {
    return { ok: false, retryable: false, error: `401 unauthorized — the connected account was rejected` };
  }
  if (status === 429 || status >= 500) {
    return { ok: false, retryable: true, error: `platform returned ${status}` };
  }
  if (status >= 400) {
    const why = String(bodyObj.message || bodyObj.error || `platform returned ${status}`);
    return { ok: false, retryable: false, error: why };
  }
  const first = Array.isArray(bodyObj.postIds) ? bodyObj.postIds[0] : null;
  const entry = (first && typeof first === "object" ? first : {}) as Record<string, unknown>;
  const id = String(entry.id ?? bodyObj.id ?? "").trim();
  const url = String(entry.postUrl ?? bodyObj.postUrl ?? "").trim();
  if (id && url) return { ok: true, post_id: id, permalink: url };
  return { ok: null, error: "the platform accepted the request but returned no post id" };
}

/**
 * What the publisher says is actually linked, read strictly.
 *
 * This is what makes Connect real without this product running its own OAuth
 * app on five platforms — §6's reason for choosing an aggregator. The founder
 * links their pages inside the publisher; we ask the publisher what it sees, and
 * we write a `connected` row ONLY for a network it names. A key that is valid
 * but has nothing linked produces zero accounts, not four green buttons.
 */
export function readLinkedAccounts(status: number, payload: unknown): {
  ok: boolean;
  error: string | null;
  accounts: Array<{ network: string; external_id: string | null; display_name: string | null }>;
} {
  if (status === 401 || status === 403) {
    return { ok: false, error: "That key was rejected by the publisher.", accounts: [] };
  }
  if (status >= 400) {
    return { ok: false, error: `The publisher answered ${status}.`, accounts: [] };
  }
  const obj = (payload && typeof payload === "object" ? payload : {}) as Record<string, unknown>;
  const list = Array.isArray(obj.activeSocialAccounts)
    ? obj.activeSocialAccounts
    : Array.isArray(obj.displayNames)
      ? obj.displayNames
      : [];
  const accounts = [];
  for (const entry of list) {
    if (typeof entry === "string") {
      accounts.push({ network: entry.toLowerCase(), external_id: null, display_name: null });
      continue;
    }
    const row = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
    const network = String(row.platform ?? row.network ?? "").trim().toLowerCase();
    if (!network) continue;
    accounts.push({
      network,
      external_id: String(row.userId ?? row.id ?? "").trim() || null,
      display_name: String(row.displayName ?? row.username ?? "").trim() || null,
    });
  }
  if (!accounts.length) {
    // A valid key with nothing behind it is not an error, and it is not
    // Connected either. The caller reports "nothing is linked yet".
    return { ok: true, error: null, accounts: [] };
  }
  return { ok: true, error: null, accounts };
}

/**
 * Ask a publisher key what it can post to. Never throws into the caller — a
 * network failure means we do not know, and we do not write anything.
 */
export async function fetchLinkedAccounts(
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ReturnType<typeof readLinkedAccounts>> {
  try {
    const res = await fetchImpl("https://api.ayrshare.com/api/user", {
      headers: { Authorization: `Bearer ${String(apiKey).trim()}` },
    });
    let payload: unknown = null;
    try {
      payload = await res.json();
    } catch {
      payload = null;
    }
    return readLinkedAccounts(res.status, payload);
  } catch (e) {
    return {
      ok: false,
      error: (e as Error)?.message || "the publisher could not be reached",
      accounts: [],
    };
  }
}

/**
 * The live adapter, or null when this deployment cannot publish.
 *
 * WHOSE KEY. The deployment's AYRSHARE_API_KEY says only that a publisher is
 * offered here at all: it is what turns the Connect buttons on, and it is never
 * the credential a post goes out under. Each post is sent with the key the
 * founder connected for that network (`social_connect_key` sealed it into
 * `token_ciphertext`), opened here, per request. §6 BYOK: SessionTwin does not
 * post as SessionTwin, and one company's post never goes out under another
 * company's key.
 *
 * A row whose credential cannot be opened sends NOTHING. There is no fallback
 * to the deployment key, because that fallback is exactly the cross-tenant post
 * this rule exists to prevent. It comes back as an unauthorized failure, so the
 * caller asks them to reconnect that account instead of retrying forever.
 *
 * No `profileKey` is sent. The key is theirs, so it posts to their own profile;
 * `external_id` is the network's user id, not a publisher profile key.
 *
 * @param fetchImpl injectable so the reader above can be exercised without a
 *   network — the parsing is the part that decides Live, so it is the part that
 *   must be testable.
 */
export function resolveAdapter(fetchImpl: typeof fetch = fetch): AdapterFn | null {
  if (!publisherConfigured()) return null;
  return async ({ network, body, media, account }) => {
    let key = "";
    try {
      key = String(await decryptToken(account?.token_ciphertext)).trim();
    } catch {
      key = "";
    }
    if (!key) {
      return {
        ok: false,
        retryable: false,
        error: `unauthorized — the key connected for ${network} could not be read, so nothing was sent. Reconnect it.`,
      };
    }
    try {
      const res = await fetchImpl(AYRSHARE_ENDPOINT, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${key}`,
        },
        body: JSON.stringify({
          post: body,
          platforms: [network],
          // Signed, short-lived URLs — the publisher fetches the bytes itself.
          mediaUrls: Array.isArray(media) && media.length ? media : undefined,
        }),
      });
      let payload: unknown = null;
      try {
        payload = await res.json();
      } catch {
        payload = null;
      }
      return readAyrshareResponse(res.status, payload);
    } catch (e) {
      // The request may have landed. Unknown, not failed.
      return { ok: null, error: (e as Error)?.message || "publisher unreachable" };
    }
  };
}
