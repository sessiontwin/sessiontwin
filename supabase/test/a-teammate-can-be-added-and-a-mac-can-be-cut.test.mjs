/**
 * A TEAMMATE CAN BE ADDED, AND A MAC CAN BE CUT.
 *
 * Two doors the Supabase plane advertised and never opened:
 *
 *   · Settings → Team "Add teammate" sent `invite`, which nothing here served,
 *     so the invite-only phase gate was counted through a button that returned
 *     400. The handler now writes `member_emails` (the array `workspaceForEmail`
 *     reads), an audit row, and — because hosted Auth has public signup off —
 *     an Auth invite, and reports honestly which of those happened.
 *
 *   · A Mac paired through `complete_device_pair` could never be un-paired.
 *     `revoke_cli_token` is the missing half of the pairing door. Minting stays
 *     where it is: `complete_device_pair` is the only place a raw CLI token is
 *     produced, and this plane deliberately serves no `create_cli_token`.
 *
 * The handler bodies cannot be executed from Node (Deno.serve, Deno.env, the
 * esm.sh client), so this reads them the way the rest of supabase/test does —
 * structurally, on the exact gates, the exact scoping, and the exact sentences
 * a founder would see — and executes the IAM decisions for real.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = join(ROOT, "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const readRepo = (rel) => readFileSync(join(REPO, rel), "utf8");

const SRC = read("functions/workspace/index.ts");
const IAM_SRC = read("functions/_shared/iam.ts");

const iam = await import(pathToFileURL(join(ROOT, "functions/_shared/iam.ts")).href);
const {
  OWNER_ONLY_WORKSPACE_ACTIONS,
  SERVICE_TOKEN_OWNER_ACTIONS,
  requireOwnerMutation,
} = iam;

/** The handler body for one action, up to the next action in the chain. */
function blockFor(action) {
  const at = SRC.indexOf(`action === "${action}"`);
  assert.ok(at > 0, `${action} handler must exist`);
  const next = SRC.indexOf('if (action === "', at + 1);
  return SRC.slice(at, next > 0 ? next : SRC.length);
}

function authFixture(overrides = {}) {
  return {
    mode: "user_jwt",
    email: "member@example.com",
    workspace: {
      id: "ws-1",
      owner_email: "owner@example.com",
      member_emails: ["owner@example.com", "member@example.com"],
    },
    scopes: [],
    ...overrides,
  };
}

