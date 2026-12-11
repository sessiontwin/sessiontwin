/**
 * P0-A · the programmatic door for a machine principal.
 *
 * Before this, `functions/workspace` — the function behind every founder-facing
 * action — did `base44.auth.me()` and 401'd without a browser session. A Super
 * Agent could only operate the Company OS by pretending to be a person. The
 * door added here is a scoped, tenant-bound, expiring, revocable credential,
 * and this file is the adversary's half of it.
 *
 * The rule these tests exist to hold: the credential can read the company, ask
 * for a mission, and watch it finish. It cannot invite anyone, change a role,
 * touch billing, rotate a secret, mint another token, widen its own scopes, or
 * be used in a tenant it was not minted for. Not "does not today" — cannot.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { reset, createClient } from "./harness/base44-fake.js";
import {
  can,
  decide,
  grantableScopes,
  serviceAccountPrincipal,
  sessionPrincipal,
  PERMISSIONS,
  HUMAN_ONLY_PERMISSIONS,
} from "../base44/shared/access.js";
import { CLI_TOKEN_PREFIX, hashCliToken } from "../base44/shared/cli-token.js";
import {
  DEFAULT_TTL_HOURS,
  MACHINE_ALLOWED_ACTIONS,
  MAX_TTL_HOURS,
  SERVICE_TOKEN_GRANTABLE_SCOPES,
  SERVICE_TOKEN_PREFIX,
  SUPER_AGENT_DEFAULT_SCOPES,
  SERVICE_TOKEN_LIST_CAP,
  bearerFromRequest,
  effectiveTokenStatus,
  expiryFrom,
  hashServiceToken,
  isServiceToken,
  machineAdvanceGate,
  machineHeartbeatGate,
  machineMayRequestAction,
  mintServiceToken,
  publicServiceToken,
  resolveRequestedScopes,
  resolveServiceToken,
  resolveTtlHours,
  sanitizeScopes,
  serviceTokenPrefix,
} from "../base44/shared/service-token.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const WORKSPACE_SRC = readFileSync(join(ROOT, "base44/functions/workspace/entry.js"), "utf8");

/**
 * Slice the handler between two literal anchors.
 *
 * `String.slice(i, -1)` on a missing anchor returns almost the whole file, and
 * an assertion over almost the whole file passes for the wrong reason — which
 * is how a source-shaped test rots into a test of nothing. Renaming `forbidden`
 * to `async forbidden` did exactly that here. Fail loudly instead.
 */
function region(from, to) {
  const start = WORKSPACE_SRC.indexOf(from);
  const end = WORKSPACE_SRC.indexOf(to);
  assert.ok(start >= 0, `anchor not found, re-point this test: ${from}`);
  assert.ok(end > start, `anchor not found or out of order, re-point this test: ${to}`);
  return WORKSPACE_SRC.slice(start, end);
}

/** Executable lines only — a comment explaining a bypass is not the bypass. */
const codeOnly = (s) => s.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");

const OWNER_A = "founder@acme.test";
const OWNER_B = "founder@rival.test";

const wsA = { id: "ws-acme", owner_email: OWNER_A, member_emails: [OWNER_A], acl_epoch: 3 };
const wsB = { id: "ws-rival", owner_email: OWNER_B, member_emails: [OWNER_B], acl_epoch: 1 };

/** A machine principal exactly as `functions/workspace` builds it. */
const machinePrincipal = (ws, scopes = SUPER_AGENT_DEFAULT_SCOPES) =>
  serviceAccountPrincipal(ws, { scopes, email: ws.owner_email });

function sr() {
  reset();
  return createClient().asServiceRole;
}

async function seedToken(store, overrides = {}) {
  const raw = mintServiceToken();
  const row = await store.entities.ServiceAccountToken.create({
    workspace_id: wsA.id,
    name: "super-agent",
    token_hash: await hashServiceToken(raw),
    token_prefix: serviceTokenPrefix(raw),
    scopes: [...SUPER_AGENT_DEFAULT_SCOPES],
    status: "active",
    expires_at: expiryFrom(DEFAULT_TTL_HOURS),
    created_by: OWNER_A,
    use_count: 0,
    ...overrides,
  });
  return { raw, row };
}

/* ── the credential itself ──────────────────────────────────────────────── */

