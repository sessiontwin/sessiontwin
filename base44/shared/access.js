/**
 * Mission / workspace access checks + tenant IAM role primitives.
 *
 * Two layers, both fail-closed:
 *
 *   1. Row ACL  — `isWorkspaceMember` / `canReadMission` / `canMutateMission`.
 *      Answers "is this email on this row's live ACL?". Unchanged behaviour.
 *   2. Role IAM — `decide()` / `can()`. Answers "does this principal's role in
 *      this workspace carry this permission?" per docs/ENTERPRISE-IAM-MODEL.md
 *      §2 (roles) and §3 (permission matrix).
 *
 * Handlers AND the two together. Layer 2 can only ever narrow layer 1 — a
 * missing role grant denies, it never opens a door the row ACL closed.
 *
 * NOT implemented here and deliberately so: OIDC / SAML / SCIM / SSO. Roles are
 * resolved from the Workspace row only (§5 phase A). There is no IdP, no
 * assertion parsing, and no group mapping in this file.
 */

function normEmail(email) {
  return String(email || "").trim().toLowerCase();
}

export function isWorkspaceMember(ws, email) {
  const who = normEmail(email);
  if (!ws || !who) return false;
  if (normEmail(ws.owner_email) === who) return true;
  return Array.isArray(ws.member_emails)
    && ws.member_emails.some((m) => normEmail(m) === who);
}

/**
 * Mission read for function handlers.
 * When `workspace` is provided, live membership is required (removed teammates
 * cannot keep access via stale denormalized lists) AND the mission's own
 * ACL must still list them (private pre-invite missions stay private).
 */
export function canReadMission(mission, email, workspace = null) {
  const who = normEmail(email);
  if (!mission || !who) return false;
  if (mission.is_public) return true;
  if (workspace && !isWorkspaceMember(workspace, who)) return false;
  // Fail closed when the mission is workspace-scoped but no live workspace was
  // passed. Without this the function falls through to the DENORMALIZED
  // `mission.workspace_member_emails`, which heals lazily after remove_member —
  // so a removed teammate keeps read access until the epoch heal catches up.
  //
  // `canMutateMission` has had this line all along; `canReadMission` did not, and
  // an asymmetry between two near-identical helpers is a trap for the next caller.
  // No production caller passes null today (a guard test walks base44/** and fails
  // any call with <3 args or a literal null), so this is defence in depth rather
  // than a live hole — which is exactly when it is cheap to add.
  // Flagged independently by the control-plane and security lanes, 2026-08-09.
  if (!workspace && mission.workspace_id) return false;
  if (normEmail(mission.owner_email) === who) return true;
  const members = mission.workspace_member_emails;
  return Array.isArray(members) && members.some((m) => normEmail(m) === who);
}

/**
 * Mutating operations (answer / verify / close) — ignore is_public.
 * Exhibit/public read may be open; writing still requires live membership.
 */
export function canMutateMission(mission, email, workspace = null) {
  const who = normEmail(email);
  if (!mission || !who) return false;
  if (workspace && !isWorkspaceMember(workspace, who)) return false;
  if (!workspace && mission.workspace_id) return false; // fail closed when scoped
  if (normEmail(mission.owner_email) === who) return true;
  const members = mission.workspace_member_emails;
  return Array.isArray(members) && members.some((m) => normEmail(m) === who);
}

/* ------------------------------------------------------------------ *
 * Role primitives (docs/ENTERPRISE-IAM-MODEL.md §2)
 * ------------------------------------------------------------------ */

/** The complete role set. Anything not in here is an unknown role → deny. */
export const ROLES = Object.freeze([
  "owner",
  "admin",
  "operator",
  "member",
  "auditor",
  "agent",
  "service_account",
]);

/** Human roles an owner/admin may hand out. Owner is transferred, not assigned. */
export const ASSIGNABLE_ROLES = Object.freeze(["admin", "operator", "member", "auditor"]);

/** Non-human principals. They never inherit a human role (§2 note). */
export const MACHINE_ROLES = Object.freeze(["agent", "service_account"]);

