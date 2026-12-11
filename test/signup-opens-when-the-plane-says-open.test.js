/**
 * SIGN-UP OPENS WHEN THE PLANE SAYS OPEN.
 *
 * THE DEFECT (src/pages/Login.jsx, before 2026-10-07): the Supabase arm of
 * onSignup checked `signupStatus`, then ended EVERY attempt with "Public
 * signup is closed…" and never called `client.auth.register()`. So when the
 * founder opened sign-up on the plane — INVITE_ONLY=0, or an admitted email,
 * with Auth's enable_signup on — the door still refused everyone.
 *
 * WHAT IS EXECUTED HERE: `signUpThroughThePlane`, the plain-JavaScript
 * function onSignup now delegates to, sliced out of Login.jsx and run against
 * fake clients whose `signupStatus` answers in the shape the plane's
 * `signup_status` action returns ({ ok, invite_only, admitted, reason } —
 * supabase/functions/workspace/index.ts, from canAdmitSignup in
 * _shared/signup-gate.ts). There is no JSX transform for `node --test` here,
 * so the component itself is not rendered: that onSignup calls this function
 * and applies its answer is checked as text, bounded to onSignup.
 *
 * NOT VERIFIED HERE: a real Auth accepting a real sign-up. That needs a live
 * or local plane with enable_signup on.
 *
 * MUTATIONS THAT MUST TURN THIS FILE RED:
 *   · restore the unconditional "Public signup is closed" in the Supabase arm
 *   · register when invite_only is true and admitted is false
 *   · register when the plane's answer does not say (no invite_only)
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const login = readFileSync(join(ROOT, "src/pages/Login.jsx"), "utf8");
const workspace = readFileSync(join(ROOT, "supabase/functions/workspace/index.ts"), "utf8");

const INVITE_ONLY = "Registration is invite-only. Ask an admin to add your email first.";
const AUTH_CLOSED = "Public signup is closed. Ask an owner to invite your email, then sign in with magic link or password.";

async function loadDoor() {
  const start = login.indexOf("const INVITE_ONLY_REFUSAL");
  const fn = login.indexOf("async function signUpThroughThePlane(");
  assert.ok(start >= 0 && fn > start,
    "Login.jsx has no signUpThroughThePlane — the Supabase sign-up still never asks the plane whether to register");
  const end = login.indexOf("\n}\n", fn);
  assert.ok(end > fn, "could not find the end of signUpThroughThePlane");
  const src = login.slice(start, end + 3) + "\nexport { signUpThroughThePlane };\n";
  const mod = await import(`data:text/javascript;base64,${Buffer.from(src).toString("base64")}`);
  return mod.signUpThroughThePlane;
}

/** A Supabase-shaped client whose plane answers `status` and whose Auth does `onRegister`. */
function supabaseClient(status, onRegister = async () => {}) {
  const calls = { status: [], register: [] };
  const client = {
    platform: "supabase",
    auth: {
      async signupStatus(email) {
        calls.status.push(email);
        if (status instanceof Error) throw status;
        return status;
      },
      async register(args) { calls.register.push(args); return onRegister(args); },
    },
  };
  return { client, calls };
}

const authError = (message) => Object.assign(new Error(message), { response: { data: { message } } });
const noInvoke = async () => { throw new Error("the Supabase arm must not call the base44 auth-link"); };

describe("the plane says open → the door registers", () => {
  it("INVITE_ONLY off: register() is called with what the user typed", async () => {
    const door = await loadDoor();
    const { client, calls } = supabaseClient({ ok: true, invite_only: false, admitted: true, reason: "open" });
    const said = await door({ client, email: "new@example.com", password: "correct horse", inviteOnly: false, invoke: noInvoke });
    assert.deepEqual(said, { registered: true });
    assert.deepEqual(calls.register, [{ email: "new@example.com", password: "correct horse" }]);
    assert.deepEqual(calls.status, ["new@example.com"], "the plane was not asked about THEIR email");
  });

  it("invite-only, but this email is admitted (an open invite): register() is called", async () => {
    const door = await loadDoor();
    const { client, calls } = supabaseClient({ ok: true, invite_only: true, admitted: true, reason: "signup_invite" });
    const said = await door({ client, email: "invited@example.com", password: "correct horse", inviteOnly: true, invoke: noInvoke });
    assert.deepEqual(said, { registered: true });
    assert.equal(calls.register.length, 1);
  });
});

