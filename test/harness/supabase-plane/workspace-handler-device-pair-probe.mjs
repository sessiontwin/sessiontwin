/**
 * DOES THE PRE-AUTHENTICATION DOOR ACTUALLY REFUSE?
 *
 * `complete_device_pair` is the only action in this handler that runs BEFORE
 * `resolveAuth`. There is no bearer, no session, no workspace membership — the
 * whole credential is the exchange token, compared against
 * `workspaces.device_pair_secret_hash` with `timingSafeEqualHex`. Whoever gets
 * past it is handed a freshly minted CLI token for that workspace.
 *
 * WHY THIS EXISTS. On 2026-09-06 that one comparison was neutered in place:
 *
 *   -  if (!timingSafeEqualHex(digest, String(ws.device_pair_secret_hash || ""))) { return json(…, 404); }
 *   +  if (!timingSafeEqualHex(digest, String(ws.device_pair_secret_hash || ""))) { console.log(json(…, 404)); }
 *
 * …so the comparison still ran and no longer refused. Both suites stayed green,
 * byte-identical: supabase 1705/1705, `test/device-pair.test.js` 5/5. Every test
 * that names this door asserts on SOURCE TEXT — that `timingSafeEqualHex`
 * appears, and appears before the mint. They see the check is WRITTEN. None of
 * them sees whether it REFUSES.
 *
 * So this drives the real handler with `Deno.serve` intercepted, the same way
 * `owner-gate-probe.mjs` beside it does, and calls the door with a wrong token,
 * an unknown pair id, an expired pair, a consumed pair, and an empty token —
 * then, as the control, with the RIGHT token.
 *
 * THE CONTROL AND ITS SHAPE. The fake client implements six RPCs and
 * `redeem_device_pair` is not one of them, so a correct token cannot mint here:
 * it reaches the redeem and comes back 500 carrying the fake's own
 * "no rpc" message. That is the point. It is a DIFFERENT answer from 404, it
 * can only be produced by code downstream of the secret comparison, and it is
 * what proves the refusals above are the gate refusing rather than a fixture
 * that answers 404 to everything.
 *
 * Prints one JSON object and exits 0. A throw is a HARNESS failure (exit 1),
 * which the calling Node suite must treat as NOT_MEASURED, never a quiet pass.
 *
 *   deno run -A test/harness/supabase-plane/workspace-handler-device-pair-probe.mjs
 */
import { resetSupabaseFake, seedWorkspace, createClient } from "./supabase-fake.js";
import { hashExchangeToken } from "../../../supabase/functions/_shared/device-pair.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);

const realFetch = globalThis.fetch;
globalThis.fetch = (...args) => {
  throw new Error(`device-pair-probe: unexpected real fetch — ${args[0]}`);
};

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=device-pair-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const RIGHT_TOKEN = "exchange-token-the-founders-mac-was-given";
const WRONG_TOKEN = "exchange-token-somebody-else-guessed";
const PAIR_ID = "pair-0001";

/** No authorization header at all — this door runs before resolveAuth. */
const call = async (body) => {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body ?? {}),
  }));
  let parsed = null;
  try { parsed = await res.json(); } catch { parsed = null; }
  return {
    status: res.status,
    error: parsed?.error ?? null,
    /* The thing that must never come back to a caller that did not hold the
     * secret. Recorded as a boolean, never as the value. */
    mintedToken: Boolean(parsed?.token),
  };
};

async function pairedWorkspace(overrides = {}) {
  resetSupabaseFake();
  const secret = await hashExchangeToken(RIGHT_TOKEN);
  const ws = seedWorkspace({
    owner_email: "founder@example.com",
    member_emails: ["founder@example.com"],
    device_pair_id: PAIR_ID,
    device_pair_secret_hash: secret,
    device_pair_status: "pending",
    device_pair_expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
    ...overrides,
  });
  return ws;
}

const results = {};

// The mutated line, exactly: right workspace, right pair id, WRONG secret.
{
  const ws = await pairedWorkspace();
  results.wrongToken = await call({
    action: "complete_device_pair",
    workspace_id: ws.id,
    pair_id: PAIR_ID,
    exchange_token: WRONG_TOKEN,
  });
}

// An empty token must never authorize — the hash of "" is still a hash, and an
// unpaired workspace's secret column is "".
{
  const ws = await pairedWorkspace();
  results.emptyToken = await call({
    action: "complete_device_pair",
    workspace_id: ws.id,
    pair_id: PAIR_ID,
    exchange_token: "",
  });
}

// Right secret, wrong pair id: the pair lookup is a separate refusal.
{
  const ws = await pairedWorkspace();
  results.wrongPairId = await call({
    action: "complete_device_pair",
    workspace_id: ws.id,
    pair_id: "pair-somebody-elses",
    exchange_token: RIGHT_TOKEN,
  });
}

// Expired, and consumed: the two 410s. Right token in both, so what refuses is
// the pair's own state and not the credential.
{
  const ws = await pairedWorkspace({
    device_pair_expires_at: new Date(Date.now() - 60 * 1000).toISOString(),
  });
  results.expired = await call({
    action: "complete_device_pair",
    workspace_id: ws.id,
    pair_id: PAIR_ID,
    exchange_token: RIGHT_TOKEN,
  });
}
{
  const ws = await pairedWorkspace({ device_pair_status: "consumed" });
  results.consumed = await call({
    action: "complete_device_pair",
    workspace_id: ws.id,
    pair_id: PAIR_ID,
    exchange_token: RIGHT_TOKEN,
  });
}

// A workspace that was never paired at all: secret hash "" must not match "".
{
  resetSupabaseFake();
  const sr = createClient();
  const { data: rows } = await sr.from("workspaces").insert({
    name: "never paired",
    owner_email: "founder@example.com",
    member_emails: ["founder@example.com"],
  });
  results.neverPaired = await call({
    action: "complete_device_pair",
    workspace_id: rows[0].id,
    pair_id: PAIR_ID,
    exchange_token: RIGHT_TOKEN,
  });
}

/* THE CONTROL. Right workspace, right pair, right token — this one must get
 * PAST the comparison and die at the redeem RPC the fake does not implement.
 * Any other answer means the refusals above prove nothing. */
{
  const ws = await pairedWorkspace();
  /* Since 2026-09-28 the database's sentence goes to the function log
   * (`_shared/client-error.ts`), not to the caller — so the proof that the
   * redeem RPC was reached is read from the log line. */
  const log = [];
  const realError = console.error;
  console.error = (...a) => { log.push(a.map(String).join(" ")); };
  try {
    results.rightToken = await call({
      action: "complete_device_pair",
      workspace_id: ws.id,
      pair_id: PAIR_ID,
      exchange_token: RIGHT_TOKEN,
    });
  } finally {
    console.error = realError;
  }
  results.rightToken.log = log;
}

globalThis.fetch = realFetch;
console.log(JSON.stringify(results));
