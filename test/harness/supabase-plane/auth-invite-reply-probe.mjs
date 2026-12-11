/**
 * DOES COMPANY B'S WHOLE INVITE REPLY CHANGE WHEN COMPANY A INVITED FIRST?
 *
 * `invite-per-inviter-probe.mjs` proves the signup_invites ROW is B's own. It
 * cannot see the rest of the reply, because it never calls the handler, and the
 * supabase-fake has no `auth.admin` — every arm there gets the same
 * `auth_invite_failed`, so a difference only real Auth produces is invisible.
 *
 * This drives the REAL `workspace/index.ts` (Deno.serve intercepted) on the
 * fake, with Supabase Auth's admin invite MODELLED here, in this file, the way
 * the hosted service behaves: Auth is one user table for the whole platform;
 * the first `inviteUserByEmail` of an address creates its user and sends the
 * email; every later one, from any company, is refused "A user with this email
 * address has already been registered". The fake itself is not edited — the
 * model is attached to its client for this process only.
 *
 * Arms, each on a freshly seeded plane and a fresh Auth:
 *   fresh           — B invites an address nobody has invited;
 *   after_a         — A invites it first (invite_signup), then B does;
 *   account_already — the address already has an Auth account for another
 *                     reason (seeded straight into the Auth model);
 *   auth_down       — Auth refuses for a reason that is not "already
 *                     registered": this reply MUST differ, or a failed send
 *                     would be reported as ready (§38) — the control that the
 *                     comparison can see a difference at all.
 * Run for both doors that call Auth: `invite_signup` and `invite` (Team).
 *
 * Each reply is printed WHOLE, with exactly one substitution: the invite id is
 * checked to be a row B authored and is then written as "<B's own row>",
 * since a fresh plane mints a fresh uuid. `auth_calls` records what the model
 * actually did, so "identical" is never the model failing to tell the arms
 * apart.
 *
 * Prints one JSON object and exits 0 when every call completed; a throw is a
 * HARNESS failure (exit 1), which the calling suite reports red, never a pass.
 *
 *   deno run -A test/harness/supabase-plane/auth-invite-reply-probe.mjs
 */
import { resetSupabaseFake, seedWorkspace, dump, createClient } from "./supabase-fake.js";
import { loadWorkspaceHandler, workspaceCaller } from "./workspace-probe-kit.mjs";

Deno.env.set("SITE_URL", "https://sessiontwin.example/login");
Deno.env.set("INVITE_ONLY", "1");
Deno.env.set("SIGNUP_ADMIN_EMAILS", "admin@platform.example");

const handler = await loadWorkspaceHandler("auth-invite-reply-probe");
const call = workspaceCaller(handler);

const OWNER_A = "owner-a@a-co.example";
const OWNER_B = "owner-b@b-co.example";
const PERSON = "Person@Example.com";
const WS_A = "aaaaaaaa-0000-4000-8000-000000000001";
const WS_B = "bbbbbbbb-0000-4000-8000-000000000001";

/* ── Supabase Auth's admin invite, modelled ─────────────────────────────── */
let authUsers = new Set();
let authDown = false;
let authCalls = [];
const sr = createClient();
sr.auth.admin = {
  async inviteUserByEmail(email, opts) {
    const who = String(email).trim().toLowerCase();
    if (authDown) {
      authCalls.push({ email: who, outcome: "refused_other" });
      return { data: { user: null }, error: { message: "Email rate limit exceeded", status: 429 } };
    }
    if (authUsers.has(who)) {
      authCalls.push({ email: who, outcome: "already_registered" });
      return { data: { user: null }, error: { message: "A user with this email address has already been registered", status: 422 } };
    }
    authUsers.add(who);
    authCalls.push({ email: who, outcome: "sent", redirectTo: opts?.redirectTo ?? null });
    return { data: { user: { id: `u-${who}`, email: who } }, error: null };
  },
};

function freshPlane() {
  resetSupabaseFake();
  authUsers = new Set();
  authDown = false;
  authCalls = [];
  seedWorkspace({ id: WS_A, name: "A Co", owner_email: OWNER_A, member_emails: [OWNER_A], plan: "free", created_at: "2025-01-01T00:00:00.000Z" });
  seedWorkspace({ id: WS_B, name: "B Co", owner_email: OWNER_B, member_emails: [OWNER_B], plan: "free", created_at: "2025-02-01T00:00:00.000Z" });
}

/** B's reply, whole, with B's own invite id named rather than printed. */
function asB(r) {
  const body = structuredClone(r.body);
  const rows = dump("signup_invites");
  if (body && body.invite_id != null) {
    const row = rows.find((x) => x.id === body.invite_id);
    body.invite_id = row && row.created_by === OWNER_B ? "<B's own row>" : `FOREIGN:${body.invite_id}`;
  }
  return { status: r.status, body };
}

const out = { invite_signup: {}, invite: {}, auth_calls: {} };

for (const action of ["invite_signup", "invite"]) {
  /* fresh */
  freshPlane();
  out[action].fresh = asB(await call({ action, email: PERSON }, OWNER_B));
  out.auth_calls[`${action}.fresh`] = authCalls.map((c) => c.outcome);

  /* after_a — A's invite_signup first: the person is invited, in no company. */
  freshPlane();
  const a = await call({ action: "invite_signup", email: PERSON }, OWNER_A);
  if (a.status !== 200) throw new Error(`A's own invite failed: ${a.text}`);
  out[action].after_a = asB(await call({ action, email: PERSON }, OWNER_B));
  out.auth_calls[`${action}.after_a`] = authCalls.map((c) => c.outcome);

  /* account_already */
  freshPlane();
  authUsers.add(PERSON.toLowerCase());
  out[action].account_already = asB(await call({ action, email: PERSON }, OWNER_B));
  out.auth_calls[`${action}.account_already`] = authCalls.map((c) => c.outcome);

  /* auth_down */
  freshPlane();
  authDown = true;
  out[action].auth_down = asB(await call({ action, email: PERSON }, OWNER_B));
  out.auth_calls[`${action}.auth_down`] = authCalls.map((c) => c.outcome);
}

console.log(JSON.stringify(out));