/** Principal kinds. The kind comes from the verified credential, never a body. */
export const PRINCIPAL_KINDS = Object.freeze(["human", "agent", "service_account"]);

const ROLE_ALIASES = Object.freeze({
  service: "service_account",
  "service-account": "service_account",
  serviceaccount: "service_account",
});

/**
 * A member_emails entry with no explicit role assignment.
 *
 * Operator, not Member: Operator's row in §3 is exactly what a `member_emails`
 * teammate can already do today (run missions, answer/verify/close, operate
 * Customer Ops, use integrations). Resolving legacy members to Member would
 * silently strip capabilities from every existing workspace. Once an owner
 * assigns roles explicitly, the assigned role wins and Member's narrower row
 * is enforced for real.
 */
export const LEGACY_UNASSIGNED_MEMBER_ROLE = "operator";

/**
 * Scopes the single workspace CLI token carries today.
 *
 * §4.4 wants per-scope service tokens (`mission:claim`, `mission:steps`,
 * `mission:close`). Until those exist there is one workspace-wide token, so it
 * presents the set below. Grants only ever satisfy a `P` cell — they can never
 * turn an `N` or `O` cell into an allow (see `decide`).
 */
export const LEGACY_CLI_TOKEN_SCOPES = Object.freeze([
  "workspace:read",
  "mission:read",
  "mission:enqueue",
  "mission:answer",
  "mission:claim_lease",
  "mission:abort_lease",
  "case:read",
  "case:reply",
  "case:spawn_mission",
  "integration:use",
]);

/**
 * §3 permission matrix, cell for cell.
 *
 *   Y         allow
 *   N         deny, absolutely — no grant, scope or condition lifts it
 *   O         owner-only allow
 *   P         policy-gated: deny unless an explicit scope grant is presented
 *   own       allow only for a resource this principal owns
 *   assigned  allow only for a resource assigned to this principal
 *   claim     allow only with a verified claim on this workspace's resource
 *   internal  allow only for a server-internal call
 */
export const PERMISSION_MATRIX = Object.freeze({
  // Workspace & IAM
  "workspace:read": {
    owner: "Y", admin: "Y", operator: "Y", member: "Y", auditor: "Y", agent: "N", service_account: "P",
  },
  "member:manage": {
    owner: "Y", admin: "Y", operator: "N", member: "N", auditor: "N", agent: "N", service_account: "N",
  },
  "role:assign": {
    owner: "Y", admin: "Y", operator: "N", member: "N", auditor: "N", agent: "N", service_account: "N",
  },
  "workspace:transfer_or_delete": {
    owner: "O", admin: "N", operator: "N", member: "N", auditor: "N", agent: "N", service_account: "N",
  },
  "audit:read": {
    owner: "Y", admin: "Y", operator: "P", member: "N", auditor: "Y", agent: "N", service_account: "P",
  },

  // Missions & Runtime
  "mission:read": {
    owner: "Y", admin: "Y", operator: "Y", member: "Y", auditor: "Y", agent: "own", service_account: "P",
  },
  "mission:enqueue": {
    owner: "Y", admin: "Y", operator: "Y", member: "P", auditor: "N", agent: "N", service_account: "P",
  },
  "mission:answer": {
    owner: "Y", admin: "Y", operator: "Y", member: "P", auditor: "N", agent: "claim", service_account: "claim",
  },
  "mission:claim_lease": {
    owner: "N", admin: "N", operator: "N", member: "N", auditor: "N", agent: "claim", service_account: "claim",
  },
  "mission:abort_lease": {
    owner: "Y", admin: "Y", operator: "Y", member: "N", auditor: "N", agent: "own", service_account: "own",
  },

  // Customer cases
  "case:read": {
    owner: "Y", admin: "Y", operator: "Y", member: "P", auditor: "Y", agent: "assigned", service_account: "P",
  },
  "case:reply": {
    owner: "Y", admin: "Y", operator: "Y", member: "N", auditor: "N", agent: "assigned", service_account: "P",
  },
  "case:spawn_mission": {
    owner: "Y", admin: "Y", operator: "Y", member: "N", auditor: "N", agent: "N", service_account: "P",
  },

  // Billing
  "billing:view_usage": {
    owner: "Y", admin: "Y", operator: "Y", member: "N", auditor: "Y", agent: "N", service_account: "N",
  },
  "billing:manage": {
    owner: "O", admin: "N", operator: "N", member: "N", auditor: "N", agent: "N", service_account: "N",
  },
  "billing:reserve_run": {
    owner: "N", admin: "N", operator: "N", member: "N", auditor: "N", agent: "N", service_account: "internal",
  },

  // Integrations
  "integration:connect": {
    owner: "Y", admin: "Y", operator: "P", member: "N", auditor: "N", agent: "N", service_account: "N",
  },
  "integration:rotate_secrets": {
    owner: "Y", admin: "Y", operator: "N", member: "N", auditor: "N", agent: "N", service_account: "N",
  },
  "integration:use": {
    owner: "Y", admin: "Y", operator: "Y", member: "N", auditor: "N", agent: "P", service_account: "P",
  },
});

