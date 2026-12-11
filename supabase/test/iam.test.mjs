/**
 * Edge IAM unit + wiring tests (Node) — imports `_shared/iam.ts`.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

const iam = await import(pathToFileURL(join(ROOT, "functions/_shared/iam.ts")).href);
const {
  OWNER_ONLY_WORKSPACE_ACTIONS,
  CLI_TOKEN_OWNER_ACTIONS,
  CLI_TOKEN_SCOPES,
  requireOwnerMutation,
  requireScope,
} = iam;

const OWNER_ONLY = new Set(OWNER_ONLY_WORKSPACE_ACTIONS);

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

describe("supabase iam — member deny", () => {
  it("JWT member is refused on hire / instruct / chat_append / start_machine", () => {
    const auth = authFixture();
    for (const action of OWNER_ONLY) {
      const r = requireOwnerMutation(auth, action);
      assert.equal(r.ok, false);
      assert.equal(r.status, 403);
      assert.equal(r.reason, "owner_only");
      assert.match(r.error, /owner only/);
    }
  });

  it("JWT owner is allowed on owner-only actions", () => {
    const auth = authFixture({ email: "owner@example.com" });
    for (const action of OWNER_ONLY) {
      assert.equal(requireOwnerMutation(auth, action).ok, true);
    }
  });

  /* This test used to read "CLI token (machine) is allowed" and asserted
   * `hire_agent` ok for cli_token — pinning the posture decision #7 reversed.
   * The direction of the change is deny-only. */
  it("CLI token (machine) is NOT the founder — refused on hire / invite / pair / revoke", () => {
    const auth = authFixture({ mode: "cli_token", email: "owner@example.com" });
    for (const action of ["hire_agent", "invite", "create_device_pair", "revoke_cli_token", "skill_create", "register_repo"]) {
      const r = requireOwnerMutation(auth, action);
      assert.equal(r.ok, false, action);
      assert.equal(r.status, 403, action);
      assert.equal(r.reason, "owner_only", action);
      assert.match(r.error, /cli_token/, "the refusal names the mode");
    }
  });

  it("CLI token keeps exactly the two owner-only doors morning uses", () => {
    const auth = authFixture({ mode: "cli_token", email: "owner@example.com" });
    assert.deepEqual([...CLI_TOKEN_OWNER_ACTIONS].sort(), ["advance", "start_machine_mission"]);
    for (const action of CLI_TOKEN_OWNER_ACTIONS) {
      assert.equal(requireOwnerMutation(auth, action).ok, true, action);
    }
  });

  it("read actions are not owner-gated", () => {
    const auth = authFixture();
    assert.equal(requireOwnerMutation(auth, "os").ok, true);
    assert.equal(requireOwnerMutation(auth, "employee_chat_list").ok, true);
  });
});

describe("supabase iam — service token scope deny", () => {
  it("service token without mission:enqueue is refused on owner mutations", () => {
    const auth = authFixture({
      mode: "service_token",
      email: "owner@example.com",
      scopes: ["workspace:read"],
    });
    const r = requireOwnerMutation(auth, "start_machine_mission");
    assert.equal(r.ok, false);
    assert.equal(r.status, 403);
    assert.equal(r.reason, "scope_not_granted");
    assert.match(r.error, /missing scope mission:enqueue/);
  });

  it("service token with empty scopes fails closed", () => {
    const auth = authFixture({
      mode: "service_token",
      email: "owner@example.com",
      scopes: [],
    });
    assert.equal(requireOwnerMutation(auth, "hire_agent").ok, false);
  });

  it("service token with mission:enqueue can enqueue, not hire or invite", () => {
    const auth = authFixture({
      mode: "service_token",
      email: "owner@example.com",
      scopes: ["mission:enqueue", "workspace:read"],
    });
    assert.equal(requireOwnerMutation(auth, "start_machine_mission").ok, true);
    assert.equal(requireOwnerMutation(auth, "advance").ok, true);
    assert.equal(requireOwnerMutation(auth, "founder_instruct").ok, true);
    for (const action of ["hire_agent", "invite_signup", "create_device_pair", "create_policy"]) {
      const r = requireOwnerMutation(auth, action);
      assert.equal(r.ok, false, action);
      assert.equal(r.reason, "service_action_denied");
    }
  });

  it("requireScope alone denies missing claim scope", () => {
    const auth = authFixture({
      mode: "service_token",
      scopes: ["mission:enqueue"],
    });
    const r = requireScope(auth, "mission:claim_lease");
    assert.equal(r.ok, false);
    assert.equal(r.reason, "scope_not_granted");
  });

  it("CLI token scopes are the fixed set, fail closed, and ignore anything on the auth object", () => {
    const auth = authFixture({ mode: "cli_token", email: "owner@example.com", scopes: ["billing:manage"] });
    for (const scope of CLI_TOKEN_SCOPES) assert.equal(requireScope(auth, scope).ok, true, scope);
    for (const scope of ["billing:manage", "integration:use", "case:reply", "not-a-scope"]) {
      const r = requireScope(auth, scope);
      assert.equal(r.ok, false, scope);
      assert.equal(r.reason, "scope_not_granted", scope);
    }
  });
});

