/**
 * Web Push (RFC 8030 / 8188 / 8291) on Deno + Web Crypto. No npm, no vendor.
 *
 * WHY THIS FILE EXISTS
 * The founder's success test is that the company pings their phone when it needs
 * their judgement and is silent when it does not. Everything else here is in
 * service of that one sentence, and of the two limits around it:
 *
 *   · NOW.md §2 — our cloud cost stays ~$0. So: no push vendor, no polling
 *     loop, no cron. The browser's own push service (Apple / Google / Mozilla)
 *     delivers, free, and we speak to it directly with VAPID.
 *   · THE-COMPANY.md §21 / §38 — a buzz is a courtesy, never a Verdict. This
 *     module reports exactly what happened to each endpoint. It has no code
 *     path that answers "sent" when it did not send, and none that answers
 *     "sent" when no key is configured: `readVapidConfig` fails loudly and
 *     `pushApprovalToWorkspace` returns `configured: false` with `sent: 0`.
 *
 * WHAT THIS DOES NOT DO
 * It does not answer an approval, and it must never grow the ability to. The
 * payload carries no notification `actions`, so a tap can only OPEN the app at
 * Needs You. `approvals` stays the single place an answer is written.
 *
 * SECRETS
 * `VAPID_PRIVATE_KEY` is read from the environment and used to sign. It is
 * never returned, never logged, and never reaches the client bundle — the only
 * half that leaves this file is `VAPID_PUBLIC_KEY`, which is public by design
 * (the browser needs it to create a subscription).
 *
 * Portable on purpose: nothing references `Deno` at module scope, so the test
 * suite can import and exercise this file under Node's type stripping instead
 * of asserting on source text alone.
 */
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
/* A failed read names no table: the caller gets a fixed sentence and
 * `code: "internal_error"`, the function log gets the database's words. */
import { INTERNAL_ERROR_CODE, logInternalError } from "./client-error.ts";
import { charLength, firstUnstorable, overCharLimit, sliceChars } from "./char-length.ts";

/* ─────────────────────────── environment ─────────────────────────── */

export const VAPID_ENV_KEYS = Object.freeze({
  publicKey: "VAPID_PUBLIC_KEY",
  privateKey: "VAPID_PRIVATE_KEY",
  subject: "VAPID_SUBJECT",
});

export type VapidConfig = {
  publicKey: string;
  privateKey: string;
  subject: string;
};

export type VapidRead =
  | { ok: true; config: VapidConfig }
  | { ok: false; reason: "not_configured"; missing: string[]; error: string; do: string };

/** Reads an env var without naming `Deno` at module scope (Node-importable). */
export function envGet(name: string): string {
  const runtime = (globalThis as Record<string, unknown>).Deno as
    | { env?: { get?: (k: string) => string | undefined } }
    | undefined;
  try {
    return String(runtime?.env?.get?.(name) ?? "").trim();
  } catch {
    /* Deno.env.get throws without --allow-env. Absent is absent. */
    return "";
  }
}

/**
 * The whole configuration, or a refusal that names what is missing.
 *
 * §38: a missing key is UNCONFIGURED. There is deliberately no default subject,
 * no fallback key and no "best effort anyway" branch — a caller that cannot
 * sign cannot deliver, and saying otherwise would be the fiction the law names. *
 * PRESENCE ONLY. Whether the keys can actually sign is `checkVapidSigningKey`,
 * below, which the fan-out runs once it has a device to sign for. It is not run
 * here because this function is synchronous and Web Crypto is not, and because
 * the server-failure probes (test/harness/supabase-plane/*-probe.mjs) set
 * placeholder keys precisely to reach the devices read behind this check.
 */
export function readVapidConfig(read: (k: string) => string = envGet): VapidRead {
  const config: VapidConfig = {
    publicKey: read(VAPID_ENV_KEYS.publicKey),
    privateKey: read(VAPID_ENV_KEYS.privateKey),
    subject: read(VAPID_ENV_KEYS.subject),
  };
  const missing: string[] = [];
  if (!config.publicKey) missing.push(VAPID_ENV_KEYS.publicKey);
  if (!config.privateKey) missing.push(VAPID_ENV_KEYS.privateKey);
  if (!config.subject) missing.push(VAPID_ENV_KEYS.subject);
  if (missing.length) {
    return {
      ok: false,
      reason: "not_configured",
      missing,
      error: `push is not configured — missing ${missing.join(", ")}`,
      do: "supabase secrets set VAPID_PUBLIC_KEY=… VAPID_PRIVATE_KEY=… VAPID_SUBJECT=mailto:…",
    };
  }
  if (!/^(mailto:|https:)/i.test(config.subject)) {
    return {
      ok: false,
      reason: "not_configured",
      missing: [VAPID_ENV_KEYS.subject],
      error: "VAPID_SUBJECT must be a mailto: or https: contact",
      do: "supabase secrets set VAPID_SUBJECT=mailto:you@example.com",
    };
  }
  return { ok: true, config };
}

/* ─────────────────────────── bytes ─────────────────────────── */

/**
 * `Uint8Array<ArrayBuffer>`, spelled once.
 *
 * Web Crypto's `BufferSource` requires a view over a real `ArrayBuffer`; a bare
 * `Uint8Array` widens to `ArrayBufferLike`, which also admits
 * `SharedArrayBuffer` and is therefore rejected. Naming the narrow type keeps
 * every signature here assignable without a single cast.
 */
type Bytes = Uint8Array<ArrayBuffer>;


export function b64urlToBytes(value: string): Bytes {
  const norm = String(value || "").replace(/-/g, "+").replace(/_/g, "/");
  const padded = norm + "=".repeat((4 - (norm.length % 4)) % 4);
  const raw = atob(padded);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
}

