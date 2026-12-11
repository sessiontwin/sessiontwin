/**
 * IAM adversarial cases — the ways a caller might try to be somebody else.
 *
 * The matrix tests prove the table is right. These prove the table cannot be
 * routed around: no request body, header, session payload or cached principal
 * may name its own role, reach into another tenant, or outlive a revoke.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  decide,
  can,
  sessionPrincipal,
  agentPrincipal,
  serviceAccountPrincipal,
  resolveWorkspaceRole,
  normalizeRole,
  isKnownPermission,
  matrixCell,
  PERMISSIONS,
  ASSIGNABLE_ROLES,
  LEGACY_UNASSIGNED_MEMBER_ROLE,
} from "../base44/shared/access.js";
import { reset, seedWorkspace, createClient } from "./harness/base44-fake.js";
import { inviteWorkspaceMember, removeWorkspaceMember } from "../base44/shared/hire-agent.js";

const OWNER = "owner@acme.test";
const MEMBER = "member@acme.test";
const AUDITOR = "auditor@acme.test";

function acme() {
  return {
    id: "ws-acme",
    owner_email: OWNER,
    acl_epoch: 4,
    member_emails: [OWNER, MEMBER, AUDITOR],
    role_assignments: [
      { email: MEMBER, role: "member" },
      { email: AUDITOR, role: "auditor" },
    ],
  };
}

/* ------------------------------------------------------------------ *
 * Unknown / absent role
 * ------------------------------------------------------------------ */

describe("IAM — unknown or absent role denies", () => {
  it("a signed-in stranger has no role and holds no permission", () => {
    const ws = acme();
    const stranger = sessionPrincipal({ email: "eve@elsewhere.test" }, ws);
    assert.equal(resolveWorkspaceRole(ws, "eve@elsewhere.test"), null);
    for (const permission of PERMISSIONS) {
      const d = decide(stranger, permission, { workspace: ws });
      assert.equal(d.allowed, false, `stranger must not hold ${permission}`);
      assert.equal(d.reason, "no_role_in_workspace");
    }
  });

  it("an unknown role string in role_assignments denies rather than defaulting", () => {
    const ws = acme();
    ws.role_assignments = [{ email: MEMBER, role: "superuser" }];
    assert.equal(normalizeRole("superuser"), null);
    assert.equal(resolveWorkspaceRole(ws, MEMBER), null);
    assert.equal(can(sessionPrincipal({ email: MEMBER }, ws), "workspace:read", { workspace: ws }), false);
  });

  it("a role that exists but is not assignable (agent/service_account) denies", () => {
    for (const role of ["agent", "service_account", "owner"]) {
      const ws = acme();
      ws.role_assignments = [{ email: MEMBER, role }];
      assert.ok(!ASSIGNABLE_ROLES.includes(role), `${role} must not be assignable`);
      assert.equal(resolveWorkspaceRole(ws, MEMBER), null, `${role} assignment must not resolve`);
      assert.equal(
        can(sessionPrincipal({ email: MEMBER }, ws), "workspace:read", { workspace: ws }),
        false,
      );
    }
  });

  it("an absent email, a null principal and a missing workspace all deny", () => {
    const ws = acme();
    assert.equal(can(sessionPrincipal({}, ws), "workspace:read", { workspace: ws }), false);
    assert.equal(decide(null, "workspace:read", { workspace: ws }).reason, "no_principal");
    assert.equal(decide("owner", "workspace:read", { workspace: ws }).reason, "no_principal");
    assert.equal(
      decide(sessionPrincipal({ email: OWNER }, ws), "workspace:read", {}).reason,
      "no_workspace_context",
    );
    assert.equal(
      decide(sessionPrincipal({ email: OWNER }, ws), "workspace:read", { workspace: { owner_email: OWNER } }).reason,
      "no_workspace_context",
      "a workspace with no id is not a tenant",
    );
  });

  it("an unknown permission denies for every role, including owner", () => {
    const ws = acme();
    for (const bogus of ["", "mission:destroy", "workspace:*", "__proto__", "toString", null, undefined, 42]) {
      assert.equal(isKnownPermission(bogus), false, `${String(bogus)} must be unknown`);
      const d = decide(sessionPrincipal({ email: OWNER }, ws), bogus, { workspace: ws });
      assert.equal(d.allowed, false, `owner must not hold ${String(bogus)}`);
      assert.equal(d.reason, "unknown_permission");
    }
  });

  it("matrixCell reports null for unknown roles and permissions", () => {
    assert.equal(matrixCell("superuser", "workspace:read"), null);
    assert.equal(matrixCell("owner", "mission:destroy"), null);
    assert.equal(matrixCell("owner", "workspace:read"), "Y");
  });
});

/* ------------------------------------------------------------------ *
 * Role escalation
 * ------------------------------------------------------------------ */

