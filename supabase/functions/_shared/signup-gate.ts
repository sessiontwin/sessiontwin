/**
 * Invite-only signup gate (Postgres / service-role client).
 *
 * Port of base44/shared/signup-gate.js — when INVITE_ONLY is on (default),
 * strangers cannot ensure a workspace unless admin / member / open invite.
 */
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { sliceChars } from "./char-length.ts";

function envGet(key: string): string | undefined {
  try {
    return Deno.env.get(key) ?? undefined;
  } catch {
    return undefined;
  }
}

export function normSignupEmail(email: unknown): string {
  return String(email || "").trim().toLowerCase();
}

/** Default on. Set INVITE_ONLY=0 to reopen public signup. */
export function isInviteOnly(): boolean {
  const raw = String(envGet("INVITE_ONLY") ?? "1").trim().toLowerCase();
  return !(raw === "0" || raw === "false" || raw === "off" || raw === "no");
}

export function signupAdminEmails(): Set<string> {
  const raw = String(envGet("SIGNUP_ADMIN_EMAILS") ?? "").trim();
  if (!raw) return new Set();
  return new Set(
    raw.split(/[,;\s]+/).map((e) => normSignupEmail(e)).filter(Boolean),
  );
}

export function isSignupAdmin(email: unknown): boolean {
  const who = normSignupEmail(email);
  return Boolean(who) && signupAdminEmails().has(who);
}

export function inviteIsOpen(row: Record<string, unknown> | null | undefined, now = Date.now()): boolean {
  if (!row || row.revoked_at) return false;
  if (row.consumed_at) return false;
  if (row.expires_at && Date.parse(String(row.expires_at)) < now) return false;
  return true;
}

export function isWorkspaceMemberRow(
  ws: Record<string, unknown> | null | undefined,
  email: unknown,
): boolean {
  const who = normSignupEmail(email);
  if (!ws || !who) return false;
  if (normSignupEmail(ws.owner_email) === who) return true;
  const members = ws.member_emails;
  return Array.isArray(members) && members.some((m) => normSignupEmail(m) === who);
}

/**
 * A gate read that FAILED. Thrown, never answered as "no invite" / "on no
 * workspace" / "no workspaces exist yet" — the last of which is the
 * `first_workspace_bootstrap` door: a dropped error there admitted ANY email
 * as the first founder of the plane whenever `SIGNUP_ADMIN_EMAILS` was unset.
 * The same shape as `WorkspaceLookupFailed` in `workspace-lookup.ts`: callers
 * refuse by name (`signup_gate_read_failed`) instead of guessing.
 */
export class SignupGateReadFailed extends Error {
  fault: { message?: string; code?: string };
  constructor(fault: { message?: string; code?: string } | null | undefined) {
    super(`signup gate read failed: ${fault?.message || "unknown error"}`);
    this.name = "SignupGateReadFailed";
    this.fault = fault || {};
  }
}

export async function listOpenSignupInvites(
  sr: SupabaseClient,
  email: unknown,
  { createdBy = null as unknown } = {},
): Promise<Record<string, unknown>[]> {
  const who = normSignupEmail(email);
  if (!who) return [];
  /* A failed read is not "no open invite": `grantSignupInvite` would mint a
   * duplicate over the one that is there, and the gate would refuse someone
   * who was invited. `createdBy` narrows the read to one inviter's rows in the
   * query itself — filtered after the limit, an address with twenty other
   * inviters would hide this inviter's own row. */
  let q = sr
    .from("signup_invites")
    .select("*")
    .eq("email", who)
    .is("revoked_at", null);
  if (createdBy != null) q = q.eq("created_by", normSignupEmail(createdBy));
  const { data, error } = await q
    .order("created_at", { ascending: false })
    .limit(20);
  if (error) throw new SignupGateReadFailed(error);
  return (data || []).filter((r) => inviteIsOpen(r as Record<string, unknown>));
}

export async function isOnAnyWorkspace(sr: SupabaseClient, email: unknown): Promise<boolean> {
  const who = normSignupEmail(email);
  if (!who) return false;
  const { data: owned, error: ownedErr } = await sr
    .from("workspaces")
    .select("id")
    .eq("owner_email", who)
    .limit(1);
  if (ownedErr) throw new SignupGateReadFailed(ownedErr);
  if (owned?.length) return true;
  const { data: membered, error: memberedErr } = await sr
    .from("workspaces")
    .select("id")
    .contains("member_emails", [who])
    .limit(1);
  if (memberedErr) throw new SignupGateReadFailed(memberedErr);
  return Boolean(membered?.length);
}

export type AdmitResult = {
  ok: boolean;
  reason: string;
  invite?: Record<string, unknown>;
};

/**
 * May this email register / create a first workspace?
 */
