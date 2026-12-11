/**
 * Browser ↔ local companion device pairing (no raw CLI token in the UI).
 * Server stores only a hash of the exchange token; companion redeems once.
 */

export const DEVICE_PAIR_TTL_MS = 10 * 60 * 1000;
export const COMPANION_DEFAULT_PORT = 19234;

/** @returns {string} */
export function mintPairId() {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** @returns {string} */
export function mintExchangeToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return `stpair_${[...bytes].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** @param {string} raw */
export async function hashExchangeToken(raw) {
  const data = new TextEncoder().encode(`sessiontwin-pair-v1:${String(raw || "").trim()}`);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Constant-time hex compare (rejects length mismatch immediately). */
export function timingSafeEqualHex(a, b) {
  const x = String(a || "");
  const y = String(b || "");
  if (x.length !== y.length) return false;
  let out = 0;
  for (let i = 0; i < x.length; i += 1) {
    out |= x.charCodeAt(i) ^ y.charCodeAt(i);
  }
  return out === 0;
}

/**
 * @param {object|null|undefined} ws
 * @param {number} [nowMs]
 */
export function devicePairIsActive(ws, nowMs = Date.now()) {
  if (!ws?.device_pair_id || !ws?.device_pair_secret_hash) return false;
  if (String(ws.device_pair_status || "") === "consumed") return false;
  const exp = Date.parse(ws.device_pair_expires_at || "");
  if (!Number.isFinite(exp) || exp <= nowMs) return false;
  return true;
}
