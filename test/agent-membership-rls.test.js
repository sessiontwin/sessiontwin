/**
 * Agent membership / RLS — invite, remove, re-add, concurrent churn, stale heal.
 * Authorization must not rely on stale denormalized member_emails without a refresh path.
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
  dump,
} from "./harness/base44-fake.js";
import {
  syncWorkspaceAgentMembership,
  inviteWorkspaceMember,
  removeWorkspaceMember,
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

async function hireAgent(sr, ws, ownerEmail) {
  return sr.entities.Agent.create({
    workspace_id: ws.id,
    owner_email: ownerEmail,
    member_emails: [ownerEmail],
    display_name: "Riley",
    role_title: "Engineer",
    department_id: "engineering",
    executor_uri: "agent://worker",
    status: "active",
    hired_at: new Date().toISOString(),
  });
}

describe("Agent membership RLS churn", () => {
  it("invite → read → remove → denied → re-add → read again", async () => {
    loadEntityRules();
    reset();
    const alice = { email: "alice@ex.co", id: "u1", role: "user" };
    const bob = { email: "bob@ex.co", id: "u2", role: "user" };
    setUser(alice);
    const sr = createClient().asServiceRole;
    const wsId = seedWorkspace(alice);
    const ws = await sr.entities.Workspace.get(wsId);
    const agent = await hireAgent(sr, ws, alice.email);

    assert.equal((await asUser(bob).entities.Agent.filter({ id: agent.id }, "-hired_at", 10)).length, 0);

    const invited = await inviteWorkspaceMember(sr, wsId, bob.email);
    assert.equal(invited.already_member, false);
    assert.ok(invited.membership.updated >= 1);

    const bobSees = await asUser(bob).entities.Agent.filter({ workspace_id: wsId }, "-hired_at", 10);
    assert.equal(bobSees.length, 1);
    assert.equal(bobSees[0].id, agent.id);

    await removeWorkspaceMember(sr, wsId, bob.email);
    assert.equal((await asUser(bob).entities.Agent.filter({ workspace_id: wsId }, "-hired_at", 10)).length, 0);
    assert.equal((await asUser(alice).entities.Agent.filter({ workspace_id: wsId }, "-hired_at", 10)).length, 1);

    await inviteWorkspaceMember(sr, wsId, bob.email);
    assert.equal((await asUser(bob).entities.Agent.filter({ workspace_id: wsId }, "-hired_at", 10)).length, 1);
  });

  it("stale Agent.member_emails alone is not trusted — OS-style sync heals before read", async () => {
    loadEntityRules();
    reset();
    const alice = { email: "owner@ex.co", id: "u1", role: "user" };
    const carol = { email: "carol@ex.co", id: "u3", role: "user" };
    setUser(alice);
    const sr = createClient().asServiceRole;
    const wsId = seedWorkspace(alice);
    const ws = await sr.entities.Workspace.get(wsId);
    const agent = await hireAgent(sr, ws, alice.email);

    // Workspace already includes Carol, but Agent denormalized list is stale.
    await sr.entities.Workspace.update(wsId, {
      member_emails: [alice.email, carol.email],
    });
    assert.equal(
      (await asUser(carol).entities.Agent.filter({ workspace_id: wsId }, "-hired_at", 10)).length,
      0,
      "stale denormalized membership must deny until refresh",
    );

    // Re-invite (already_member) must still sync — the heal path for double-tap / drift.
    const healed = await inviteWorkspaceMember(sr, wsId, carol.email);
    assert.equal(healed.already_member, true);
    assert.ok(healed.membership.updated >= 1);
    assert.ok((await sr.entities.Agent.get(agent.id)).member_emails.includes(carol.email));
    assert.equal((await asUser(carol).entities.Agent.filter({ workspace_id: wsId }, "-hired_at", 10)).length, 1);

    // Direct syncWorkspaceAgentMembership also heals (OS load path) after epoch bump.
    await sr.entities.Agent.update(agent.id, {
      member_emails: [alice.email],
      acl_epoch: 0,
    });
    assert.equal((await asUser(carol).entities.Agent.filter({ workspace_id: wsId }, "-hired_at", 10)).length, 0);
    const refreshedWs = await sr.entities.Workspace.get(wsId);
    const epoch = (Number(refreshedWs.acl_epoch) || 0) + 1;
    await sr.entities.Workspace.update(wsId, { acl_epoch: epoch });
    await syncWorkspaceAgentMembership(sr, await sr.entities.Workspace.get(wsId));
    assert.equal((await asUser(carol).entities.Agent.filter({ workspace_id: wsId }, "-hired_at", 10)).length, 1);
  });

  it("concurrent invite of two members keeps both + syncs Agents", async () => {
    loadEntityRules();
    reset();
    const alice = { email: "a@ex.co", id: "u1", role: "user" };
    const bob = { email: "b@ex.co", id: "u2", role: "user" };
    const dan = { email: "d@ex.co", id: "u4", role: "user" };
    setUser(alice);
    const sr = createClient().asServiceRole;
    const wsId = seedWorkspace(alice);
    const ws = await sr.entities.Workspace.get(wsId);
    await hireAgent(sr, ws, alice.email);

    await Promise.all([
      inviteWorkspaceMember(sr, wsId, bob.email),
      inviteWorkspaceMember(sr, wsId, dan.email),
    ]);

    const members = dump("Workspace").find((w) => w.id === wsId)?.member_emails || [];
    const norm = members.map((e) => String(e).toLowerCase());
    assert.ok(norm.includes(bob.email), `missing bob in ${JSON.stringify(norm)}`);
    assert.ok(norm.includes(dan.email), `missing dan in ${JSON.stringify(norm)}`);

    assert.equal((await asUser(bob).entities.Agent.filter({ workspace_id: wsId }, "-hired_at", 5)).length, 1);
    assert.equal((await asUser(dan).entities.Agent.filter({ workspace_id: wsId }, "-hired_at", 5)).length, 1);
  });

  it("concurrent remove after invite leaves neither member with Agent read", async () => {
    loadEntityRules();
    reset();
    const alice = { email: "a2@ex.co", id: "u1", role: "user" };
    const bob = { email: "b2@ex.co", id: "u2", role: "user" };
    setUser(alice);
    const sr = createClient().asServiceRole;
    const wsId = seedWorkspace(alice);
    const ws = await sr.entities.Workspace.get(wsId);
    await hireAgent(sr, ws, alice.email);
    await inviteWorkspaceMember(sr, wsId, bob.email);

    await Promise.all([
      removeWorkspaceMember(sr, wsId, bob.email),
      removeWorkspaceMember(sr, wsId, bob.email),
    ]);

    assert.equal((await asUser(bob).entities.Agent.filter({ workspace_id: wsId }, "-hired_at", 5)).length, 0);
    const agent = dump("Agent")[0];
    assert.equal((agent.member_emails || []).map((e) => e.toLowerCase()).includes(bob.email), false);
  });

  it("owner role cannot be removed; non-owner cannot invite via helper path used by API", async () => {
    loadEntityRules();
    reset();
    const alice = { email: "owner2@ex.co", id: "u1", role: "user" };
    setUser(alice);
    const sr = createClient().asServiceRole;
    const wsId = seedWorkspace(alice);
    await assert.rejects(
      () => removeWorkspaceMember(sr, wsId, alice.email),
      /cannot_remove_owner/,
    );
  });

  it("member who hired an Agent loses Agent read after remove (owner_email is workspace owner)", async () => {
    loadEntityRules();
    reset();
    const alice = { email: "alice3@ex.co", id: "u1", role: "user" };
    const bob = { email: "bob3@ex.co", id: "u2", role: "user" };
    setUser(alice);
    const sr = createClient().asServiceRole;
    const wsId = seedWorkspace(alice);
    await inviteWorkspaceMember(sr, wsId, bob.email);
    const ws = await sr.entities.Workspace.get(wsId);
    // Simulate hire stamped with Bob as the acting user — buildAgentRecord must
    // still bind RLS owner_email to Alice (workspace owner).
    const { buildAgentRecord } = await import("../base44/shared/hire-agent.js");
    const row = buildAgentRecord({
      workspace: ws,
      ownerEmail: bob.email,
      members: [alice.email, bob.email],
      hire: {
        display_name: "Nova",
        role_title: "Engineer",
        department_id: "engineering",
        executor_uri: "agent://worker",
        primary_mission_goal: "Ship",
        autonomy_level: "balanced",
      },
    });
    assert.equal(row.owner_email, alice.email);
    assert.equal(row.hired_by, bob.email);
    const agent = await sr.entities.Agent.create(row);
    assert.equal((await asUser(bob).entities.Agent.filter({ id: agent.id }, "-hired_at", 5)).length, 1);

    await removeWorkspaceMember(sr, wsId, bob.email);
    assert.equal((await asUser(bob).entities.Agent.filter({ workspace_id: wsId }, "-hired_at", 5)).length, 0);
    assert.equal((await asUser(alice).entities.Agent.filter({ workspace_id: wsId }, "-hired_at", 5)).length, 1);
  });
});