describe("P0-A · the credential is distinct, hashed, and never re-readable", () => {
  it("uses its own prefix so it can never be confused with the workspace CLI token", () => {
    const token = mintServiceToken();
    assert.equal(SERVICE_TOKEN_PREFIX, "stsa_");
    assert.notEqual(SERVICE_TOKEN_PREFIX, CLI_TOKEN_PREFIX);
    assert.ok(token.startsWith("stsa_"));
    assert.ok(!token.startsWith(CLI_TOKEN_PREFIX));
    assert.ok(isServiceToken(token));
    assert.ok(!isServiceToken(`${CLI_TOKEN_PREFIX}abc`));
    assert.ok(!isServiceToken(SERVICE_TOKEN_PREFIX), "a bare prefix is not a token");
  });

  it("hashes in its own domain — the same bytes mean different things to the two token types", async () => {
    const raw = "stsa_same-bytes-both-ways";
    const asService = await hashServiceToken(raw);
    const asCli = await hashCliToken(raw);
    assert.notEqual(asService, asCli);
    assert.match(asService, /^[0-9a-f]{64}$/);
  });

  it("mints unpredictably", () => {
    const seen = new Set(Array.from({ length: 200 }, () => mintServiceToken()));
    assert.equal(seen.size, 200);
  });

  it("the stored row carries the digest and never the secret", async () => {
    const store = sr();
    const { raw, row } = await seedToken(store);
    const serialized = JSON.stringify(row);
    assert.ok(!serialized.includes(raw), "raw token must never reach the row");
    assert.equal(row.token_hash, await hashServiceToken(raw));
    assert.ok(row.token_prefix.length < raw.length);
  });

  it("the public shape never returns the token or its hash again", async () => {
    const store = sr();
    const { raw, row } = await seedToken(store);
    const shown = JSON.stringify(publicServiceToken(row));
    assert.ok(!shown.includes(raw));
    assert.ok(!shown.includes(row.token_hash));
    assert.ok(!/token_hash/.test(shown));
    assert.equal(publicServiceToken(row).scopes.length, SUPER_AGENT_DEFAULT_SCOPES.length);
  });
});

/* ── scopes: derived from the matrix, never wider than it ───────────────── */

describe("P0-A · scopes are derived from the §3 matrix, not hand-listed", () => {
  it("grantable scopes are exactly the P cells of the service_account row", () => {
    const expected = PERMISSIONS.filter((p) => {
      const cell = decide(machinePrincipal(wsA, [p]), p, { workspace: wsA });
      return cell.cell === "P";
    });
    assert.deepEqual([...SERVICE_TOKEN_GRANTABLE_SCOPES], expected);
    assert.deepEqual(grantableScopes("service_account"), expected);
  });

  it("no human role can be granted a scope", () => {
    for (const role of ["owner", "admin", "operator", "member", "auditor"]) {
      assert.deepEqual(grantableScopes(role), [], role);
    }
    assert.deepEqual(grantableScopes("nonsense"), []);
  });

  it("the default is the narrow Super Agent set, not everything grantable", () => {
    assert.deepEqual([...SUPER_AGENT_DEFAULT_SCOPES], ["workspace:read", "mission:read", "mission:enqueue"]);
    assert.ok(SUPER_AGENT_DEFAULT_SCOPES.length < SERVICE_TOKEN_GRANTABLE_SCOPES.length);
    assert.deepEqual(resolveRequestedScopes(undefined), { ok: true, scopes: [...SUPER_AGENT_DEFAULT_SCOPES] });
  });

  it("an ungrantable scope is REFUSED at mint, not silently dropped", () => {
    for (const evil of ["role:assign", "member:manage", "billing:manage", "integration:rotate_secrets", "*", "admin"]) {
      const out = resolveRequestedScopes(["mission:read", evil]);
      assert.equal(out.ok, false, evil);
      assert.ok(out.error.includes(evil), out.error);
    }
    assert.equal(resolveRequestedScopes([]).ok, false, "an empty scope list is not a credential");
    assert.equal(resolveRequestedScopes("workspace:read").ok, false, "scopes must be an array");
  });

  it("a hand-edited row cannot widen a live token — scopes are re-sanitized on resolve", async () => {
    const store = sr();
    const { raw } = await seedToken(store, { scopes: ["workspace:read", "role:assign", "billing:manage"] });
    const resolved = await resolveServiceToken(store, raw);
    assert.equal(resolved.ok, true);
    assert.deepEqual(resolved.scopes, ["workspace:read"]);
    assert.deepEqual(sanitizeScopes(["role:assign"]).scopes, []);
  });

  it("a scope the token does not carry is denied", () => {
    const readOnly = machinePrincipal(wsA, ["mission:read"]);
    assert.equal(can(readOnly, "mission:read", { workspace: wsA }), true);
    assert.equal(can(readOnly, "workspace:read", { workspace: wsA }), false);
    assert.equal(can(readOnly, "mission:enqueue", { workspace: wsA }), false);
    assert.equal(decide(readOnly, "mission:enqueue", { workspace: wsA }).reason, "scope_not_granted");
  });

  it("a token with no scopes at all authorizes nothing", () => {
    const empty = machinePrincipal(wsA, []);
    for (const p of SERVICE_TOKEN_GRANTABLE_SCOPES) {
      assert.equal(can(empty, p, { workspace: wsA }), false, p);
    }
  });
});

