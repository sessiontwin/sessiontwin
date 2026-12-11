/**
 * WHAT ONE COMPANY IS TOLD ABOUT AN AUTH INVITE — NOT WHETHER THE ADDRESS
 * ALREADY HAD AN ACCOUNT.
 *
 * `invite` and `invite_signup` both call `sr.auth.admin.inviteUserByEmail`.
 * Supabase Auth is ONE user table for the whole platform, not one per company:
 * the first invite of an address creates its Auth user, and every later invite
 * of that address — from any company — is refused "already registered".
 * Public signup is off on the hosted plane, so an existing Auth user almost
 * always means somebody already invited that address, or it already belongs
 * to a company here.
 *
 * Until 2026-10-07 both handlers repeated that difference to the caller:
 * `{ sent: true }` on a fresh address, `{ sent: false, note: "auth_user_exists" }`
 * on one another company had invited — an existence oracle across tenants,
 * every other field identical. So the two outcomes in which the address can
 * now sign in are ONE reply here, and the reply claims neither of them:
 *
 *   { ready: true }  — Auth either emailed an invite or already holds an
 *                      account for this address; which of the two is not said.
 *   { ready: false, note: "auth_invite_failed" }
 *                    — Auth refused for any other reason (rate limit, SMTP,
 *                      outage). That outcome does not depend on what another
 *                      company did, and hiding it would claim a send that may
 *                      not have happened (§38).
 *
 * Measured against the real handler, with Auth modelled, by
 * `test/harness/supabase-plane/auth-invite-reply-probe.mjs`.
 */

export type AuthInviteOutcome = "sent" | "exists" | "failed";
export type AuthInviteReply =
  | { ready: true }
  | { ready: false; note: "auth_invite_failed" };

/** Supabase Auth's refusal for an address it already holds. */
const ALREADY = /already|registered|exists/i;

/** What Auth did, from the `error` `inviteUserByEmail` resolved with. */
export function authInviteOutcome(error: unknown): AuthInviteOutcome {
  if (!error) return "sent";
  const msg = String((error as { message?: unknown })?.message ?? error);
  return ALREADY.test(msg) ? "exists" : "failed";
}

/** The only thing a caller is told. `sent` and `exists` are the same reply. */
export function authInviteReply(outcome: AuthInviteOutcome): AuthInviteReply {
  return outcome === "failed"
    ? { ready: false, note: "auth_invite_failed" }
    : { ready: true };
}