export function bytesToB64url(bytes: Bytes | Uint8Array): string {
  let raw = "";
  for (const b of bytes) raw += String.fromCharCode(b);
  return btoa(raw).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function concatBytes(...parts: Bytes[]): Bytes {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const utf8 = (s: string): Bytes => new TextEncoder().encode(s) as Bytes;

/* ─────────────────────────── VAPID (RFC 8292) ─────────────────────────── */

/** Origin the push service expects as the JWT audience. */
export function audienceFor(endpoint: string): string {
  return new URL(String(endpoint)).origin;
}

/**
 * The signing key, assembled from BOTH halves.
 *
 * Web Crypto cannot import a bare 32-byte P-256 scalar, so the JWK is built
 * from the private scalar plus the x/y of the configured public key. A private
 * key that does not belong to the advertised public key therefore fails at
 * import time rather than producing signatures nobody can verify.
 */
async function importVapidSigningKey(config: VapidConfig): Promise<CryptoKey> {
  const pub = b64urlToBytes(config.publicKey);
  if (pub.length !== 65 || pub[0] !== 4) {
    throw new Error("VAPID_PUBLIC_KEY must be a 65-byte uncompressed P-256 point (base64url)");
  }
  const d = b64urlToBytes(config.privateKey);
  if (d.length !== 32) {
    throw new Error("VAPID_PRIVATE_KEY must be a 32-byte P-256 scalar (base64url)");
  }
  return await crypto.subtle.importKey(
    "jwk",
    {
      kty: "EC",
      crv: "P-256",
      x: bytesToB64url(pub.slice(1, 33)),
      y: bytesToB64url(pub.slice(33, 65)),
      d: bytesToB64url(d),
      ext: false,
    },
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
}

/** Twelve hours; RFC 8292 caps the JWT lifetime at 24. */
export const VAPID_TTL_SECONDS = 12 * 60 * 60;

/**
 * `Authorization: vapid t=<jwt>, k=<public key>` for one endpoint.
 * The private half never appears in the return value.
 */
export async function vapidAuthorization(
  config: VapidConfig,
  endpoint: string,
  { now = Date.now() }: { now?: number } = {},
): Promise<string> {
  const header = bytesToB64url(utf8(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = bytesToB64url(utf8(JSON.stringify({
    aud: audienceFor(endpoint),
    exp: Math.floor(now / 1000) + VAPID_TTL_SECONDS,
    sub: config.subject,
  })));
  const signingInput = `${header}.${claims}`;
  const key = await importVapidSigningKey(config);
  const sig: Bytes = new Uint8Array(
    await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, utf8(signingInput)),
  );
  return `vapid t=${signingInput}.${bytesToB64url(sig)}, k=${config.publicKey}`;
}

/** Bytes of a base64url secret, or none at all when it is not base64url. */
function decodedOrEmpty(value: string): Bytes {
  try {
    return b64urlToBytes(value);
  } catch {
    return new Uint8Array(0);
  }
}

const VAPID_KEYPAIR_DO =
  "supabase secrets set VAPID_PUBLIC_KEY=… VAPID_PRIVATE_KEY=… — both halves of ONE P-256 key pair, "
  + "base64url; a device that subscribed under a different public key has to enable notifications again";

/**
 * Can these keys sign a message the push service will be able to check?
 *
 * `readVapidConfig` only knows the three secrets are PRESENT. Until 2026-10-11
 * nothing asked more, so `VAPID_PRIVATE_KEY=not-a-key` read as configured, every
 * send failed inside the signer, and the answer was `configured: true,
 * failed: N` — the same answer a push service refusing a good key gives.
 *
 * This decodes both halves, imports the signing key, signs one probe and
 * verifies it with the PUBLIC half — so a private key from another pair, which
 * Web Crypto may import without complaint, is caught too. A key that fails any
 * step is `not_configured`, naming the variable at fault and never its value.
 */
export async function checkVapidSigningKey(config: VapidConfig): Promise<VapidRead> {
  const unusable = (name: string, error: string): VapidRead => ({
    ok: false,
    reason: "not_configured",
    missing: [name],
    error,
    do: VAPID_KEYPAIR_DO,
  });
  const pub = decodedOrEmpty(config.publicKey);
  if (pub.length !== 65 || pub[0] !== 4) {
    return unusable(
      VAPID_ENV_KEYS.publicKey,
      "VAPID_PUBLIC_KEY is set but is not a 65-byte uncompressed P-256 point in base64url, so push cannot sign",
    );
  }
  if (decodedOrEmpty(config.privateKey).length !== 32) {
    return unusable(
      VAPID_ENV_KEYS.privateKey,
      "VAPID_PRIVATE_KEY is set but is not a 32-byte P-256 private key in base64url, so push cannot sign",
    );
  }
  try {
    const signing = await importVapidSigningKey(config);
    const checking = await crypto.subtle.importKey(
      "raw",
      pub,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
    const probe = utf8("sessiontwin vapid key check");
    const sig: Bytes = new Uint8Array(
      await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, signing, probe),
    );
    const matches = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, checking, sig, probe);
    if (!matches) {
      return unusable(
        VAPID_ENV_KEYS.privateKey,
        "VAPID_PRIVATE_KEY does not belong to VAPID_PUBLIC_KEY, so no push service would accept its signature",
      );
    }
  } catch {
    return unusable(
      VAPID_ENV_KEYS.privateKey,
      "VAPID_PRIVATE_KEY could not be imported as a P-256 signing key with VAPID_PUBLIC_KEY, so push cannot sign",
    );
  }
  return { ok: true, config };
}

/* ───────────────────── aes128gcm payload (RFC 8188 / 8291) ───────────────────── */

async function hmac(key: Bytes, data: Bytes): Promise<Bytes> {
  const k = await crypto.subtle.importKey(
    "raw",
    key,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, data));
}

/** HKDF-Expand with a single-block info (every use here is ≤ 32 bytes out). */
async function hkdfExpand(prk: Bytes, info: Bytes, length: number): Promise<Bytes> {
  const block = await hmac(prk, concatBytes(info, Uint8Array.of(1) as Bytes));
  return block.slice(0, length) as Bytes;
}

/** One record's worth of ciphertext; the caller sends one record only. */
export const PUSH_RECORD_SIZE = 4096;
/** RFC 8291 caps a single-record payload at 3993 plaintext bytes. */
export const PUSH_MAX_PLAINTEXT = 3993;

export type PushKeys = { p256dh: string; auth: string };

/**
 * Encrypt `plaintext` to one subscription, aes128gcm, single record.
 *
 * `salt` and `serverKeys` are injectable so the test suite can pin a known
 * vector; production passes neither and both are freshly random per message.
 */
export async function encryptPayload(
  keys: PushKeys,
  plaintext: Bytes,
  opts: { salt?: Bytes; serverKeys?: CryptoKeyPair } = {},
): Promise<Bytes> {
  if (plaintext.length > PUSH_MAX_PLAINTEXT) {
    throw new Error(`push payload is ${plaintext.length} bytes; the record holds ${PUSH_MAX_PLAINTEXT}`);
  }
  const uaPublicBytes = b64urlToBytes(keys.p256dh);
  const authSecret = b64urlToBytes(keys.auth);
  if (uaPublicBytes.length !== 65 || uaPublicBytes[0] !== 4) {
    throw new Error("subscription p256dh is not a 65-byte uncompressed P-256 point");
  }
  if (authSecret.length !== 16) {
    throw new Error("subscription auth secret must be 16 bytes");
  }

  const uaPublic = await crypto.subtle.importKey(
    "raw",
    uaPublicBytes,
    { name: "ECDH", namedCurve: "P-256" },
    true,
    [],
  );
  const server = opts.serverKeys ?? await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  ) as CryptoKeyPair;
  const serverPublicBytes: Bytes = new Uint8Array(await crypto.subtle.exportKey("raw", server.publicKey));
  const shared: Bytes = new Uint8Array(
    await crypto.subtle.deriveBits({ name: "ECDH", public: uaPublic }, server.privateKey, 256),
  );

  // RFC 8291 §3.3 — IKM is bound to BOTH public keys, so a stolen ciphertext
  // cannot be replayed at a different subscription.
  const ikm = await hkdfExpand(
    await hmac(authSecret, shared),
    concatBytes(utf8("WebPush: info\0"), uaPublicBytes, serverPublicBytes),
    32,
  );
  const salt: Bytes = opts.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmac(salt, ikm);
  const cek = await hkdfExpand(prk, utf8("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdfExpand(prk, utf8("Content-Encoding: nonce\0"), 12);

  const aes = await crypto.subtle.importKey("raw", cek, { name: "AES-GCM" }, false, ["encrypt"]);
  // 0x02 is the last-record delimiter (RFC 8188 §2).
  const record = concatBytes(plaintext, Uint8Array.of(2) as Bytes);
  const ciphertext: Bytes = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, tagLength: 128 }, aes, record),
  );

  const header: Bytes = new Uint8Array(16 + 4 + 1);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, PUSH_RECORD_SIZE, false);
  header[20] = serverPublicBytes.length;
  return concatBytes(header, serverPublicBytes, ciphertext);
}

