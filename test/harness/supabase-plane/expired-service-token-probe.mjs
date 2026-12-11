/**
 * AN EXPIRED SERVICE TOKEN IS NOT A TOKEN — driven through the REAL
 * `workspace/index.ts`, `Deno.serve` intercepted the way every probe beside
 * this one works.
 *
 * `resolveAuth` (`_shared/auth.ts`) trades an `stsa_` bearer for its
 * `service_tokens` row by digest, and refuses a row whose `expires_at` has
 * passed. That one comparison is the whole of service-token expiry: a token
 * minted with a lifetime is honoured forever without it.
 *
 * Two rows for one workspace, each with `token_hash = hashServiceToken(raw)`:
 * one whose `expires_at` is one minute in the past, and a control one hour in
 * the future, both granted `workspace:read`. Both are presented to the same
 * read action; only the expiry differs. A third call presents a raw token
 * with no row, so the refusal for an unknown token is on the record beside
 * the one for an expired token.
 *
 * Prints one JSON object and exits 0. A throw is a HARNESS failure (exit 1),
 * which the calling suite treats as NOT_MEASURED, never a quiet pass.
 *
 *   deno run -A test/harness/supabase-plane/expired-service-token-probe.mjs
 *
 *   expired  — the token that expired a minute ago
 *   control  — the token that expires in an hour
 *   unknown  — an stsa_ token with no row
 *   fetchCalls — real network calls made (must be 0)
 */
import { createClient, resetSupabaseFake, seedWorkspace } from "./supabase-fake.js";
import { hashServiceToken } from "../../../supabase/functions/_shared/service-token.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);

let fetchCalls = 0;
globalThis.fetch = (...args) => {
  fetchCalls++;
  throw new Error(`expired-service-token-probe: unexpected real fetch — ${args[0]}`);
};

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=expired-service-token-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");

// Keep the handler's own fault log out of stdout's last line.
console.error = () => {};

const RAW_EXPIRED = "stsa_expired_service_token_probe_0001";
const RAW_CONTROL = "stsa_expired_service_token_probe_0002";
const RAW_UNKNOWN = "stsa_expired_service_token_probe_no_such_row";

resetSupabaseFake();
const ws = seedWorkspace({
  owner_email: "founder@example.com", member_emails: ["founder@example.com"], plan: "founder",
});
const sr = createClient();
const now = Date.now();
const seeded = {
  expired: new Date(now - 60_000).toISOString(),
  control: new Date(now + 3_600_000).toISOString(),
};
await sr.from("service_tokens").insert({
  id: "tok-expired-service-token-probe-expired",
  workspace_id: ws.id,
  token_hash: await hashServiceToken(RAW_EXPIRED),
  scopes: ["workspace:read"],
  expires_at: seeded.expired,
});
await sr.from("service_tokens").insert({
  id: "tok-expired-service-token-probe-control",
  workspace_id: ws.id,
  token_hash: await hashServiceToken(RAW_CONTROL),
  scopes: ["workspace:read"],
  expires_at: seeded.control,
});

const call = async (bearer) => {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
    body: JSON.stringify({ action: "list_environments", workspace_id: ws.id }),
  }));
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { body = { unparsed: text.slice(0, 300) }; }
  return { status: res.status, error: body?.error ?? null, reason: body?.reason ?? null, keys: Object.keys(body || {}).sort() };
};

const out = {
  seeded,
  expired: await call(RAW_EXPIRED),
  control: await call(RAW_CONTROL),
  unknown: await call(RAW_UNKNOWN),
};
out.fetchCalls = fetchCalls;
console.log(JSON.stringify(out));
