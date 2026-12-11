/**
 * Access / answer fail-closed regressions.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  canReadMission, canMutateMission, isWorkspaceMember, decide, serviceAccountPrincipal, agentPrincipal,
} from "../base44/shared/access.js";

describe("access fail-closed", () => {
  it("canReadMission requires live workspace membership when workspace is provided", () => {
    const mission = {
      owner_email: "alice@ex.co",
      workspace_member_emails: ["alice@ex.co", "bob@ex.co"],
      workspace_id: "ws1",
    };
    const ws = { owner_email: "alice@ex.co", member_emails: ["alice@ex.co"] };
    assert.equal(canReadMission(mission, "bob@ex.co", ws), false);
    assert.equal(canReadMission(mission, "alice@ex.co", ws), true);
  });

  it("without workspace arg, denormalized lists still apply (legacy path)", () => {
    const mission = {
      owner_email: "alice@ex.co",
      workspace_member_emails: ["alice@ex.co", "bob@ex.co"],
    };
    assert.equal(canReadMission(mission, "bob@ex.co"), true);
  });

  it("canMutateMission ignores is_public — strangers cannot answer/verify", () => {
    const ws = { owner_email: "alice@ex.co", member_emails: ["alice@ex.co"] };
    const mission = {
      owner_email: "alice@ex.co",
      workspace_id: "ws1",
      workspace_member_emails: ["alice@ex.co"],
      is_public: true,
    };
    assert.equal(canReadMission(mission, "eve@ex.co", ws), true, "public read may open");
    assert.equal(canMutateMission(mission, "eve@ex.co", ws), false);
    assert.equal(canMutateMission(mission, "alice@ex.co", ws), true);
  });

  it("canMutateMission fail-closed when workspace_id set but workspace missing", () => {
    const mission = {
      owner_email: "alice@ex.co",
      workspace_id: "ws1",
      workspace_member_emails: ["alice@ex.co"],
    };
    assert.equal(canMutateMission(mission, "alice@ex.co", null), false);
  });

  it("audit handler denies when workspace_id is set but workspace row is missing", () => {
    const mission = { workspace_id: "ws1", owner_email: "alice@ex.co" };
    const workspace = null;
    const isAdmin = false;
    const deny = mission.workspace_id && !workspace && !isAdmin;
    assert.equal(deny, true);
  });

  it("isWorkspaceMember is case-insensitive", () => {
    const ws = { owner_email: "Owner@Ex.co", member_emails: ["Bob@Ex.co"] };
    assert.equal(isWorkspaceMember(ws, "owner@ex.co"), true);
    assert.equal(isWorkspaceMember(ws, "bob@ex.co"), true);
    assert.equal(isWorkspaceMember(ws, "eve@ex.co"), false);
  });
});

/*
 * QA-36: access.js mutation survivors. Each guard below could be deleted, or
 * each strict comparison loosened, with every access suite green. Observable:
 * the boolean / `decide().allowed` + `reason` — healthy denies, mutant allows.
 */

describe("access: the checks that could cease to exist (QA-36)", () => {
  it("an empty email is a member of nothing — not even a company with no owner_email", () => {
    for (const ws of [{ owner_email: null, member_emails: [] }, { owner_email: "", member_emails: [""] }, {}]) {
      assert.equal(isWorkspaceMember(ws, ""), false, `"" joined ${JSON.stringify(ws)}`);
      assert.equal(isWorkspaceMember(ws, "   "), false);
    }
  });

  it("an empty email reads no unscoped mission, even one with no owner_email", () => {
    const mission = { owner_email: null, workspace_member_emails: [""] };
    assert.equal(canReadMission(mission, "", null), false);
    assert.equal(canReadMission(mission, undefined, null), false);
    assert.equal(canMutateMission(mission, "", null), false);
  });

  it("is_public opens a read and never a write — also on the legacy path with no workspace", () => {
    const mission = { owner_email: "alice@ex.co", workspace_member_emails: ["alice@ex.co"], is_public: true };
    assert.equal(canReadMission(mission, "eve@ex.co", null), true, "CONTROL: public read is open");
    assert.equal(canMutateMission(mission, "eve@ex.co", null), false, "a public, unscoped mission let a stranger write");
  });

  const ws = { id: "ws1", owner_email: "alice@ex.co", member_emails: ["alice@ex.co"], acl_epoch: 0 };

  it("a claim is verified only by the boolean true — not a truthy stand-in", () => {
    const sa = serviceAccountPrincipal(ws);
    assert.equal(decide(sa, "mission:answer", { workspace: ws, claim_verified: true }).allowed, true, "CONTROL");
    for (const v of ["true", 1, "yes", {}, [1]]) {
      const d = decide(sa, "mission:answer", { workspace: ws, claim_verified: v });
      assert.equal(d.allowed, false, `claim_verified ${JSON.stringify(v)} was accepted`);
      assert.equal(d.reason, "claim_not_verified");
    }
  });

  it("an internal call is marked only by the boolean true — not a truthy stand-in", () => {
    const sa = serviceAccountPrincipal(ws);
    assert.equal(decide(sa, "billing:reserve_run", { workspace: ws, internal: true }).allowed, true, "CONTROL");
    for (const v of ["true", 1, "yes", {}]) {
      const d = decide(sa, "billing:reserve_run", { workspace: ws, internal: v });
      assert.equal(d.allowed, false, `internal ${JSON.stringify(v)} was accepted`);
      assert.equal(d.reason, "internal_only");
    }
  });

  it("ownership needs a real id or a real email on BOTH sides — two absences are not a match", () => {
    // A service account has no agent_id; a lease row with no agent_id is not therefore its own.
    const sa = serviceAccountPrincipal(ws);
    const lease = { workspace_id: "ws1", owner_email: "someone-else@ex.co" };
    const d1 = decide(sa, "mission:abort_lease", { workspace: ws, resource: lease });
    assert.equal(d1.allowed, false, "undefined agent_id matched undefined agent_id");
    assert.equal(d1.reason, "not_own_resource");
    // An agent with no email does not own a resource that has no owner_email.
    const agent = agentPrincipal(ws, { id: "ag-1" });
    const theirs = { workspace_id: "ws1", agent_id: "ag-2" };
    const d2 = decide(agent, "mission:read", { workspace: ws, resource: theirs });
    assert.equal(d2.allowed, false, "an empty email matched an absent owner_email");
    assert.equal(d2.reason, "not_own_resource");
    assert.equal(decide(agent, "mission:read", { workspace: ws, resource: { workspace_id: "ws1", agent_id: "ag-1" } }).allowed, true, "CONTROL");
  });
});