/**
 * Could `encryptPayload` encrypt to this subscription? The same two shape
 * checks it makes, without throwing: a 65-byte uncompressed P-256 `p256dh`
 * and a 16-byte `auth` secret.
 */
export function subscriptionKeysEncryptable(keys: { p256dh?: unknown; auth?: unknown }): boolean {
  const ua = decodedOrEmpty(String(keys?.p256dh ?? ""));
  return ua.length === 65 && ua[0] === 4 && decodedOrEmpty(String(keys?.auth ?? "")).length === 16;
}

/* ─────────────────────────── delivery ─────────────────────────── */

/** A day. An approval that has waited longer wants the app, not a stale buzz. */
export const PUSH_TTL_SECONDS = 24 * 60 * 60;

/** RFC 8030 §5.3. The push service reads this; we only ever use two of them. */
export type PushUrgency = "very-low" | "low" | "normal" | "high";

/**
 * The two channels, and the rule for which is which.
 *
 * THE-COMPANY.md §17 — the founder has ONE queue of things that require them,
 * and §15 — cognitive load is a product requirement. A DECISION the user is blocking
 * (payment / judgment, gated by `isFounderBlockingApproval`) earns the normal
 * channel: it is the buzz this product exists to deliver. Anything the company
 * is merely TELLING them — an objective that closed on its own evidence, which
 * asks nothing of them — rides `informational` and must never borrow the other.
 *
 * `normal` is deliberately the DEFAULT and the approval path never passes this
 * option at all, so no future caller can quiet a decision by adding an argument;
 * and `pushObjectiveToWorkspace` pins `informational` inside the function rather
 * than at its call sites, so no future caller can promote a courtesy into a buzz.
 */
export const PUSH_URGENCY = Object.freeze({
  decision: "normal" as PushUrgency,
  informational: "low" as PushUrgency,
});

export type PushSubscriptionRow = {
  id?: string;
  endpoint: string;
  p256dh: string;
  auth: string;
};

/* ───────────── the row's own bounds, mirrored from the migration ───────────
 *
 * `20260817000000_push_subscriptions.sql:19-23` puts a `char_length` CHECK on
 * all three text columns, and until this landed no handler mirrored any of
 * them. The consequence was a WRONG REPAIR printed to the founder: measured by
 * `migration-hand` 2026-09-01 (the root's docs/pending README, retired
 * 2026-10-03 — read it at root `d708e2a`), a 2050-character endpoint
 * came back 23514 and `register_push`'s 500 branch answered
 * `do: "Apply the push_subscriptions migration"` — for a migration that is
 * applied. The value was too long.
 *
 * All four CHECKs are accounted for: the three upper bounds here, and
 * `char_length(endpoint) >= 8` by the handler's `/^https:\/\//i` test, which
 * no string under 8 characters passes. The numbers are copied from SQL because
 * an Edge function cannot read the migration at runtime;
 * `supabase/test/half-a-character-is-not-a-character.test.mjs` pins them.
 */
export const PUSH_ENDPOINT_MAX_CHARS = 2048;
export const PUSH_P256DH_MAX_CHARS = 256;
export const PUSH_AUTH_MAX_CHARS = 128;

/** A refusal a caller can act on. */
export type SubscriptionFieldRefusal = { error: string; reason: string; field: string };

/**
 * Refuse a subscription this table cannot hold, BEFORE the insert, by name:
 * too long for its column (counted in the CHECK's unit, `char_length`), or
 * unstorable at all (a lone surrogate or a NUL — 22P02 / 22P05, which the
 * 23514 translator never sees). Length is reported first: an over-long value
 * is, to the sender, one problem. Pure, so it is graded without Postgres.
 */
export function checkSubscriptionFields(
  sub: { endpoint: string; p256dh: string; auth: string },
): SubscriptionFieldRefusal | null {
  const bounded: Array<[string, string, number]> = [
    ["endpoint", sub.endpoint, PUSH_ENDPOINT_MAX_CHARS],
    ["p256dh", sub.p256dh, PUSH_P256DH_MAX_CHARS],
    ["auth", sub.auth, PUSH_AUTH_MAX_CHARS],
  ];
  for (const [field, value, max] of bounded) {
    if (overCharLimit(value, max)) {
      return {
        field,
        reason: "subscription_field_too_long",
        error: `${field} is ${charLength(value)} characters; this browser subscription `
          + `stores at most ${max}.`,
      };
    }
  }
  const bad = firstUnstorable({ endpoint: sub.endpoint, p256dh: sub.p256dh, auth: sub.auth });
  if (bad) return { field: bad.field, reason: "text_not_storable", error: bad.error };
  return null;
}

