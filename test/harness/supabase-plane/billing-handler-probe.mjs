/**
 * THE BILLING HANDLER, EXECUTED — `supabase/functions/billing/index.ts` run
 * unmodified with `Deno.serve` intercepted, the way `handler-gate-probe.mjs`
 * runs `workspace`. Audit 2026-09-29.
 *
 * A PROBE: prints one JSON object of named results and exits 0 when every
 * call completed; a throw is a harness failure (exit 1), which the calling
 * test reads as NOT_MEASURED, never as a quiet pass.
 *
 *   deno run -A test/harness/supabase-plane/billing-handler-probe.mjs
 *
 * Callers: supabase/test/the-bill-is-read-by-scope-not-by-owner-email.test.mjs,
 *          supabase/test/a-billing-failure-names-no-table.test.mjs
 */
import { createClient, resetSupabaseFake, seedWorkspace } from "./supabase-fake.js";
import { hashServiceToken } from "../../../supabase/functions/_shared/service-token.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);

globalThis.fetch = (...args) => { throw new Error(`billing-handler-probe: unexpected real fetch — ${args[0]}`); };

const captured = [];
const realServe = Deno.serve;
Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
await import(new URL("functions/billing/index.ts", ROOT).href + "?v=billing-handler-probe");
Deno.serve = realServe;
if (!captured.length) throw new Error("billing never called Deno.serve");
const billing = captured[0];

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const logged = [];
console.error = (...args) => { logged.push(args.map(String).join(" ")); };

const client = createClient();

/* ── a failing workspaces read, in PostgREST's shape, with a planted marker ── */
const MARKER = "tbl_secret_marker_billing_7a";
const realFrom = client.from;
let failWorkspacesRead = false;
client.from = (name) => {
  const b = realFrom(name);
  if (name === "workspaces" && failWorkspacesRead) {
    b.maybeSingle = async () => ({ data: null, error: { code: "42703", message: `column workspaces.${MARKER} does not exist`, details: null, hint: null } });
  }
  return b;
};

async function call(body, headers = {}) {
  const res = await billing(new Request("http://fn/billing", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body ?? {}),
  }));
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* the text is kept */ }
  return { status: res.status, json, text };
}

const OWNER = "founder@example.com";
const out = { marker: MARKER };

/* ── status, by principal ──────────────────────────────────────────────── */
resetSupabaseFake();
Deno.env.set("STRIPE_PAYMENT_LINK_URL", "https://buy.stripe.com/test_probe");
Deno.env.set("STRIPE_PORTAL_URL", "https://billing.stripe.com/p/login/test_probe");
{
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "free", runs_limit: 3, stripe_customer_id: "cus_owner_real" });
  const pick = (r) => ({
    status: r.status,
    reason: r.json?.reason ?? null,
    plan: r.json?.plan ?? null,
    checkout_url: r.json?.checkout_url ?? null,
    portal_url: r.json?.portal_url ?? null,
  });
  out.status_owner_session = pick(await call({ action: "status" }, { authorization: `Bearer ${OWNER}` }));
  const grants = {
    status_token_no_scopes: [],
    status_token_integration_only: ["integration:use"],
    status_token_workspace_read: ["workspace:read"],
    status_token_read_and_manage: ["workspace:read", "billing:manage"],
  };
  let n = 0;
  for (const [name, scopes] of Object.entries(grants)) {
    n += 1;
    const raw = `stsa_billing_handler_probe_000${n}`;
    await client.from("service_tokens").insert({ id: `tok-${n}`, workspace_id: ws.id, token_hash: await hashServiceToken(raw), scopes, expires_at: null });
    out[name] = pick(await call({ action: "status" }, { authorization: `Bearer ${raw}` }));
  }
}
Deno.env.delete("STRIPE_PAYMENT_LINK_URL");
Deno.env.delete("STRIPE_PORTAL_URL");

/* ── status, with the workspaces read failing ──────────────────────────── */
resetSupabaseFake();
{
  seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "free", runs_limit: 3 });
  const control = await call({ action: "status" }, { authorization: `Bearer ${OWNER}` });
  logged.length = 0;
  failWorkspacesRead = true;
  const failed = await call({ action: "status" }, { authorization: `Bearer ${OWNER}` });
  failWorkspacesRead = false;
  out.status_workspace_read_failed = {
    control: { status: control.status },
    failed: { status: failed.status, text: failed.text, body: failed.json },
    log: [...logged],
  };
}

console.log(JSON.stringify(out));
