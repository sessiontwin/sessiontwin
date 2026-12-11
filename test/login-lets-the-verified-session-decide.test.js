/**
 * LOGIN LETS THE VERIFIED SESSION DECIDE — AND SAYS THE SAME THING TO EVERY
 * ADDRESS UNTIL THEN.
 *
 * The plane's public `signup_status` no longer judges a typed address (see
 * `the-public-door-does-not-say-who-belongs-to-a-company.test.js`). This file
 * holds the door's half (src/pages/Login.jsx):
 *
 *   · before the user has signed in, a member, an invited address and a stranger
 *     reach the same step — the magic link answers "requested" for all three,
 *     even when Auth refused the stranger as an unknown user, and password
 *     sign-up on an invite-only plane goes to Auth, which refuses every
 *     address alike while its sign-up is off;
 *   · once the user has verified their email, their own session asks the plane about
 *     THEM; an uninvited address is told so, in plain words, and signed out;
 *     a member and an invited person go on to `next`;
 *   · every path that yields a session — a link or provider sign-in returning
 *     through /login, password sign-in, sign-up with a session, the emailed
 *     code — asks before it sends them on.
 *
 * EXECUTED: the plain-JavaScript door functions, sliced out of Login.jsx and
 * run against fake clients (no JSX transform under node --test). The wiring
 * into the component is checked as text, bounded to each handler.
 * NOT VERIFIED HERE: a real Auth, a real redirect, a rendered page.
 *
 * MUTATIONS THAT MUST TURN THIS FILE RED (each run 2026-10-07):
 *   · Login.jsx before this change (no sendMagicLink / admissionAfterVerification;
 *     an `after_verification` answer refused as "the backend did not say");
 *   · show Auth's "Signups not allowed for otp" to them (sendMagicLink rethrows);
 *   · let an unadmitted verified session through (admissionAfterVerification
 *     returns go);
 *   · drop the check from any one session path;
 *   · say "You have been signed out." when Auth's sign-out threw (the
 *     refusal used to swallow the error and claim it anyway).
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const login = readFileSync(join(ROOT, "src/pages/Login.jsx"), "utf8");

const AUTH_CLOSED = "Public signup is closed. Ask an owner to invite your email, then sign in with magic link or password.";

async function loadDoor() {
  const start = login.indexOf("const INVITE_ONLY_REFUSAL");
  const fn = login.indexOf("async function admissionAfterVerification(");
  assert.ok(start >= 0 && fn > start,
    "Login.jsx has no admissionAfterVerification — nothing asks their verified session whether the user is admitted");
  const end = login.indexOf("\n}\n", fn);
  assert.ok(end > fn, "could not find the end of admissionAfterVerification");
  const src = login.slice(start, end + 3)
    + "\nexport { signUpThroughThePlane, sendMagicLink, admissionAfterVerification, signOutAfterRefusal, MAGIC_LINK_REQUESTED };\n";
  return import(`data:text/javascript;base64,${Buffer.from(src).toString("base64")}`);
}

/* The plane's anonymous answer, exactly as workspace/index.ts gives it to
 * every address — the-public-door-does-not-say-who-belongs-to-a-company.test.js
 * proves the handler answers this and nothing else. */
const ANON_INVITE_ONLY = { ok: true, invite_only: true, admission: "after_verification", address_judged: false };

/* Auth as configured in supabase/config.toml: enable_signup = false, magic
 * links never create a user (shouldCreateUser: false in supabase-os-client). */
const KNOWN_TO_AUTH = new Set(["member@a-co.example", "invited@elsewhere.example"]);
function supabaseClient({ authSignupOpen = false } = {}) {
  const calls = { status: [], register: [], magic: [] };
  const client = {
    platform: "supabase",
    auth: {
      async signupStatus(email) { calls.status.push(email); return ANON_INVITE_ONLY; },
      async register(args) {
        calls.register.push(args);
        if (!authSignupOpen) {
          const e = new Error("Signups not allowed for this instance");
          e.response = { data: { message: e.message } };
          throw e;
        }
      },
      async requestMagicLink(email) {
        calls.magic.push(email);
        if (!KNOWN_TO_AUTH.has(email)) throw new Error("Signups not allowed for otp");
        return { sent: true, from: "Supabase Auth" };
      },
    },
  };
  return { client, calls };
}

