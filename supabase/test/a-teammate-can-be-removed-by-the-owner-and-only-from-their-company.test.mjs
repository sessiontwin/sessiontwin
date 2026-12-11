/**
 * A TEAMMATE CAN BE REMOVED — BY THE OWNER, AND ONLY FROM THEIR OWN COMPANY.
 *
 * `invite` had no other half. The workspace handler served invite,
 * invite_signup, revoke_signup_invite and list_signup_invites, and no way to
 * take an address back out of `member_emails` — so a teammate who left kept
 * the company. `remove_member` is that half (workspace/index.ts).
 *
 * The schema has no roles beyond owner (`owner_email`, one per company) and
 * member (`member_emails`), so the role check is exactly that: owner-only,
 * read off the live row, never a machine credential, and the owner — always
 * the last owner — cannot be removed.
 *
 * Executed, not read: `remove-member-probe.mjs` drives the real handler under
 * Deno after a real `invite`, then follows the removed teammate to see what
 * the user can still reach.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..");
const PROBE = join(REPO_ROOT, "test", "harness", "supabase-plane", "remove-member-probe.mjs");

let denoAvailable = true;
let r = null;
try {
  const out = execFileSync("deno", ["run", "-A", PROBE], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: 120_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  r = JSON.parse(out.trim().split("\n").pop());
} catch (err) {
  if (err?.code === "ENOENT") denoAvailable = false;
  else throw err; // a throw inside the probe is a HARNESS defect, never a pass
}

const A_TEAM = ["founder-a@example.com", "leaves-a@example.com", "stays-a@example.com"];
const B_TEAM = ["founder-b@example.org", "teammate-b@example.org"];

describe("the probe ran at all", () => {
  it("deno is installed, or every assertion below is NOT_MEASURED", () => {
    assert.ok(denoAvailable, "deno is not installed — this file proved nothing");
    assert.ok(r && typeof r === "object", "the probe printed no result");
  });

  it("PREMISE — the leaver joined through `invite` and their session reached company A", () => {
    assert.equal(r.invite.status, 200, JSON.stringify(r.invite));
    assert.equal(r.leaverBefore.status, 200);
    assert.equal(r.leaverBefore.workspace_id, r.wsA, "the fixture is broken, not the door");
  });
});

describe("the owner removes a member", () => {
  it("200, removed, and the answer lists the team that is left", () => {
    assert.equal(r.removal.status, 200, JSON.stringify(r.removal));
    assert.equal(r.removal.removed, true);
    assert.deepEqual([...r.removal.members].sort(), ["founder-a@example.com", "stays-a@example.com"]);
  });

  it("the address is matched as invite writes it — trimmed and case-folded", () => {
    // The removal call sent " Leaves-A@Example.com ".
    assert.deepEqual(r.teamAAfter, ["founder-a@example.com", "stays-a@example.com"]);
  });

  it("the membership epoch moves once, so a write computed before it cannot land", () => {
    assert.equal(r.epochAfter, r.epochBefore + 1);
  });

  it("company B is untouched", () => {
    assert.deepEqual(r.teamBAfter, B_TEAM);
  });
});

describe("and their access is revoked, not only their name", () => {
  it("their next request does not reach company A", () => {
    assert.notEqual(r.leaverAfter.workspace_id, r.wsA, "the removed teammate still lands on company A");
    assert.equal(r.leaverAfter.status, 403, JSON.stringify(r.leaverAfter));
  });

  it("naming company A's id does not reach it either", () => {
    assert.equal(r.leaverDirectRead.status, 403, JSON.stringify(r.leaverDirectRead));
  });

  it("the open invite the owner granted them is revoked, so the removal does not hand them a company of their own", () => {
    assert.equal(r.removal.invites_revoked, 1);
    assert.deepEqual(r.leaverInvites, [{ created_by: "founder-a@example.com", revoked: true, consumed: false }]);
    assert.equal(r.leaverEnsure.status, 403, JSON.stringify(r.leaverEnsure));
    assert.equal(r.leaverEnsure.invite_required, true);
    assert.equal(r.workspacesCreatedForLeaver, 0, "removing a teammate opened a new company for them");
  });

  it("the people who stay still land where they did", () => {
    assert.equal(r.keptLands.workspace_id, r.wsA);
    assert.equal(r.ownerLands.workspace_id, r.wsA);
    assert.equal(r.memberBLands.workspace_id, r.wsB);
  });

  it("an invite ledger that cannot be read does not keep them on the team, and is reported as unread — never as 0", () => {
    const f = r.removeWithInviteReadFault;
    assert.equal(f.status, 200, JSON.stringify(f));
    assert.equal(f.removed, true);
    assert.equal(f.invites_revoked, null);
    assert.equal(f.invites_revoked_absent_because, "signup_invites_read_failed");
    assert.deepEqual(f.team, ["founder-a@example.com"]);
  });
});

describe("a member cannot remove anyone", () => {
  it("a member removing a member is 403 owner_only", () => {
    assert.equal(r.memberRemovesMember.status, 403, JSON.stringify(r.memberRemovesMember));
    assert.equal(r.memberRemovesMember.reason, "owner_only");
  });

  it("a member removing the owner is 403 owner_only", () => {
    assert.equal(r.memberRemovesOwner.status, 403, JSON.stringify(r.memberRemovesOwner));
    assert.equal(r.memberRemovesOwner.reason, "owner_only");
  });

  it("the company's service token and its linked Mac's CLI token are refused", () => {
    /* The reason was "owner_only" until 2026-10-07. Now that `remove_member`
     * is in OWNER_ONLY_WORKSPACE_ACTIONS, the plane-wide suite
     * (`the-owner-gate-refuses-and-not-only-appears.test.mjs`) holds every
     * owner-only door to one machine vocabulary; a machine refused by name
     * before the gate says `browser_owner_required`, as delete_account does.
     * Still a 403 — only the reason word changed. */
    for (const row of [r.serviceToken, r.cliToken]) {
      assert.equal(row.status, 403, JSON.stringify(row));
      assert.equal(row.reason, "browser_owner_required");
    }
  });
});