describe("IAM — role escalation is refused", () => {
  it("a role named in the request body is ignored", () => {
    const ws = acme();
    // The handler builds the principal from the session + live workspace row.
    // Whatever `body.role` said never reaches decide().
    const principal = sessionPrincipal({ email: MEMBER, role: "owner" }, ws);
    assert.equal(principal.role, "member", "role comes from the workspace row, not the payload");
    assert.equal(can(principal, "member:manage", { workspace: ws }), false);
    assert.equal(can(principal, "billing:manage", { workspace: ws }), false);
  });

  it("a hand-crafted principal claiming owner is re-derived, not believed", () => {
    const ws = acme();
    const forged = {
      kind: "human",
      email: MEMBER,
      workspace_id: ws.id,
      acl_epoch: ws.acl_epoch,
      role: "owner",
    };
    const d = decide(forged, "workspace:transfer_or_delete", { workspace: ws });
    assert.equal(d.allowed, false);
    assert.equal(d.role, "member", "the claimed owner role was discarded");
    // Judged on member's own row (N), not on the owner-only cell it claimed.
    assert.equal(d.reason, "denied_by_matrix");
  });

  it("a forged principal cannot promote itself to a machine role", () => {
    const ws = acme();
    const forged = { kind: "human", email: MEMBER, workspace_id: ws.id, role: "service_account", scopes: [...PERMISSIONS] };
    const d = decide(forged, "mission:claim_lease", { workspace: ws });
    assert.equal(d.allowed, false, "a human session may never claim a machine lease");
    assert.equal(d.role, "member");
  });

  it("scopes attached to a human principal grant nothing", () => {
    const ws = acme();
    const greedy = { ...sessionPrincipal({ email: MEMBER }, ws), scopes: [...PERMISSIONS] };
    const d = decide(greedy, "mission:enqueue", { workspace: ws });
    assert.equal(d.allowed, false);
    assert.equal(d.reason, "policy_gated_not_implemented", "there is no policy engine for humans");
  });

  it("a machine principal cannot borrow the owner's human rights via its bound email", () => {
    const ws = acme();
    // Both machine principals are bound to the owner's email by default.
    for (const principal of [
      serviceAccountPrincipal(ws, { scopes: [...PERMISSIONS] }),
      agentPrincipal(ws, { id: "a1", email: OWNER }, { scopes: [...PERMISSIONS] }),
    ]) {
      assert.equal(principal.email, OWNER);
      const d = decide(principal, "member:manage", { workspace: ws, resource: null });
      assert.equal(d.allowed, false, "owner's email on a token is not the owner");
      assert.notEqual(d.role, "owner");
    }
  });

  it("an unknown principal kind denies", () => {
    const ws = acme();
    for (const kind of ["root", "", null, undefined, "Human "]) {
      const d = decide({ kind, email: OWNER, workspace_id: ws.id }, "workspace:read", { workspace: ws });
      if (kind === "Human ") {
        assert.equal(d.allowed, true, "whitespace/case normalization is intentional");
      } else {
        assert.equal(d.allowed, false, `kind ${String(kind)} must deny`);
        assert.equal(d.reason, "unknown_principal_kind");
      }
    }
  });

  it("the legacy unassigned member maps to a documented role, not to owner", () => {
    const ws = acme();
    ws.role_assignments = [];
    const role = resolveWorkspaceRole(ws, MEMBER);
    assert.equal(role, LEGACY_UNASSIGNED_MEMBER_ROLE);
    assert.notEqual(role, "owner");
    assert.notEqual(role, "admin");
    // Whatever the legacy default is, it must not carry the human-only rows.
    const p = sessionPrincipal({ email: MEMBER }, ws);
    assert.equal(can(p, "member:manage", { workspace: ws }), false);
    assert.equal(can(p, "role:assign", { workspace: ws }), false);
    assert.equal(can(p, "billing:manage", { workspace: ws }), false);
    assert.equal(can(p, "integration:rotate_secrets", { workspace: ws }), false);
  });
});

/* ------------------------------------------------------------------ *
 * Cross-tenant
 * ------------------------------------------------------------------ */

describe("IAM — a role in company A grants nothing in company B", () => {
  const wsB = {
    id: "ws-beta",
    owner_email: "owner@beta.test",
    acl_epoch: 0,
    member_emails: ["owner@beta.test"],
    role_assignments: [],
  };

  it("company A's owner has no role at all in company B", () => {
    assert.equal(resolveWorkspaceRole(wsB, OWNER), null);
    const principal = sessionPrincipal({ email: OWNER }, wsB);
    for (const permission of PERMISSIONS) {
      assert.equal(can(principal, permission, { workspace: wsB }), false, `leaked ${permission}`);
    }
  });

  it("a principal minted for A is refused when presented against B", () => {
    const wsA = acme();
    const principalA = sessionPrincipal({ email: OWNER }, wsA);
    const d = decide(principalA, "workspace:read", { workspace: wsB });
    assert.equal(d.allowed, false);
    assert.equal(d.reason, "cross_tenant_principal");
  });

  it("a machine token from A cannot act on B", () => {
    const wsA = acme();
    for (const principal of [
      serviceAccountPrincipal(wsA, { scopes: [...PERMISSIONS] }),
      agentPrincipal(wsA, { id: "a1", email: "agent@acme.test" }, { scopes: [...PERMISSIONS] }),
    ]) {
      const d = decide(principal, "mission:read", { workspace: wsB, claim_verified: true });
      assert.equal(d.allowed, false);
      assert.equal(d.reason, "cross_tenant_principal");
    }
  });

  it("a resource belonging to another tenant is refused even for that tenant's owner", () => {
    const wsA = acme();
    const foreignMission = { id: "m-b", workspace_id: wsB.id, owner_email: OWNER };
    const d = decide(sessionPrincipal({ email: OWNER }, wsA), "mission:read", {
      workspace: wsA,
      resource: foreignMission,
    });
    assert.equal(d.allowed, false);
    assert.equal(d.reason, "cross_tenant_resource");
  });
});