/* ── the escalation cases ───────────────────────────────────────────────── */

describe("P0-A · a machine credential cannot escalate", () => {
  it("cannot mint another token, manage members, assign roles, or touch billing — at any scope", () => {
    // Give it EVERYTHING that is issuable, plus the forbidden permissions
    // themselves smuggled into the scope array. The matrix still refuses.
    const overreach = machinePrincipal(wsA, [
      ...SERVICE_TOKEN_GRANTABLE_SCOPES,
      ...HUMAN_ONLY_PERMISSIONS,
    ]);
    for (const permission of HUMAN_ONLY_PERMISSIONS) {
      const verdict = decide(overreach, permission, { workspace: wsA });
      assert.equal(verdict.allowed, false, `${permission} must be denied`);
      assert.equal(verdict.reason, "denied_by_matrix", permission);
    }
  });

  it("cannot transfer or delete the workspace even as the owner's email", () => {
    const asOwnerEmail = serviceAccountPrincipal(wsA, {
      scopes: SERVICE_TOKEN_GRANTABLE_SCOPES,
      email: OWNER_A,
    });
    assert.equal(asOwnerEmail.role, "service_account", "the credential's kind names the role, not the email");
    assert.equal(can(asOwnerEmail, "workspace:transfer_or_delete", { workspace: wsA }), false);
    assert.equal(can(asOwnerEmail, "role:assign", { workspace: wsA }), false);
    assert.equal(can(asOwnerEmail, "integration:rotate_secrets", { workspace: wsA }), false);
  });

  it("`integration:rotate_secrets` — the mint/revoke gate — is N for service_account", () => {
    assert.equal(
      decide(machinePrincipal(wsA, SERVICE_TOKEN_GRANTABLE_SCOPES), "integration:rotate_secrets", { workspace: wsA }).cell,
      "N",
    );
  });

  it("a human still never gains scopes from anywhere", () => {
    // A Member's `case:read` cell is `P` — the only kind of cell a scope can
    // satisfy. Hand that human every grantable scope anyway: `decide` refuses a
    // policy grant on a human principal outright.
    const wsWithMember = {
      ...wsA,
      member_emails: [OWNER_A, "dev@acme.test"],
      role_assignments: [{ email: "dev@acme.test", role: "member" }],
    };
    const human = {
      ...sessionPrincipal({ email: "dev@acme.test" }, wsWithMember),
      scopes: SERVICE_TOKEN_GRANTABLE_SCOPES,
    };
    assert.equal(decide(human, "case:read", { workspace: wsWithMember }).cell, "P");
    assert.equal(decide(human, "case:read", { workspace: wsWithMember }).reason, "policy_gated_not_implemented");
  });
});

/* ── tenant binding — the highest-value one ─────────────────────────────── */

describe("P0-A · a token is bound to exactly one tenant", () => {
  it("workspace A's principal is refused against workspace B", () => {
    const a = machinePrincipal(wsA);
    for (const permission of SUPER_AGENT_DEFAULT_SCOPES) {
      const verdict = decide(a, permission, { workspace: wsB });
      assert.equal(verdict.allowed, false, permission);
      assert.equal(verdict.reason, "cross_tenant_principal", permission);
    }
  });

  it("and cannot reach a resource belonging to another tenant", () => {
    const a = machinePrincipal(wsA);
    const foreignMission = { id: "m-b", workspace_id: wsB.id, owner_email: OWNER_B };
    assert.equal(
      decide(a, "mission:read", { workspace: wsA, resource: foreignMission }).reason,
      "cross_tenant_resource",
    );
  });

  it("the row is the authority on the tenant — resolve never reads it from the caller", async () => {
    const store = sr();
    const { raw, row } = await seedToken(store);
    const resolved = await resolveServiceToken(store, raw);
    assert.equal(resolved.ok, true);
    assert.equal(resolved.token.workspace_id, wsA.id);
    assert.equal(row.workspace_id, wsA.id);
    // `resolveServiceToken(sr, raw, opts)` takes no workspace argument at all —
    // there is no parameter through which a caller could name a tenant.
    assert.equal(resolveServiceToken.length, 2);
    assert.ok(!/workspace/i.test(resolveServiceToken.toString().split("\n")[0]));
  });

  it("a token with no workspace binding is refused outright", async () => {
    const store = sr();
    const { raw } = await seedToken(store, { workspace_id: null });
    assert.deepEqual(await resolveServiceToken(store, raw), { ok: false, reason: "unbound_token" });
  });
});

