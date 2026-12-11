/**
 * Internal / cron authorization for functions not meant for arbitrary users.
 *
 * Fail closed when no secret is configured, unless ALLOW_OPEN_INTERNAL=1
 * (local harness / explicit dev only). Production must set INTERNAL_SECRET
 * or CRON_SECRET — otherwise repo/advance/verify/checkpoint stay locked.
 */

import { timingSafeEqualStr } from "./constant-time.js";

function envGet(k) {
  try { if (typeof Deno !== "undefined" && Deno.env?.get) return Deno.env.get(k); } catch {}
  if (typeof process !== "undefined" && process.env) return process.env[k];
  return undefined;
}

export function internalSecret() {
  return envGet("INTERNAL_SECRET") || envGet("CRON_SECRET") || null;
}

/**
 * Is this request allowed to reach an internal-only endpoint?
 *
 * Comparison is constant-time. These endpoints take the candidate secret from
 * an unauthenticated request (repo/entry.js reads `await req.json()` and hands
 * it straight here, before any auth), so `===` turned every internal endpoint
 * into an online oracle for the secret's length and longest matching prefix.
 *
 * The body channel (`_internal` / `cron_secret`) is not decorative: nested
 * calls go through `sr.functions.invoke(name, args)`, which can only carry a
 * JSON body — it cannot set headers. Removing it would break advance→verify,
 * advance→repo, verify→repo and the webhook wake path. It is kept, but the
 * header is checked first and body-borne secrets must never be logged,
 * echoed or persisted: bodies leak into logs and stored rows far more readily
 * than headers do. See internalArgs below — it is the only intended producer.
 */
export function internalAuthorized(req, body) {
  const secret = internalSecret();
  if (!secret) {
    return envGet("ALLOW_OPEN_INTERNAL") === "1";
  }
  const header = req?.headers?.get?.("x-internal-secret") ?? req?.headers?.get?.("x-cron-secret");
  if (timingSafeEqualStr(header, secret)) return true;
  if (timingSafeEqualStr(body?._internal, secret)) return true;
  return timingSafeEqualStr(body?.cron_secret, secret);
}

/** Back-compat alias. */
export const cronAuthorized = internalAuthorized;

/** Args for nested sr.functions.invoke that must pass the internal gate. */
export function internalArgs(extra = {}) {
  const secret = internalSecret();
  return secret ? { ...extra, _internal: secret } : { ...extra };
}
