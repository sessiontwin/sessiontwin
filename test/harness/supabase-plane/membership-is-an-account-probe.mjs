/**
 * MEMBERSHIP IS KEYED ON AN EMAIL — SO THE EMAIL MUST BELONG TO AN ACCOUNT, AND
 * THE ACCOUNT MUST HAVE PROVEN IT (D1, COS-SECURITY-2026-10-29).
 *
 * `workspace` `invite` wrote the address into `member_emails` BEFORE it asked
 * Supabase Auth to invite it. When Auth refused (rate limit, SMTP, outage) the
 * address stayed a member with no Auth account behind it, and whoever later
 * held a session whose email became that address — an email change applied
 * without confirmation — was a member of the company. `resolveAuth` admitted any
 * session GoTrue vouched for, confirmed address or not.
 *
 * Drives the REAL `workspace` and `billing` handlers, and `resolveAuth` itself,
 * on the supabase-fake, with Auth's admin invite and `getUser` MODELLED here
 * (the fake is not edited for this; `auth-invite-reply-probe.mjs` models Auth
 * the same way). Arms:
 *
 *   invite.sent            Auth invited the address        → a member (control)
 *   invite.exists          Auth already holds an account   → a member (control)
 *   invite.auth_down       Auth refused for another reason → NOT a member
 *   invite.auth_missing    the Auth admin call threw       → NOT a member
 *   invite.down_already    the user was a member before, Auth refused now → still a
 *                          member (nothing this call did not write is removed)
 *   session.confirmed      a member whose email is confirmed → served
 *   session.unconfirmed    a member whose email_confirmed_at and confirmed_at
 *                          are absent → refused, at resolveAuth and at both doors
 *   session.phone_only     a member who proved a PHONE, never the address:
 *                          `confirmed_at` and `phone_confirmed_at` set,
 *                          `email_confirmed_at` absent → refused the same way.
 *                          GoTrue's `confirmed_at` is set by email OR phone
 *                          confirmation (supabase/auth internal/models/user.go:
 *                          "For backward compatibility only. Use
 *                          EmailConfirmedAt or PhoneConfirmedAt instead."), so
 *                          it is not proof of the address.
 *
 * Prints one JSON object; a throw is a HARNESS failure (exit 1).
 *
 *   deno run -A test/harness/supabase-plane/membership-is-an-account-probe.mjs
 */
import { resetSupabaseFake, seedWorkspace, dump, createClient } from "./supabase-fake.js";
import { loadWorkspaceHandler, workspaceCaller } from "./workspace-probe-kit.mjs";

Deno.env.set("SITE_URL", "https://office.example.com");
Deno.env.set("INVITE_ONLY", "1");

const workspace = await loadWorkspaceHandler("membership-is-an-account-probe");
const call = workspaceCaller(workspace);

const realServe = Deno.serve;
let billing = null;
Deno.serve = (h) => { billing = h; return { finished: Promise.resolve() }; };
await import(new URL("../../../supabase/functions/billing/index.ts", import.meta.url).href + "?v=membership-is-an-account");
Deno.serve = realServe;
if (!billing) throw new Error("HARNESS: billing never called Deno.serve");
const { resolveAuth } = await import(new URL("../../../supabase/functions/_shared/auth.ts", import.meta.url).href);

const OWNER = "owner@b-co.example";
const PERSON = "person@example.com";
const WS = "bbbbbbbb-0000-4000-8000-000000000001";

/* ── Supabase Auth, modelled ──────────────────────────────────────────────
 * getUser: a bearer `unconfirmed:<email>` is a session whose address was never
 * confirmed (no email_confirmed_at, no confirmed_at — the shape GoTrue returns
 * for it); a bearer `phoneonly:<email>` is a session that confirmed a phone
 * and never the address (`confirmed_at` + `phone_confirmed_at`, no
 * `email_confirmed_at`); any other bare email is a confirmed session. */