/* ── lifetime and revocation ────────────────────────────────────────────── */

describe("P0-A · short-lived and revocable", () => {
  it("defaults to hours and refuses a month", () => {
    assert.equal(DEFAULT_TTL_HOURS, 12);
    assert.equal(MAX_TTL_HOURS, 168);
    assert.deepEqual(resolveTtlHours(undefined), { ok: true, hours: 12 });
    assert.deepEqual(resolveTtlHours(24), { ok: true, hours: 24 });
    assert.equal(resolveTtlHours(24 * 90).ok, false, "90 days must be refused");
    assert.equal(resolveTtlHours(0).ok, false);
    assert.equal(resolveTtlHours(-1).ok, false);
    assert.equal(resolveTtlHours("forever").ok, false);
    assert.equal(resolveTtlHours(Infinity).ok, false);
  });

  it("an expired token is refused", async () => {
    const store = sr();
    const { raw } = await seedToken(store, { expires_at: expiryFrom(-1) });
    assert.deepEqual(await resolveServiceToken(store, raw), { ok: false, reason: "expired" });
  });

  it("a token that expires one millisecond from now works, and then does not", async () => {
    const store = sr();
    const at = new Date();
    const { raw } = await seedToken(store, { expires_at: new Date(at.getTime() + 1).toISOString() });
    assert.equal((await resolveServiceToken(store, raw, { now: at })).ok, true);
    assert.equal((await resolveServiceToken(store, raw, { now: new Date(at.getTime() + 2) })).ok, false);
  });

  it("a token with no parseable expiry fails closed rather than living forever", async () => {
    const store = sr();
    for (const bad of [null, "", "whenever"]) {
      const { raw } = await seedToken(store, { expires_at: bad });
      assert.deepEqual(await resolveServiceToken(store, raw), { ok: false, reason: "no_expiry" }, String(bad));
    }
  });

  it("a revoked token is refused — by its status, even if the digest survives", async () => {
    const store = sr();
    const { raw } = await seedToken(store, { status: "revoked", revoked_at: new Date().toISOString() });
    assert.deepEqual(await resolveServiceToken(store, raw), { ok: false, reason: "revoked" });
  });

  it("…and revoke also drops the digest, so the lookup itself stops matching", async () => {
    const store = sr();
    const { raw, row } = await seedToken(store);
    assert.equal((await resolveServiceToken(store, raw)).ok, true);
    await store.entities.ServiceAccountToken.update(row.id, {
      status: "revoked",
      revoked_at: new Date().toISOString(),
      token_hash: null,
    });
    assert.deepEqual(await resolveServiceToken(store, raw), { ok: false, reason: "unknown_token" });
  });

  it("an unknown, malformed, or workspace-CLI token is not a service token", async () => {
    const store = sr();
    await seedToken(store);
    assert.deepEqual(await resolveServiceToken(store, "stsa_deadbeef"), { ok: false, reason: "unknown_token" });
    assert.deepEqual(await resolveServiceToken(store, "stwin_deadbeef"), { ok: false, reason: "not_a_service_token" });
    for (const junk of [null, undefined, "", "Bearer", 42, {}]) {
      assert.equal((await resolveServiceToken(store, junk)).reason, "not_a_service_token", String(junk));
    }
  });
});

/* ── the credential arrives in the header, never the body ───────────────── */