/**
 * THE PUSH SERVICES A BROWSER SUBSCRIPTION CAN NAME (SEC-25).
 *
 * `register_push` used to accept any `https://` URL as an endpoint, and every
 * later approval fans out a POST to each stored endpoint from the plane's own
 * network: an owner (or their CLI token) could point the plane at any host —
 * a blind SSRF. A real `PushSubscription.endpoint` is issued by the browser's
 * push service, so the set of hosts is small and known:
 *
 *   fcm.googleapis.com                 Chrome, Edge-on-Android, Opera, Brave
 *   updates.push.services.mozilla.com  Firefox (Mozilla autopush)
 *   web.push.apple.com                 Safari 16+, iOS/iPadOS home-screen apps
 *   *.notify.windows.com               Edge on Windows (WNS)
 *
 * Exact hosts match exactly; a `subdomains` entry matches only a dot-bounded
 * suffix (`x.notify.windows.com`, never `evilnotify.windows.com`). https only,
 * default port only, no userinfo. A browser that subscribes through a push
 * service not listed here is refused by name (`push_service_not_allowed`) and
 * the list is the place to add it.
 */
export const PUSH_SERVICE_HOSTS: ReadonlyArray<{ host: string; subdomains: boolean }> = Object.freeze([
  Object.freeze({ host: "fcm.googleapis.com", subdomains: false }),
  Object.freeze({ host: "updates.push.services.mozilla.com", subdomains: false }),
  Object.freeze({ host: "web.push.apple.com", subdomains: false }),
  Object.freeze({ host: "notify.windows.com", subdomains: true }),
]);

/** True only for an https URL on a known push service's host (see above). */
export function isKnownPushServiceEndpoint(endpoint: unknown): boolean {
  let u: URL;
  try {
    u = new URL(String(endpoint ?? ""));
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.username || u.password || u.port !== "") return false;
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  return PUSH_SERVICE_HOSTS.some(({ host: h, subdomains }) =>
    host === h ? !subdomains : subdomains && host.endsWith(`.${h}`)
  );
}

/**
 * Why one send did not reach its push service, or was not accepted there.
 * A CLOSED vocabulary: the public answer counts by these words and no other.
 *
 *   timeout                no answer inside PUSH_SEND_TIMEOUT_MS
 *   payload_encrypt_failed the subscription's own keys cannot be encrypted to
 *   vapid_sign_failed      the VAPID signature could not be made
 *   network_error          the request never got an HTTP answer
 *   endpoint_gone          404 / 410 — the device unsubscribed; its row is swept
 *   push_service_refused   any other non-2xx answer (403 is the VAPID mismatch)
 */
export const PUSH_FAILURE_KINDS = Object.freeze([
  "timeout",
  "payload_encrypt_failed",
  "vapid_sign_failed",
  "network_error",
  "endpoint_gone",
  "push_service_refused",
] as const);

export type PushFailureKind = typeof PUSH_FAILURE_KINDS[number];

export type PushOutcome = {
  endpoint: string;
  id: string | null;
  delivered: boolean;
  status: number | null;
  /** 404/410 — this endpoint is dead and its row should go. */
  gone: boolean;
  error: string | null;
  /** Null exactly when `delivered` is true. */
  failure: PushFailureKind | null;
};

/** How much of a push service's refusal body is kept in the outcome. */
export const PUSH_REFUSAL_WORDS_MAX = 200;

/**
 * How long one send may take, crypto and push service together.
 *
 * workspace create_approval awaits the fan-out before it answers, and morning's
 * bridge gives that answer 30 s (DEFAULT_CLOUD_TIMEOUT_MS). A push service that
 * accepts the connection and never answers used to hold the approval past that,
 * and the next cycle posted the same question again. The fan-out sends in
 * parallel, so this is also, near enough, the whole fan-out's cost.
 */
export const PUSH_SEND_TIMEOUT_MS = 5_000;

/**
 * Settle with `work`, or reject with the signal's reason the moment it aborts —
 * whichever comes first. A fetch that ignores its signal still cannot hold the
 * send.
 */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

/**
 * Deliver one message to one endpoint. Never throws; the outcome is the answer.
 *
 * A send that has not been answered within `timeoutMs` (default
 * PUSH_SEND_TIMEOUT_MS) is aborted and reported `delivered: false`, error
 * "timed out after N ms". It is not `gone`: a slow push service says nothing
 * about whether the phone still exists, so the subscription is kept.
 *
 * `delivered` is true only for a 2xx from the push service. That is still not a
 * claim the phone lit up — the push service accepted it, which is the most any
 * sender can honestly know (§38).
 */
export async function sendWebPush(
  subscription: PushSubscriptionRow,
  payload: string,
  config: VapidConfig,
  opts: {
    fetchImpl?: typeof fetch;
    now?: number;
    salt?: Bytes;
    serverKeys?: CryptoKeyPair;
    urgency?: PushUrgency;
    timeoutMs?: number;
  } = {},
): Promise<PushOutcome> {
  const base: PushOutcome = {
    endpoint: String(subscription?.endpoint || ""),
    id: subscription?.id ? String(subscription.id) : null,
    delivered: false,
    status: null,
    gone: false,
    error: null,
    failure: null,
  };
  const requested = Number(opts.timeoutMs ?? PUSH_SEND_TIMEOUT_MS);
  const timeoutMs = Number.isFinite(requested) && requested > 0 ? Math.ceil(requested) : PUSH_SEND_TIMEOUT_MS;
  const signal = AbortSignal.timeout(timeoutMs);
  /* Which step a throw came from is the failure's kind. */
  let failing: PushFailureKind = "payload_encrypt_failed";
  try {
    const body = await untilAborted(encryptPayload(
      { p256dh: subscription.p256dh, auth: subscription.auth },
      utf8(payload),
      { salt: opts.salt, serverKeys: opts.serverKeys },
    ), signal);
    failing = "vapid_sign_failed";
    const authorization = await untilAborted(
      vapidAuthorization(config, subscription.endpoint, { now: opts.now }),
      signal,
    );
    failing = "network_error";
    const doFetch = opts.fetchImpl ?? fetch;
    const res = await untilAborted(doFetch(subscription.endpoint, {
      method: "POST",
      headers: {
        Authorization: authorization,
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        "Content-Length": String(body.length),
        TTL: String(PUSH_TTL_SECONDS),
        Urgency: String(opts.urgency ?? PUSH_URGENCY.decision),
      },
      body,
      signal,
    }), signal);
    const status = Number(res.status);
    if (status >= 200 && status < 300) return { ...base, delivered: true, status };
    const gone = status === 404 || status === 410;
    /* The push service's own words are the diagnosis — Apple answers 403 with
     * {"reason":"BadJwtToken"}, FCM with a sentence about the sender. Read
     * best-effort: a body that will not come still leaves the status. */
    let said = "";
    try {
      const text = typeof res.text === "function" ? await untilAborted(res.text(), signal) : "";
      said = sliceChars(String(text ?? "").replace(/\s+/g, " ").trim(), PUSH_REFUSAL_WORDS_MAX);
    } catch {
      said = "";
    }
    return {
      ...base,
      status,
      gone,
      error: said ? `push service answered ${status}: ${said}` : `push service answered ${status}`,
      failure: gone ? "endpoint_gone" : "push_service_refused",
    };
  } catch (e) {
    if (signal.aborted) return { ...base, error: `timed out after ${timeoutMs} ms`, failure: "timeout" };
    return { ...base, error: String((e as Error)?.message || e), failure: failing };
  }
}

