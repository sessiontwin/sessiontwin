/**
 * WHAT A MACHINE IS TOLD WHEN ITS CREDENTIAL COULD NOT BE LOOKED UP.
 *
 * `resolveAuth` reads `workspaces.cli_token_hash` (a `stwin_` bearer) or
 * `service_tokens.token_hash` (a `stsa_` bearer) to learn who is calling. When
 * that READ fails — a statement timeout, a pool that is full, PostgREST's own
 * 5xx — nobody has been told the credential is wrong. The machine that
 * presented it must hear "try again", never "unauthorized": `morning` counts
 * two 401s inside ten minutes as a revocation and wipes the only credential
 * the Mac holds.
 *
 * The real `verify` handler is driven unmodified, `Deno.serve` intercepted,
 * with the one table the lookup reads made to fail in the shape PostgREST
 * fails. Each case carries its CONTROL: the same bearer with nothing failing,
 * and a bearer the plane really does not know, which must still be a 401.
 * `resolveAuth` is also called directly with the service-role environment
 * missing — the third way the lookup cannot be done.
 *
 * A PROBE: prints one JSON object and exits 0 when every call completed; a
 * throw is a harness failure (exit 1), read by the caller as NOT_MEASURED.
 *
 *   deno run -A test/harness/supabase-plane/auth-lookup-failure-probe.mjs
 */
import { createClient, resetSupabaseFake, seedWorkspace } from "./supabase-fake.js";
import { hashCliToken } from "../../../supabase/functions/_shared/cli-token.ts";
import { hashServiceToken } from "../../../supabase/functions/_shared/service-token.ts";
import { resolveAuth } from "../../../supabase/functions/_shared/auth.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);

globalThis.fetch = (...args) => { throw new Error(`auth-lookup-failure-probe: unexpected real fetch — ${args[0]}`); };

const realServe = Deno.serve;
const captured = [];
Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
await import(new URL("functions/verify/index.ts", ROOT).href + "?v=auth-lookup-failure-probe");
Deno.serve = realServe;
if (!captured.length) throw new Error("verify never called Deno.serve");
const verify = captured[0];

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const logged = [];
console.error = (...args) => { logged.push(args.map(String).join(" ")); };

/* ── the failing-table wrapper (same shape as server-error-probe.mjs) ───── */
const client = createClient();
const realFrom = client.from;
let failing = null;
const pgError = () => ({ code: "57014", message: "canceling statement due to statement timeout", details: null, hint: null });
client.from = (name) => {
  const b = realFrom(name);
  if (failing !== name) return b;
  b.then = (ok, ko) => Promise.resolve({ data: null, error: pgError() }).then(ok, ko);
  b.maybeSingle = async () => ({ data: null, error: pgError() });
  return b;
};

const RAW_CLI_TOKEN = "stwin_auth_lookup_failure_probe_0001";
const RAW_SERVICE_TOKEN = "stsa_auth_lookup_failure_probe_0001";

async function fresh() {
  resetSupabaseFake();
  const ws = seedWorkspace({
    owner_email: "founder@example.com", member_emails: ["founder@example.com"], plan: "founder",
    cli_token_hash: await hashCliToken(RAW_CLI_TOKEN),
  });
  await client.from("service_tokens").insert({
    id: "tok-auth-lookup-failure-probe",
    workspace_id: ws.id,
    token_hash: await hashServiceToken(RAW_SERVICE_TOKEN),
    scopes: ["mission:answer"],
    expires_at: null,
  });
  return ws;
}

async function call(bearer, failTable) {
  await fresh();
  failing = failTable;
  try {
    const res = await verify(new Request("http://fn/verify", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
      body: JSON.stringify({ mission_id: "no-such-mission" }),
    }));
    const text = await res.text();
    let body = null;
    try { body = JSON.parse(text); } catch { /* keep text */ }
    return { status: res.status, reason: body?.reason ?? null, error: body?.error ?? text };
  } finally {
    failing = null;
  }
}

const results = {
  cli_lookup_failed: await call(RAW_CLI_TOKEN, "workspaces"),
  cli_control_ok: await call(RAW_CLI_TOKEN, null),
  cli_control_unknown: await call("stwin_auth_lookup_failure_probe_not_a_real_token", null),
  svc_lookup_failed: await call(RAW_SERVICE_TOKEN, "service_tokens"),
  svc_control_ok: await call(RAW_SERVICE_TOKEN, null),
  svc_control_unknown: await call("stsa_auth_lookup_failure_probe_not_a_real_token", null),
};

/* The service-role environment missing: the lookup cannot even be attempted. */
Deno.env.delete("SUPABASE_SERVICE_ROLE_KEY");
const noEnv = await resolveAuth(new Request("http://fn/verify", {
  method: "POST", headers: { authorization: `Bearer ${RAW_CLI_TOKEN}` },
}));
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");
results.env_missing = { mode: noEnv.mode, status: noEnv.status ?? null, reason: noEnv.reason ?? null, error: noEnv.error };
results.log = logged;

console.log(JSON.stringify(results));
