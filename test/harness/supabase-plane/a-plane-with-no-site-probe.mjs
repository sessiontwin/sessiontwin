/**
 * A PLANE WITH NO SITE SENDS NOBODY TO ANOTHER — THROUGH THE REAL HANDLERS.
 *
 * Drives the REAL `workspace/index.ts` and `billing/index.ts` handlers
 * (Deno.serve intercepted, as the probes beside this one do) with SITE_URL
 * unset, then set to garbage, then set to a self-hoster's origin, through
 * every door that builds a link from it:
 *
 *   device_code_start      the Mac-pairing approval link
 *   invite / invite_signup the invite email's landing page
 *   github_oauth_status / _start   the GitHub callback
 *   billing status / create_checkout   Stripe's return URLs
 *
 * Until 2026-10-24 each fell back to the hosted product's own origin. The
 * distinguishing observable per door is the reply's `reason`
 * (site_url_not_configured) together with what did NOT happen: no pairing
 * row, no member added, no sign-in state, no request to Stripe.
 *
 * `fetch` is a recorder that answers nothing: any call is counted, and a
 * Stripe checkout POST is the thing that must not happen.
 *
 * Prints one JSON object and exits 0. A throw is a HARNESS failure (exit 1).
 *
 *   deno run -A test/harness/supabase-plane/a-plane-with-no-site-probe.mjs
 */
import { resetSupabaseFake, seedWorkspace, dump } from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);

const calls = [];
globalThis.fetch = async (input, init = {}) => {
  const url = String(input instanceof Request ? input.url : input);
  const method = String(init.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
  calls.push(`${method} ${url}`);
  return new Response(JSON.stringify({ error: { message: "a-plane-with-no-site-probe answers nothing" } }), {
    status: 500,
    headers: { "content-type": "application/json" },
  });
};

async function handlerOf(fn) {
  const captured = [];
  const realServe = Deno.serve;
  Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
  await import(new URL(`functions/${fn}/index.ts`, ROOT).href + "?v=a-plane-with-no-site-probe");
  Deno.serve = realServe;
  if (!captured.length) throw new Error(`${fn} never called Deno.serve`);
  return captured[0];
}
const H = { workspace: await handlerOf("workspace"), billing: await handlerOf("billing") };

/* The function log is captured, never printed: stdout is the result line. */
const log = [];
const realLog = console.log;
console.error = (...a) => { log.push(a.map(String).join(" ")); };
console.warn = (...a) => { log.push(a.map(String).join(" ")); };
console.log = (...a) => { log.push(a.map(String).join(" ")); };

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");
Deno.env.set("GITHUB_CLIENT_ID", "Iv1.siteprobeclient");
Deno.env.set("GITHUB_CLIENT_SECRET", "site-probe-client-secret");
Deno.env.set("STRIPE_SECRET_KEY", "sk_" + "site_probe_not_a_real_key");
Deno.env.set("STRIPE_PRICE_ID", "price_" + "siteprobe0001");
for (const k of ["STRIPE_PRICE_LABEL", "STRIPE_PAYMENT_LINK_URL", "STRIPE_PORTAL_URL", "STRIPE_EMPLOYEE_PRICE_ID", "SESSIONTWIN_COMPANY_INCLUDED_EMPLOYEES"]) {
  Deno.env.delete(k);
}
// A checkout needs an online way to cancel since 2026-11-16 (legal audit L-05,
// `cancel_portal_not_configured`); this deployment has one, so the doors below
// are graded on what they grade, not on the portal.
Deno.env.set("STRIPE_PORTAL_URL", "https://billing.stripe.example/p/login/probe_portal");

const OWNER = "founder@example.com";

async function read(res) {
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { body = { unparsed: text.slice(0, 200) }; }
  return { status: res.status, body, text };
}
const post = (fn, body, bearer) => {
  const headers = { "content-type": "application/json" };
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  return H[fn](new Request(`http://fn/${fn}`, { method: "POST", headers, body: JSON.stringify(body ?? {}) })).then(read);
};
const shape = (r) => ({
  status: r.status,
  reason: r.body?.reason ?? null,
  error: r.body?.error ?? null,
  namesSiteUrl: /SITE_URL/.test(r.text),
  namesHostedSite: /sessiontwin\.ai/.test(r.text),
});

async function scenario(siteUrl) {
  if (siteUrl === undefined) Deno.env.delete("SITE_URL");
  else Deno.env.set("SITE_URL", siteUrl);
  resetSupabaseFake();
  const ws = seedWorkspace({ name: "Probe Co", owner_email: OWNER, member_emails: [OWNER], plan: "free" });
  const callsBefore = calls.length;
  const out = {};

  out.deviceStart = shape(await post("workspace", { action: "device_code_start", machine_label: "probe mac" }));
  out.pairingRows = dump("device_pairings").length;

  out.invite = shape(await post("workspace", { action: "invite", workspace_id: ws.id, email: "new@example.org" }, OWNER));
  out.inviteSignup = shape(await post("workspace", { action: "invite_signup", workspace_id: ws.id, email: "new2@example.org" }, OWNER));
  out.membersAfter = (dump("workspaces").find((w) => w.id === ws.id)?.member_emails || []).length;

  const gs = await post("workspace", { action: "github_oauth_status", workspace_id: ws.id }, OWNER);
  out.githubStatus = { ...shape(gs), configured: gs.body?.configured ?? null, redirect_uri: gs.body?.redirect_uri ?? null };
  out.githubStart = shape(await post("workspace", { action: "github_oauth_start", workspace_id: ws.id }, OWNER));
  out.githubStates = dump("github_oauth_states").length;

  const bs = await post("billing", { action: "status", workspace_id: ws.id }, OWNER);
  out.billingStatus = {
    status: bs.status,
    success_url: bs.body?.success_url ?? null,
    site_url_configured: bs.body?.site_url_configured ?? null,
  };
  out.checkout = shape(await post("billing", { action: "create_checkout", workspace_id: ws.id }, OWNER));

  const mine = calls.slice(callsBefore);
  out.stripeCheckoutPosts = mine.filter((c) => c.startsWith("POST https://api.stripe.com/v1/checkout/sessions")).length;
  out.fetches = mine;
  return out;
}

const result = {
  unset: await scenario(undefined),
  garbage: await scenario("not a url"),
  selfHost: await scenario("https://self-host.example/login"),
};
realLog(JSON.stringify(result));
