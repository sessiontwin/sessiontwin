/**
 * AN AUTH INVITE DOES NOT SAY WHO INVITED FIRST.
 *
 * The 2026-10-07 tenancy fix made B's signup_invites row their own, and its
 * proof compared only `grantSignupInvite`'s return. The independent verifier
 * then drove the whole `invite_signup` reply with Supabase Auth modelled and
 * found the oracle one field over: B on a fresh address got
 * `auth_invite: { sent: true }`, B on an address company A had invited got
 * `{ sent: false, note: "auth_user_exists" }` — Auth is one user table for the
 * whole platform, public signup is off, so an existing account almost always
 * means somebody invited that person. Team `invite` said the same thing in its
 * `note` ("They already have an account").
 *
 * This file holds the WHOLE reply of both doors, through the real handler,
 * with Auth modelled as the hosted service behaves
 * (`test/harness/supabase-plane/auth-invite-reply-probe.mjs`):
 *   · B's reply after A invited, and when the address already had an account,
 *     is deep-equal to B's reply on a fresh address;
 *   · the model really did refuse B "already registered" in those arms — the
 *     equality is not the model failing to tell them apart;
 *   · an Auth refusal for any OTHER reason still answers differently, so the
 *     comparison can see a difference and a failed send is never "ready".
 *
 * `denoAvailable: false` is NOT_MEASURED, red, never a pass.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { blankComments } from "../../test/tests-source-block.js";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PROBE = join(REPO_ROOT, "test", "harness", "supabase-plane", "auth-invite-reply-probe.mjs");
const HELPER = join(REPO_ROOT, "supabase", "functions", "_shared", "auth-invite-reply.ts");
const WORKSPACE = join(REPO_ROOT, "supabase", "functions", "workspace", "index.ts");

let cached = null;
function probe() {
  if (cached) return cached;
  try {
    const out = execFileSync("deno", ["run", "-A", PROBE], {
      cwd: REPO_ROOT, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"],
    });
    cached = { denoAvailable: true, r: JSON.parse(out.trim().split("\n").pop()) };
  } catch (err) {
    if (err?.code === "ENOENT") cached = { denoAvailable: false, r: null };
    else throw err; // a throw inside the probe is a harness defect, never a pass
  }
  return cached;
}

describe("company B's whole invite reply, with Supabase Auth modelled — the real handler", () => {
  it("deno is present, or this file proves nothing and says so", () => {
    assert.ok(probe().denoAvailable, "NOT_MEASURED: deno is not installed, so the handler never ran");
  });

  for (const door of ["invite_signup", "invite"]) {
    it(`${door}: the model refused B "already registered" in the arms that must look fresh`, () => {
      const { r } = probe();
      assert.deepEqual(r.auth_calls[`${door}.fresh`], ["sent"]);
      assert.deepEqual(r.auth_calls[`${door}.after_a`], ["sent", "already_registered"],
        "A's invite did not create the Auth user, so the after_a arm compares nothing");
      assert.deepEqual(r.auth_calls[`${door}.account_already`], ["already_registered"]);
      assert.deepEqual(r.auth_calls[`${door}.auth_down`], ["refused_other"]);
    });

    it(`${door}: B's reply after A invited is identical to B's reply on a fresh address — every field`, () => {
      const { r } = probe();
      assert.equal(r[door].fresh.status, 200, JSON.stringify(r[door].fresh));
      assert.deepEqual(r[door].after_a, r[door].fresh,
        "B can tell that another company invited this address");
    });

    it(`${door}: an address that already had an account answers the same as a fresh one`, () => {
      const { r } = probe();
      assert.deepEqual(r[door].account_already, r[door].fresh,
        "B can tell that this address already has a SessionTwin account");
    });

    it(`${door}: the invite id B is handed is always a row B authored`, () => {
      const { r } = probe();
      for (const arm of ["fresh", "after_a", "account_already", "auth_down"]) {
        assert.equal(r[door][arm].body.invite_id, "<B's own row>", `${arm}: ${r[door][arm].body.invite_id}`);
      }
    });

    it(`${door}: an Auth refusal for another reason is still told — never reported as ready`, () => {
      const { r } = probe();
      assert.deepEqual(r[door].fresh.body.auth_invite, { ready: true });
      assert.deepEqual(r[door].auth_down.body.auth_invite, { ready: false, note: "auth_invite_failed" });
      assert.notDeepEqual(r[door].auth_down, r[door].fresh, "the comparison cannot see any difference at all");
    });
  }

  it("Team's sentence for a ready invite claims no send and no existing account", () => {
    const { r } = probe();
    const note = r.invite.fresh.body.note;
    assert.doesNotMatch(note, /on its way|already have an account/i, note);
    assert.match(r.invite.auth_down.body.note, /No invite email was sent/);
  });
});

describe("the mapping, and nothing left behind that says it", () => {
  it("sent and exists map to one reply; any other refusal does not", async () => {
    const m = await import(pathToFileURL(HELPER).href);
    const exists = m.authInviteOutcome({ message: "A user with this email address has already been registered" });
    assert.equal(exists, "exists");
    assert.equal(m.authInviteOutcome(null), "sent");
    assert.equal(m.authInviteOutcome({ message: "Email rate limit exceeded" }), "failed");
    assert.deepEqual(m.authInviteReply("exists"), m.authInviteReply("sent"));
    assert.notDeepEqual(m.authInviteReply("failed"), m.authInviteReply("sent"));
  });

  it("the workspace handler no longer puts the old oracle words in any reply", () => {
    const code = blankComments(readFileSync(WORKSPACE, "utf8"));
    assert.doesNotMatch(code, /auth_user_exists/);
    assert.doesNotMatch(code, /They already have an account/);
    const uses = code.match(/authInviteReply\(authOutcome\)/g) || [];
    assert.equal(uses.length, 2, "both doors that call inviteUserByEmail must answer through authInviteReply");
    const calls = code.match(/auth\.admin\.inviteUserByEmail\(/g) || [];
    assert.equal(calls.length, 2, "a third Auth invite door appeared — route it through authInviteReply and add it to the probe");
  });
});