describe("P0-A · header-only, mirroring report/entry.js resolveAuth", () => {
  const withHeaders = (h) => new Request("http://fn/workspace", { method: "POST", headers: h });

  it("reads a Bearer token from the Authorization header", () => {
    assert.equal(bearerFromRequest(withHeaders({ authorization: "Bearer stsa_abc" })), "stsa_abc");
    assert.equal(bearerFromRequest(withHeaders({ authorization: "bearer stsa_abc" })), "stsa_abc");
  });

  it("reads nothing from anywhere else", () => {
    assert.equal(bearerFromRequest(withHeaders({ "x-service-token": "stsa_abc" })), null);
    assert.equal(bearerFromRequest(withHeaders({ authorization: "stsa_abc" })), null);
    assert.equal(bearerFromRequest(withHeaders({})), null);
    assert.equal(bearerFromRequest(null), null);
  });

  it("the handler resolves the credential from the header and from nothing else", () => {
    // The only call site, and its only argument, is the header-derived bearer.
    const calls = [...WORKSPACE_SRC.matchAll(/resolveServiceToken\(([^)]*)\)/g)].map((m) => m[1].trim());
    assert.deepEqual(calls, ["sr, bearer"], "the token must come from bearerFromRequest and nowhere else");
    assert.ok(WORKSPACE_SRC.includes("const bearer = bearerFromRequest(req);"));
    assert.deepEqual(
      [...WORKSPACE_SRC.matchAll(/isServiceToken\(([^)]*)\)/g)].map((m) => m[1].trim()),
      ["bearer"],
    );
  });

  it("the machine door reads no credential off the JSON body", () => {
    // SessionTwin's own credentials only. `body.token` / `body.refresh_token`
    // elsewhere in this file are a GitHub PAT and a Gmail refresh token — third
    // party secrets the founder pastes in a form, not an auth path into the OS.
    const door = region("const bearer = bearerFromRequest(req);", "const forbidden = async ()");
    assert.deepEqual(door.match(/body\.\w*(token|bearer|auth)\w*/gi) || [], []);
  });
});

/* ── START NARROW: the action allowlist ─────────────────────────────────── */

describe("P0-A · the action allowlist is enumerated open, never enumerated closed", () => {
  const implementedActions = [...new Set(
    [...WORKSPACE_SRC.matchAll(/action === "([a-z_]+)"/g)].map((m) => m[1]),
  )];

  it("is exactly the four the Super Agent + narrow advance flow need", () => {
    assert.deepEqual([...MACHINE_ALLOWED_ACTIONS], [
      "os",
      "mission_detail",
      "start_machine_mission",
      "advance",
    ]);
  });

  it("every allowlisted action is one the handler actually implements", () => {
    for (const a of MACHINE_ALLOWED_ACTIONS) {
      assert.ok(implementedActions.includes(a), `${a} is allowlisted but not implemented`);
    }
  });

  it("every other action of the workspace API is closed to a machine", () => {
    const open = implementedActions.filter((a) => machineMayRequestAction(a));
    assert.deepEqual(open.sort(), [...MACHINE_ALLOWED_ACTIONS].sort());
    // Named explicitly because these are the ones that would hurt.
    for (const a of [
      "invite", "remove_member", "assign_role", "create_cli_token", "revoke_cli_token",
      "revoke_connection", "connect_github", "connect_gmail", "hire_agent", "create",
      "list", "get", "brief", "founder_instruct", "set_founder_priorities",
      "employee_chat_list", "employee_chat_append", "employee_chat_effect",
      "create_service_token", "list_service_tokens", "revoke_service_token",
    ]) {
      assert.equal(machineMayRequestAction(a), false, `${a} must be closed to a machine principal`);
    }
  });

  it("refuses an unknown, absent, or oddly-typed action", () => {
    for (const a of ["", null, undefined, "OS", " os", "os ", 42, {}, ["os"]]) {
      assert.equal(machineMayRequestAction(a), false, JSON.stringify(a));
    }
  });

  it("`brief` is closed even though it shares a handler with `os`", () => {
    // The two are one `if` in the handler. Allowlisting the pair by accident is
    // exactly the drift START NARROW is meant to prevent.
    assert.ok(WORKSPACE_SRC.includes('action === "os" || action === "brief"'));
    assert.equal(machineMayRequestAction("brief"), false);
  });
});

/* ── the wiring, as written in the handler ──────────────────────────────── */

