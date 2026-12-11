/**
 * AN OPEN INVITE IS ITS INVITER'S — TWO COMPANIES INVITE ONE ADDRESS.
 *
 * Drives the real `_shared/signup-gate.ts` on the supabase-fake, which models
 * `signup_invites_open_email_inviter_uidx` (20261007120000). Company A's owner
 * invites an address; then company B's owner invites the same address. What
 * B gets back must not depend on whether A invited — the tenancy leak this
 * pins was `grantSignupInvite` handing B company A's row (`created: false`,
 * A's id). And the gate must still admit the address on either company's row.
 *
 * Prints one JSON object and exits 0 when every call completed; a throw is a
 * HARNESS failure (exit 1), which the calling suite reports red, never a pass.
 *
 *   deno run -A test/harness/supabase-plane/invite-per-inviter-probe.mjs
 */
import { resetSupabaseFake, createClient, dump } from "./supabase-fake.js";
import {
  canAdmitSignup, grantSignupInvite, revokeSignupInvite,
} from "../../../supabase/functions/_shared/signup-gate.ts";

Deno.env.set("INVITE_ONLY", "1");
/* An admin is configured, so an empty plane does not bootstrap the address
 * as its first founder — admission below is the invite's doing alone. */
Deno.env.set("SIGNUP_ADMIN_EMAILS", "admin@platform.example");

const PERSON = "Person@Example.com";
const OWNER_A = "owner-a@a.example";
const OWNER_B = "owner-b@b.example";
const rows = () => dump("signup_invites").map((r) => ({
  id: r.id, email: r.email, created_by: r.created_by, revoked_at: r.revoked_at ?? null,
}));
const shape = (g) => ({ created: g.created, keys: Object.keys(g.invite || {}).sort() });

const out = {};

/* Arm 1 — B invites an address nobody has invited. */
resetSupabaseFake();
let sr = createClient();
const bAlone = await grantSignupInvite(sr, PERSON, OWNER_B);
out.b_alone = shape(bAlone);

/* Arm 2 — A invited first, then B invites the same address. */
resetSupabaseFake();
sr = createClient();
const a = await grantSignupInvite(sr, PERSON, OWNER_A);
const bAfterA = await grantSignupInvite(sr, PERSON, OWNER_B);
const bAgain = await grantSignupInvite(sr, PERSON, OWNER_B);
const aAgain = await grantSignupInvite(sr, PERSON, OWNER_A);
out.a_id = a.invite.id;
out.b_after_a = { ...shape(bAfterA), id: bAfterA.invite.id, created_by: bAfterA.invite.created_by };
out.b_again = { created: bAgain.created, same_as_own: bAgain.invite.id === bAfterA.invite.id };
out.a_again = { created: aAgain.created, same_as_own: aAgain.invite.id === a.invite.id };
out.rows_after_both = rows();
out.admitted_with_both = await canAdmitSignup(sr, PERSON).then((r) => ({ ok: r.ok, reason: r.reason }));

/* B revokes theirs: A's invite still stands, so the address is still admitted. */
out.b_revoke = await revokeSignupInvite(sr, PERSON, { createdBy: OWNER_B });
out.admitted_after_b_revoke = await canAdmitSignup(sr, PERSON).then((r) => ({ ok: r.ok, reason: r.reason }));
/* A revokes theirs too: nothing open, so the gate is shut again. */
out.a_revoke = await revokeSignupInvite(sr, PERSON, { createdBy: OWNER_A });
out.admitted_after_both_revoke = await canAdmitSignup(sr, PERSON).then((r) => ({ ok: r.ok, reason: r.reason }));

console.log(JSON.stringify(out));
