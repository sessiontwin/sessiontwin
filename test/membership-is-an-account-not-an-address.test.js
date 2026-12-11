/**
 * MEMBERSHIP IS AN ACCOUNT THAT PROVED ITS ADDRESS, NOT AN ADDRESS (D1,
 * COS-SECURITY-2026-10-29).
 *
 * Membership is keyed on email (`workspaces.member_emails`). Two holes made an
 * address a door:
 *   (a) `invite` wrote the address BEFORE asking Auth to invite it, and kept it
 *       when Auth refused — a member with no account behind it;
 *   (b) `resolveAuth` admitted any session GoTrue vouched for, so a session
 *       whose email was never confirmed (an email change applied without
 *       confirmation) walked into the company that address belongs to.
 *
 * Decisions (founder delegated, 2026-10-29):
 *   (a) the address is written only after Auth took the invite — `sent`, or
 *       `exists` (Auth already holds an account for it). Auth refusing, or the
 *       admin call throwing, writes nothing; an address that was a member
 *       before this call is not removed by it.
 *   (b) `resolveAuth` refuses a browser session whose user carries no
 *       `email_confirmed_at`. `confirmed_at` alone is not proof of the
 *       address: GoTrue sets it on email OR phone confirmation, so a
 *       phone-confirmed account with an unproven address carries it. Defence in depth: hosted Auth's
 *       "Confirm email" and "Secure email change" settings are still the
 *       founder's to check (COS-SECURITY D1), and this does not replace them.
 *
 * Driven on the real handlers by
 * `test/harness/supabase-plane/membership-is-an-account-probe.mjs`. Observables:
 * `member` (is the address in `member_emails` after the call) and the status a
 * session gets — each differs between the healthy and the broken plane.
 */
import { test } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PROBE = join(ROOT, "test", "harness", "supabase-plane", "membership-is-an-account-probe.mjs");

let denoAvailable = true;
let r = null;
try {
  const out = execFileSync("deno", ["run", "-A", PROBE], {
    cwd: ROOT, encoding: "utf8", timeout: 120_000, maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"],
  });
  r = JSON.parse(out.trim().split("\n").pop());
} catch (err) {
  if (err?.code === "ENOENT") denoAvailable = false;
  else throw err; // a throw inside the probe is a harness defect, never a pass
}

describe("the probe ran, and Auth was really asked", () => {
  test("deno is present and the probe printed a result — otherwise NOT_MEASURED", () => {
    assert.ok(denoAvailable, "NOT_MEASURED: deno is not installed, so no handler ran");
    assert.ok(r?.invite?.sent && r?.session?.confirmed, "HARNESS: the probe printed no result");
  });
  test("each invite arm reached Auth the way it claims", () => {
    assert.deepEqual(r.invite.sent.authCalls, ["sent"]);
    assert.deepEqual(r.invite.exists.authCalls, ["exists"]);
    assert.deepEqual(r.invite.auth_down.authCalls, ["auth_down"]);
    assert.deepEqual(r.invite.auth_missing.authCalls, []);
    for (const arm of Object.keys(r.invite)) assert.equal(r.invite[arm].status, 200, `${arm}: ${JSON.stringify(r.invite[arm])}`);
  });
});

describe("(a) an address becomes a member only once Auth took the invite", () => {
  test("CONTROL — Auth invited it: a member", () => assert.equal(r.invite.sent.member, true));
  test("CONTROL — Auth already holds an account for it: a member", () => assert.equal(r.invite.exists.member, true));
  test("Auth refused the invite: NOT a member", () => {
    assert.equal(r.invite.auth_down.member, false, "the address was kept as a member with no Auth account behind it");
  });
  test("the Auth admin call threw: NOT a member", () => {
    assert.equal(r.invite.auth_missing.member, false, "the address was kept as a member with no Auth account behind it");
  });
  test("a member from before is not removed by an invite Auth refused", () => {
    assert.equal(r.invite.down_already.member, true);
  });
  test("the refused reply says no email was sent and claims no addition", () => {
    for (const arm of ["auth_down", "auth_missing"]) {
      assert.equal(r.invite[arm].ready, false);
      assert.match(r.invite[arm].note, /No invite email was sent/);
      assert.doesNotMatch(r.invite[arm].note, /^Invited|Added/);
    }
  });
});

describe("(b) a session whose email is not confirmed is not a member of anything", () => {
  test("CONTROL — a confirmed member is served at resolveAuth, workspace and billing", () => {
    const s = r.session.confirmed;
    assert.equal(s.resolveAuth.mode, "user_jwt");
    assert.equal(s.resolveAuth.workspace_id, "bbbbbbbb-0000-4000-8000-000000000001");
    assert.equal(s.workspace_get.status, 200, s.workspace_get.text);
    assert.equal(s.billing_status.status, 200, s.billing_status.text);
  });
  test("resolveAuth refuses an unconfirmed email by name", () => {
    const s = r.session.unconfirmed.resolveAuth;
    assert.equal(s.mode, "none");
    assert.equal(s.reason, "email_not_confirmed");
    assert.equal(s.workspace_id, null);
  });
  test("workspace and billing answer an unconfirmed member 401, with no company in the reply", () => {
    for (const door of ["workspace_get", "billing_status"]) {
      const a = r.session.unconfirmed[door];
      assert.equal(a.status, 401, `${door}: ${a.text}`);
      assert.doesNotMatch(a.text, /bbbbbbbb-0000|B Co/, `${door} named the company`);
    }
  });
});

describe("(b2) a confirmed PHONE is not a confirmed address", () => {
  test("the phone-only arm really carried confirmed_at and no email_confirmed_at — otherwise HARNESS", () => {
    assert.ok(r.session.phone_only, "HARNESS: the probe printed no phone_only arm");
    assert.deepEqual(r.session.phone_only.user_fields, ["confirmed_at", "phone_confirmed_at"], "HARNESS: the phone-only user was not modelled as GoTrue returns it");
    assert.deepEqual(r.session.confirmed.user_fields, ["email_confirmed_at", "confirmed_at"], "HARNESS: the confirmed control lost its email_confirmed_at");
  });
  test("resolveAuth refuses a phone-confirmed, email-unconfirmed session by name", () => {
    const s = r.session.phone_only.resolveAuth;
    assert.equal(s.mode, "none", `admitted on confirmed_at alone: ${JSON.stringify(s)}`);
    assert.equal(s.reason, "email_not_confirmed");
    assert.equal(s.workspace_id, null);
  });
  test("workspace and billing answer a phone-only member 401, with no company in the reply", () => {
    for (const door of ["workspace_get", "billing_status"]) {
      const a = r.session.phone_only[door];
      assert.equal(a.status, 401, `${door}: ${a.text}`);
      assert.doesNotMatch(a.text, /bbbbbbbb-0000|B Co/, `${door} named the company`);
    }
  });
});
