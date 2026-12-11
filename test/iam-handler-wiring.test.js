/**
 * IAM wiring — the permission check is actually reached by the handlers, and
 * the gates they compose behave the way the matrix says.
 *
 * Handlers are Deno functions, so the source-level assertions here check that
 * the enforcement point exists; the behavioural assertions re-run each
 * handler's composed gate (row ACL AND role check) exactly as it is written.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  can,
  sessionPrincipal,
  serviceAccountPrincipal,
  canMutateMission,
  canReadMission,
  isWorkspaceMember,
} from "../base44/shared/access.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = (fn) => readFileSync(join(root, "base44/functions", fn, "entry.js"), "utf8");

const OWNER = "founder@acme.test";
const TEAMMATE = "dev@acme.test";
const AUDITOR = "auditor@acme.test";
const STRANGER = "eve@evil.test";

function acme(extra = {}) {
  return {
    id: "ws-acme",
    owner_email: OWNER,
    member_emails: [OWNER, TEAMMATE, AUDITOR],
    acl_epoch: 2,
    role_assignments: [{ email: AUDITOR, role: "auditor" }],
    ...extra,
  };
}

function mission(extra = {}) {
  return {
    id: "m-1",
    workspace_id: "ws-acme",
    owner_email: OWNER,
    workspace_member_emails: [OWNER, TEAMMATE, AUDITOR],
    acl_epoch: 2,
    ...extra,
  };
}

/* --- gates, transcribed from the handlers ------------------------------- */

/** answer/entry.js */
function answerGate(user, m, ws) {
  if (!user) return 401;
  const allowed = user.role === "admin" || (
    canMutateMission(m, user.email, ws)
    && (!ws || can(sessionPrincipal(user, ws), "mission:answer", { workspace: ws, resource: m }))
  );
  return allowed ? 200 : 403;
}

/** verify/entry.js */
function verifyGate(user, m, ws) {
  if (!user?.email) return 401;
  if (m.workspace_id && !ws && user.role !== "admin") return 403;
  if (!canMutateMission(m, user.email, ws) && user.role !== "admin") return 403;
  if (ws && user.role !== "admin"
    && !can(sessionPrincipal(user, ws), "mission:answer", { workspace: ws, resource: m })) return 403;
  return 200;
}

/** audit/entry.js */
function auditGate(user, m, ws) {
  if (!user?.email) return 401;
  if (m?.workspace_id && !ws && user.role !== "admin") return 404;
  const roleGateOk = m?.is_public || !ws
    || can(sessionPrincipal(user, ws), "mission:read", { workspace: ws, resource: m });
  const allowed = user.role === "admin" || (canReadMission(m, user.email, ws) && roleGateOk);
  return allowed ? 200 : 404;
}

/** chat/entry.js */
function chatGate(user, ws) {
  if (!ws || !isWorkspaceMember(ws, user.email)) return 404;
  if (user.role !== "admin" && !can(sessionPrincipal(user, ws), "mission:enqueue", { workspace: ws })) return 403;
  return 200;
}

/** billing/entry.js */
const BILLING_PERMISSION = {
  status: "billing:view_usage",
  // Reads what was metered against what was verified. Changes nothing, so it
  // sits with `status`; the rows it cites are additionally reader-filtered
  // inside `loadBillingRows`.
  reconciliation: "billing:view_usage",
  create_checkout: "billing:manage",
  confirm_checkout: "billing:manage",
  activate_pro: "billing:manage",
};
function billingGate(user, ws, action) {
  if (!ws) return 404;
  if (!isWorkspaceMember(ws, user.email)) return 403;
  const needed = BILLING_PERMISSION[action];
  if (needed && !can(sessionPrincipal(user, ws), needed, { workspace: ws })) return 403;
  return 200;
}

/* --- source-level: the enforcement point exists ------------------------- */

