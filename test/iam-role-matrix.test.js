/**
 * IAM role primitives — every (role, permission) cell of the §3 matrix.
 *
 * The expected table below is transcribed by hand from
 * docs/ENTERPRISE-IAM-MODEL.md §3. It is deliberately a second copy: if the
 * implementation's matrix drifts from the document, these tests fail. A test
 * that read the matrix out of the module it is testing would prove nothing.
 *
 * Cell meanings under test:
 *   Y         allow with nothing extra
 *   O         allow only for owner
 *   N         deny — and stay denied with a scope grant, a claim, an owned
 *             resource and an internal flag all present at once
 *   P         deny by default; allow only for a machine credential presenting
 *             that exact scope. A human never satisfies P.
 *   own       allow only for a resource this principal owns
 *   assigned  allow only for a resource assigned to this principal
 *   claim     allow only with a verified claim, machine credential only
 *   internal  allow only on a server-internal call
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import {
  ROLES,
  PERMISSIONS,
  PERMISSION_MATRIX,
  matrixCell,
  decide,
  can,
  sessionPrincipal,
  agentPrincipal,
  serviceAccountPrincipal,
  unconditionalPermissionsForRole,
  MUTATING_PERMISSIONS,
  HUMAN_ONLY_PERMISSIONS,
} from "../base44/shared/access.js";

/** docs/ENTERPRISE-IAM-MODEL.md §3, transcribed. Column order = ROLES order. */
const DOC_MATRIX = {
  // Workspace & IAM
  "workspace:read": ["Y", "Y", "Y", "Y", "Y", "N", "P"],
  "member:manage": ["Y", "Y", "N", "N", "N", "N", "N"],
  "role:assign": ["Y", "Y", "N", "N", "N", "N", "N"],
  "workspace:transfer_or_delete": ["O", "N", "N", "N", "N", "N", "N"],
  "audit:read": ["Y", "Y", "P", "N", "Y", "N", "P"],
  // Missions & Runtime
  "mission:read": ["Y", "Y", "Y", "Y", "Y", "own", "P"],
  "mission:enqueue": ["Y", "Y", "Y", "P", "N", "N", "P"],
  "mission:answer": ["Y", "Y", "Y", "P", "N", "claim", "claim"],
  "mission:claim_lease": ["N", "N", "N", "N", "N", "claim", "claim"],
  "mission:abort_lease": ["Y", "Y", "Y", "N", "N", "own", "own"],
  // Customer cases
  "case:read": ["Y", "Y", "Y", "P", "Y", "assigned", "P"],
  "case:reply": ["Y", "Y", "Y", "N", "N", "assigned", "P"],
  "case:spawn_mission": ["Y", "Y", "Y", "N", "N", "N", "P"],
  // Billing
  "billing:view_usage": ["Y", "Y", "Y", "N", "Y", "N", "N"],
  "billing:manage": ["O", "N", "N", "N", "N", "N", "N"],
  "billing:reserve_run": ["N", "N", "N", "N", "N", "N", "internal"],
  // Integrations
  "integration:connect": ["Y", "Y", "P", "N", "N", "N", "N"],
  "integration:rotate_secrets": ["Y", "Y", "N", "N", "N", "N", "N"],
  "integration:use": ["Y", "Y", "Y", "N", "N", "P", "P"],
};

const EMAIL = {
  owner: "owner@acme.test",
  admin: "admin@acme.test",
  operator: "operator@acme.test",
  member: "member@acme.test",
  auditor: "auditor@acme.test",
  agent: "agent@acme.test",
  service_account: "owner@acme.test",
};

function workspace() {
  return {
    id: "ws-acme",
    owner_email: EMAIL.owner,
    acl_epoch: 7,
    member_emails: [EMAIL.owner, EMAIL.admin, EMAIL.operator, EMAIL.member, EMAIL.auditor],
    role_assignments: [
      { email: EMAIL.admin, role: "admin" },
      { email: EMAIL.operator, role: "operator" },
      { email: EMAIL.member, role: "member" },
      { email: EMAIL.auditor, role: "auditor" },
    ],
  };
}

/** Principal with nothing extra: no scopes, no claim, no resource. */
function bareprincipal(role, ws) {
  if (role === "agent") return agentPrincipal(ws, { id: "agent-1", email: EMAIL.agent }, { scopes: [] });
  if (role === "service_account") return serviceAccountPrincipal(ws, { scopes: [] });
  return sessionPrincipal({ email: EMAIL[role] }, ws);
}

/** Same principal holding every scope there is. */
function maximalPrincipal(role, ws) {
  if (role === "agent") {
    return agentPrincipal(ws, { id: "agent-1", email: EMAIL.agent }, { scopes: [...PERMISSIONS] });
  }
  if (role === "service_account") return serviceAccountPrincipal(ws, { scopes: [...PERMISSIONS] });
  // Humans get no scope channel at all; the extra field must be ignored.
  return { ...sessionPrincipal({ email: EMAIL[role] }, ws), scopes: [...PERMISSIONS] };
}

/** Every condition satisfied at once: owned + assigned + claimed + internal. */
function maximalContext(role, ws) {
  return {
    workspace: ws,
    resource: {
      id: "m-1",
      workspace_id: ws.id,
      owner_email: EMAIL[role],
      agent_id: "agent-1",
      assigned_agent_id: "agent-1",
    },
    claim_verified: true,
    internal: true,
  };
}

