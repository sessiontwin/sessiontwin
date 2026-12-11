/**
 * DOES COMPANY B'S TEAM INVITE SAY THAT THE ADDRESS BELONGS TO ANOTHER COMPANY?
 *
 * F84 stopped an owner pulling another company's teammate into their own: Team
 * `invite` refused an address that already reaches a different company. It
 * refused with 409 `already_in_another_company` — so any owner could type any
 * address and learn whether that person is in some company on SessionTwin.
 *
 * This drives the REAL `workspace/index.ts` (Deno.serve intercepted) on the
 * supabase-fake, with Supabase Auth's admin invite modelled HERE (as
 * `auth-invite-reply-probe.mjs` beside it does — one user table for the
 * platform; the first invite creates the user, every later one is refused
 * "already registered"; the fake itself is not edited), and records company
 * B's Team `invite` reply for ONE address in each arm, each on a fresh plane:
 *
 *   fresh             — the address is in no company and has no account;
 *   a_member          — company A's owner added it through Team `invite` first;
 *   a_owner           — it is company A's OWNER;
 *   account_only      — it has an Auth account and no company;
 *   auth_down         — Auth refuses for another reason (rate limit): the
 *                       control that the comparison can see a difference;
 *   auth_down_a_member— both: the failed-send reply must not differ either.
 *
 * Each reply is kept as the RAW RESPONSE TEXT, with exactly one substitution:
 * the invite id, checked to be a row B authored, becomes "<B's own row>" (a
 * fresh plane mints a fresh uuid). The calling test compares the strings byte
 * for byte. Beside each reply: whether the address landed in B's member list,
 * where their own session lands, and what Auth was asked — so "identical" is
 * never the door refusing everything or the model failing to tell arms apart.
 *
 * Prints one JSON object and exits 0 when every call completed; a throw is a
 * HARNESS failure (exit 1), red in the calling test, never a pass.
 *
 *   deno run -A test/harness/supabase-plane/team-invite-one-reply-probe.mjs
 */
import { resetSupabaseFake, seedWorkspace, dump, createClient } from "./supabase-fake.js";
import { loadWorkspaceHandler, workspaceCaller } from "./workspace-probe-kit.mjs";

Deno.env.set("SITE_URL", "https://sessiontwin.example/login");

const handler = await loadWorkspaceHandler("team-invite-one-reply-probe");
const call = workspaceCaller(handler);

const OWNER_A = "owner-a@a-co.example";
const OWNER_B = "owner-b@b-co.example";
const PERSON = "person@example.com";
const WS_A = "aaaaaaaa-0000-4000-8000-000000000001";
const WS_B = "bbbbbbbb-0000-4000-8000-000000000001";

/* ── Supabase Auth's admin invite, modelled ─────────────────────────────── */
let authUsers = new Set();
let authDown = false;
let authCalls = [];
const sr = createClient();
sr.auth.admin = {
  async inviteUserByEmail(email) {
    const who = String(email).trim().toLowerCase();
    if (authDown) {
      authCalls.push("refused_other");
      return { data: { user: null }, error: { message: "Email rate limit exceeded", status: 429 } };
    }
    if (authUsers.has(who)) {
      authCalls.push("already_registered");
      return { data: { user: null }, error: { message: "A user with this email address has already been registered", status: 422 } };
    }
    authUsers.add(who);
    authCalls.push("sent");
    return { data: { user: { id: `u-${who}`, email: who } }, error: null };
  },
};

/** A is OLDER than B — the ordering under which a membership in B would NOT
 * move them, so the arm measures the reply, not a session move. `aOwner` makes
 * PERSON company A's owner. */
function freshPlane({ aOwner = false } = {}) {
  resetSupabaseFake();
  authUsers = new Set();
  authDown = false;
  authCalls = [];
  const ownerA = aOwner ? PERSON : OWNER_A;
  seedWorkspace({ id: WS_A, name: "A Co", owner_email: ownerA, member_emails: [ownerA], plan: "free", created_at: "2025-01-01T00:00:00.000Z" });
  seedWorkspace({ id: WS_B, name: "B Co", owner_email: OWNER_B, member_emails: [OWNER_B], plan: "free", created_at: "2025-02-01T00:00:00.000Z" });
  if (aOwner) authUsers.add(PERSON);
}

const membersOf = (id) => (dump("workspaces").find((w) => w.id === id)?.member_emails || []).map((e) => String(e).toLowerCase());

/** B's reply as raw text, with B's own invite id named rather than printed. */
async function asB() {
  const r = await call({ action: "invite", email: PERSON }, OWNER_B);
  let text = r.text;
  const body = r.body;
  let inviteRow = null;
  if (body && body.invite_id != null) {
    const row = dump("signup_invites").find((x) => x.id === body.invite_id);
    inviteRow = row ? { created_by: row.created_by, note: row.note } : null;
    const named = row && row.created_by === OWNER_B ? "<B's own row>" : `FOREIGN:${body.invite_id}`;
    text = text.split(JSON.stringify(body.invite_id)).join(JSON.stringify(named));
  }
  const lands = await call({ action: "get" }, PERSON);
  return {
    status: r.status,
    text,
    inviteRow,
    inB: membersOf(WS_B).includes(PERSON),
    inA: membersOf(WS_A).includes(PERSON),
    personLands: lands.body?.workspace?.id ?? null,
    authCalls: [...authCalls],
  };
}

const out = {};

freshPlane();
out.fresh = await asB();

freshPlane();
const a = await call({ action: "invite", email: PERSON }, OWNER_A);
if (a.status !== 200) throw new Error(`A's own Team invite failed: ${a.text}`);
if (!membersOf(WS_A).includes(PERSON)) throw new Error("A's invite did not add the person to A — the a_member arm compares nothing");
out.a_member = await asB();

freshPlane({ aOwner: true });
out.a_owner = await asB();

freshPlane();
authUsers.add(PERSON);
out.account_only = await asB();

freshPlane();
authDown = true;
out.auth_down = await asB();

freshPlane();
const a2 = await call({ action: "invite", email: PERSON }, OWNER_A);
if (a2.status !== 200) throw new Error(`A's own Team invite failed: ${a2.text}`);
authDown = true;
out.auth_down_a_member = await asB();

/* CONTROL — B re-inviting their own teammate is still the idempotent 200. */
freshPlane();
await call({ action: "invite", email: PERSON }, OWNER_B);
const again = await call({ action: "invite", email: PERSON }, OWNER_B);
out.reinvite_own = { status: again.status, already_member: again.body?.already_member ?? null };

console.log(JSON.stringify(out));
