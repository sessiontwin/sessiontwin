/**
 * ACL heal must not silently stop at ~100 Agents / ~200 ledger rows.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  reset,
  seedWorkspace,
  setUser,
  createClient,
  createClientFromRequest,
  rules,
} from "./harness/base44-fake.js";
import {
  inviteWorkspaceMember,
  removeWorkspaceMember,
  AGENT_MEMBERSHIP_PAGE,
} from "../base44/shared/hire-agent.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function loadEntityRules() {
  const dir = join(root, "base44/entities");
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".json"))) {
    const schema = JSON.parse(readFileSync(join(dir, f), "utf8"));
    const name = schema.name || f.replace(".json", "");
    if (schema.rls) rules.set(name, schema.rls);
  }
}

function asUser(user) {
  return createClientFromRequest(
    new Request("http://x", { headers: { "x-user": JSON.stringify(user) } }),
  );
}

describe("ACL heal scalability", () => {
  it(`invite heals ${AGENT_MEMBERSHIP_PAGE + 1} Agents (beyond page cap)`, async () => {
    loadEntityRules();
    reset();
    const alice = { email: "a@scale.co", id: "u1", role: "user" };
    const bob = { email: "b@scale.co", id: "u2", role: "user" };
    setUser(alice);
    const sr = createClient().asServiceRole;
    const wsId = seedWorkspace(alice);
    await sr.entities.Workspace.update(wsId, { acl_epoch: 0 });

    const n = AGENT_MEMBERSHIP_PAGE + 1;
    for (let i = 0; i < n; i++) {
      await sr.entities.Agent.create({
        workspace_id: wsId,
        owner_email: alice.email,
        member_emails: [alice.email],
        display_name: `A${i}`,
        role_title: "E",
        department_id: "engineering",
        executor_uri: "agent://worker",
        status: "active",
        hire_phase: "ready",
        acl_epoch: 0,
        hired_at: new Date(Date.now() - i * 1000).toISOString(),
      });
    }

    const result = await inviteWorkspaceMember(sr, wsId, bob.email);
    assert.equal(result.acl_heal_stable, true);
    assert.equal(result.membership.truncated, false);
    assert.ok(result.membership.updated >= n);

    const bobSees = await asUser(bob).entities.Agent.filter({ workspace_id: wsId }, "-hired_at", 500);
    assert.equal(bobSees.length, n, `Bob should see all ${n} agents, saw ${bobSees.length}`);
  });

  it(`remove revokes Agent read across ${AGENT_MEMBERSHIP_PAGE + 50} Agents`, async () => {
    loadEntityRules();
    reset();
    const alice = { email: "a2@scale.co", id: "u1", role: "user" };
    const bob = { email: "b2@scale.co", id: "u2", role: "user" };
    setUser(alice);
    const sr = createClient().asServiceRole;
    const wsId = seedWorkspace(alice);
    await inviteWorkspaceMember(sr, wsId, bob.email);

    const n = AGENT_MEMBERSHIP_PAGE + 50;
    const ws = await sr.entities.Workspace.get(wsId);
    for (let i = 0; i < n; i++) {
      await sr.entities.Agent.create({
        workspace_id: wsId,
        owner_email: alice.email,
        member_emails: [alice.email, bob.email],
        display_name: `R${i}`,
        role_title: "E",
        department_id: "engineering",
        executor_uri: "agent://worker",
        status: "active",
        hire_phase: "ready",
        acl_epoch: Number(ws.acl_epoch) || 0,
        hired_at: new Date(Date.now() - i * 1000).toISOString(),
      });
    }
    // Force stale epochs as if agents were never healed after a prior bump.
    const epoch = Number((await sr.entities.Workspace.get(wsId)).acl_epoch) || 0;
    for (const a of await sr.entities.Agent.filter({ workspace_id: wsId }, "-hired_at", 500)) {
      await sr.entities.Agent.update(a.id, {
        member_emails: [alice.email, bob.email],
        acl_epoch: Math.max(0, epoch - 1),
      });
    }

    const removed = await removeWorkspaceMember(sr, wsId, bob.email);
    assert.equal(removed.acl_heal_stable, true);
    assert.equal(
      (await asUser(bob).entities.Agent.filter({ workspace_id: wsId }, "-hired_at", 500)).length,
      0,
    );
  });

  it("remove strips Mission ACL beyond 200 rows", async () => {
    loadEntityRules();
    reset();
    const alice = { email: "a3@scale.co", id: "u1", role: "user" };
    const bob = { email: "b3@scale.co", id: "u2", role: "user" };
    setUser(alice);
    const sr = createClient().asServiceRole;
    const wsId = seedWorkspace(alice);
    await inviteWorkspaceMember(sr, wsId, bob.email);
    const ws = await sr.entities.Workspace.get(wsId);
    const epoch = Number(ws.acl_epoch) || 0;

    const n = 201;
    for (let i = 0; i < n; i++) {
      await sr.entities.Mission.create({
        workspace_id: wsId,
        owner_email: alice.email,
        workspace_member_emails: [alice.email, bob.email],
        goal: `m${i}`,
        status: "completed",
        acl_epoch: epoch,
        created_date: new Date(Date.now() - i * 1000).toISOString(),
      });
    }
    for (const m of await sr.entities.Mission.filter({ workspace_id: wsId }, "-created_date", 500)) {
      await sr.entities.Mission.update(m.id, { acl_epoch: Math.max(0, epoch - 1) });
    }

    const removed = await removeWorkspaceMember(sr, wsId, bob.email);
    assert.equal(removed.ledger.truncated, false);
    assert.equal(removed.acl_heal_stable, true);

    const bobMissions = await asUser(bob).entities.Mission.filter(
      { workspace_id: wsId },
      "-created_date",
      500,
    );
    assert.equal(bobMissions.length, 0, `Bob still sees ${bobMissions.length} missions`);
  });
});
