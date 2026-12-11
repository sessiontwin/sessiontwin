/**
 * Ledger child ACLs (Contract/Step/Verdict) must strip on remove and
 * hire missions must expand on invite.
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

describe("ledger child ACL heal", () => {
  it("remove strips Contract/Step/Verdict after Mission heal", async () => {
    loadEntityRules();
    reset();
    const alice = { email: "alice@ledger.co", id: "u1", role: "user" };
    const bob = { email: "bob@ledger.co", id: "u2", role: "user" };
    setUser(alice);
    const sr = createClient().asServiceRole;
    const wsId = seedWorkspace(alice);
    await inviteWorkspaceMember(sr, wsId, bob.email);
    const ws = await sr.entities.Workspace.get(wsId);
    const epoch = Number(ws.acl_epoch) || 0;

    const mission = await sr.entities.Mission.create({
      workspace_id: wsId,
      owner_email: alice.email,
      workspace_member_emails: [alice.email, bob.email],
      goal: "Ship ACL",
      status: "running",
      acl_epoch: Math.max(0, epoch - 1),
      agent_id: "agent-1",
      kind: "hire_first_work",
    });
    await sr.entities.Contract.create({
      mission_id: mission.id,
      owner_email: alice.email,
      workspace_member_emails: [alice.email, bob.email],
      checks: [{ id: "owned", description: "x", kind: "output_matches", spec: { expect: true } }],
    });
    await sr.entities.Step.create({
      mission_id: mission.id,
      seq: 0,
      kind: "plan",
      title: "Plan",
      owner_email: alice.email,
      workspace_member_emails: [alice.email, bob.email],
    });
    await sr.entities.Verdict.create({
      mission_id: mission.id,
      passed: false,
      verifier: "test",
      owner_email: alice.email,
      workspace_member_emails: [alice.email, bob.email],
    });

    assert.equal((await asUser(bob).entities.Contract.filter({ mission_id: mission.id }, "-created_date", 5)).length, 1);
    assert.equal((await asUser(bob).entities.Step.filter({ mission_id: mission.id }, "seq", 5)).length, 1);
    assert.equal((await asUser(bob).entities.Verdict.filter({ mission_id: mission.id }, "-created_date", 5)).length, 1);

    const removed = await removeWorkspaceMember(sr, wsId, bob.email);
    assert.equal(removed.acl_heal_stable, true);
    assert.ok(removed.ledger.contracts + removed.ledger.steps + removed.ledger.verdicts >= 3);

    assert.equal((await asUser(bob).entities.Mission.filter({ id: mission.id }, "-created_date", 5)).length, 0);
    assert.equal((await asUser(bob).entities.Contract.filter({ mission_id: mission.id }, "-created_date", 5)).length, 0);
    assert.equal((await asUser(bob).entities.Step.filter({ mission_id: mission.id }, "seq", 5)).length, 0);
    assert.equal((await asUser(bob).entities.Verdict.filter({ mission_id: mission.id }, "-created_date", 5)).length, 0);
    assert.equal((await asUser(alice).entities.Contract.filter({ mission_id: mission.id }, "-created_date", 5)).length, 1);
  });

  it("invite expands hire_first_work + linked Contract for the new member", async () => {
    loadEntityRules();
    reset();
    const alice = { email: "owner@hire.co", id: "u1", role: "user" };
    const carol = { email: "carol@hire.co", id: "u3", role: "user" };
    setUser(alice);
    const sr = createClient().asServiceRole;
    const wsId = seedWorkspace(alice);

    const mission = await sr.entities.Mission.create({
      workspace_id: wsId,
      owner_email: alice.email,
      workspace_member_emails: [alice.email],
      goal: "Own auth",
      status: "running",
      acl_epoch: 0,
      agent_id: "agent-elena",
      kind: "hire_first_work",
    });
    await sr.entities.Contract.create({
      mission_id: mission.id,
      owner_email: alice.email,
      workspace_member_emails: [alice.email],
      checks: [{ id: "owned", description: "x", kind: "output_matches", spec: { expect: true } }],
    });

    assert.equal((await asUser(carol).entities.Mission.filter({ id: mission.id }, "-created_date", 5)).length, 0);

    const invited = await inviteWorkspaceMember(sr, wsId, carol.email);
    assert.equal(invited.already_member, false);
    assert.ok(invited.expanded?.missions >= 1);

    assert.equal((await asUser(carol).entities.Mission.filter({ id: mission.id }, "-created_date", 5)).length, 1);
    assert.equal((await asUser(carol).entities.Contract.filter({ mission_id: mission.id }, "-created_date", 5)).length, 1);
  });

  it("invite does not expand private pre-invite chat missions", async () => {
    loadEntityRules();
    reset();
    const alice = { email: "owner@private.co", id: "u1", role: "user" };
    const dan = { email: "dan@private.co", id: "u4", role: "user" };
    setUser(alice);
    const sr = createClient().asServiceRole;
    const wsId = seedWorkspace(alice);

    const privateMission = await sr.entities.Mission.create({
      workspace_id: wsId,
      owner_email: alice.email,
      workspace_member_emails: [alice.email],
      goal: "Secret pre-invite work",
      status: "running",
      acl_epoch: 0,
    });

    await inviteWorkspaceMember(sr, wsId, dan.email);
    assert.equal(
      (await asUser(dan).entities.Mission.filter({ id: privateMission.id }, "-created_date", 5)).length,
      0,
    );
  });

  it("remove strips >100 Steps via acl_epoch fallout (no skip cursor)", async () => {
    loadEntityRules();
    reset();
    const alice = { email: "alice@steps.co", id: "u1", role: "user" };
    const bob = { email: "bob@steps.co", id: "u2", role: "user" };
    setUser(alice);
    const sr = createClient().asServiceRole;
    const wsId = seedWorkspace(alice);
    await inviteWorkspaceMember(sr, wsId, bob.email);
    const ws = await sr.entities.Workspace.get(wsId);
    const epoch = Number(ws.acl_epoch) || 0;

    const mission = await sr.entities.Mission.create({
      workspace_id: wsId,
      owner_email: alice.email,
      workspace_member_emails: [alice.email, bob.email],
      goal: "Long ledger",
      status: "running",
      acl_epoch: Math.max(0, epoch - 1),
      agent_id: "agent-long",
      kind: "hire_first_work",
    });
    const n = 150;
    for (let i = 0; i < n; i++) {
      await sr.entities.Step.create({
        mission_id: mission.id,
        seq: i,
        kind: "note",
        title: `s${i}`,
        owner_email: alice.email,
        workspace_member_emails: [alice.email, bob.email],
        // missing acl_epoch → treated as stale
      });
    }

    assert.equal(
      (await asUser(bob).entities.Step.filter({ mission_id: mission.id }, "seq", 500)).length,
      n,
    );

    const removed = await removeWorkspaceMember(sr, wsId, bob.email);
    assert.equal(removed.acl_heal_stable, true);
    assert.ok(removed.ledger.steps >= n, `expected ≥${n} step heals, got ${removed.ledger.steps}`);
    assert.equal(
      (await asUser(bob).entities.Step.filter({ mission_id: mission.id }, "seq", 500)).length,
      0,
    );
    assert.equal(
      (await asUser(alice).entities.Step.filter({ mission_id: mission.id }, "seq", 500)).length,
      n,
    );
  });

  it("invite expands hire missions beyond one filter page", async () => {
    loadEntityRules();
    reset();
    const alice = { email: "owner@many.co", id: "u1", role: "user" };
    const eve = { email: "eve@many.co", id: "u5", role: "user" };
    setUser(alice);
    const sr = createClient().asServiceRole;
    const wsId = seedWorkspace(alice);
    const n = 105;
    const ids = [];
    for (let i = 0; i < n; i++) {
      const m = await sr.entities.Mission.create({
        workspace_id: wsId,
        owner_email: alice.email,
        workspace_member_emails: [alice.email],
        goal: `hire-${i}`,
        status: "running",
        acl_epoch: 0,
        agent_id: `agent-${i}`,
        kind: "hire_first_work",
        created_date: new Date(Date.now() - i * 1000).toISOString(),
      });
      ids.push(m.id);
    }

    const invited = await inviteWorkspaceMember(sr, wsId, eve.email);
    assert.equal(invited.acl_heal_stable, true);
    assert.ok(invited.ledger.missions >= n);

    const eveClient = asUser(eve);
    let visible = 0;
    for (const id of ids) {
      visible += (await eveClient.entities.Mission.filter({ id }, "-created_date", 1)).length;
    }
    assert.equal(visible, n, `Eve should see all ${n} hire missions, saw ${visible}`);
  });

  it("OS strip-only heal still grants full team ACL on hire missions", async () => {
    loadEntityRules();
    reset();
    const { syncWorkspaceLedgerMembership } = await import("../base44/shared/hire-agent.js");
    const alice = { email: "alice@osheal.co", id: "u1", role: "user" };
    const bob = { email: "bob@osheal.co", id: "u2", role: "user" };
    setUser(alice);
    const sr = createClient().asServiceRole;
    const wsId = seedWorkspace(alice);
    await inviteWorkspaceMember(sr, wsId, bob.email);
    const ws = await sr.entities.Workspace.get(wsId);

    // New hire mission stamped with stale epoch + owner-only ACL (as if created
    // mid-invite). Concurrent OS heal must not lock bob out by stamping epoch.
    const mission = await sr.entities.Mission.create({
      workspace_id: wsId,
      owner_email: alice.email,
      workspace_member_emails: [alice.email],
      goal: "Race",
      status: "running",
      acl_epoch: Math.max(0, (Number(ws.acl_epoch) || 0) - 1),
      agent_id: "agent-race",
      kind: "hire_first_work",
    });
    await sr.entities.Approval.create({
      mission_id: mission.id,
      workspace_id: wsId,
      owner_email: alice.email,
      workspace_member_emails: [alice.email],
      question: "Ship?",
      options: ["approve", "deny"],
    });

    const osHeal = await syncWorkspaceLedgerMembership(sr, ws); // no expandInvitee
    assert.equal(osHeal.stable, true);
    assert.equal((await asUser(bob).entities.Mission.filter({ id: mission.id }, "-created_date", 1)).length, 1);
    assert.equal((await asUser(bob).entities.Approval.filter({ mission_id: mission.id }, "-created_date", 5)).length, 1);
  });

  it("child ACL truncation marks ledger heal unstable", async () => {
    loadEntityRules();
    reset();
    const { syncWorkspaceLedgerMembership } = await import("../base44/shared/hire-agent.js");
    const alice = { email: "alice@trunc.co", id: "u1", role: "user" };
    const bob = { email: "bob@trunc.co", id: "u2", role: "user" };
    setUser(alice);
    const sr = createClient().asServiceRole;
    const wsId = seedWorkspace(alice);
    await inviteWorkspaceMember(sr, wsId, bob.email);
    const ws = await sr.entities.Workspace.get(wsId);
    const epoch = Number(ws.acl_epoch) || 0;

    const mission = await sr.entities.Mission.create({
      workspace_id: wsId,
      owner_email: alice.email,
      workspace_member_emails: [alice.email, bob.email],
      goal: "Huge",
      status: "running",
      acl_epoch: Math.max(0, epoch - 1),
      agent_id: "agent-huge",
      kind: "hire_first_work",
    });
    for (let i = 0; i < 150; i++) {
      await sr.entities.Step.create({
        mission_id: mission.id,
        seq: i,
        kind: "note",
        title: `s${i}`,
        owner_email: alice.email,
        workspace_member_emails: [alice.email, bob.email],
      });
    }

    const heal = await syncWorkspaceLedgerMembership(sr, ws, {
      childMaxPages: 1,
      pageSize: 100,
    });
    assert.equal(heal.truncated, true);
    assert.equal(heal.stable, false);
  });

  it("mixed-case auth email still reads lowercased hire ACL", async () => {
    loadEntityRules();
    reset();
    const { syncWorkspaceLedgerMembership } = await import("../base44/shared/hire-agent.js");
    const alice = { email: "alice@case.co", id: "u1", role: "user" };
    const bobInvite = "bob@case.co";
    const bobAuth = { email: "Bob@Case.CO", id: "u2", role: "user" };
    setUser(alice);
    const sr = createClient().asServiceRole;
    const wsId = seedWorkspace(alice);
    await inviteWorkspaceMember(sr, wsId, bobInvite);

    const mission = await sr.entities.Mission.create({
      workspace_id: wsId,
      owner_email: alice.email,
      workspace_member_emails: [alice.email, bobInvite],
      goal: "Case",
      status: "running",
      acl_epoch: 0,
      agent_id: "agent-case",
      kind: "hire_first_work",
    });
    await sr.entities.Contract.create({
      mission_id: mission.id,
      owner_email: alice.email,
      workspace_member_emails: [alice.email, bobInvite],
      checks: [{ id: "owned", description: "x", kind: "output_matches", spec: { expect: true } }],
    });

    const ws = await sr.entities.Workspace.get(wsId);
    await syncWorkspaceLedgerMembership(sr, ws);

    assert.equal(
      (await asUser(bobAuth).entities.Mission.filter({ id: mission.id }, "-created_date", 1)).length,
      1,
    );
    assert.equal(
      (await asUser(bobAuth).entities.Contract.filter({ mission_id: mission.id }, "-created_date", 1)).length,
      1,
    );
  });

  it("remove strips Checkpoint (+ Stream) ACL via heal", async () => {
    loadEntityRules();
    reset();
    const alice = { email: "alice@ckpt.co", id: "u1", role: "user" };
    const bob = { email: "bob@ckpt.co", id: "u2", role: "user" };
    setUser(alice);
    const sr = createClient().asServiceRole;
    const wsId = seedWorkspace(alice);
    await inviteWorkspaceMember(sr, wsId, bob.email);
    const ws = await sr.entities.Workspace.get(wsId);
    const epoch = Number(ws.acl_epoch) || 0;

    const mission = await sr.entities.Mission.create({
      workspace_id: wsId,
      owner_email: alice.email,
      workspace_member_emails: [alice.email, bob.email],
      goal: "Witnessed",
      status: "running",
      acl_epoch: Math.max(0, epoch - 1),
      agent_id: "agent-ckpt",
      kind: "hire_first_work",
    });
    await sr.entities.Checkpoint.create({
      mission_id: mission.id,
      workspace_id: wsId,
      owner_email: alice.email,
      workspace_member_emails: [alice.email, bob.email],
      acl_epoch: Math.max(0, epoch - 1),
      size: 1,
      root: "a".repeat(64),
    });
    await sr.entities.Stream.create({
      fleet_id: mission.id,
      stream_key: "s1",
      goal: "parallel",
      workspace_id: wsId,
      owner_email: alice.email,
      workspace_member_emails: [alice.email, bob.email],
      acl_epoch: Math.max(0, epoch - 1),
      status: "running",
    });

    assert.equal((await asUser(bob).entities.Checkpoint.filter({ mission_id: mission.id }, "-size", 5)).length, 1);
    assert.equal((await asUser(bob).entities.Stream.filter({ workspace_id: wsId }, "-created_date", 5)).length, 1);

    const removed = await removeWorkspaceMember(sr, wsId, bob.email);
    assert.equal(removed.acl_heal_stable, true);
    assert.ok((removed.ledger.checkpoints || 0) + (removed.ledger.streams || 0) >= 1);

    assert.equal((await asUser(bob).entities.Checkpoint.filter({ mission_id: mission.id }, "-size", 5)).length, 0);
    assert.equal((await asUser(bob).entities.Stream.filter({ workspace_id: wsId }, "-created_date", 5)).length, 0);
    assert.equal((await asUser(alice).entities.Checkpoint.filter({ mission_id: mission.id }, "-size", 5)).length, 1);
  });
});