describe("supabase iam — source wiring", () => {
  it("iam.ts exports owner + scope + machine helpers", () => {
    const src = read("functions/_shared/iam.ts");
    assert.match(src, /export function requireOwner/);
    assert.match(src, /export function requireScope/);
    assert.match(src, /export function requireOwnerMutation/);
    assert.match(src, /export function requireMachineCredential/);
    assert.match(src, /OWNER_ONLY_WORKSPACE_ACTIONS/);
    assert.match(src, /SERVICE_TOKEN_OWNER_ACTIONS/);
    assert.match(src, /CLI_TOKEN_SCOPES/);
    assert.match(src, /CLI_TOKEN_OWNER_ACTIONS/);
    assert.match(src, /service_action_denied/);
    assert.match(src, /mission:enqueue/);
  });

  it("auth.ts documents scopes for IAM and exports isAuthOk", () => {
    const src = read("functions/_shared/auth.ts");
    assert.match(src, /scopes\?: string\[]/);
    assert.match(src, /export function isAuthOk/);
    assert.match(src, /enforced by `_shared\/iam\.ts`/);
  });

  it("workspace gates owner mutations + doneWhenGate on enqueue", () => {
    const src = read("functions/workspace/index.ts");
    assert.match(src, /from "\.\.\/_shared\/iam\.ts"/);
    assert.match(src, /from "\.\.\/_shared\/done-when\.ts"/);
    assert.match(src, /requireOwnerMutation\(auth, action, workspace\)/);
    assert.match(src, /doneWhenGate/);
    for (const action of OWNER_ONLY) {
      assert.match(src, new RegExp(`action === "${action}"`));
    }
    assert.doesNotMatch(src, /requireOwnerMutation\(auth, "advance"/);
    assert.doesNotMatch(src, /requireOwnerMutation\(auth, "os"/);
  });

  it("report forbids JWT machine mutations and enforces machine credential", () => {
    const src = read("functions/report/index.ts");
    assert.match(src, /forbidUserJwtMachineMutation/);
    assert.match(src, /requireMachineCredential/);
    assert.match(src, /requireScope/);
    assert.match(src, /doneWhenGate/);
    assert.match(src, /claim_token: claimTok/);
    assert.match(src, /claim lease lost — reclaim before writing steps/);
    assert.match(src, /refuseBlockedExecutor/);
    assert.match(src, /WorkerClaimedVerdict/);
  });
});

/*
 * QA-36: IAM mutation survivors. Each guard below could be deleted, or each
 * comparison loosened, with every IAM suite green. The observable is the gate's
 * own verdict: `ok` and `reason`.
 */
describe("supabase iam — the checks that could cease to exist (QA-36)", () => {
  const ALL_SCOPES = [...iam.KNOWN_SCOPES];

  it("an empty email is never the owner of an ownerless row (\"\" === \"\" is not ownership)", () => {
    // A user_jwt with no email (phone / anonymous sign-in) against a row with no owner_email.
    assert.equal(iam.isWorkspaceOwner({ owner_email: "" }, ""), false);
    assert.equal(iam.isWorkspaceOwner({ owner_email: null }, undefined), false);
    assert.equal(iam.isWorkspaceOwner({}, "   "), false);
    const nobody = { mode: "user_jwt", email: "", workspace: { id: "ws-1", owner_email: null } };
    const r = iam.requireOwner(nobody, "invite");
    assert.equal(r.ok, false, "an emailless session passed the owner gate of an ownerless company");
    assert.equal(r.reason, "owner_only");
  });

  it("no workspace row is no owner — the gate does not pass for want of a row", () => {
    const member = { mode: "user_jwt", email: "member@example.com", workspace: undefined };
    for (const ws of [undefined, null]) {
      const r = iam.requireOwner(member, "invite", ws);
      assert.equal(r.ok, false, `requireOwner passed with workspace ${String(ws)}`);
      assert.equal(r.reason, "owner_only");
    }
  });

  it("owner matching is case- and whitespace-insensitive in both directions (CONTROL: the owner is not locked out)", () => {
    const row = { id: "ws-1", owner_email: "  Founder@Example.com " };
    assert.equal(iam.isWorkspaceOwner(row, "founder@example.com"), true);
    assert.equal(iam.requireOwner({ mode: "user_jwt", email: "founder@example.com", workspace: row }, "invite").ok, true);
  });

  it("a principal of no known mode holds no scope and is no machine, whatever it carries", () => {
    // A doctored or future auth object. Healthy: bad_mode / jwt_forbidden_for_machine.
    for (const mode of ["none", "anon", "", undefined, "CLI_TOKEN"]) {
      const forged = { mode, email: null, scopes: ALL_SCOPES, workspace: { id: "ws-1" } };
      const s = iam.requireScope(forged, "mission:enqueue");
      assert.equal(s.ok, false, `mode ${JSON.stringify(mode)} carrying every scope passed requireScope`);
      assert.equal(s.reason, "bad_mode");
      const m = iam.requireMachineCredential(forged);
      assert.equal(m.ok, false, `mode ${JSON.stringify(mode)} passed requireMachineCredential`);
      assert.equal(m.reason, "jwt_forbidden_for_machine");
    }
  });
});