const THREE = ["member@a-co.example", "invited@elsewhere.example", "stranger@nowhere.example"];

describe("before the user signs in: one answer for a member, an invited address and a stranger", () => {
  it("the magic link is 'requested' for all three, though Auth knew only two of them", async () => {
    const { sendMagicLink, MAGIC_LINK_REQUESTED } = await loadDoor();
    const said = [];
    for (const email of THREE) {
      const { client } = supabaseClient();
      said.push(JSON.stringify(await sendMagicLink(() => client.auth.requestMagicLink(email))));
    }
    assert.equal(new Set(said).size, 1, `the magic-link step told addresses apart: ${said.join(" | ")}`);
    assert.match(MAGIC_LINK_REQUESTED, /may have no account here yet/, "the shared sentence must be true for the stranger too");
    assert.doesNotMatch(MAGIC_LINK_REQUESTED, /\bsent\b/i, "'sent' is false for an address Auth refused");
  });

  it("any other Auth failure still reaches them — only 'no such user' is folded in", async () => {
    const { sendMagicLink } = await loadDoor();
    await assert.rejects(sendMagicLink(async () => { throw new Error("Email rate limit exceeded"); }), /rate limit/);
  });

  it("password sign-up on an invite-only plane goes to Auth for all three, and Auth's refusal is the same sentence", async () => {
    const { signUpThroughThePlane } = await loadDoor();
    for (const email of THREE) {
      const { client, calls } = supabaseClient();
      const said = await signUpThroughThePlane({ client, email, password: "correct horse", inviteOnly: true, invoke: null });
      assert.deepEqual(said, { refused: AUTH_CLOSED }, email);
      assert.equal(calls.register.length, 1, `${email}: the door decided instead of Auth`);
    }
  });

  it("with Auth's sign-up on, all three register — admission waits for the verified session", async () => {
    const { signUpThroughThePlane } = await loadDoor();
    for (const email of THREE) {
      const { client } = supabaseClient({ authSignupOpen: true });
      assert.deepEqual(
        await signUpThroughThePlane({ client, email, password: "correct horse", inviteOnly: true, invoke: null }),
        { registered: true }, email);
    }
  });
});

describe("after the user verified their email: their session is asked about them", () => {
  const verified = (answer) => {
    const asked = [];
    const invoke = async (client, name, body) => {
      asked.push({ name, body });
      if (answer instanceof Error) throw answer;
      return answer;
    };
    return { asked, invoke };
  };
  const client = { platform: "supabase" };

  it("a member and an invited person go on", async () => {
    const { admissionAfterVerification } = await loadDoor();
    for (const reason of ["workspace_member", "signup_invite", "admin", "first_workspace_bootstrap"]) {
      const { invoke } = verified({ ok: true, invite_only: true, admission: "decided", admitted: true, reason });
      assert.deepEqual(await admissionAfterVerification({ client, invoke, email: "x@y.example" }), { go: true }, reason);
    }
  });

  it("an uninvited address is told, by name, that it needs an invite", async () => {
    const { admissionAfterVerification } = await loadDoor();
    const { invoke, asked } = verified({ ok: true, invite_only: true, admission: "decided", admitted: false, reason: "invite_required" });
    const said = await admissionAfterVerification({ client, invoke, email: "stranger@nowhere.example" });
    assert.ok(said.refused, "an unadmitted verified address was let through");
    assert.match(said.refused, /stranger@nowhere\.example is verified/);
    assert.match(said.refused, /no invite/);
    assert.match(said.refused, /invite this address/);
    assert.doesNotMatch(said.refused, /signed out/i,
      "whether the user is signed out is not known until the sign-out has run — signOutAfterRefusal says it");
    assert.deepEqual(asked, [{ name: "workspace", body: { action: "signup_status" } }],
      "the question must go with their session and name no address — the plane reads the one Auth verified");
  });

  it("an answer that does not decide, or no answer, does not stop them — the plane's ensure is the gate", async () => {
    const { admissionAfterVerification } = await loadDoor();
    for (const answer of [ANON_INVITE_ONLY, { ok: true }, null, new Error("Supabase workspace failed (500)")]) {
      const { invoke } = verified(answer);
      assert.deepEqual(await admissionAfterVerification({ client, invoke, email: "a@b.example" }), { go: true },
        JSON.stringify(answer?.message ?? answer));
    }
  });

  it("'signed out' is said only when Auth's sign-out returned; a failed sign-out is said as one", async () => {
    const { signOutAfterRefusal } = await loadDoor();
    const refused = "Your email a@b.example is verified, but it has no invite on this plane yet.";
    let ran = 0;
    const ok = await signOutAfterRefusal(async () => { ran += 1; }, refused);
    assert.equal(ran, 1, "the sign-out was not attempted");
    assert.ok(ok.startsWith(refused), "the reason was dropped");
    assert.match(ok, /You have been signed out\.$/);
    const failed = await signOutAfterRefusal(async () => { throw new Error("network down"); }, refused);
    assert.ok(failed.startsWith(refused), "the reason was dropped when sign-out failed");
    assert.doesNotMatch(failed, /You have been signed out/, "claims the user is signed out though sign-out threw");
    assert.match(failed, /did not finish/);
    assert.match(failed, /reload this page/);
  });

  it("the base44 arm is not asked", async () => {
    const { admissionAfterVerification } = await loadDoor();
    const { invoke, asked } = verified({ admission: "decided", admitted: false });
    assert.deepEqual(await admissionAfterVerification({ client: { platform: "base44" }, invoke, email: "a@b.example" }), { go: true });
    assert.equal(asked.length, 0);
  });
});