export async function canAdmitSignup(sr: SupabaseClient, email: unknown): Promise<AdmitResult> {
  const who = normSignupEmail(email);
  if (!who) return { ok: false, reason: "email_required" };
  if (!isInviteOnly()) return { ok: true, reason: "open" };
  if (isSignupAdmin(who)) return { ok: true, reason: "admin" };
  if (await isOnAnyWorkspace(sr, who)) return { ok: true, reason: "workspace_member" };
  const invites = await listOpenSignupInvites(sr, who);
  if (invites.length) return { ok: true, reason: "signup_invite", invite: invites[0] };

  // No admins configured yet and no workspaces → allow the first founder in.
  if (signupAdminEmails().size === 0) {
    /* THE READ THAT MUST NOT FAIL OPEN. A dropped error here read as "the
     * plane has no workspaces yet" and admitted this email as its first
     * founder — whoever happened to ask while the table was unreadable. */
    const { data: anyWs, error: anyWsErr } = await sr.from("workspaces").select("id").limit(1);
    if (anyWsErr) throw new SignupGateReadFailed(anyWsErr);
    if (!anyWs?.length) {
      return { ok: true, reason: "first_workspace_bootstrap" };
    }
  }

  return { ok: false, reason: "invite_required" };
}

export async function grantSignupInvite(
  sr: SupabaseClient,
  email: unknown,
  createdBy: unknown,
  { note = "", expiresAt = null as string | null } = {},
): Promise<{ invite: Record<string, unknown>; created: boolean }> {
  const who = normSignupEmail(email);
  const by = normSignupEmail(createdBy);
  if (!who || !by) throw new Error("email_required");
  /* THE INVITER'S OWN ROWS, NEVER THE ADDRESS'S. Matched by email alone, a
   * second company's owner inviting an address another company had already
   * invited got that company's row back — `created: false` and its id — so
   * the reply was an existence oracle across tenants and handed out an id the
   * caller can neither list nor revoke (both of those filter on `created_by`).
   * `signup_invites` carries no `workspace_id`; the inviter is the row's
   * owner here, exactly as `list_signup_invites` and `revokeSignupInvite`
   * already read it. The open-invite index is per (email, inviter) since
   * 20261007120000, so the second company's row is its own, and the gate
   * (`canAdmitSignup`) still admits the address on ANY open row.
   * Proven at runtime by
   * `test/two-companies-cannot-reach-each-other-over-any-action.test.js`. */
  const open = await listOpenSignupInvites(sr, who, { createdBy: by });
  if (open.length) {
    return { invite: open[0], created: false };
  }
  const row: Record<string, unknown> = {
    email: who,
    created_by: by,
    note: sliceChars(String(note || ""), 200),
  };
  if (expiresAt) row.expires_at = expiresAt;
  const { data, error } = await sr.from("signup_invites").insert(row).select("*").maybeSingle();
  if (error || !data) throw new Error(error?.message || "grant signup invite failed");
  return { invite: data as Record<string, unknown>, created: true };
}

export async function revokeSignupInvite(
  sr: SupabaseClient,
  email: unknown,
  opts: { createdBy?: unknown; admin?: boolean } = {},
): Promise<{ revoked: number }> {
  const who = normSignupEmail(email);
  const by = normSignupEmail(opts.createdBy);
  if (!opts.admin && !by) return { revoked: 0 };
  let q = sr
    .from("signup_invites")
    .select("*")
    .eq("email", who)
    .is("revoked_at", null);
  if (!opts.admin) q = q.eq("created_by", by);
  /* A failed read is not "nothing to revoke": answered as `revoked: 0`, the
   * owner is told an invite the user meant to cut is gone when it is still open. */
  const { data: rows, error: rowsErr } = await q
    .order("created_at", { ascending: false })
    .limit(20);
  if (rowsErr) throw new SignupGateReadFailed(rowsErr);
  const now = new Date().toISOString();
  let n = 0;
  for (const row of rows || []) {
    const { error } = await sr.from("signup_invites").update({ revoked_at: now }).eq("id", row.id);
    if (!error) n += 1;
  }
  return { revoked: n };
}

export async function markSignupInviteConsumed(
  sr: SupabaseClient,
  email: unknown,
): Promise<void> {
  const open = await listOpenSignupInvites(sr, email);
  const now = new Date().toISOString();
  for (const row of open) {
    await sr.from("signup_invites").update({ consumed_at: now }).eq("id", row.id);
  }
}

export function inviteRequiredBlocked(reason = "invite_required") {
  return {
    error: "Registration is invite-only. Ask an admin to add your email, then try again.",
    invite_required: true,
    blocked: {
      missing: "signup invite",
      why: reason,
      do: "Ask a workspace owner to call invite_signup for your email, or use a SIGNUP_ADMIN_EMAILS address",
    },
  };
}
