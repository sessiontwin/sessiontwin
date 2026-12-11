/**
 * THE PUBLIC SIGN-UP DOOR, ASKED ABOUT EVERY KIND OF ADDRESS BY EVERY KIND OF CALLER.
 *
 * Drives the real `workspace/index.ts` `signup_status` action on the
 * supabase-fake. The door is public — the gateway runs it with
 * `--no-verify-jwt`, the Login banner calls it with the anon key — so anyone
 * can call it with any body. Until 2026-10-07 it answered `canAdmitSignup` for
 * whatever `body.email` said: `workspace_member`, `signup_invite`, `admin` or
 * `invite_required`, to anyone.
 *
 * One company (an owner and a member), one open signup invite, one platform
 * admin, one stranger, one revoked invite, and the same addresses in other
 * spellings. Every one of them is asked about by:
 *   · ANONYMOUS callers — no Authorization header, the anon key (a bearer the
 *     fake's Auth cannot verify, exactly as the real Auth cannot verify it),
 *     a service token (`stsa_…`) and a CLI token (`stwin_…`);
 *   · SIGNED-IN callers — each person's own verified session (the fake's Auth
 *     verifies a bearer that is an address), asking about themselves AND about
 *     somebody else.
 * Under INVITE_ONLY on, then off. And the tables are read before and after:
 * the door writes nothing.
 *
 * Prints one JSON object and exits 0 when every call completed; the calling
 * test judges. A throw is a HARNESS failure (exit 1) — red, never a pass.
 *
 *   deno run -A test/harness/supabase-plane/public-signup-door-probe.mjs
 */
import { resetSupabaseFake, seedWorkspace, seedTenantRow, dump } from "./supabase-fake.js";
import { loadWorkspaceHandler } from "./workspace-probe-kit.mjs";

const handler = await loadWorkspaceHandler("public-signup-door");
Deno.env.set("SIGNUP_ADMIN_EMAILS", "admin@platform.example");

const FUTURE = new Date(Date.now() + 7 * 864e5).toISOString();
const PEOPLE = {
  owner: "owner@a-co.example",
  member: "member@a-co.example",
  invited: "invited@elsewhere.example",
  revoked: "revoked@elsewhere.example",
  admin: "admin@platform.example",
  stranger: "stranger@nowhere.example",
};

function seedPlane() {
  resetSupabaseFake();
  seedWorkspace({
    id: "aaaaaaaa-0000-4000-8000-000000000001", name: "A co",
    owner_email: PEOPLE.owner, member_emails: [PEOPLE.owner, PEOPLE.member],
  });
  seedTenantRow("signup_invites", undefined, {
    email: PEOPLE.invited, created_by: PEOPLE.owner, note: "", expires_at: FUTURE, revoked_at: null,
  });
  seedTenantRow("signup_invites", undefined, {
    email: PEOPLE.revoked, created_by: PEOPLE.owner, note: "", expires_at: FUTURE,
    revoked_at: new Date().toISOString(),
  });
}

/** One POST, with the Authorization header given verbatim (or none). */
async function call(body, authorization) {
  const headers = { "content-type": "application/json" };
  if (authorization != null) headers.authorization = authorization;
  const realError = console.error;
  const realLog = console.log;
  console.error = () => {};
  console.log = () => {};
  let res;
  try {
    res = await handler(new Request("http://fn/workspace", {
      method: "POST", headers, body: JSON.stringify(body),
    }));
  } finally {
    console.error = realError;
    console.log = realLog;
  }
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { parsed = { unparsed: text.slice(0, 200) }; }
  return { status: res.status, body: parsed, text };
}

const ANONYMOUS = {
  "no header": null,
  "anon key": "Bearer eyJhbGciOiJIUzI1NiJ9.anon-key-not-a-user.sig",
  "service token": "Bearer stsa_probe_service_token_0001",
  "cli token": "Bearer stwin_probe_cli_token_0001",
};
/* Each person in more than one spelling: a door that normalised one spelling
 * and not another would answer differently for the same person. */
const ASKED = [
  ...Object.entries(PEOPLE).map(([who, email]) => [who, email]),
  ["member, shouted", PEOPLE.member.toUpperCase()],
  ["member, padded", `  ${PEOPLE.member}  `],
];

const out = { modes: {} };
for (const mode of ["1", "0"]) {
  Deno.env.set("INVITE_ONLY", mode);
  const m = { anonymous: {}, noEmail: {}, signedIn: {}, signedInAboutOthers: {} };

  seedPlane();
  const before = { workspaces: dump("workspaces"), signup_invites: dump("signup_invites") };

  for (const [cred, authorization] of Object.entries(ANONYMOUS)) {
    m.anonymous[cred] = {};
    for (const [who, email] of ASKED) {
      const r = await call({ action: "signup_status", email }, authorization);
      m.anonymous[cred][who] = { status: r.status, text: r.text };
    }
    const r = await call({ action: "signup_status" }, authorization);
    m.noEmail[cred] = { status: r.status, text: r.text };
  }

  for (const [who, email] of Object.entries(PEOPLE)) {
    const own = await call({ action: "signup_status" }, `Bearer ${email}`);
    const ownTyped = await call({ action: "signup_status", email }, `Bearer ${email}`);
    m.signedIn[who] = { status: own.status, body: own.body, typedOwn: ownTyped.body };
    m.signedInAboutOthers[who] = {};
    for (const [other, otherEmail] of Object.entries(PEOPLE)) {
      if (other === who) continue;
      const r = await call({ action: "signup_status", email: otherEmail }, `Bearer ${email}`);
      m.signedInAboutOthers[who][other] = { status: r.status, body: r.body };
    }
  }

  const after = { workspaces: dump("workspaces"), signup_invites: dump("signup_invites") };
  m.unchanged = JSON.stringify(before) === JSON.stringify(after);
  out.modes[mode === "1" ? "invite_only" : "open"] = m;
}

console.log(JSON.stringify(out));