/* ─────────────────────────── the message itself ─────────────────────────── */

export const PUSH_SCHEMA = "sessiontwin.push.v1";

/** Where a tap lands. Opening a screen is the only thing a tap may do. */
export const NEEDS_YOU_PATH = "/os?view=needs-you";

/**
 * The one line this module writes for itself.
 *
 * Everything else in the notification is the approval's own text. This string
 * is held as a named constant so the test suite can hold it to the rule below
 * instead of hoping nobody edits it into a headline.
 */
export const NOTIFICATION_TITLE = "Needs you";

/**
 * Words a notification must never MINT (§21 — the system never manufactures a
 * verdict, §38 — and never invents urgency). The guard applies to the strings
 * this module composes, not to the founder's own approval text: their question is
 * carried through unedited, because rewriting their words would be the other kind
 * of fiction.
 */
export const VERDICT_VOCABULARY = Object.freeze([
  "pass",
  "passed",
  "verified",
  "verify",
  "done",
  "complete",
  "completed",
  "success",
  "succeeded",
  "urgent",
  "urgently",
  "asap",
  "immediately",
  "critical",
  "emergency",
]);

/** Which forbidden words a string mints, lowercased. Empty is the good answer. */
export function verdictVocabularyIn(text: unknown): string[] {
  const words = String(text ?? "").toLowerCase().match(/[a-z]+/g) || [];
  const seen = new Set(words);
  return VERDICT_VOCABULARY.filter((w) => seen.has(w));
}

export type ApprovalRow = Record<string, unknown>;

/**
 * The notification for one approval.
 *
 * Body is the question, truncated, and nothing else — no risk adjective, no
 * count, no "action required". Note the absence of `actions`: a Web Push
 * notification CAN carry buttons that post back, and this one deliberately does
 * not, because answering has exactly one door and it is the app.
 */
export function notificationForApproval(approval: ApprovalRow): Record<string, unknown> {
  const id = approval?.id ? String(approval.id) : "";
  const question = sliceChars(String(approval?.question ?? "").trim(), 240);
  return {
    schema: PUSH_SCHEMA,
    title: NOTIFICATION_TITLE,
    body: question,
    tag: id ? `approval:${id}` : "approval",
    data: {
      url: id ? `${NEEDS_YOU_PATH}&id=${encodeURIComponent(id)}` : NEEDS_YOU_PATH,
      approval_id: id || null,
      workspace_id: approval?.workspace_id ? String(approval.workspace_id) : null,
      kind: approval?.kind ? String(approval.kind) : null,
      risk: approval?.risk ? String(approval.risk) : null,
    },
  };
}

/* ──────────────────── the informational notification ──────────────────── */

/**
 * Where a tap lands for an objective — the objective's own screen.
 *
 * A REAL deep link: `view=objective` is in src/lib/os-deep-link.js's
 * VIEW_TO_SECTION and `id` is read as an objective id (deepLinkIdKind), so
 * OS.runtime opens that objective. It is deliberately NOT NEEDS_YOU_PATH: an
 * achieved objective is not a decision, and a tap that landed them in Needs You
 * filtered to an id that is not an approval would be a screen showing nothing,
 * for a question nobody asked (§17 — one queue, and only decisions in it).
 */
export const OBJECTIVE_PATH = "/os?view=objective";

/**
 * The one line this module writes for an objective that closed.
 *
 * "Achieved" is the objective row's OWN status word — the value the check
 * constraint admits (migration 20260821090000_objective_terminal_close.sql) and
 * the word the OS renders for it (src/lib/objective-presentation.js). This
 * module is not grading anything: `notificationForObjective` refuses to compose
 * unless the row already says achieved AND carries the verdict ids that made it
 * so, so the title repeats a stored fact rather than minting a verdict (§21).
 *
 * What it is NOT: not "Needs you" — nothing here is blocking them; no count of
 * anything ("3 objectives", "your company ran overnight" — this notification
 * knows about ONE row and says so); no adjective, no deadline, no urgency.
 */
export const OBJECTIVE_NOTIFICATION_TITLE = "Objective achieved";

/** The status an objective must already carry before this file will speak. */
export const OBJECTIVE_ACHIEVED_STATUS = "achieved";

/**
 * How many verdict ids ride along. The record holds 3993 plaintext bytes and a
 * uuid is ~38 of them; `verdict_ids_total` always carries the true count, so a
 * capped list can never read as the whole list.
 */
export const PUSH_EVIDENCE_CAP = 20;

export type ObjectiveRow = Record<string, unknown>;

/**
 * The verdict ids an objective ACTUALLY carries — same shape os-brief-edge.ts
 * reads (`outcome_evidence` is an OBJECT written by workspace `advance`, not
 * an array), and the same discipline: an id list that is absent, not an array,
 * or empty of real strings is NO evidence, never a softer claim.
 */
export function objectiveVerdictIds(objective: ObjectiveRow | null | undefined): string[] {
  const oe = objective?.outcome_evidence;
  if (!oe || typeof oe !== "object" || Array.isArray(oe)) return [];
  const ids = (oe as Record<string, unknown>).verdict_ids;
  if (!Array.isArray(ids)) return [];
  return ids.map((v) => String(v ?? "").trim()).filter(Boolean);
}

