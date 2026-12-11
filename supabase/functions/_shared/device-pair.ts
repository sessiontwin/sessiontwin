/**
 * Browser ↔ local companion device pairing (no raw CLI token in the UI).
 * Same algorithms as sessiontwin/base44/shared/device-pair.js.
 */

export const DEVICE_PAIR_TTL_MS = 10 * 60 * 1000;
export const COMPANION_DEFAULT_PORT = 19234;

export function mintPairId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function mintExchangeToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return `stpair_${[...bytes].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

export async function hashExchangeToken(raw: string): Promise<string> {
  const data = new TextEncoder().encode(`sessiontwin-pair-v1:${String(raw || "").trim()}`);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function timingSafeEqualHex(a: unknown, b: unknown): boolean {
  const x = String(a || "");
  const y = String(b || "");
  if (x.length === 0 || y.length === 0) return false;
  if (x.length !== y.length) return false;
  let out = 0;
  for (let i = 0; i < x.length; i += 1) {
    out |= x.charCodeAt(i) ^ y.charCodeAt(i);
  }
  return out === 0;
}

export function devicePairIsActive(
  ws: Record<string, unknown> | null | undefined,
  nowMs = Date.now(),
): boolean {
  if (!ws?.device_pair_id || !ws?.device_pair_secret_hash) return false;
  if (String(ws.device_pair_status || "") === "consumed") return false;
  const exp = Date.parse(String(ws.device_pair_expires_at || ""));
  if (!Number.isFinite(exp) || exp <= nowMs) return false;
  return true;
}

export function supabaseFunctionsApiBase(supabaseUrl: unknown): string {
  const url = String(supabaseUrl || "").trim().replace(/\/$/, "");
  return url ? `${url}/functions/v1` : "";
}