/** Every permission id, in matrix order. */
export const PERMISSIONS = Object.freeze(Object.keys(PERMISSION_MATRIX));

/** Human-only actions: no machine principal may ever perform them (§2 note). */
export const HUMAN_ONLY_PERMISSIONS = Object.freeze([
  "member:manage",
  "role:assign",
  "workspace:transfer_or_delete",
  "billing:manage",
  "billing:view_usage",
  "integration:connect",
  "integration:rotate_secrets",
]);

/** Nothing an auditor does may write. Enforced by the matrix; listed for tests. */
export const MUTATING_PERMISSIONS = Object.freeze([
  "member:manage",
  "role:assign",
  "workspace:transfer_or_delete",
  "mission:enqueue",
  "mission:answer",
  "mission:claim_lease",
  "mission:abort_lease",
  "case:reply",
  "case:spawn_mission",
  "billing:manage",
  "billing:reserve_run",
  "integration:connect",
  "integration:rotate_secrets",
  "integration:use",
]);

export function normalizeRole(role) {
  if (typeof role !== "string") return null;
  const raw = role.trim().toLowerCase().replace(/\s+/g, "_");
  const canonical = ROLE_ALIASES[raw] || raw;
  return ROLES.includes(canonical) ? canonical : null;
}

export function isKnownPermission(permission) {
  return typeof permission === "string"
    && Object.prototype.hasOwnProperty.call(PERMISSION_MATRIX, permission);
}

/** The raw §3 cell for one (role, permission) pair, or null if either is unknown. */
export function matrixCell(role, permission) {
  const r = normalizeRole(role);
  if (!r || !isKnownPermission(permission)) return null;
  return PERMISSION_MATRIX[permission][r] ?? null;
}

function normalizeKind(kind) {
  if (typeof kind !== "string") return null;
  const k = kind.trim().toLowerCase().replace(/[\s-]+/g, "_");
  const canonical = k === "service" ? "service_account" : k;
  return PRINCIPAL_KINDS.includes(canonical) ? canonical : null;
}

/** Read `role_assignments` off a Workspace row. Array or map, both tolerated. */
function assignedRoleFor(workspace, who) {
  const raw = workspace?.role_assignments;
  if (!raw) return undefined;
  if (Array.isArray(raw)) {
    const hit = raw.find((r) => r && normEmail(r.email) === who);
    return hit ? hit.role : undefined;
  }
  if (typeof raw === "object") {
    for (const [email, role] of Object.entries(raw)) {
      if (normEmail(email) === who) return role;
    }
  }
  return undefined;
}

/**
 * The role an email actually holds in one workspace. `null` means no role at
 * all — which is what a member of some *other* workspace gets here.
 *
 * An explicit assignment that is missing, unknown, or not assignable resolves
 * to `null` rather than silently falling back to the legacy default: a broken
 * assignment is a configuration error, and a configuration error denies.
 */