/**
 * May this objective be announced?
 *
 * Both halves, always: the row says `achieved`, and it names the independent
 * Verdicts that closed it. A worker's claim, a caller's claim, and a status
 * with no evidence behind it are all the same thing here — nothing.
 */
export function isEvidencedAchievedObjective(
  objective: ObjectiveRow | null | undefined,
): boolean {
  if (!objective) return false;
  if (String(objective.status ?? "") !== OBJECTIVE_ACHIEVED_STATUS) return false;
  return objectiveVerdictIds(objective).length > 0;
}

/**
 * The notification for one achieved objective.
 *
 * Body is their objective's own statement, truncated, and nothing else — the same
 * rule `notificationForApproval` follows for their question. Note what is absent:
 * no `actions` (a tap can only OPEN a screen), no `approval_id` and no
 * `approval:` tag — borrowing either would put a courtesy in the founder's
 * decision queue and, because a shared tag REPLACES the notification already on
 * their lock screen, could quietly erase a real decision.
 *
 * It throws rather than composing an unevidenced claim. That is the one place
 * in this file that throws, on purpose: every other refusal here is a
 * best-effort delivery reporting what happened, while this one is the file
 * being asked to write a sentence that is not true (§38).
 */
export function notificationForObjective(objective: ObjectiveRow): Record<string, unknown> {
  if (!isEvidencedAchievedObjective(objective)) {
    throw new Error(
      "notificationForObjective: only an objective whose status is achieved and whose "
      + "outcome_evidence.verdict_ids is a non-empty list may be announced",
    );
  }
  const id = objective?.id ? String(objective.id) : "";
  const statement = sliceChars(String(objective?.statement ?? "").trim(), 240);
  const verdictIds = objectiveVerdictIds(objective);
  return {
    schema: PUSH_SCHEMA,
    title: OBJECTIVE_NOTIFICATION_TITLE,
    body: statement,
    tag: id ? `objective:${id}` : "objective",
    data: {
      url: id ? `${OBJECTIVE_PATH}&id=${encodeURIComponent(id)}` : OBJECTIVE_PATH,
      objective_id: id || null,
      workspace_id: objective?.workspace_id ? String(objective.workspace_id) : null,
      status: OBJECTIVE_ACHIEVED_STATUS,
      verdict_ids: verdictIds.slice(0, PUSH_EVIDENCE_CAP),
      verdict_ids_total: verdictIds.length,
    },
  };
}

/* ──────────────────── a machine was approved (SEC-12) ──────────────────── */

/** Where a tap lands: the place the user can cut a machine off. */
export const CONNECTIONS_PATH = "/settings#connections";

/** The one line this module writes when a machine is approved into their company. */
export const MACHINE_APPROVED_TITLE = "A machine was approved";

/**
 * The notification sent to their registered devices when `device_code_approve`
 * arms a pairing. It states the one fact (an approval happened, for a machine
 * calling itself X) and where to undo it — no verdict, no urgency word, no
 * `actions`, and a tag of its own so it never replaces a decision on their lock
 * screen. The label is the requester's own claim, so it is quoted as one.
 */
export function notificationForMachineApproval(input: {
  workspace_id: string;
  machine_label?: string;
}): Record<string, unknown> {
  const label = sliceChars(String(input?.machine_label ?? "").trim(), 64);
  const workspaceId = String(input?.workspace_id || "");
  return {
    schema: PUSH_SCHEMA,
    title: MACHINE_APPROVED_TITLE,
    body: (label ? `A machine calling itself "${label}"` : "A machine that gave no name")
      + " was approved to receive this company's machine credential. If that was not you, cut it off in Settings → Connections.",
    tag: workspaceId ? `machine-approved:${workspaceId}` : "machine-approved",
    data: {
      url: CONNECTIONS_PATH,
      workspace_id: workspaceId || null,
      kind: "machine_approved",
    },
  };
}

/* ─────────────────────────── the workspace fan-out ─────────────────────────── */

export type PushFanout = {
  ok: boolean;
  configured: boolean;
  /** Endpoints the push service accepted. Never inflated by a failure. */
  sent: number;
  failed: number;
  removed: number;
  subscriptions: number;
  /** Stored endpoints not on a known push service host, not sent to (SEC-25). */
  skipped?: number;
  reason: string | null;
  error?: string;
  /** Set when `error` stands in for a server-side failure logged elsewhere. */
  code?: typeof INTERNAL_ERROR_CODE;
  missing?: string[];
  do?: string;
  outcomes: PushOutcome[];
};

/** What a caller is told when `push_subscriptions` cannot be read (audit F114:
 *  this carried the database's own sentence to every client of notify and
 *  create_approval). */
export const SUBSCRIPTIONS_UNREADABLE_ERROR =
  "the registered devices could not be read, so nothing was sent — the details are in the function log";

/** No workspace needs more devices than this; a cap keeps one buzz bounded. */
export const PUSH_FANOUT_CAP = 20;

/**
 * Buzz every device this workspace registered, with one ALREADY-COMPOSED
 * notification.
 *
 * Best-effort by contract: the caller (create_approval) has already written the
 * approval, and THAT is the truth. Nothing here throws, so nothing here can
 * unwind it. Dead endpoints (404/410) are deleted, because a subscription the
 * push service has retired is not a device — it is a row.
 *
 * 2026-08-22: this used to be `pushApprovalToWorkspace` with
 * `notificationForApproval(approval)` HARDCODED at the payload line, so the only
 * way to deliver anything else was to hand it an object that is not an approval
 * and let it mint the approval's strings anyway — title "Needs you", tag
 * `approval:<id>`, `data.approval_id` set to something that is not an approval
 * id, and a tap opening Needs You filtered to a row that does not exist. Four
 * false statements to the founder, from one missing parameter. The payload is a
 * parameter now; `pushApprovalToWorkspace` below is the same function it always
 * was. `push_subscriptions` keeps exactly one fan-out and one dead-endpoint
 * sweep — this one — so there is no second place that knows how these rows die.
 */