describe("adding a teammate — the door the phase gate is counted through", () => {
  const block = blockFor("invite");

  it("the owner gate is the first thing in the handler", () => {
    const gate = block.indexOf("requireOwnerMutation(auth, action, workspace)");
    const firstWrite = block.indexOf('.from("workspaces")');
    assert.ok(gate > 0, "invite must call requireOwnerMutation");
    assert.ok(gate < firstWrite, "no row may be read or written before the gate");
  });

  it("the gate names ITSELF — an action absent from the list is not gated", () => {
    assert.ok(
      OWNER_ONLY_WORKSPACE_ACTIONS.includes("invite"),
      "requireOwner returns ok for any action it has not been told is owner-only",
    );
    const owner = authFixture({ email: "owner@example.com" });
    assert.equal(requireOwnerMutation(owner, "invite").ok, true);
    const member = requireOwnerMutation(authFixture(), "invite");
    assert.equal(member.ok, false);
    assert.equal(member.status, 403);
    assert.equal(member.reason, "owner_only");
    assert.match(member.error, /owner only — members cannot invite/);
  });

  it("a machine token does not decide who is on the payroll", () => {
    assert.equal(SERVICE_TOKEN_OWNER_ACTIONS.includes("invite"), false);
    const svc = requireOwnerMutation(
      authFixture({ mode: "service_token", email: "owner@example.com", scopes: ["mission:enqueue"] }),
      "invite",
    );
    assert.equal(svc.ok, false);
    assert.equal(svc.reason, "service_action_denied");
  });

  it("every read and every write is pinned to the caller's own workspace", () => {
    const reads = [...block.matchAll(/\.from\("workspaces"\)[\s\S]{0,400}?\.eq\("id", workspaceId\)/g)];
    assert.ok(reads.length >= 2, "both the load and the update must .eq id workspaceId");
    assert.doesNotMatch(block, /\.eq\("id", String\(body\.workspace_id/);
  });

  it("a bad address is refused before anything is written", () => {
    assert.match(block, /a valid email address is required/);
    const refusal = block.indexOf("a valid email address is required");
    assert.ok(refusal < block.indexOf(".update("), "refuse before the write");
    assert.match(block, /workspace not found/);
  });

  it("two invites racing cannot silently drop one — acl_epoch is the compare-and-set", () => {
    assert.match(block, /\.eq\("acl_epoch", epoch\)/);
    assert.match(block, /acl_epoch: epoch \+ 1/);
    assert.match(block, /membership changed while this invite was in flight/);
    assert.match(block, /acl_epoch_race/);
    assert.match(block, /}, 409\)/);
  });

  it("membership, the audit row, and the Auth invite are all attempted", () => {
    assert.match(block, /member_emails: next/);
    assert.match(block, /grantSignupInvite\(sr, target, email/);
    assert.match(block, /auth\.admin\.inviteUserByEmail\(target/);
  });

  it("the answer never claims an email that Auth did not send", () => {
    assert.match(block, /auth_invite: authInvite/);
    // Two notes, one per outcome a caller may be told — never one cheerful
    // sentence for all. Until 2026-10-07 there were three: "An invite email is
    // on its way" / "They already have an account" (`auth_user_exists`) /
    // "No invite email was sent". The middle one told company B that another
    // company had invited this person (Auth is one user table for the
    // platform), so sent and already-registered are ONE reply now, worded so it
    // claims neither — held on the real handler by
    // an-auth-invite-does-not-say-who-invited-first.test.mjs. That is an
    // expectation change because the leak is fixed, not a loosened check: the
    // failed-send note is still pinned, and the ready note may not claim a send.
    // EXPECTATION CHANGED 2026-10-07 (F84's oracle), said explicitly: the ready
    // note began "Added." and the failed one "Added to the team." — false for
    // an address that already belongs to another company, which is now left
    // out silently so the reply cannot tell company B so. Both notes now say
    // only what is true either way; the reply is byte-compared on the real
    // handler by a-team-invite-does-not-say-the-user-belongs-to-another-company.test.js.
    // Nothing below is loosened: the ready note is still pinned whole, still
    // claims no send, and the failed note still says no email was sent.
    assert.match(block, /const authInvite = authInviteReply\(authOutcome\)/);
    assert.match(block, /authInvite\.ready\s*\?\s*"Invited\. They sign in with this email — Supabase Auth emails an invite to an address that has no account yet\. An address that already belongs to another company is not added to this one\."/);
    assert.doesNotMatch(block, /"Added/);
    assert.doesNotMatch(block, /An invite email is on its way/);
    assert.doesNotMatch(block, /auth_user_exists/);
    assert.match(block, /No invite email was sent/);
    assert.match(block, /already_member: already/);
  });

  it("Settings repeats the server's sentence instead of writing a nicer one", () => {
    const settings = readRepo("src/pages/Settings.jsx");
    assert.match(settings, /setInviteOk\(res\?\.note \|\| "Added\."\)/);
    assert.doesNotMatch(settings, /No email is sent\./);
  });
});

describe("cutting a Mac loose — revoke is the half the pairing door was missing", () => {
  const block = blockFor("revoke_cli_token");

  it("a worker cannot revoke the workspace's own credential", () => {
    const principal = block.indexOf('auth.mode !== "user_jwt"');
    const gate = block.indexOf("requireOwnerMutation");
    assert.ok(principal > 0, "requireOwner waves cli_token mode through — refuse by principal here");
    assert.ok(principal < gate, "the principal check must run before anything else");
    assert.match(block, /browser_owner_required/);
    // A refusal names the way out (THE-COMPANY.md).
    assert.match(block, /Settings → Connections/);
  });

  it("the owner gate is real and named in the list", () => {
    assert.ok(OWNER_ONLY_WORKSPACE_ACTIONS.includes("revoke_cli_token"));
    assert.equal(SERVICE_TOKEN_OWNER_ACTIONS.includes("revoke_cli_token"), false);
    const member = requireOwnerMutation(authFixture(), "revoke_cli_token");
    assert.equal(member.ok, false);
    assert.equal(member.reason, "owner_only");
    assert.equal(
      requireOwnerMutation(authFixture({ email: "owner@example.com" }), "revoke_cli_token").ok,
      true,
    );
  });

  it("the pending pair dies in the same write — otherwise the revoke can be undone", () => {
    assert.match(block, /cli_token_hash: null/);
    assert.match(block, /cli_token_prefix: null/);
    for (const col of [
      "device_pair_id",
      "device_pair_secret_hash",
      "device_pair_expires_at",
      "device_pair_status",
    ]) {
      assert.match(block, new RegExp(`${col}: null`), `${col} must be cleared`);
    }
    assert.match(block, /\.eq\("id", workspaceId\)/);
  });

  it("the answer is counted from the row that came back, never asserted", () => {
    assert.match(block, /cli_linked: Boolean\(cleared\.cli_token_hash\)/);
    assert.doesNotMatch(block, /cli_linked: false/);
    assert.match(block, /Nothing was linked/);
  });

  it("revoking mints nothing", () => {
    assert.doesNotMatch(block, /mintCliToken/);
    assert.doesNotMatch(block, /token:/);
  });
});

describe("this plane has exactly one door that mints a CLI token", () => {
  it("create_cli_token is absent, and the absence is a decision on the record", () => {
    assert.ok(
      !SRC.includes('action === "create_cli_token"'),
      "a second minting door would return a raw workspace credential to a browser",
    );
    assert.match(SRC, /THERE IS ONE DOOR THAT MINTS A CLI TOKEN/);
    assert.match(SRC, /complete_device_pair/);
    assert.match(SRC, /no raw CLI token in the UI/);
  });

  it("mintCliToken is called only from the pair redeem", () => {
    const mints = [...SRC.matchAll(/mintCliToken\(\)/g)];
    assert.equal(mints.length, 1, "exactly one mint site");
    const redeem = blockFor("complete_device_pair");
    assert.match(redeem, /mintCliToken\(\)/);
  });

  it("the raw token appears once, in the response that mints it", () => {
    const redeem = blockFor("complete_device_pair");
    assert.match(redeem, /token,/);
    assert.match(redeem, /shown once/);
    // Nothing logs it. A credential in a log line is a credential in a bucket.
    assert.doesNotMatch(SRC, /console\.[a-z]+\([^)]*token[^)]*\)/);
  });

  it("the browser is told which plane it is on rather than shown a dead button", () => {
    const mac = readRepo("src/lib/company-mac-state.js");
    assert.match(mac, /canMintCliToken/);
    assert.match(mac, /!==\s*"supabase"/);
    const settings = readRepo("src/pages/Settings.jsx");
    // Revoke must NOT be trapped inside the minting gate — that is the bug that
    // left a paired Mac impossible to un-pair on this plane.
    const revokeAt = settings.indexOf('action: "revoke_cli_token"');
    const gateBefore = settings.lastIndexOf("canMintCliToken", revokeAt);
    const ownerGate = settings.lastIndexOf("isOwner && cliLinked", revokeAt);
    assert.ok(revokeAt > 0, "Settings must still offer Revoke");
    assert.ok(ownerGate > gateBefore, "Revoke renders on `cliLinked`, not on `canMintCliToken`");
  });
});

describe("what get and list hand back", () => {
  it("the caller's own row carries what the founder screens render", () => {
    assert.match(SRC, /const withOwnFacts = \(row: Record<string, unknown>\) =>/);
    assert.match(SRC, /member_emails: Array\.isArray\(row\.member_emails\)/);
    assert.match(SRC, /cli_linked: Boolean\(row\.cli_token_hash\)/);
    assert.match(SRC, /cli_token_prefix: row\.cli_token_prefix \|\| null/);
  });

  it("the digest never leaves the server", () => {
    assert.doesNotMatch(SRC, /cli_token_hash: row\.cli_token_hash/);
    assert.doesNotMatch(SRC, /cli_token_hash: ws\.cli_token_hash/);
  });

  it("only the caller's own workspaces go through it", () => {
    const at = SRC.indexOf('action === "get" || action === "list"');
    const block = SRC.slice(at, SRC.indexOf('if (action === "', at + 1));
    assert.match(block, /\.eq\("owner_email", email\)/);
    assert.match(block, /\.map\(withOwnFacts\)/);
  });
});

describe("two actions this plane refuses at the browser door", () => {
  const osApi = readRepo("src/lib/os-api.js");

  it("export_evidence and set_founder_priorities are named, with the reason", () => {
    assert.match(osApi, /NOT_ON_SUPABASE_PLANE/);
    assert.match(osApi, /export_evidence:/);
    assert.match(osApi, /set_founder_priorities:/);
    // No signed ledger and no priorities column exist here — check the plane,
    // so this test starts failing the day either is actually added.
    assert.ok(!SRC.includes('action === "export_evidence"'));
    assert.ok(!SRC.includes('action === "set_founder_priorities"'));
  });

  it("the refusal names a way out rather than stopping at no", () => {
    assert.match(osApi, /Open a mission to read its steps and verdict instead\./);
    assert.match(osApi, /State direction as an Objective/);
  });

  it("only the plane known to lack the handler is refused", () => {
    assert.match(osApi, /if \(platform !== "supabase"\) return null;/);
  });

  it("the priorities editor is not rendered where it cannot save", () => {
    const os = readRepo("src/pages/OS.runtime.jsx");
    assert.match(os, /planeRefusal\(client, "set_founder_priorities"\) \? undefined : handleSavePriorities/);
  });
});