export function resolveWorkspaceRole(workspace, email) {
  const who = normEmail(email);
  if (!workspace || !who) return null;
  if (normEmail(workspace.owner_email) === who) return "owner";
  if (!isWorkspaceMember(workspace, who)) return null;
  const assigned = assignedRoleFor(workspace, who);
  if (assigned === undefined || assigned === null) return LEGACY_UNASSIGNED_MEMBER_ROLE;
  const normalized = normalizeRole(assigned);
  if (!normalized || !ASSIGNABLE_ROLES.includes(normalized)) return null;
  return normalized;
}

/**
 * Principal for a signed-in human.
 *
 * The role is NOT taken from `user` — a session payload, request body or header
 * cannot name its own role. It is re-derived from the workspace row on every
 * `decide()` call; the copy stored here is for logging only.
 */
export function sessionPrincipal(user, workspace) {
  return {
    kind: "human",
    email: normEmail(user?.email),
    workspace_id: workspace?.id ?? null,
    acl_epoch: workspace ? Number(workspace.acl_epoch) || 0 : null,
    role: resolveWorkspaceRole(workspace, user?.email),
  };
}

/** Principal for a verified workspace CLI / automation token. */
export function serviceAccountPrincipal(workspace, { scopes = LEGACY_CLI_TOKEN_SCOPES, email = null } = {}) {
  return {
    kind: "service_account",
    email: normEmail(email ?? workspace?.owner_email),
    workspace_id: workspace?.id ?? null,
    acl_epoch: workspace ? Number(workspace.acl_epoch) || 0 : null,
    role: "service_account",
    scopes: Array.isArray(scopes) ? [...scopes] : [],
  };
}

/** Principal for an AI employee acting through the runtime / claim path. */
export function agentPrincipal(workspace, agent, { scopes = [] } = {}) {
  return {
    kind: "agent",
    email: normEmail(agent?.email),
    agent_id: agent?.id ?? null,
    workspace_id: workspace?.id ?? null,
    acl_epoch: workspace ? Number(workspace.acl_epoch) || 0 : null,
    role: "agent",
    scopes: Array.isArray(scopes) ? [...scopes] : [],
  };
}

function deny(reason, extra = {}) {
  return { allowed: false, reason, ...extra };
}

function ownsResource(principal, resource) {
  if (!resource) return false;
  if (principal.agent_id && resource.agent_id && String(resource.agent_id) === String(principal.agent_id)) {
    return true;
  }
  if (principal.email && resource.owner_email && normEmail(resource.owner_email) === principal.email) {
    return true;
  }
  return false;
}

function assignedResource(principal, resource) {
  if (!resource || !principal.agent_id) return false;
  const target = resource.assigned_agent_id ?? resource.agent_id ?? null;
  return target != null && String(target) === String(principal.agent_id);
}

/**
 * The authoritative permission check. Everything else in this file is either
 * a row ACL (layer 1) or a convenience wrapper around this.
 *
 * Fail-closed on: unknown permission, unknown/absent role, missing principal,
 * missing workspace context, cross-tenant resource, stale acl_epoch, an
 * unsatisfied condition, and a policy-gated cell with no matching grant.
 */