export async function pushToWorkspace(
  db: SupabaseClient,
  workspaceId: string,
  notification: Record<string, unknown>,
  opts: {
    read?: (k: string) => string;
    fetchImpl?: typeof fetch;
    now?: number;
    urgency?: PushUrgency;
  } = {},
): Promise<PushFanout> {
  const empty: PushFanout = {
    ok: false,
    configured: false,
    sent: 0,
    failed: 0,
    removed: 0,
    subscriptions: 0,
    reason: null,
    outcomes: [],
  };

  const vapid = readVapidConfig(opts.read ?? envGet);
  if (!vapid.ok) {
    // §38 — unconfigured is UNCONFIGURED. Zero sent, and it says why.
    return { ...empty, reason: vapid.reason, error: vapid.error, missing: vapid.missing, do: vapid.do };
  }

  /* A read that answers an error and a read that throws are the same fact —
   * the devices could not be read — so they take one return (debt E9). */
  let read: { data: unknown; error: unknown };
  try {
    read = await db
      .from("push_subscriptions")
      .select("id, endpoint, p256dh, auth")
      .eq("workspace_id", workspaceId)
      .order("last_seen_at", { ascending: false })
      .limit(PUSH_FANOUT_CAP);
  } catch (e) {
    read = { data: null, error: e };
  }
  if (read.error) {
    logInternalError("push.subscriptions_read", read.error);
    return {
      ...empty,
      configured: true,
      reason: "subscriptions_unreadable",
      error: SUBSCRIPTIONS_UNREADABLE_ERROR,
      code: INTERNAL_ERROR_CODE,
    };
  }
  const stored = (read.data || []) as PushSubscriptionRow[];

  if (!stored.length) {
    return { ...empty, ok: true, configured: true, reason: "no_subscriptions" };
  }

  /* THE ALLOW-LIST HOLDS AT SEND TIME TOO (SEC-25). `register_push` refuses
   * an endpoint off the known push services, but a row stored before that
   * check existed — or written by any path that is not `register_push` — would
   * still be POSTed to from the plane's network. Each stored endpoint is
   * re-checked here, where the request is made; one that fails is skipped
   * (never fetched, never deleted: whether to forget it is theirs, through
   * `unregister_push`) and counted in one log line that names no endpoint. */
  const rows = stored.filter((row) => isKnownPushServiceEndpoint(row?.endpoint));
  const skipped = stored.length - rows.length;
  if (skipped > 0) {
    logInternalError("push.endpoint_not_allowed", {
      message: `${skipped} stored push endpoint(s) are not on a known push service host and were not sent to`,
    });
  }
  if (!rows.length) {
    return {
      ...empty,
      ok: true,
      configured: true,
      subscriptions: stored.length,
      skipped,
      reason: "no_allowed_endpoint",
    };
  }

  /* Present is not usable. A key that cannot sign would fail every device
   * inside the signer and read, from outside, exactly like a push service
   * refusing a good key — so it is refused here, by name, before any device
   * is tried. Only once there IS a device to sign for — a row whose own keys
   * a payload can be encrypted to: with none, nothing would be signed, each
   * row fails as payload_encrypt_failed on its own, and the server-failure and
   * two-tenant probes, which set placeholder keys to reach this far, still do
   * (see readVapidConfig). */
  const usable = rows.some((row) => subscriptionKeysEncryptable(row))
    ? await checkVapidSigningKey(vapid.config)
    : vapid;
  if (!usable.ok) {
    logInternalError("push.vapid_key_unusable", { message: usable.error });
    return {
      ...empty,
      subscriptions: stored.length,
      reason: usable.reason,
      error: usable.error,
      missing: usable.missing,
      do: usable.do,
    };
  }

  /* In parallel, each under its own PUSH_SEND_TIMEOUT_MS. One after another,
   * twenty slow endpoints added up past morning's 30 s bridge timeout and the
   * approval was posted again next cycle. sendWebPush never throws, so
   * Promise.all cannot lose an outcome; it keeps the read order. */
  const payload = JSON.stringify(notification);
  const outcomes: PushOutcome[] = await Promise.all(rows.map((row) =>
    sendWebPush(row, payload, vapid.config, {
      fetchImpl: opts.fetchImpl,
      now: opts.now,
      urgency: opts.urgency,
    })
  ));

  const deadIds = outcomes.filter((o) => o.gone && o.id).map((o) => o.id as string);
  let removed = 0;
  if (deadIds.length) {
    try {
      const { error } = await db.from("push_subscriptions").delete().in("id", deadIds);
      if (!error) removed = deadIds.length;
    } catch {
      /* A row we could not delete is a row we will meet again — not a failure
       * of this delivery, and not a reason to unwind the approval. */
    }
  }

  /* SEEN IS DELIVERED (audit F101). `last_seen_at` was written only by
   * register_push — their one "enable" click — so it was the registration time,
   * and the retention category that dates this table by it
   * (20260927150000) would delete a phone that buzzes every day once a period
   * passed. An endpoint the push service just accepted is a live device. Best
   * effort, like the sweep above: a refresh that fails is not a failed
   * delivery. */
  const seenIds = outcomes.filter((o) => o.delivered && o.id).map((o) => o.id as string);
  if (seenIds.length) {
    try {
      await db.from("push_subscriptions")
        .update({ last_seen_at: new Date(opts.now ?? Date.now()).toISOString() })
        .in("id", seenIds)
        .eq("workspace_id", workspaceId);
    } catch {
      /* The next accepted delivery tries again. */
    }
  }

  const sent = outcomes.filter((o) => o.delivered).length;
  const failed = outcomes.length - sent;
  /* ONE line for the whole fan-out, only when something failed: each failure's
   * status, kind and words, grouped, and never an endpoint (deliveryFailureLog).
   * Until 2026-10-11 these outcomes were kept here and then dropped by
   * publicFanout, and nothing logged them — their phone could stop buzzing and
   * no record anywhere said why. */
  if (failed > 0) logInternalError("push.delivery", deliveryFailureLog(outcomes));
  return {
    ok: true,
    configured: true,
    sent,
    failed,
    removed,
    subscriptions: stored.length,
    ...(skipped > 0 ? { skipped } : {}),
    reason: sent ? null : "no_endpoint_accepted",
    outcomes,
  };
}

/**
 * Buzz every device this workspace registered, about one approval.
 *
 * Byte-for-byte the behaviour this function has always had: the approval's own
 * notification, on the normal urgency channel. It takes no `urgency` option, so
 * a decision cannot be quieted by a future caller passing one.
 *
 * The caller decides WHETHER to call it — `isFounderBlockingApproval` gates both
 * doors (workspace create_approval, notify send), because only payment and
 * judgment may interrupt them.
 */