/* ------------------------------------------------------------------ *
 * acl_epoch / revoke
 * ------------------------------------------------------------------ */

describe("IAM — revoke bumps acl_epoch and the bump is enforced", () => {
  it("a principal minted before the bump is stale and denied", () => {
    const before = acme();
    const principal = sessionPrincipal({ email: MEMBER }, before);
    assert.equal(principal.acl_epoch, 4);
    assert.equal(can(principal, "workspace:read", { workspace: before }), true);

    // Same member, still on the ACL — but the workspace moved on.
    const after = { ...acme(), acl_epoch: 5 };
    const d = decide(principal, "workspace:read", { workspace: after });
    assert.equal(d.allowed, false, "a stale principal must be re-derived before it is trusted");
    assert.equal(d.reason, "acl_epoch_stale");
    assert.equal(d.epoch_stale, true);

    // Re-minting against the live row restores exactly the rights the row grants.
    assert.equal(can(sessionPrincipal({ email: MEMBER }, after), "workspace:read", { workspace: after }), true);
  });

  it("a stale epoch denies even for the owner and even for a read", () => {
    const stale = sessionPrincipal({ email: OWNER }, acme());
    const after = { ...acme(), acl_epoch: 99 };
    for (const permission of PERMISSIONS) {
      assert.equal(can(stale, permission, { workspace: after }), false, `stale owner kept ${permission}`);
    }
  });

  it("machine principals are epoch-pinned too", () => {
    const before = acme();
    const svc = serviceAccountPrincipal(before, { scopes: [...PERMISSIONS] });
    const after = { ...acme(), acl_epoch: 5 };
    assert.equal(decide(svc, "mission:read", { workspace: after }).reason, "acl_epoch_stale");
  });

  it("a real remove_member bumps the epoch and strips every permission", async () => {
    reset();
    const sr = createClient().asServiceRole;
    const wsId = seedWorkspace({ email: OWNER });

    await inviteWorkspaceMember(sr, wsId, MEMBER);
    await inviteWorkspaceMember(sr, wsId, AUDITOR);
    const invited = await sr.entities.Workspace.get(wsId);
    const epochAfterInvite = Number(invited.acl_epoch) || 0;
    assert.ok(invited.member_emails.includes(MEMBER), "invite puts the member on the ACL");
    assert.equal(can(sessionPrincipal({ email: MEMBER }, invited), "mission:read", { workspace: invited }), true);

    // A bystander who is NOT being revoked, holding a principal minted now.
    const bystander = sessionPrincipal({ email: AUDITOR }, invited);
    assert.equal(can(bystander, "mission:read", { workspace: invited }), true);

    await removeWorkspaceMember(sr, wsId, MEMBER);
    const revoked = await sr.entities.Workspace.get(wsId);

    assert.ok(
      Number(revoked.acl_epoch) > epochAfterInvite,
      `revoke must bump acl_epoch (${epochAfterInvite} -> ${revoked.acl_epoch})`,
    );
    assert.ok(!revoked.member_emails.includes(MEMBER), "revoke removes the member");

    // The revoked member gets nothing — denied at role resolution, before the
    // epoch check even runs. Losing the ACL entry is the stronger denial.
    const after = sessionPrincipal({ email: MEMBER }, revoked);
    assert.equal(after.role, null);
    for (const permission of PERMISSIONS) {
      const d = can(after, permission, { workspace: revoked });
      assert.equal(d, false, `revoked member kept ${permission}`);
    }
    assert.equal(
      decide(sessionPrincipal({ email: MEMBER }, invited), "mission:read", { workspace: revoked }).reason,
      "no_role_in_workspace",
    );

    // The bump itself is enforced: the bystander is still fully on the ACL, but
    // the principal they minted before the revoke is refused until re-derived.
    const stale = decide(bystander, "mission:read", { workspace: revoked });
    assert.equal(stale.allowed, false, "a pre-revoke principal must not survive the bump");
    assert.equal(stale.reason, "acl_epoch_stale");
    assert.equal(
      can(sessionPrincipal({ email: AUDITOR }, revoked), "mission:read", { workspace: revoked }),
      true,
      "re-deriving against the live row restores the bystander",
    );
  });
});
