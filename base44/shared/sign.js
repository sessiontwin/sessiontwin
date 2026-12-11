/**
 * Per-event signatures — the half a Merkle tree cannot do on its own.
 *
 * A tree proves the log was not edited *after the fact*. It says nothing about
 * a server that writes the log in the first place: whoever holds the write path
 * can rewrite every event, recompute every node, and publish a tree that
 * verifies perfectly. Tamper-evidence against everyone except the one party
 * with the most access is not tamper-evidence.
 *
 * So the agent signs each event with a key the backend never holds. The server
 * stores signatures it cannot produce. `asServiceRole` — the escape hatch that
 * bypasses every row-level rule in the platform — still cannot forge one.
 *
 * ECDSA P-256, deliberately, not Ed25519: `crypto.subtle` support for P-256 is
 * universal across browsers, Deno and Node, and Ed25519's is not. The demo has
 * to verify in whatever browser a judge happens to open.
 */

const enc = new TextEncoder();

const ALG = { name: "ECDSA", namedCurve: "P-256" };
const SIG = { name: "ECDSA", hash: "SHA-256" };

/** @param {ArrayBuffer|Uint8Array} buf @returns {string} base64url */
function b64u(buf) {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** @param {string} s base64url @returns {Uint8Array} */
function unb64u(s) {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

/**
 * A fresh signing identity. The private half never leaves the caller.
 * @returns {Promise<{publicJwk: JsonWebKey, privateKey: CryptoKey}>}
 */
export async function generateIdentity() {
  const pair = await crypto.subtle.generateKey(ALG, true, ["sign", "verify"]);
  return {
    publicJwk: await crypto.subtle.exportKey("jwk", pair.publicKey),
    privateKey: pair.privateKey,
  };
}

/**
 * A stable fingerprint of a public key, so an event can name its signer without
 * carrying the whole key. Computed over the canonical JWK coordinates, because
 * a JWK's key order is not guaranteed and two encodings of the same key must
 * not produce two different signers.
 *
 * @param {JsonWebKey} jwk
 * @returns {Promise<string>} sha256 hex
 */
export async function fingerprint(jwk) {
  const d = await crypto.subtle.digest("SHA-256", enc.encode(`${jwk.crv}.${jwk.x}.${jwk.y}`));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * @param {CryptoKey} privateKey
 * @param {string} message the canonical form of the event
 * @returns {Promise<string>} base64url signature
 */
export async function sign(privateKey, message) {
  return b64u(await crypto.subtle.sign(SIG, privateKey, enc.encode(message)));
}

/**
 * @param {JsonWebKey} publicJwk
 * @param {string} message
 * @param {string} signature base64url
 * @returns {Promise<boolean>}
 */
export async function verify(publicJwk, message, signature) {
  let key;
  try {
    key = await crypto.subtle.importKey("jwk", publicJwk, ALG, false, ["verify"]);
  } catch {
    // A malformed key is a failed verification, never a thrown error that a
    // caller can accidentally catch into a pass.
    return false;
  }
  try {
    return await crypto.subtle.verify(SIG, key, unb64u(signature), enc.encode(message));
  } catch {
    return false;
  }
}
