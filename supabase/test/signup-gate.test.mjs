/**
 * signup-gate pure helpers + wiring smoke (no live DB).
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const gateSrc = readFileSync(join(ROOT, "functions/_shared/signup-gate.ts"), "utf8");
const wsSrc = readFileSync(join(ROOT, "functions/workspace/index.ts"), "utf8");
const mig = join(ROOT, "migrations/20260814010000_signup_invites.sql");

describe("signup-gate wiring", () => {
  it("ships migration with deny-all RLS", () => {
    assert.equal(existsSync(mig), true);
    const sql = readFileSync(mig, "utf8");
    assert.match(sql, /create table if not exists public\.signup_invites/);
    assert.match(sql, /signup_invites_anon_deny/);
    assert.match(sql, /signup_invites_authenticated_deny/);
  });

  it("exports canAdmitSignup + invite helpers", () => {
    assert.match(gateSrc, /export async function canAdmitSignup/);
    assert.match(gateSrc, /export function isInviteOnly/);
    assert.match(gateSrc, /INVITE_ONLY/);
    assert.match(gateSrc, /SIGNUP_ADMIN_EMAILS/);
    assert.match(gateSrc, /first_workspace_bootstrap/);
  });

  it("workspace exposes signup_status / invite_signup / revoke + gates ensure", () => {
    assert.match(wsSrc, /action === "signup_status"/);
    assert.match(wsSrc, /action === "invite_signup"/);
    assert.match(wsSrc, /action === "revoke_signup_invite"/);
    assert.match(wsSrc, /inviteRequiredBlocked/);
    assert.match(wsSrc, /canAdmitSignup/);
  });

  it("consumed invites are not open", () => {
    assert.match(gateSrc, /if \(row\.consumed_at\) return false/);
  });

  it("invite lookup is exact email, not LIKE wildcards", () => {
    assert.doesNotMatch(gateSrc, /\.ilike\("email"/);
    assert.match(gateSrc, /\.eq\("email", who\)/);
  });

  it("revoke and list do not cross created_by unless signup admin", () => {
    assert.match(gateSrc, /opts: \{ createdBy\?: unknown; admin\?: boolean \}/);
    assert.match(gateSrc, /if \(!opts\.admin\) q = q\.eq\("created_by", by\)/);
    assert.match(wsSrc, /inviteQ = inviteQ\.eq\("created_by"/);
  });
});