let mode = "sent";
let authCalls = [];
const sr = createClient();
const savedAdmin = sr.auth.admin;
const savedGetUser = sr.auth.getUser;
const model = {
  async inviteUserByEmail(email) {
    const who = String(email).trim().toLowerCase();
    authCalls.push(mode);
    if (mode === "auth_down") return { data: { user: null }, error: { message: "Email rate limit exceeded", status: 429 } };
    if (mode === "exists") return { data: { user: null }, error: { message: "A user with this email address has already been registered", status: 422 } };
    return { data: { user: { id: `u-${who}`, email: who } }, error: null };
  },
};
sr.auth.getUser = async (bearer) => {
  const raw = String(bearer || "").trim().toLowerCase();
  const unconfirmed = raw.startsWith("unconfirmed:");
  const phoneOnly = raw.startsWith("phoneonly:");
  const email = unconfirmed ? raw.slice("unconfirmed:".length) : phoneOnly ? raw.slice("phoneonly:".length) : raw;
  if (!email.includes("@")) return { data: { user: null }, error: { message: "invalid token" } };
  const user = { id: `u-${email}`, email };
  if (phoneOnly) {
    user.phone = "15550100";
    user.phone_confirmed_at = "2026-10-01T00:00:00Z";
    user.confirmed_at = "2026-10-01T00:00:00Z";
  } else if (!unconfirmed) {
    user.email_confirmed_at = "2026-10-01T00:00:00Z";
    user.confirmed_at = "2026-10-01T00:00:00Z";
  }
  return { data: { user }, error: null };
};

function fresh(members = [OWNER]) {
  resetSupabaseFake();
  authCalls = [];
  seedWorkspace({ id: WS, name: "B Co", owner_email: OWNER, member_emails: members, plan: "free", created_at: "2025-02-01T00:00:00.000Z" });
}
const membersNow = () => (dump("workspaces").find((w) => w.id === WS)?.member_emails || []).map(String);

const out = { invite: {}, session: {} };

for (const arm of ["sent", "exists", "auth_down", "auth_missing", "down_already"]) {
  fresh(arm === "down_already" ? [OWNER, PERSON] : [OWNER]);
  mode = arm === "down_already" ? "auth_down" : arm;
  sr.auth.admin = arm === "auth_missing" ? undefined : model;
  const r = await call({ action: "invite", workspace_id: WS, email: PERSON }, OWNER);
  out.invite[arm] = {
    status: r.status,
    member: membersNow().includes(PERSON),
    authCalls: [...authCalls],
    note: r.body?.note ?? null,
    ready: r.body?.auth_invite?.ready ?? null,
  };
}
sr.auth.admin = savedAdmin;

const ask = async (h, fn, body, bearer) => {
  const res = await h(new Request(`http://fn/${fn}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
    body: JSON.stringify(body),
  }));
  const text = await res.text();
  return { status: res.status, text: text.slice(0, 300) };
};

for (const [arm, bearer] of [["confirmed", PERSON], ["unconfirmed", `unconfirmed:${PERSON}`], ["phone_only", `phoneonly:${PERSON}`]]) {
  fresh([OWNER, PERSON]);
  const auth = await resolveAuth(new Request("http://fn/x", { method: "POST", headers: { authorization: `Bearer ${bearer}` } }));
  const shown = (await sr.auth.getUser(bearer)).data.user;
  out.session[arm] = {
    user_fields: ["email_confirmed_at", "confirmed_at", "phone_confirmed_at"].filter((k) => shown[k]),
    resolveAuth: { mode: auth.mode, workspace_id: auth.workspace?.id ?? null, reason: auth.reason ?? null },
    workspace_get: await ask(workspace, "workspace", { action: "get", workspace_id: WS }, bearer),
    billing_status: await ask(billing, "billing", { action: "status", workspace_id: WS }, bearer),
  };
}
sr.auth.getUser = savedGetUser;

console.log(JSON.stringify(out));
Deno.exit(0);
