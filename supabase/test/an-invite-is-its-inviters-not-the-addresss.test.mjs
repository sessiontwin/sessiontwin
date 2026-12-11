/**
 * AN OPEN SIGNUP INVITE IS ITS INVITER'S, NOT THE ADDRESS'S.
 *
 * The tenancy probe (`test/two-companies-cannot-reach-each-other-over-any-action.test.js`)
 * found on its first run that company B's owner, inviting an address company
 * A had already invited, got A's `signup_invites` row back: `created: false`
 * and A's id. That was an existence oracle across tenants. The fix has two
 * halves and this file holds both, plus the copy the probe runs on:
 *
 *   · `grantSignupInvite` reads only the inviter's own open rows — measured
 *     here at runtime: what the GATE returns B is the same whether or not A
 *     invited. That is the invite row only. The handler's whole reply (the
 *     `auth_invite` field included, which real Auth answers differently for an
 *     address it already holds) is held by
 *     an-auth-invite-does-not-say-who-invited-first.test.mjs, on the real
 *     handler with Auth modelled — the fake has no `auth.admin`;
 *   · the open-invite index is per (email, inviter) — without that, B's insert
 *     meets A's row on the real database and answers 500 exactly when another
 *     company invited, the same oracle by another door;
 *   · the fake models that index by the same name, so the runtime proofs run
 *     against the key production enforces, not a looser one.
 *
 * `denoAvailable: false` is NOT_MEASURED, red, never a pass.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SUPA = join(REPO_ROOT, "supabase");
const PROBE = join(REPO_ROOT, "test", "harness", "supabase-plane", "invite-per-inviter-probe.mjs");
const INDEX = "signup_invites_open_email_inviter_uidx";
const OLD_INDEX = "signup_invites_open_email_uidx";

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

describe("two companies invite one address — the real signup gate, on the fake", () => {
  it("deno is present, or this file proves nothing and says so", () => {
    assert.ok(probe().denoAvailable, "NOT_MEASURED: deno is not installed, so the gate never ran");
  });

  it("B's answer is the same shape whether or not A had invited the address", () => {
    const { r } = probe();
    assert.deepEqual(r.b_after_a.created, r.b_alone.created, JSON.stringify(r));
    assert.equal(r.b_after_a.created, true, "B was told the invite already existed — someone else's did");
    assert.deepEqual(r.b_after_a.keys, r.b_alone.keys);
  });

  it("B never receives A's row: a different id, B as its author", () => {
    const { r } = probe();
    assert.notEqual(r.b_after_a.id, r.a_id, "B's reply carried company A's invite id");
    assert.equal(r.b_after_a.created_by, "owner-b@b.example");
  });

  it("each inviter re-inviting gets their OWN row back, once — no duplicate", () => {
    const { r } = probe();
    assert.deepEqual(r.b_again, { created: false, same_as_own: true });
    assert.deepEqual(r.a_again, { created: false, same_as_own: true });
    assert.equal(r.rows_after_both.length, 2, JSON.stringify(r.rows_after_both));
  });

  it("the gate admits on either company's row, and shuts only when both are revoked", () => {
    const { r } = probe();
    assert.deepEqual(r.admitted_with_both, { ok: true, reason: "signup_invite" });
    assert.deepEqual(r.b_revoke, { revoked: 1 }, "B's revoke reached a row that was not theirs");
    assert.deepEqual(r.admitted_after_b_revoke, { ok: true, reason: "signup_invite" },
      "B revoking their own invite cut company A's");
    assert.deepEqual(r.admitted_after_both_revoke, { ok: false, reason: "invite_required" });
  });
});

describe("the database key, and the fake's copy of it", () => {
  const files = readdirSync(join(SUPA, "migrations")).filter((f) => f.endsWith(".sql")).sort();
  const sql = files.map((f) => readFileSync(join(SUPA, "migrations", f), "utf8")).join("\n");

  it("the per-address key is dropped AFTER it was created, and the per-inviter key replaces it", () => {
    const created = sql.indexOf(`create unique index if not exists ${OLD_INDEX}`);
    const dropped = sql.indexOf(`drop index if exists public.${OLD_INDEX}`);
    assert.ok(created >= 0, "the original per-address index is no longer in the migrations");
    assert.ok(dropped > created, "the per-address index is never dropped (or is dropped before it is made)");
    assert.match(sql, new RegExp(
      `create unique index if not exists ${INDEX}\\s+on public\\.signup_invites \\(lower\\(email\\), lower\\(created_by\\)\\)\\s+`
        + "where revoked_at is null",
    ));
  });

  it("the fake the probes run on models the same key by the same name", () => {
    const fake = readFileSync(join(REPO_ROOT, "test/harness/supabase-plane/supabase-fake.js"), "utf8");
    const at = fake.indexOf(`name: "${INDEX}"`);
    assert.ok(at >= 0, "the fake does not model the per-inviter index — the probes would accept rows the database refuses, or the reverse");
    const entry = fake.slice(at, at + 200);
    assert.match(entry, /cols: \["email", "created_by"\]/);
    assert.match(entry, /where: \(r\) => r\?\.revoked_at == null/);
  });

  it("the handler reads the inviter's own rows in the query, not after the limit", () => {
    const gate = readFileSync(join(SUPA, "functions/_shared/signup-gate.ts"), "utf8");
    const grant = gate.slice(gate.indexOf("export async function grantSignupInvite"));
    assert.match(grant.slice(0, 2000), /listOpenSignupInvites\(sr, who, \{ createdBy: by \}\)/);
    assert.match(gate, /if \(createdBy != null\) q = q\.eq\("created_by", normSignupEmail\(createdBy\)\)/);
  });
});