describe("wired: every session path asks before it sends them on", () => {
  const between = (from, to) => {
    const a = login.indexOf(from);
    const b = login.indexOf(to, a + from.length);
    assert.ok(a > 0 && b > a, `HARNESS: could not find ${from} … ${to}`);
    return login.slice(a, b);
  };

  it("a link or provider sign-in returns through /login, where the question is asked", () => {
    assert.match(login, /const nextAbs = returnUrl\(`\/login\?next=\$\{encodeURIComponent\(next\)\}`\);/);
    const live = between('if (link.mode === "live") {', "if (!link.client) {");
    const ask = live.indexOf("admissionAfterVerification(");
    const go = live.indexOf("goAfterAuth(next);");
    assert.ok(ask > 0 && go > ask, "Login's signed-in branch sends them on before asking whether the user is admitted");
    assert.match(live, /signOutAfterRefusal\(\(\) => link\.client\.auth\.logout\(\), admission\.refused\)/,
      "an unadmitted session is left signed in, or the sentence does not say whether sign-out worked");
    assert.match(live, /setErr\(refusal\)/, "the reason is not said");
  });

  for (const [name, from, to] of [
    ["password sign-in", "async function onPasswordLogin(", "async function onSignup("],
    ["sign-up that returns a session", "async function onSignup(", "async function onVerifyOtp("],
    ["the emailed code", "async function onVerifyOtp(", "async function onDevToken("],
  ]) {
    it(`${name}: asks before goAfterAuth`, () => {
      const body = between(from, to);
      const ask = body.indexOf("await refusedAfterVerifying(");
      const go = body.indexOf("goAfterAuth(next);");
      assert.ok(ask > 0 && go > ask, `${name} sends them on without asking whether the user is admitted`);
    });
  }

  it("the refusal signs them out, says why, and stays on the door", () => {
    const helper = between("async function refusedAfterVerifying(", "async function onMagic(");
    assert.match(helper, /admissionAfterVerification\(\{ client, invoke, email: verifiedEmail \}\)/);
    assert.match(helper, /signOutAfterRefusal\(\(\) => client\.auth\.logout\(\), admission\.refused\)/);
    assert.match(helper, /setErr\(refusal\)/);
    assert.doesNotMatch(helper, /goAfterAuth/);
  });

  it("the magic-link door says the same step to every address", () => {
    const onMagic = between("async function onMagic(", "async function onPasswordLogin(");
    assert.match(onMagic, /await sendMagicLink\(\(\) => client\.auth\.requestMagicLink\(e, nextAbs\)\)/);
    assert.match(onMagic, /setOk\(MAGIC_LINK_REQUESTED\)/);
    const supabaseArm = onMagic.slice(0, onMagic.indexOf('invoke(client, "auth-link"'));
    assert.doesNotMatch(supabaseArm, /Magic link sent\./, "the Supabase arm still says 'sent' for an address Auth refused");
  });
});