describe("P0-A · the handler's own gate", () => {
  /**
   * `functions/workspace`'s `iam` closure, transcribed. The behavioural claim
   * is that the machine branch RETURNS before the platform-admin bypass, so
   * `user.role === "admin"` is unreachable for a machine principal.
   */
  const iam = (machine, user, permission, ws, resource = null) => {
    if (machine) {
      return can(
        serviceAccountPrincipal(ws, { scopes: machine.scopes, email: ws?.owner_email ?? null }),
        permission,
        { workspace: ws, resource },
      );
    }
    return user.role === "admin"
      || can(sessionPrincipal(user, ws), permission, { workspace: ws, resource });
  };

  it("a machine principal cannot reach the platform-admin bypass", () => {
    const machine = { scopes: [...SUPER_AGENT_DEFAULT_SCOPES] };
    // Even handed a session payload claiming platform staff, the machine branch
    // wins and the matrix decides.
    const staffClaim = { email: OWNER_A, role: "admin" };
    assert.equal(iam(machine, staffClaim, "member:manage", wsA), false);
    assert.equal(iam(machine, staffClaim, "role:assign", wsA), false);
    assert.equal(iam(machine, staffClaim, "billing:manage", wsA), false);
    assert.equal(iam(machine, staffClaim, "integration:rotate_secrets", wsA), false);
    // …while a real human staff session still bypasses, unchanged.
    assert.equal(iam(null, staffClaim, "member:manage", wsA), true);
  });

  it("the machine branch is written before the admin bypass in the source", () => {
    // Comments explain the bypass; only executable lines decide reachability.
    const closure = codeOnly(region(
      "const iam = (permission, ws, resource = null) =>",
      "const forbidden = async ()",
    ));
    assert.ok(closure.includes("if (machine)"), "machine branch missing from iam");
    assert.ok(
      closure.indexOf("if (machine)") < closure.indexOf('user.role === "admin"'),
      "the admin bypass must be unreachable for a machine principal",
    );
  });

  it("the allowlist is checked before dispatch, not inside a handler", () => {
    const firstAction = WORKSPACE_SRC.indexOf('if (action === "ensure")');
    const allowlistCheck = WORKSPACE_SRC.indexOf("machineMayRequestAction(action)");
    assert.ok(allowlistCheck > 0, "allowlist check missing");
    assert.ok(allowlistCheck < firstAction, "allowlist must gate before any action dispatch");
  });

  it("the machine principal is built with the token's scopes, from the live workspace row", () => {
    assert.ok(WORKSPACE_SRC.includes("serviceAccountPrincipal(ws, { scopes: machine.scopes"));
    assert.ok(!/serviceAccountPrincipal\(\s*ws\s*\)/.test(WORKSPACE_SRC),
      "must never build a service principal with the default full legacy scope set");
  });

  it("the three founder-facing gates the Super Agent flow passes are the scopes it holds", () => {
    const p = machinePrincipal(wsA);
    assert.equal(can(p, "workspace:read", { workspace: wsA }), true, "os");
    assert.equal(can(p, "mission:read", { workspace: wsA }), true, "mission_detail");
    assert.equal(can(p, "mission:enqueue", { workspace: wsA }), true, "start_machine_mission");
  });

  it("minting is gated on a permission the machine role can never hold", () => {
    assert.ok(WORKSPACE_SRC.includes('if (action === "create_service_token")'));
    const mintBlock = region('if (action === "create_service_token")', 'if (action === "list_service_tokens")');
    assert.ok(mintBlock.includes('iam("integration:rotate_secrets", ws)'));
    assert.ok(mintBlock.includes('normEmail(ws.owner_email) !== email'));
    assert.equal(can(machinePrincipal(wsA, SERVICE_TOKEN_GRANTABLE_SCOPES), "integration:rotate_secrets", { workspace: wsA }), false);
  });

  it("the entity stores no secret a client could ever read", () => {
    const schema = JSON.parse(readFileSync(join(ROOT, "base44/entities/ServiceAccountToken.json"), "utf8"));
    assert.deepEqual(schema.rls, { create: false, read: false, update: false, delete: false });
    assert.ok(schema.required.includes("expires_at"), "expiry is mandatory in the schema too");
    assert.ok(schema.required.includes("workspace_id"), "tenant binding is mandatory in the schema too");
    assert.ok(!Object.keys(schema.properties).includes("token"), "the raw token is never a column");
    const scopeEnum = schema.properties.scopes.items.enum;
    assert.deepEqual([...scopeEnum].sort(), [...SERVICE_TOKEN_GRANTABLE_SCOPES].sort(),
      "the schema enum must be the matrix's P cells for service_account");
  });

  it("use is recorded on the token row", () => {
    assert.ok(WORKSPACE_SRC.includes("last_used_at"));
    assert.ok(WORKSPACE_SRC.includes("use_count"));
    assert.ok(WORKSPACE_SRC.includes("Delegated by service account"),
      "a machine-created mission must say so in its signed ledger");
  });
});