describe("IAM matrix — implementation matches docs/ENTERPRISE-IAM-MODEL.md §3", () => {
  it("covers exactly the documented permission set", () => {
    assert.deepEqual([...PERMISSIONS].sort(), Object.keys(DOC_MATRIX).sort());
  });

  it("covers exactly the documented role set", () => {
    assert.deepEqual([...ROLES], [
      "owner", "admin", "operator", "member", "auditor", "agent", "service_account",
    ]);
  });

  for (const [permission, cells] of Object.entries(DOC_MATRIX)) {
    it(`${permission}: every cell matches the document`, () => {
      ROLES.forEach((role, i) => {
        assert.equal(
          PERMISSION_MATRIX[permission][role],
          cells[i],
          `${permission} × ${role} should be ${cells[i]}`,
        );
        assert.equal(matrixCell(role, permission), cells[i]);
      });
    });
  }
});

describe("IAM matrix — allow/deny for every (role, permission) cell", () => {
  for (const [permission, cells] of Object.entries(DOC_MATRIX)) {
    ROLES.forEach((role, i) => {
      const cell = cells[i];

      it(`${role} × ${permission} (${cell})`, () => {
        const ws = workspace();
        const bare = decide(bareprincipal(role, ws), permission, { workspace: ws });
        const maximal = decide(
          maximalPrincipal(role, ws),
          permission,
          maximalContext(role, ws),
        );

        switch (cell) {
          case "Y":
            assert.equal(bare.allowed, true, `${role} must hold ${permission}`);
            assert.equal(maximal.allowed, true);
            break;

          case "O":
            assert.equal(bare.allowed, role === "owner");
            assert.equal(maximal.allowed, role === "owner");
            if (role !== "owner") assert.equal(bare.reason, "owner_only");
            break;

          case "N":
            assert.equal(bare.allowed, false, `${role} must not hold ${permission}`);
            assert.equal(
              maximal.allowed,
              false,
              `${role} must not reach ${permission} via scopes, claims or ownership`,
            );
            assert.equal(maximal.reason, "denied_by_matrix");
            break;

          case "P":
            assert.equal(bare.allowed, false, "policy-gated cells deny by default");
            if (role === "agent" || role === "service_account") {
              assert.equal(maximal.allowed, true, "an explicit scope grant satisfies P");
              assert.equal(maximal.reason, "allow_scope_grant");
            } else {
              assert.equal(maximal.allowed, false, "a human never satisfies P — no policy engine exists");
              assert.equal(maximal.reason, "policy_gated_not_implemented");
            }
            break;

          case "own":
            assert.equal(bare.allowed, false, "no resource means no ownership proof");
            assert.equal(bare.reason, "not_own_resource");
            assert.equal(maximal.allowed, true);
            break;

          case "assigned":
            assert.equal(bare.allowed, false);
            assert.equal(bare.reason, "not_assigned_resource");
            assert.equal(maximal.allowed, true);
            break;

          case "claim":
            assert.equal(bare.allowed, false, "an unverified claim denies");
            assert.equal(maximal.allowed, true);
            assert.equal(maximal.reason, "allow_verified_claim");
            break;

          case "internal":
            assert.equal(bare.allowed, false);
            assert.equal(maximal.allowed, true);
            assert.equal(maximal.reason, "allow_internal");
            break;

          default:
            assert.fail(`unhandled cell ${cell}`);
        }
      });
    });
  }
});

describe("IAM matrix — role invariants", () => {
  it("auditor can read and cannot mutate anything", () => {
    const ws = workspace();
    const auditor = sessionPrincipal({ email: EMAIL.auditor }, ws);
    const ctx = maximalContext("auditor", ws);

    assert.equal(can(auditor, "workspace:read", { workspace: ws }), true);
    assert.equal(can(auditor, "mission:read", { workspace: ws }), true);
    assert.equal(can(auditor, "case:read", { workspace: ws }), true);
    assert.equal(can(auditor, "audit:read", { workspace: ws }), true);
    assert.equal(can(auditor, "billing:view_usage", { workspace: ws }), true);

    for (const permission of MUTATING_PERMISSIONS) {
      assert.equal(
        can(auditor, permission, ctx),
        false,
        `auditor must never hold ${permission}`,
      );
    }
  });

  it("agent and service-account cannot perform human-only actions", () => {
    const ws = workspace();
    const principals = [
      agentPrincipal(ws, { id: "agent-1", email: EMAIL.agent }, { scopes: [...PERMISSIONS] }),
      serviceAccountPrincipal(ws, { scopes: [...PERMISSIONS] }),
    ];
    for (const principal of principals) {
      for (const permission of HUMAN_ONLY_PERMISSIONS) {
        const d = decide(principal, permission, maximalContext("owner", ws));
        assert.equal(d.allowed, false, `${principal.kind} must not hold ${permission}`);
        assert.equal(d.reason, "denied_by_matrix");
      }
    }
  });

  it("owner ⊇ admin ⊇ operator for unconditional grants", () => {
    const owner = new Set(unconditionalPermissionsForRole("owner"));
    const admin = new Set(unconditionalPermissionsForRole("admin"));
    const operator = new Set(unconditionalPermissionsForRole("operator"));
    for (const p of admin) assert.ok(owner.has(p), `owner should also hold ${p}`);
    for (const p of operator) assert.ok(admin.has(p), `admin should also hold ${p}`);
  });

  it("no human role may claim a machine lease", () => {
    const ws = workspace();
    for (const role of ["owner", "admin", "operator", "member", "auditor"]) {
      const d = decide(
        sessionPrincipal({ email: EMAIL[role] }, ws),
        "mission:claim_lease",
        maximalContext(role, ws),
      );
      assert.equal(d.allowed, false, `${role} must not claim a machine lease`);
    }
  });
});
