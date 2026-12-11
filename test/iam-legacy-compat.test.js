/**
 * IAM legacy compatibility — roles must not quietly take anything away.
 *
 * Every workspace in production today has exactly two kinds of principal:
 * `owner_email` and `member_emails`, plus one workspace CLI token. Adding role
 * primitives is only safe if those three keep every capability they have now.
 * These tests pin that promise so a future matrix edit cannot break it silently.
 *
 * WHICH PLANE THIS IS ABOUT, added 2026-09-17 because a reader could not tell:
 * `base44/shared/access.js` is the RETIRED plane's IAM. It still ships — the
 * legacy surface is published only by a workflow that demands a typed
 * confirmation phrase — so its promises are still worth pinning, and this file
 * does that and nothing else.
 *
 * It is NOT the live control plane's law. That is
 * `supabase/functions/_shared/iam.ts`, whose CLI token carries six scopes and
 * two owner actions where `LEGACY_CLI_TOKEN_SCOPES` below carries ten. The
 * live set is a strict SUBSET — a narrowing, never a widening — and
 * `supabase/test/a-machine-token-is-not-the-founder.test.mjs` asserts that
 * direction, executes the refusals against the real handlers, and holds the
 * MCP server's mirror of them. Nothing here grants anything there.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import {
  can,
  decide,
  sessionPrincipal,
  serviceAccountPrincipal,
  resolveWorkspaceRole,
  isWorkspaceMember,
  canReadMission,
  canMutateMission,
  LEGACY_UNASSIGNED_MEMBER_ROLE,
  LEGACY_CLI_TOKEN_SCOPES,
} from "../base44/shared/access.js";

const OWNER = "founder@legacy.test";
const TEAMMATE = "dev@legacy.test";
const STRANGER = "eve@elsewhere.test";

/** A workspace exactly as it exists today: no role_assignments field at all. */
function legacyWorkspace(extra = {}) {
  return {
    id: "ws-legacy",
    owner_email: OWNER,
    member_emails: [OWNER, TEAMMATE],
    acl_epoch: 0,
    plan: "free",
    ...extra,
  };
}

/** What an unassigned member can do today, action by action. */
const MEMBER_CAN_TODAY = [
  "workspace:read",      // workspace get / os / brief / founder_query
  "mission:read",        // workspace missions / mission_detail / audit
  "mission:enqueue",     // chat start / founder_instruct / hire_agent
  "mission:answer",      // answer / verify / close
  "mission:abort_lease", // release
  "case:read",           // list_cases
  "case:reply",          // ingest_case_message / sync_gmail_cases
  "case:spawn_mission",  // spawn_case_mission
  "billing:view_usage",  // billing status
  "integration:use",     // register_repo / route_mission / list_inbox
];

/** What an unassigned member is already refused today — owner-only actions. */
const MEMBER_CANNOT_TODAY = [
  "member:manage",              // invite / remove_member
  "role:assign",                // new assign_role action
  "workspace:transfer_or_delete",
  "billing:manage",             // create_checkout / confirm_checkout / activate_pro
  "integration:connect",        // connect_github / connect_gmail / revoke_connection
  "integration:rotate_secrets", // create_cli_token / revoke_cli_token
  "mission:claim_lease",        // a browser is not a linked machine
  "billing:reserve_run",        // server-internal only
];

describe("IAM legacy compat — owner", () => {
  it("owner_email resolves to the owner role", () => {
    const ws = legacyWorkspace();
    assert.equal(resolveWorkspaceRole(ws, OWNER), "owner");
    assert.equal(sessionPrincipal({ email: OWNER }, ws).role, "owner");
  });

  it("owner keeps every action the product exposes to them", () => {
    const ws = legacyWorkspace();
    const owner = sessionPrincipal({ email: OWNER }, ws);
    for (const permission of [...MEMBER_CAN_TODAY, ...MEMBER_CANNOT_TODAY]) {
      if (permission === "mission:claim_lease" || permission === "billing:reserve_run") {
        assert.equal(can(owner, permission, { workspace: ws }), false, `${permission} is machine-only`);
        continue;
      }
      assert.equal(can(owner, permission, { workspace: ws }), true, `owner lost ${permission}`);
    }
  });

  it("audit:read is the tenant-wide log — owner holds it, and it is not wired to per-mission audit", () => {
    const ws = legacyWorkspace();
    assert.equal(can(sessionPrincipal({ email: OWNER }, ws), "audit:read", { workspace: ws }), true);
    // The per-mission ledger endpoint gates on mission:read, which a member has.
    assert.equal(can(sessionPrincipal({ email: TEAMMATE }, ws), "mission:read", { workspace: ws }), true);
  });
});