describe("the plane says closed, or nothing → the door refuses and creates nothing", () => {
  it("invite-only and not admitted: the invite-only sentence, no register()", async () => {
    const door = await loadDoor();
    const { client, calls } = supabaseClient({ ok: true, invite_only: true, admitted: false, reason: "invite_required" });
    const said = await door({ client, email: "stranger@example.com", password: "correct horse", inviteOnly: true, invoke: noInvoke });
    assert.deepEqual(said, { refused: INVITE_ONLY });
    assert.equal(calls.register.length, 0);
  });

  it("an answer that does not say whether sign-up is open: no register()", async () => {
    const door = await loadDoor();
    for (const st of [{ ok: true }, null, { invite_only: true }, { invite_only: "0" }]) {
      const { client, calls } = supabaseClient(st);
      const said = await door({ client, email: "a@example.com", password: "correct horse", inviteOnly: false, invoke: noInvoke });
      assert.ok(said.refused, `answer ${JSON.stringify(st)} was read as open`);
      assert.equal(calls.register.length, 0, `answer ${JSON.stringify(st)} registered`);
    }
  });

  it("the plane did not answer: the error reaches them, no register()", async () => {
    const door = await loadDoor();
    const { client, calls } = supabaseClient(new Error("signup_status failed (500)"));
    await assert.rejects(door({ client, email: "a@example.com", password: "correct horse", inviteOnly: false, invoke: noInvoke }),
      /signup_status failed/);
    assert.equal(calls.register.length, 0);
  });
});

describe("Auth has the last word", () => {
  it("Auth refuses sign-up (enable_signup off): the closed sentence — now only when it is true", async () => {
    const door = await loadDoor();
    const { client, calls } = supabaseClient({ ok: true, invite_only: false },
      async () => { throw authError("Signups not allowed for this instance"); });
    const said = await door({ client, email: "a@example.com", password: "correct horse", inviteOnly: false, invoke: noInvoke });
    assert.deepEqual(said, { refused: AUTH_CLOSED });
    assert.equal(calls.register.length, 1, "the door must have asked Auth before saying Auth is closed");
  });

  it("any other Auth refusal is their error, not a made-up closed door", async () => {
    const door = await loadDoor();
    const { client } = supabaseClient({ ok: true, invite_only: false },
      async () => { throw authError("User already registered"); });
    await assert.rejects(door({ client, email: "a@example.com", password: "correct horse", inviteOnly: false, invoke: noInvoke }),
      /User already registered/);
  });
});

describe("the base44 arm is unchanged", () => {
  it("invite-only and not admitted refuses; admitted registers", async () => {
    const door = await loadDoor();
    const reg = [];
    const client = { platform: "base44", auth: { async register(a) { reg.push(a); } } };
    const refused = await door({ client, email: "s@example.com", password: "pw123456", inviteOnly: true,
      invoke: async () => ({ invite_only: true, admitted: false }) });
    assert.deepEqual(refused, { refused: INVITE_ONLY });
    assert.equal(reg.length, 0);
    const ok = await door({ client, email: "s@example.com", password: "pw123456", inviteOnly: true,
      invoke: async () => ({ invite_only: true, admitted: true }) });
    assert.deepEqual(ok, { registered: true });
    assert.equal(reg.length, 1);
  });
});

describe("wired: onSignup uses it, and the contract it reads is the plane's", () => {
  const onSignup = login.slice(login.indexOf("async function onSignup("), login.indexOf("async function onVerifyOtp("));

  it("onSignup delegates to signUpThroughThePlane and no longer refuses unconditionally", () => {
    assert.ok(onSignup.length > 0, "onSignup is gone");
    assert.match(onSignup, /await signUpThroughThePlane\(/, "onSignup does not ask the plane");
    assert.doesNotMatch(onSignup, /Public signup is closed/, "onSignup still carries the unconditional refusal");
    assert.match(onSignup, /goAfterAuth\(next\)/, "a sign-up that returns a session does not go in");
  });

  it("the plane's signup_status answers invite_only and admitted — the two fields the door reads", () => {
    const at = workspace.indexOf('action === "signup_status"');
    assert.ok(at > 0, "workspace/index.ts has no signup_status action");
    const body = workspace.slice(at, at + 2000);
    assert.match(body, /invite_only: inviteOnly/);
    assert.match(body, /admitted: admit\.ok/);
  });

  it("the magic-link door an invited founder uses still refuses only the unadmitted and still sends the link", () => {
    const onMagic = login.slice(login.indexOf("async function onMagic("), login.indexOf("async function onPasswordLogin("));
    assert.match(onMagic, /st\?\.invite_only && st\?\.admitted === false/);
    assert.match(onMagic, /requestMagicLink\(e, nextAbs\)/);
  });
});
