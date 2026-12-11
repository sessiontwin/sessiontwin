/**
 * Invite-only signup gate.
 *
 * When INVITE_ONLY is on (default), a stranger cannot open a SessionTwin
 * account/workspace unless:
 *   - their email is in SIGNUP_ADMIN_EMAILS (bootstrap), or
 *   - they already belong to a Workspace (team invite), or
 *   - there is an open SignupInvite row for their email.
 *
 * Existing members always keep access. Base44's platform register API cannot be
 * disabled from here — this gate blocks account auto-create (auth-link) and
 * workspace create, which is what turns a naked platform user into a tenant.
 */
import { isWorkspaceMember } from "./access.js";

function defaultEnv() {
  if (typeof Deno !== "undefined" && Deno?.env) return Deno.env;
  return {
    get: (k) => (typeof process !== "undefined" ? process.env?.[k] : undefined),
  };
}

function envGet(env, key) {
  if (!env) return undefined;
  if (typeof env.get === "function") return env.get(key);
  return env[key];
}

export function normSignupEmail(email) {
  return String(email || "").trim().toLowerCase();
}

/** Default on. Set INVITE_ONLY=0 to reopen public signup. */
export function isInviteOnly(env = defaultEnv()) {
  const raw = String(envGet(env, "INVITE_ONLY") ?? "1").trim().toLowerCase();
  return !(raw === "0" || raw === "false" || raw === "off" || raw === "no");
}

export function signupAdminEmails(env = defaultEnv()) {
  const raw = String(envGet(env, "SIGNUP_ADMIN_EMAILS") ?? "").trim();
  if (!raw) return new Set();
  return new Set(
    raw.split(/[,;\s]+/).map((e) => normSignupEmail(e)).filter(Boolean),
  );
}

export function isSignupAdmin(email, env = defaultEnv()) {
  const who = normSignupEmail(email);
  return Boolean(who) && signupAdminEmails(env).has(who);
}

export function inviteIsOpen(row, now = Date.now()) {
  if (!row || row.revoked_at) return false;
  if (row.consumed_at) return false;
  if (row.expires_at && Date.parse(row.expires_at) < now) return false;
  return true;
}

export async function listOpenSignupInvites(sr, email) {
  const who = normSignupEmail(email);
  if (!who || !sr?.entities?.SignupInvite) return [];
  const rows = await sr.entities.SignupInvite.filter({ email: who }, "-created_date", 20)
    .catch(() => []);
  return (Array.isArray(rows) ? rows : []).filter((r) => inviteIsOpen(r));
}

export async function isOnAnyWorkspace(sr, email) {
  const who = normSignupEmail(email);
  if (!who || !sr?.entities?.Workspace) return false;
  const all = await sr.entities.Workspace.filter({}, "-created_date", 500).catch(() => []);
  return (Array.isArray(all) ? all : []).some((w) => isWorkspaceMember(w, who));
}

/**
 * May this email register (auth-link auto-create) or create a first workspace?
 */
export async function canAdmitSignup(sr, email, env = defaultEnv()) {
  const who = normSignupEmail(email);
  if (!who) return { ok: false, reason: "email_required" };
  if (!isInviteOnly(env)) return { ok: true, reason: "open" };
  if (isSignupAdmin(who, env)) return { ok: true, reason: "admin" };
  if (await isOnAnyWorkspace(sr, who)) return { ok: true, reason: "workspace_member" };
  const invites = await listOpenSignupInvites(sr, who);
  if (invites.length) return { ok: true, reason: "signup_invite", invite: invites[0] };

  // No admins configured yet and no workspaces → allow the first founder in.
  // The moment a workspace exists, strangers need an invite.
  if (signupAdminEmails(env).size === 0) {
    const all = await sr.entities.Workspace.filter({}, "-created_date", 1).catch(() => []);
    if (!Array.isArray(all) || all.length === 0) {
      return { ok: true, reason: "first_workspace_bootstrap" };
    }
  }

  return { ok: false, reason: "invite_required" };
}

export async function grantSignupInvite(sr, email, createdBy, { note = "", expiresAt = null } = {}) {
  const who = normSignupEmail(email);
  const by = normSignupEmail(createdBy);
  if (!who || !by) throw new Error("email_required");
  const open = await listOpenSignupInvites(sr, who);
  if (open.length) {
    return { invite: open[0], created: false };
  }
  const invite = await sr.entities.SignupInvite.create({
    email: who,
    created_by: by,
    note: String(note || "").slice(0, 200),
    ...(expiresAt ? { expires_at: expiresAt } : {}),
  });
  return { invite, created: true };
}

export async function revokeSignupInvite(sr, email) {
  const who = normSignupEmail(email);
  const rows = await sr.entities.SignupInvite.filter({ email: who }, "-created_date", 20)
    .catch(() => []);
  const now = new Date().toISOString();
  let n = 0;
  for (const row of Array.isArray(rows) ? rows : []) {
    if (row.revoked_at) continue;
    await sr.entities.SignupInvite.update(row.id, { revoked_at: now });
    n += 1;
  }
  return { revoked: n };
}

export async function markSignupInviteConsumed(sr, email) {
  const open = await listOpenSignupInvites(sr, email);
  const now = new Date().toISOString();
  for (const row of open) {
    await sr.entities.SignupInvite.update(row.id, { consumed_at: now }).catch(() => null);
  }
}

export function inviteRequiredResponse() {
  return Response.json({
    error: "Registration is invite-only. Ask an admin to add your email, then try again.",
    invite_required: true,
  }, { status: 403 });
}