export async function pushApprovalToWorkspace(
  db: SupabaseClient,
  workspaceId: string,
  approval: ApprovalRow,
  opts: {
    read?: (k: string) => string;
    fetchImpl?: typeof fetch;
    now?: number;
  } = {},
): Promise<PushFanout> {
  return await pushToWorkspace(db, workspaceId, notificationForApproval(approval), opts);
}

/**
 * Tell every device this workspace registered that ONE objective closed on its
 * own verdict evidence.
 *
 * This is not a decision and must never look like one: `informational` urgency
 * is pinned here rather than passed in, and `notificationForObjective` refuses
 * outright unless the row is achieved AND cites verdicts — so an unevidenced
 * objective produces an exception, never a delivery.
 */
export async function pushObjectiveToWorkspace(
  db: SupabaseClient,
  workspaceId: string,
  objective: ObjectiveRow,
  opts: {
    read?: (k: string) => string;
    fetchImpl?: typeof fetch;
    now?: number;
  } = {},
): Promise<PushFanout> {
  return await pushToWorkspace(db, workspaceId, notificationForObjective(objective), {
    ...opts,
    urgency: PUSH_URGENCY.informational,
  });
}

/**
 * Forget one device, on purpose, at their request.
 *
 * `push_subscriptions` has exactly ONE owner and it is this file — the
 * dead-endpoint sweep above deletes here, and so does `unregister_push`. A
 * handler that ran its own delete would be a second place that knows how these
 * rows die, and the two would drift.
 *
 * Deleted rather than retired: unlike a policy, where the date it stopped is a
 * fact worth keeping, this row IS the capability to reach their phone. A
 * "retired" row would still hold the two secrets that make that possible, and
 * "stop notifying me" has to mean the secrets are gone.
 *
 * Always scoped to the workspace, so one founder can never unregister another
 * founder's device by knowing its endpoint.
 */
export async function forgetSubscription(
  db: SupabaseClient,
  workspaceId: string,
  endpoint: string,
): Promise<{ ok: boolean; removed: number; error: string | null }> {
  const { data, error } = await db
    .from("push_subscriptions")
    .delete()
    .eq("endpoint", endpoint)
    .eq("workspace_id", workspaceId)
    .select("id");
  if (error) {
    logInternalError("push.forget_subscription", error);
    return { ok: false, removed: 0, error: "the device could not be forgotten — the details are in the function log" };
  }
  return { ok: true, removed: (data || []).length, error: null };
}

/* ───────────────────── why a delivery failed, said safely ───────────────────── */

/** The key a failure with no HTTP answer is counted under in `failure_statuses`. */
export const NO_STATUS_KEY = "none";

/**
 * A runtime's error sentence with every URL taken out. Deno's fetch quotes the
 * request URL in its own words ("error sending request for url (https://…)"),
 * and an endpoint is a device address — it does not go in a log line.
 */
export function withoutUrls(text: string): string {
  return String(text ?? "").replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>()]+/gi, "[endpoint]");
}

/**
 * Two closed histograms over the outcomes that did not deliver: by HTTP status
 * (NO_STATUS_KEY where no service answered) and by PUSH_FAILURE_KINDS. Counts,
 * never endpoints, so they may go in a public answer.
 */
export function failureHistograms(outcomes: PushOutcome[]): {
  failure_statuses: Record<string, number>;
  failure_kinds: Partial<Record<PushFailureKind, number>>;
} {
  const failure_statuses: Record<string, number> = {};
  const failure_kinds: Partial<Record<PushFailureKind, number>> = {};
  for (const o of outcomes || []) {
    if (!o || o.delivered) continue;
    const status = o.status == null ? NO_STATUS_KEY : String(o.status);
    failure_statuses[status] = (failure_statuses[status] || 0) + 1;
    if (o.failure && PUSH_FAILURE_KINDS.includes(o.failure)) {
      failure_kinds[o.failure] = (failure_kinds[o.failure] || 0) + 1;
    }
  }
  return { failure_statuses, failure_kinds };
}

/**
 * The `push.delivery` log record: what failed, grouped so twenty identical
 * refusals are one entry and fit the log's cap. `details` lists each distinct
 * (status, kind, words) with its count; the words have their URLs removed and
 * the endpoint itself is never read.
 */
export function deliveryFailureLog(outcomes: PushOutcome[]): { message: string; details: string } {
  const failing = (outcomes || []).filter((o) => o && !o.delivered);
  const groups = new Map<string, number>();
  for (const o of failing) {
    const status = o.status == null ? NO_STATUS_KEY : String(o.status);
    const words = withoutUrls(String(o.error ?? ""));
    const key = `${status} ${o.failure ?? "unclassified"}: ${words}`;
    groups.set(key, (groups.get(key) || 0) + 1);
  }
  const details = [...groups].map(([key, n]) => `${n}x ${key}`).join(" | ");
  return {
    message: `${failing.length} of ${(outcomes || []).length} registered devices were not reached`,
    details,
  };
}

/**
 * What a fan-out may tell the caller's HTTP response.
 *
 * Deliberately drops `outcomes` — an endpoint URL is a device address, and a
 * response that echoed it would leak one founder's devices into any log that
 * catches responses. What survives of them is `failureHistograms`: counts by
 * status and by kind, never an address.
 */
export function publicFanout(fanout: PushFanout): Record<string, unknown> {
  return {
    configured: fanout.configured,
    sent: fanout.sent,
    failed: fanout.failed,
    removed: fanout.removed,
    subscriptions: fanout.subscriptions,
    ...(fanout.skipped ? { skipped: fanout.skipped } : {}),
    reason: fanout.reason,
    ...(fanout.error ? { error: fanout.error } : {}),
    ...(fanout.code ? { code: fanout.code } : {}),
    ...(fanout.missing ? { missing: fanout.missing } : {}),
    ...(fanout.do ? { do: fanout.do } : {}),
    /* Why a delivery reached no one, as counts: present only when something
     * failed, so its absence is not a claim and its presence always is. */
    ...(fanout.failed > 0 ? failureHistograms(fanout.outcomes || []) : {}),
  };
}

/**
 * The HTTP status a fan-out answers with. 200 only when the plane is
 * configured AND the devices could be read; an unconfigured plane and a
 * devices read that failed are both 503 (audit F114) — neither is a delivery
 * attempt that happened. One function, so the two notify doors cannot drift.
 */
export function fanoutHttpStatus(fanout: PushFanout): 200 | 503 {
  return fanout.configured && fanout.reason !== "subscriptions_unreadable" ? 200 : 503;
}