/* ── what the trail says, vs what actually happened ─────────────────────── *
 *
 * Found by attack, not by reading: a machine call refused by the permission
 * matrix left a trail identical to one that succeeded — same `use_count`
 * increment, same `last_action`, nothing else. A Super Agent doing its job and
 * a stolen narrow-scope token probing for privileges were indistinguishable,
 * and the schema called both "accepted calls".
 */

describe("P0-A · the audit trail distinguishes a refusal from a use", () => {
  it("the 403 path writes the refusal down, and every call site awaits it", () => {
    const block = region("const forbidden = async () =>", "const noteMachineUse");
    assert.ok(block.includes('last_outcome: "refused"'));
    assert.ok(block.includes("if (machine)"), "a human 403 must not touch a token row");
    // Every use is `return forbidden();` inside the async handler, so making it
    // async changed no call site. A caller that does NOT return it drops the
    // promise, and the refusal is never written down.
    const code = codeOnly(WORKSPACE_SRC);
    // Index into the SAME string that is being searched. Slicing a stripped
    // string at an offset from the unstripped one silently skips handlers, and
    // a call-site audit that skips handlers audits nothing — this test only
    // started catching a dropped promise once the offsets agreed.
    const after = code.slice(code.indexOf("const forbidden = async ()") + 1);
    const uses = [...after.matchAll(/(.{9})forbidden\(\)/g)].map((m) => m[1]);
    assert.ok(uses.length >= 36, `expected every gate in the handler, saw ${uses.length}`);
    for (const before of uses) {
      assert.ok(before.endsWith("return "), `forbidden() must be returned, never dropped: "${before}forbidden()"`);
    }
  });

  it("the pre-dispatch write claims a REQUEST, not an authorization", () => {
    const block = region("const noteMachineUse", 'if (action === "ensure")');
    assert.ok(block.includes('last_outcome: "requested"'),
      "the optimistic write must not imply the call was allowed");
  });

  it("the schema declares the outcome field and the states the handler writes", () => {
    const schema = JSON.parse(readFileSync(join(ROOT, "base44/entities/ServiceAccountToken.json"), "utf8"));
    assert.deepEqual(schema.properties.last_outcome.enum, ["requested", "refused", "ok"]);
    // The old text said "Accepted calls", which a refused call also produced.
    assert.ok(!/^Accepted calls\./.test(schema.properties.use_count.description));
    for (const f of ["use_count", "last_action", "last_used_at"]) {
      assert.ok(/refus|authoriz|request/i.test(schema.properties[f].description),
        `${f} must say what it actually counts`);
    }
  });
});

/* ── displayed state must equal enforced state ──────────────────────────── *
 *
 * Also found by attack: `status` is a stored field only revocation writes to,
 * so an expired row kept reporting `active` while `resolveServiceToken` refused
 * it. The founder's credential list showed a dead token as a live one — §38.
 */

describe("P0-A · a token's displayed status is derived, never stale", () => {
  const live = { status: "active", expires_at: expiryFrom(1) };

  it("an expired token is never displayed as active", () => {
    const expired = { ...live, expires_at: expiryFrom(-1) };
    assert.equal(effectiveTokenStatus(expired), "expired");
    assert.equal(publicServiceToken(expired).status, "expired");
    assert.equal(publicServiceToken(expired).usable, false);
    // …and the stored field is still shown, so the two are visibly different
    // things rather than one silently overwriting the other.
    assert.equal(publicServiceToken(expired).stored_status, "active");
  });

  it("agrees with what the resolver actually enforces, in every state", async () => {
    const store = sr();
    const cases = [
      ["active", {}, true],
      ["expired", { expires_at: expiryFrom(-1) }, false],
      ["revoked", { status: "revoked", revoked_at: new Date().toISOString() }, false],
      ["invalid", { expires_at: "whenever" }, false],
    ];
    for (const [expected, overrides, usable] of cases) {
      const { raw, row } = await seedToken(store, overrides);
      assert.equal(effectiveTokenStatus(row), expected, expected);
      assert.equal(publicServiceToken(row).usable, usable, expected);
      // The claim on the screen and the answer at the door are the same answer.
      assert.equal((await resolveServiceToken(store, raw)).ok, usable, expected);
    }
  });

  it("revocation still wins over expiry, and the secret is still never shown", () => {
    const both = { ...live, expires_at: expiryFrom(-1), status: "revoked", revoked_at: "2026-01-01T00:00:00Z" };
    assert.equal(effectiveTokenStatus(both), "revoked");
    assert.equal(publicServiceToken({ ...live, token_hash: "deadbeef" }).token_hash, undefined);
    assert.equal(publicServiceToken(null), null);
  });

  it("the list is capped, and the handler reports when it is short", () => {
    assert.equal(SERVICE_TOKEN_LIST_CAP, 50);
    const block = region('if (action === "list_service_tokens")', 'if (action === "revoke_service_token")');
    // This list is the only way to find an id to revoke. A page that silently
    // stops hides live credentials from the person trying to kill them.
    assert.ok(block.includes("SERVICE_TOKEN_LIST_CAP + 1"), "must read one past the cap to know");
    assert.ok(block.includes("truncated:"), "must say when the list is incomplete");
  });
});