describe("IAM legacy compat — unassigned member", () => {
  it("maps to the documented legacy role, which is not owner or admin", () => {
    const ws = legacyWorkspace();
    const role = resolveWorkspaceRole(ws, TEAMMATE);
    assert.equal(role, LEGACY_UNASSIGNED_MEMBER_ROLE);
    assert.equal(role, "operator");
    assert.notEqual(role, "owner");
    assert.notEqual(role, "admin");
  });

  it("keeps every capability they have today", () => {
    const ws = legacyWorkspace();
    const teammate = sessionPrincipal({ email: TEAMMATE }, ws);
    for (const permission of MEMBER_CAN_TODAY) {
      assert.equal(can(teammate, permission, { workspace: ws }), true, `member lost ${permission}`);
    }
  });

  it("gains nothing they are refused today", () => {
    const ws = legacyWorkspace();
    const teammate = sessionPrincipal({ email: TEAMMATE }, ws);
    for (const permission of MEMBER_CANNOT_TODAY) {
      assert.equal(can(teammate, permission, { workspace: ws }), false, `member gained ${permission}`);
    }
  });

  it("an empty role_assignments array behaves like an absent one", () => {
    for (const role_assignments of [undefined, null, [], {}]) {
      const ws = legacyWorkspace({ role_assignments });
      assert.equal(
        resolveWorkspaceRole(ws, TEAMMATE),
        LEGACY_UNASSIGNED_MEMBER_ROLE,
        `role_assignments=${JSON.stringify(role_assignments)} must not change the default`,
      );
    }
  });

  it("an assignment for one member does not re-role the others", () => {
    const third = "ops@legacy.test";
    const ws = legacyWorkspace({
      member_emails: [OWNER, TEAMMATE, third],
      role_assignments: [{ email: third, role: "auditor" }],
    });
    assert.equal(resolveWorkspaceRole(ws, TEAMMATE), LEGACY_UNASSIGNED_MEMBER_ROLE);
    assert.equal(resolveWorkspaceRole(ws, third), "auditor");
    assert.equal(can(sessionPrincipal({ email: TEAMMATE }, ws), "mission:answer", { workspace: ws }), true);
    assert.equal(can(sessionPrincipal({ email: third }, ws), "mission:answer", { workspace: ws }), false);
  });
});

describe("IAM legacy compat — the workspace CLI token", () => {
  it("is a service account bound to the workspace, not the owner", () => {
    const ws = legacyWorkspace();
    const svc = serviceAccountPrincipal(ws);
    assert.equal(svc.kind, "service_account");
    assert.equal(svc.workspace_id, ws.id);
    assert.equal(decide(svc, "workspace:read", { workspace: ws }).role, "service_account");
  });

  it("keeps every CLI flow working", () => {
    const ws = legacyWorkspace();
    const svc = serviceAccountPrincipal(ws);
    const m = { id: "m-1", workspace_id: ws.id, owner_email: OWNER };
    assert.equal(can(svc, "workspace:read", { workspace: ws }), true, "morning status");
    assert.equal(can(svc, "mission:enqueue", { workspace: ws }), true, "morning run / enqueue");
    assert.equal(can(svc, "mission:read", { workspace: ws }), true, "pending");
    assert.equal(can(svc, "mission:claim_lease", { workspace: ws, claim_verified: true }), true, "claim");
    assert.equal(can(svc, "mission:answer", { workspace: ws, resource: m, claim_verified: true }), true, "step / close");
    assert.equal(can(svc, "mission:abort_lease", { workspace: ws, resource: m, claim_verified: true }), true, "release");
  });

  it("cannot do anything a token has never been able to do", () => {
    const ws = legacyWorkspace();
    const svc = serviceAccountPrincipal(ws);
    for (const permission of [
      "member:manage", "role:assign", "workspace:transfer_or_delete",
      "billing:manage", "billing:view_usage",
      "integration:connect", "integration:rotate_secrets",
    ]) {
      const d = decide(svc, permission, { workspace: ws, claim_verified: true, internal: true });
      assert.equal(d.allowed, false, `the CLI token must never ${permission}`);
      assert.equal(d.reason, "denied_by_matrix");
    }
  });

  it("the legacy scope set is exactly the CLI surface, and audit:read is not in it", () => {
    assert.ok(!LEGACY_CLI_TOKEN_SCOPES.includes("audit:read"));
    assert.ok(!LEGACY_CLI_TOKEN_SCOPES.includes("member:manage"));
    assert.ok(!LEGACY_CLI_TOKEN_SCOPES.includes("billing:manage"));
    assert.ok(LEGACY_CLI_TOKEN_SCOPES.includes("mission:claim_lease"));
  });

  it("a token with no scopes at all is inert on policy-gated cells", () => {
    const ws = legacyWorkspace();
    const svc = serviceAccountPrincipal(ws, { scopes: [] });
    assert.equal(can(svc, "workspace:read", { workspace: ws }), false);
    assert.equal(decide(svc, "workspace:read", { workspace: ws }).reason, "scope_not_granted");
  });
});

describe("IAM legacy compat — the row ACL layer is untouched", () => {
  const ws = legacyWorkspace();
  const m = {
    id: "m-1",
    workspace_id: ws.id,
    owner_email: OWNER,
    workspace_member_emails: [OWNER, TEAMMATE],
  };

  it("isWorkspaceMember still answers on emails alone", () => {
    assert.equal(isWorkspaceMember(ws, OWNER), true);
    assert.equal(isWorkspaceMember(ws, TEAMMATE), true);
    assert.equal(isWorkspaceMember(ws, STRANGER), false);
    assert.equal(isWorkspaceMember(ws, "DEV@LEGACY.TEST"), true);
    assert.equal(isWorkspaceMember(null, OWNER), false);
  });

  it("canReadMission and canMutateMission keep their exact semantics", () => {
    assert.equal(canReadMission(m, TEAMMATE, ws), true);
    assert.equal(canReadMission(m, STRANGER, ws), false);
    assert.equal(canReadMission({ ...m, is_public: true }, STRANGER, ws), true);
    assert.equal(canMutateMission({ ...m, is_public: true }, STRANGER, ws), false);
    assert.equal(canMutateMission(m, TEAMMATE, ws), true);
    assert.equal(canMutateMission(m, TEAMMATE, null), false, "scoped mission with no workspace fails closed");
    // Row ACL knows nothing about roles — that is the point of two layers.
    const auditorWs = legacyWorkspace({ role_assignments: [{ email: TEAMMATE, role: "auditor" }] });
    assert.equal(canMutateMission(m, TEAMMATE, auditorWs), true, "layer 1 unchanged");
    assert.equal(
      can(sessionPrincipal({ email: TEAMMATE }, auditorWs), "mission:answer", { workspace: auditorWs }),
      false,
      "layer 2 is what refuses the auditor",
    );
  });
});