describe("the last owner cannot be removed", () => {
  it("the owner removing themselves is 409 last_owner, however the address is spelled", () => {
    for (const row of [r.lastOwner, r.lastOwnerCaseFolded]) {
      assert.equal(row.status, 409, JSON.stringify(row));
      assert.equal(row.reason, "last_owner");
    }
  });
});

describe("nobody removes across companies", () => {
  it("A's owner naming B's teammate is 'not on this team' — B keeps them", () => {
    assert.equal(r.crossWorkspaceByAddress.status, 404, JSON.stringify(r.crossWorkspaceByAddress));
    assert.equal(r.crossWorkspaceByAddress.reason, "not_a_member");
  });

  it("A's owner naming B's id is 403, and so is B's owner naming A's", () => {
    assert.equal(r.crossWorkspaceById.status, 403, JSON.stringify(r.crossWorkspaceById));
    assert.equal(r.otherOwnerNamingA.status, 403, JSON.stringify(r.otherOwnerNamingA));
  });

  it("every refusal above wrote nothing", () => {
    assert.deepEqual(r.teamAAfterRefusals, A_TEAM);
    assert.deepEqual(r.teamBAfterRefusals, B_TEAM);
    assert.equal(r.epochAfterRefusals, r.epochBefore);
  });

  it("a second removal of the same address is 'not on this team', not a second write", () => {
    assert.equal(r.removeAgain.status, 404, JSON.stringify(r.removeAgain));
    assert.equal(r.removeAgain.reason, "not_a_member");
    assert.equal(r.epochAfterAgain, r.epochAfter);
  });

  it("CONTROL — B's owner can remove B's teammate, so the refusals above are about the caller, not a shut door", () => {
    assert.equal(r.ownerBRemovesHers.status, 200, JSON.stringify(r.ownerBRemovesHers));
    assert.deepEqual(r.teamBFinal, ["founder-b@example.org"]);
    assert.deepEqual(r.teamAFinal, ["founder-a@example.com", "stays-a@example.com"]);
  });

  it("an address is required", () => {
    assert.equal(r.noEmail.status, 400, JSON.stringify(r.noEmail));
    assert.equal(r.noEmail.error, "a valid email address is required");
  });
});
