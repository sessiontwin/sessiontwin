/**
 * The runtime's signing identity.
 *
 * The private key is read from a secret (`STWIN_SIGNING_JWK`), which functions
 * can read and entity rules can never expose. That placement is the entire
 * guarantee: a service-role write can rewrite any row in any entity, but it
 * cannot reach a secret, so it cannot produce a signature that verifies.
 *
 * If the secret is absent this refuses. It does not fall back to unsigned
 * steps. An unsigned ledger that looks exactly like a signed one, until the day
 * somebody checks, is worse than no ledger — it is a guarantee people have
 * already relied on.
 */
import { fingerprint } from "./sign.js";

export class NoSigningKey extends Error {
  constructor() {
    super(
      "STWIN_SIGNING_JWK is not set. Generate one with `npm run keygen` and install it with " +
      "`base44 secrets set STWIN_SIGNING_JWK '<jwk>'`. The runtime refuses to append unsigned steps.",
    );
    this.name = "NoSigningKey";
  }
}

let cached = null;

/**
 * @returns {Promise<{privateKey: CryptoKey, publicJwk: JsonWebKey, signer: string}>}
 */
export async function runtimeIdentity() {
  if (cached) return cached;

  const raw = typeof Deno !== "undefined" ? Deno.env.get("STWIN_SIGNING_JWK") : process.env.STWIN_SIGNING_JWK;
  if (!raw) throw new NoSigningKey();

  let jwk;
  try {
    jwk = JSON.parse(raw);
  } catch {
    throw new NoSigningKey();
  }

  const privateKey = await crypto.subtle.importKey(
    "jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"],
  );
  // The public half is derived from the same material, so the fingerprint an
  // event names can never drift from the key that actually signed it.
  const publicJwk = { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y };

  cached = { privateKey, publicJwk, signer: await fingerprint(publicJwk) };
  return cached;
}

/**
 * Make sure the runtime's public key is registered, so the browser can verify
 * signatures without asking the backend to vouch for itself.
 */
export async function ensureIdentityRegistered(sr) {
  const id = await runtimeIdentity();
  const [existing] = await sr.entities.Identity.filter({ fingerprint: id.signer }, "-created_date", 1);
  if (!existing) {
    await sr.entities.Identity.create({
      fingerprint: id.signer,
      public_jwk: id.publicJwk,
      label: "sessiontwin runtime",
    });
  }
  return id;
}
