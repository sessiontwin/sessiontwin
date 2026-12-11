/**
 * A TEAM INVITE DOES NOT SAY THAT THE ADDRESS BELONGS TO ANOTHER COMPANY.
 *
 * F84 (2026-09-29) stopped an owner pulling another company's teammate into
 * their own — a session lands on its owned-or-oldest company, so writing them
 * into an older company's member list moved their whole session. The refusal it
 * chose was 409 `already_in_another_company`, and that refusal was itself the
 * leak: any owner could type any address into Settings → Team and learn
 * whether that person belongs to some company on SessionTwin. The runtime
 * oracle arm of `every-function-across-two-tenants-probe.mjs` found it
 * (B's reply for A's member differed from B's reply for an address that
 * exists nowhere).
 *
 * Now the address is left out silently, and B's reply is built from nothing
 * that differs. This file holds it on the REAL handler with Supabase Auth
 * modelled (`test/harness/supabase-plane/team-invite-one-reply-probe.mjs`):
 *   · B's raw reply text — byte for byte, after the one named substitution of
 *     B's own invite id — is the same whether the address is fresh, A's
 *     member, A's owner, or merely has an account, and the same again when
 *     Auth is down;
 *   · and the person is still NOT added to two companies: in A's arms the user is
 *     absent from B's list and their session still lands on A;
 *   · CONTROLS: a fresh address IS added (the door does not refuse
 *     everything), an Auth refusal for another reason still answers
 *     differently (the comparison can see a difference), and re-inviting
 *     B's own teammate is still the idempotent `already_member: true`.
 *
 * Red without the fix (measured 2026-10-07, workspace/index.ts at aad602a):
 * the a_member and a_owner arms answer 409 and the byte comparisons fail.
 *
 * WHAT IS LEFT, said here so nobody reads this file as the whole fix: B's own
 * member list, read afterwards with `get`, still differs — the fresh address
 * is on it and A's member is not. Closing that needs a consent step (the
 * invitee accepts), a product decision this door cannot make.
 *
 * `deno` absent is NOT_MEASURED, red, never a pass.
 */
import { test } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PROBE = join(ROOT, "test", "harness", "supabase-plane", "team-invite-one-reply-probe.mjs");

let denoAvailable = true;
let r = null;
try {
  const out = execFileSync("deno", ["run", "-A", PROBE], {
    cwd: ROOT, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"],
  });
  r = JSON.parse(out.trim().split("\n").pop());
} catch (err) {
  if (err?.code === "ENOENT") denoAvailable = false;
  else throw err; // a throw inside the probe is a harness defect, never a pass
}

describe("the probe ran, and every arm is the arm it claims to be", () => {
  test("deno is present, or this file proves nothing and says so", () => {
    assert.ok(denoAvailable, "NOT_MEASURED: deno is not installed, so the handler never ran");
    assert.ok(r && r.fresh && r.a_member, "NOT_MEASURED: the probe printed no result");
  });

  test("in A's arms the person really is A's, before and after B's invite", () => {
    for (const arm of ["a_member", "a_owner", "auth_down_a_member"]) {
      assert.equal(r[arm].inA, true, `${arm}: not in A's list`);
      assert.equal(r[arm].personLands, "aaaaaaaa-0000-4000-8000-000000000001", `${arm}: their session does not land on A`);
    }
  });

  test("Auth was really asked, and really answered differently across the arms", () => {
    assert.deepEqual(r.fresh.authCalls, ["sent"]);
    assert.deepEqual(r.a_member.authCalls, ["sent", "already_registered"]);
    assert.deepEqual(r.a_owner.authCalls, ["already_registered"]);
    assert.deepEqual(r.account_only.authCalls, ["already_registered"]);
    assert.deepEqual(r.auth_down.authCalls, ["refused_other"]);
    assert.deepEqual(r.auth_down_a_member.authCalls, ["sent", "refused_other"]);
  });
});

describe("company B's reply is byte-for-byte the reply to an address that belongs to nobody", () => {
  test("a fresh address answers 200 and names only B's own invite row", () => {
    assert.equal(r.fresh.status, 200, r.fresh.text);
    assert.match(r.fresh.text, /"invite_id":"<B's own row>"/);
  });

  for (const arm of ["a_member", "a_owner", "account_only"]) {
    test(`${arm}: B's reply text is identical to the fresh one`, () => {
      assert.equal(r[arm].status, r.fresh.status, `${arm} answered ${r[arm].status}: ${r[arm].text}`);
      assert.equal(r[arm].text, r.fresh.text, `B can tell this address apart from a fresh one (${arm})`);
    });
  }

  test("with Auth down, A's member still answers exactly what a fresh address does", () => {
    assert.equal(r.auth_down_a_member.status, r.auth_down.status);
    assert.equal(r.auth_down_a_member.text, r.auth_down.text);
  });

  test("CONTROL — an Auth refusal for another reason is still told, so the comparison can see a difference", () => {
    assert.notEqual(r.auth_down.text, r.fresh.text);
    assert.match(r.auth_down.text, /"auth_invite":\{"ready":false,"note":"auth_invite_failed"\}/);
    assert.match(r.auth_down.text, /No invite email was sent/);
  });

  test("no reply carries the old refusal, a member list, or a claim that someone was added", () => {
    for (const arm of ["fresh", "a_member", "a_owner", "account_only", "auth_down", "auth_down_a_member"]) {
      assert.doesNotMatch(r[arm].text, /already_in_another_company|"members"|"Added/, `${arm}: ${r[arm].text}`);
    }
  });

  test("B's audit row is B's own in every arm — nothing about A's rows reaches B", () => {
    for (const arm of ["fresh", "a_member", "a_owner", "account_only", "auth_down", "auth_down_a_member"]) {
      assert.deepEqual(r[arm].inviteRow, { created_by: "owner-b@b-co.example", note: "workspace:bbbbbbbb-0000-4000-8000-000000000001" }, arm);
    }
  });
});

describe("and still one company per person (F84 is not undone)", () => {
  test("A's member and A's owner are not written into B's member list", () => {
    for (const arm of ["a_member", "a_owner", "auth_down_a_member"]) {
      assert.equal(r[arm].inB, false, `${arm}: the person was written into company B`);
    }
  });

  test("CONTROL — an address in no company IS added, so the door does not refuse everything", () => {
    assert.equal(r.fresh.inB, true);
    assert.equal(r.account_only.inB, true);
    // EXPECTATION CHANGED 2026-10-29 (D1, COS-SECURITY-2026-10-29), said
    // explicitly: this line asserted `true` — an address Auth REFUSED to invite
    // was still written into B's member list, a member with no account behind
    // it, which is the hole D1 closes. It is inverted, not dropped: it is still
    // a check, and the two lines above are still the control that the door adds
    // an address in no company. Held on the real handler, with the arms that
    // tell sent / exists / refused / threw apart, by
    // membership-is-an-account-not-an-address.test.js.
    assert.equal(r.auth_down.inB, false);
    assert.equal(r.fresh.personLands, "bbbbbbbb-0000-4000-8000-000000000001");
  });

  test("CONTROL — re-inviting B's own teammate is still the idempotent 200", () => {
    assert.deepEqual(r.reinvite_own, { status: 200, already_member: true });
  });
});