export function decide(principal, permission, context = {}) {
  if (!isKnownPermission(permission)) {
    return deny("unknown_permission", { permission: String(permission ?? ""), role: null, cell: null });
  }
  if (!principal || typeof principal !== "object") {
    return deny("no_principal", { permission, role: null, cell: null });
  }

  const kind = normalizeKind(principal.kind);
  if (!kind) return deny("unknown_principal_kind", { permission, role: null, cell: null });

  const workspace = context.workspace ?? null;
  if (!workspace || !workspace.id) {
    return deny("no_workspace_context", { permission, role: null, cell: null });
  }

  // A role in company A grants nothing in company B.
  if (principal.workspace_id && String(principal.workspace_id) !== String(workspace.id)) {
    return deny("cross_tenant_principal", { permission, role: null, cell: null });
  }
  const resource = context.resource ?? null;
  if (resource?.workspace_id && String(resource.workspace_id) !== String(workspace.id)) {
    return deny("cross_tenant_resource", { permission, role: null, cell: null });
  }

  // Revoke bumps acl_epoch. A principal minted before the bump is stale and
  // must be re-derived from the live row before it is trusted again.
  const liveEpoch = Number(workspace.acl_epoch) || 0;
  const pinned = principal.acl_epoch == null ? null : Number(principal.acl_epoch);
  const epochStale = pinned != null && Number.isFinite(pinned) && pinned !== liveEpoch;

  let role;
  if (kind === "human") {
    role = resolveWorkspaceRole(workspace, principal.email);
    if (!role) return deny("no_role_in_workspace", { permission, role: null, cell: null, epoch_stale: epochStale });
    if (MACHINE_ROLES.includes(role)) {
      return deny("machine_role_on_human_principal", { permission, role, cell: null, epoch_stale: epochStale });
    }
  } else {
    // Machine principals take their role from the verified credential's kind —
    // never from member_emails, even when the bound email is the owner's.
    role = kind;
  }

  if (epochStale) {
    return deny("acl_epoch_stale", { permission, role, cell: null, epoch_stale: true });
  }

  const cell = PERMISSION_MATRIX[permission][role];
  const base = { permission, role, cell, epoch_stale: false };

  switch (cell) {
    case "Y":
      return { allowed: true, reason: "allow", ...base };
    case "O":
      return role === "owner"
        ? { allowed: true, reason: "allow_owner_only", ...base }
        : deny("owner_only", base);
    case "N":
      return deny("denied_by_matrix", base);
    case "P": {
      // Only a machine credential can carry scopes. A human never gains a
      // policy grant from a request body — there is no policy engine yet.
      if (kind === "human") return deny("policy_gated_not_implemented", base);
      const scopes = Array.isArray(principal.scopes) ? principal.scopes : [];
      return scopes.includes(permission)
        ? { allowed: true, reason: "allow_scope_grant", ...base }
        : deny("scope_not_granted", base);
    }
    case "own":
      return ownsResource(principal, resource)
        ? { allowed: true, reason: "allow_own_resource", ...base }
        : deny("not_own_resource", base);
    case "assigned":
      return assignedResource(principal, resource)
        ? { allowed: true, reason: "allow_assigned_resource", ...base }
        : deny("not_assigned_resource", base);
    case "claim":
      if (kind === "human") return deny("claim_requires_machine_credential", base);
      return context.claim_verified === true
        ? { allowed: true, reason: "allow_verified_claim", ...base }
        : deny("claim_not_verified", base);
    case "internal":
      return context.internal === true && kind === "service_account"
        ? { allowed: true, reason: "allow_internal", ...base }
        : deny("internal_only", base);
    default:
      return deny("unknown_matrix_cell", base);
  }
}

/** Boolean form of `decide`. */
export function can(principal, permission, context = {}) {
  return decide(principal, permission, context).allowed === true;
}

/**
 * Every scope a MACHINE role may be granted: exactly its `P` cells.
 *
 * A grant only ever satisfies a `P`. It cannot lift an `N`, turn an `O` into an
 * allow, or stand in for an `own`/`assigned`/`claim` condition — see `decide`.
 * So the set of scopes worth issuing is fully determined by the matrix, and
 * issuing anything outside it would be selling a permission that can never be
 * exercised. Derived here rather than transcribed anywhere else, so a matrix
 * edit cannot leave a stale allowlist behind.
 *
 * Human roles get `[]`: `decide` refuses a policy grant on a human principal
 * outright (`policy_gated_not_implemented`), so a human never gains scopes.
 */
export function grantableScopes(role) {
  const r = normalizeRole(role);
  if (!r || !MACHINE_ROLES.includes(r)) return [];
  return PERMISSIONS.filter((p) => PERMISSION_MATRIX[p][r] === "P");
}

/** Every permission a role holds unconditionally (`Y`/`O`). For docs and UI. */
export function unconditionalPermissionsForRole(role) {
  const r = normalizeRole(role);
  if (!r) return [];
  return PERMISSIONS.filter((p) => {
    const cell = PERMISSION_MATRIX[p][r];
    return cell === "Y" || (cell === "O" && r === "owner");
  });
}