describe("IAM wiring — handlers import and call the permission check", () => {
  const wired = {
    answer: ["mission:answer"],
    verify: ["mission:answer"],
    audit: ["mission:read"],
    advance: ["mission:"],
    chat: ["mission:enqueue"],
    billing: ["billing:view_usage", "billing:manage"],
    workspace: ["member:manage", "role:assign", "integration:rotate_secrets", "integration:connect", "case:reply", "case:spawn_mission", "mission:enqueue", "audit:read"],
    report: ["mission:enqueue", "mission:claim_lease", "mission:answer", "workspace:read"],
  };

  for (const [fn, permissions] of Object.entries(wired)) {
    it(`${fn}/entry.js enforces ${permissions.join(", ")}`, () => {
      const body = src(fn);
      assert.match(body, /from "\.\/shared\/access\.js"/, "must import the access module");
      assert.match(body, /\bcan\(/, "must call the authoritative permission check");
      for (const p of permissions) {
        assert.ok(body.includes(`"${p}`), `${fn} should gate on ${p}`);
      }
    });
  }

  /**
   * Membership is not a permission. `set_founder_priorities` proved the two get
   * confused: it checked `isMember` and stopped there, so a read-only auditor
   * could write the standing direction the Super Agent reads out of the Brief.
   * The exhaustive form of this claim lives in
   * `test/every-mutating-action-reaches-iam.test.js`; these four are named here
   * because they are the ones that steer the company.
   */
  it("workspace/entry.js gates founder direction on a permission, not on membership", () => {
    const body = src("workspace");
    const heads = [...body.matchAll(/^ {4}if \(action === "([a-z_]+)"/gm)];
    const blockFor = (name) => {
      const i = heads.findIndex((h) => h[1] === name);
      assert.ok(i >= 0, `handler not found, re-point this test: ${name}`);
      const end = i + 1 < heads.length ? heads[i + 1].index : body.length;
      return body.slice(heads[i].index, end);
    };
    for (const action of ["set_founder_priorities", "founder_instruct", "create_objective", "cancel_objective", "clarify_objective"]) {
      const block = blockFor(action);
      assert.match(block, /!isMember\(ws, email\)/, `${action} must keep the row ACL`);
      assert.match(
        block,
        /if \(!iam\("mission:enqueue", ws\)\) return forbidden\(\);/,
        `${action} must AND the row ACL with the role check`,
      );
    }
  });

  it("no handler implements SSO, OIDC, SAML or SCIM", () => {
    for (const fn of Object.keys(wired)) {
      const body = src(fn);
      assert.doesNotMatch(body, /\b(oidc|saml|scim|sso)\b/i, `${fn} must not fake federated identity`);
    }
    const access = readFileSync(join(root, "base44/shared/access.js"), "utf8");
    // Named only in the comment that says they are deliberately absent.
    assert.doesNotMatch(access, /function\s+\w*(oidc|saml|scim|sso)/i);
  });

  it("the role is never read out of a request body or header", () => {
    const access = readFileSync(join(root, "base44/shared/access.js"), "utf8");
    assert.doesNotMatch(access, /body\.role/);
    assert.doesNotMatch(access, /headers\.get/);
    for (const fn of ["answer", "verify", "audit", "chat", "billing"]) {
      assert.doesNotMatch(src(fn), /can\([^)]*body\.role/);
    }
  });
});

/* --- behavioural: composed gates --------------------------------------- */

describe("IAM wiring — composed handler gates", () => {
  it("owner and unassigned teammate answer exactly as they do today", () => {
    const ws = acme({ role_assignments: undefined });
    const m = mission();
    assert.equal(answerGate({ email: OWNER }, m, ws), 200);
    assert.equal(answerGate({ email: TEAMMATE }, m, ws), 200);
    assert.equal(answerGate({ email: STRANGER }, m, ws), 403);
    assert.equal(verifyGate({ email: TEAMMATE }, m, ws), 200);
    assert.equal(auditGate({ email: TEAMMATE }, m, ws), 200);
    assert.equal(chatGate({ email: TEAMMATE }, ws), 200);
    assert.equal(billingGate({ email: TEAMMATE }, ws, "status"), 200);
    assert.equal(billingGate({ email: TEAMMATE }, ws, "create_checkout"), 403);
    assert.equal(billingGate({ email: OWNER }, ws, "create_checkout"), 200);
  });

  it("an auditor on the mission ACL can read the ledger and cannot answer it", () => {
    const ws = acme();
    const m = mission();
    assert.equal(auditGate({ email: AUDITOR }, m, ws), 200, "auditor reads");
    assert.equal(answerGate({ email: AUDITOR }, m, ws), 403, "auditor must not answer");
    assert.equal(verifyGate({ email: AUDITOR }, m, ws), 403, "auditor must not verify");
    assert.equal(chatGate({ email: AUDITOR }, ws), 403, "auditor must not start missions");
    assert.equal(billingGate({ email: AUDITOR }, ws, "status"), 200, "auditor sees usage");
    assert.equal(billingGate({ email: AUDITOR }, ws, "activate_pro"), 403);
  });

  it("an explicitly assigned member is narrower than a legacy member", () => {
    const ws = acme({ role_assignments: [{ email: TEAMMATE, role: "member" }] });
    const m = mission();
    assert.equal(auditGate({ email: TEAMMATE }, m, ws), 200, "member still reads");
    assert.equal(answerGate({ email: TEAMMATE }, m, ws), 403, "Member's row is policy-gated");
    assert.equal(chatGate({ email: TEAMMATE }, ws), 403);
    assert.equal(billingGate({ email: TEAMMATE }, ws, "status"), 403);
  });

  it("a public mission stays publicly readable and privately writable", () => {
    const ws = acme();
    const exhibit = mission({ is_public: true });
    assert.equal(auditGate({ email: STRANGER }, exhibit, ws), 200, "exhibits stay open");
    assert.equal(answerGate({ email: STRANGER }, exhibit, ws), 403);
    assert.equal(verifyGate({ email: STRANGER }, exhibit, ws), 403);
  });

  it("the platform Base44 admin stays outside the tenant matrix", () => {
    const ws = acme();
    const m = mission();
    const platformAdmin = { email: "staff@sessiontwin.ai", role: "admin" };
    assert.equal(answerGate(platformAdmin, m, ws), 200);
    assert.equal(verifyGate(platformAdmin, m, ws), 200);
    assert.equal(auditGate(platformAdmin, m, ws), 200);
  });

  it("legacy unscoped missions keep the row ACL as their only gate", () => {
    const legacy = { id: "m-old", owner_email: OWNER, workspace_member_emails: [OWNER, TEAMMATE] };
    assert.equal(answerGate({ email: TEAMMATE }, legacy, null), 200);
    assert.equal(auditGate({ email: TEAMMATE }, legacy, null), 200);
    assert.equal(answerGate({ email: STRANGER }, legacy, null), 403);
  });

  it("a removed teammate is denied by the role gate as well as the row ACL", () => {
    const after = acme({ member_emails: [OWNER, AUDITOR], acl_epoch: 3 });
    const staleMission = mission({ workspace_member_emails: [OWNER, TEAMMATE, AUDITOR], acl_epoch: 2 });
    assert.equal(answerGate({ email: TEAMMATE }, staleMission, after), 403);
    assert.equal(auditGate({ email: TEAMMATE }, staleMission, after), 404);
    assert.equal(chatGate({ email: TEAMMATE }, after), 404);
  });

  it("the CLI service account reaches the machine paths and no human ones", () => {
    const ws = acme();
    const svc = serviceAccountPrincipal(ws);
    const m = mission({ kind: "machine_queue" });
    // report/entry.js: status, claim, step/close.
    assert.equal(can(svc, "workspace:read", { workspace: ws }), true);
    assert.equal(can(svc, "mission:claim_lease", { workspace: ws, claim_verified: true }), true);
    assert.equal(can(svc, "mission:answer", { workspace: ws, resource: m, claim_verified: true }), true);
    // …and the workspace handler's human-only actions stay shut.
    assert.equal(can(svc, "member:manage", { workspace: ws }), false);
    assert.equal(can(svc, "role:assign", { workspace: ws }), false);
    assert.equal(can(svc, "integration:rotate_secrets", { workspace: ws }), false);
  });

  it("release: a CLI token may drop its own lease, never a foreign one", () => {
    const ws = acme();
    const svc = serviceAccountPrincipal(ws);
    // report/entry.js mints CLI missions with owner_email = the token's workspace owner.
    const ours = mission({ source: "cli", kind: "machine_queue", owner_email: OWNER });
    const foreign = mission({ id: "m-2", source: "cli", owner_email: STRANGER, agent_id: "a-9" });
    assert.equal(
      can(svc, "mission:abort_lease", { workspace: ws, resource: ours, claim_verified: true }),
      true,
    );
    assert.equal(
      can(svc, "mission:abort_lease", { workspace: ws, resource: foreign, claim_verified: true }),
      false,
      "the `own` cell is not satisfied by holding any token for the tenant",
    );
    assert.equal(
      can(svc, "mission:abort_lease", { workspace: ws, claim_verified: true }),
      false,
      "no resource means no ownership proof — the handler must pass the mission",
    );
  });

  it("report/entry.js proves ownership with the mission, not with the token alone", () => {
    const body = src("report");
    assert.match(
      body,
      /mission:abort_lease"[\s\S]{0,200}resource: mission/,
      "the abort_lease gate must receive the mission as its resource",
    );
  });
});
