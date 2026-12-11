/**
 * Paid license keys for activate_pro.
 *
 * Old public checksum (sha256("morning-v1:"+body)) was forgeable by anyone.
 * Keys are now HMAC-SHA256(LICENSE_SIGNING_SECRET, body). If the secret is
 * unset, every key is rejected — fail closed.
 *
 * Format: morn_ + 32 hex body + 16 hex mac
 */

import { timingSafeEqualStr } from "./constant-time.js";
function envGet(k) {
  try { if (typeof Deno !== "undefined" && Deno.env?.get) return Deno.env.get(k); } catch {}
  if (typeof process !== "undefined" && process.env) return process.env[k];
  return undefined;
}

function signingSecret() {
  return envGet("LICENSE_SIGNING_SECRET") || envGet("MORNING_LICENSE_SECRET") || "";
}

async function hmacHex(secret, message) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function validLicenseKey(key) {
  const secret = signingSecret();
  if (!secret) return false;

  const m = /^morn_([a-f0-9]{32})([a-f0-9]{16})$/.exec(String(key || "").trim());
  if (!m) return false;
  const [, body, mac] = m;
  const expected = (await hmacHex(secret, `morning-v1:${body}`)).slice(0, 16);
  return timingSafeEqualStr(expected, mac);
}

/** Mint a key (operator tooling). Requires LICENSE_SIGNING_SECRET. */
export async function mintLicenseKey() {
  const secret = signingSecret();
  if (!secret) throw new Error("LICENSE_SIGNING_SECRET is not set");
  const body = [...crypto.getRandomValues(new Uint8Array(16))]
    .map((b) => b.toString(16).padStart(2, "0")).join("");
  const mac = (await hmacHex(secret, `morning-v1:${body}`)).slice(0, 16);
  return `morn_${body}${mac}`;
}