/* ── the two credentials cannot be swapped for one another ──────────────── */

describe("P0-A · no cross-function credential confusion", () => {
  it("`report`'s resolveAuth only ever considers a stwin_ bearer", () => {
    const src = readFileSync(join(ROOT, "base44/functions/report/entry.js"), "utf8");
    const auth = src.slice(src.indexOf("async function resolveAuth"), src.indexOf("Deno.serve"));
    assert.ok(auth.includes("startsWith(CLI_TOKEN_PREFIX)"),
      "report must gate on the CLI prefix, so an stsa_ token falls through to no session");
    assert.ok(!auth.includes("stsa"), "report must know nothing about service-account tokens");
    assert.ok(!/hashServiceToken|resolveServiceToken/.test(src),
      "the machine door is the workspace function's, not report's");
  });

  it("`workspace` never resolves a stwin_ token as a machine credential", () => {
    assert.equal(isServiceToken("stwin_abcdef"), false);
    // Both prefixes are checked with startsWith, so neither can shadow the
    // other by being a prefix of it.
    assert.ok(!SERVICE_TOKEN_PREFIX.startsWith(CLI_TOKEN_PREFIX));
    assert.ok(!CLI_TOKEN_PREFIX.startsWith(SERVICE_TOKEN_PREFIX));
  });

  it("the same raw bytes hash to different digests in the two domains", async () => {
    // Belt and braces: even if a prefix check were bypassed, a CLI token's
    // digest can never be found in the service-account table and vice versa.
    for (const raw of ["stsa_deadbeef", "stwin_deadbeef", ""]) {
      assert.notEqual(await hashServiceToken(raw), await hashCliToken(raw), raw);
    }
  });
});

/* ── machine advance: in-scope yes, mint/cross-tenant no ─────────────────── */

describe("P0-A · machine advance is in-tenant only and cannot mint", () => {
  it("same-tenant enqueue may advance; other tenant is mission-not-found", () => {
    const ok = machineAdvanceGate({
      workspace_id: wsA.id,
      mission: { id: "m-acme", workspace_id: wsA.id },
      scopes: [...SUPER_AGENT_DEFAULT_SCOPES],
    });
    assert.deepEqual(ok, { ok: true, mission_id: "m-acme" });

    const cross = machineAdvanceGate({
      workspace_id: wsA.id,
      mission: { id: "m-rival", workspace_id: wsB.id },
      scopes: [...SUPER_AGENT_DEFAULT_SCOPES],
    });
    assert.equal(cross.ok, false);
    assert.equal(cross.status, 404);
    assert.equal(cross.reason, "cross_tenant");
    assert.equal(cross.error, "mission not found");
  });

  it("a machine cannot mint tokens — create_service_token is off the allowlist", () => {
    assert.equal(machineMayRequestAction("create_service_token"), false);
    assert.equal(machineMayRequestAction("list_service_tokens"), false);
    assert.equal(machineMayRequestAction("revoke_service_token"), false);
    assert.ok(!MACHINE_ALLOWED_ACTIONS.includes("create_service_token"));
  });

  it("heartbeat without enqueue is forbidden; with enqueue is this tenant only", () => {
    const no = machineHeartbeatGate({ workspace_id: wsA.id, scopes: ["workspace:read"] });
    assert.equal(no.ok, false);
    assert.equal(no.status, 403);
    const yes = machineHeartbeatGate({ workspace_id: wsA.id, scopes: [...SUPER_AGENT_DEFAULT_SCOPES] });
    assert.deepEqual(yes, { ok: true, workspace_id: wsA.id, heartbeat: true });
  });
});

