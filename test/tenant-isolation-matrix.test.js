/**
 * Tenant isolation matrix — Alice ≠ Bob across workspaces.
 *
 * Two separate tenants (not invite/teammate). Service-role seeds; user clients
 * must see zero of the other tenant's data. Complements auth-run e2e and
 * invite/remove ACL heal tests — does not replace them.
 *
 * Zero UX changes — data-layer + access.js only.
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
import { isWorkspaceMember, canReadMission } from "../base44/shared/access.js";
import { loadWorkspaceApprovalHistory } from "../base44/shared/twin.js";
import { buildOrganizationMemory } from "../base44/shared/os-brief.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const ALICE = { email: "alice@tenant-a.test", id: "u-alice", role: "user" };
const BOB = { email: "bob@tenant-b.test", id: "u-bob", role: "user" };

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

async function deniedGet(client, entity, id) {
  await assert.rejects(
    () => client.entities[entity].get(id),
    (err) => /denied|forbidden|not found|404/i.test(String(err?.message || err)),
  );
}

async function setupTwoTenants() {
  loadEntityRules();
  reset();
  setUser(ALICE);
  const sr = createClient().asServiceRole;
  const wsAlice = seedWorkspace(ALICE, { plan: "pro" });
  const wsBob = seedWorkspace(BOB, { plan: "free" });

  const aliceMission = await sr.entities.Mission.create({
    workspace_id: wsAlice,
    owner_email: ALICE.email,
    workspace_member_emails: [ALICE.email],
    goal: "Alice secret mission",
    status: "running",
    acl_epoch: 0,
  });
  const bobMission = await sr.entities.Mission.create({
    workspace_id: wsBob,
    owner_email: BOB.email,
    workspace_member_emails: [BOB.email],
    goal: "Bob secret mission",
    status: "running",
    acl_epoch: 0,
  });

  await sr.entities.Agent.create({
    workspace_id: wsAlice,
    owner_email: ALICE.email,
    member_emails: [ALICE.email],
    name: "Alice Agent",
    role: "engineer",
    status: "ready",
    acl_epoch: 0,
  });
  await sr.entities.Agent.create({
    workspace_id: wsBob,
    owner_email: BOB.email,
    member_emails: [BOB.email],
    name: "Bob Agent",
    role: "engineer",
    status: "ready",
    acl_epoch: 0,
  });

  const aliceApproval = await sr.entities.Approval.create({
    mission_id: aliceMission.id,
    owner_email: ALICE.email,
    workspace_member_emails: [ALICE.email],
    question: "Deploy Alice prod?",
    answered: true,
    answered_by: "human",
    answer: "approve",
    answered_at: new Date().toISOString(),
  });
  await sr.entities.Approval.create({
    mission_id: bobMission.id,
    owner_email: BOB.email,
    workspace_member_emails: [BOB.email],
    question: "Deploy Bob prod?",
    answered: true,
    answered_by: "human",
    answer: "deny",
    answered_at: new Date().toISOString(),
  });

  await sr.entities.Verdict.create({
    mission_id: aliceMission.id,
    owner_email: ALICE.email,
    workspace_member_emails: [ALICE.email],
    passed: true,
    verifier: "test",
  });
  await sr.entities.Verdict.create({
    mission_id: bobMission.id,
    owner_email: BOB.email,
    workspace_member_emails: [BOB.email],
    passed: false,
    verifier: "test",
  });

  await sr.entities.Contract.create({
    mission_id: aliceMission.id,
    owner_email: ALICE.email,
    workspace_member_emails: [ALICE.email],
    checks: [{ id: "a", description: "x", kind: "output_matches", spec: { expect: true } }],
  });
  await sr.entities.Step.create({
    mission_id: aliceMission.id,
    seq: 0,
    kind: "plan",
    title: "Alice plan",
    owner_email: ALICE.email,
    workspace_member_emails: [ALICE.email],
  });

  const aliceCase = await sr.entities.CustomerCase.create({
    workspace_id: wsAlice,
    owner_email: ALICE.email,
    member_emails: [ALICE.email],
    customer_email: "cust@alice.test",
    subject: "Alice customer secret",
    status: "open",
  });
  await sr.entities.CaseMessage.create({
    case_id: aliceCase.id,
    workspace_id: wsAlice,
    owner_email: ALICE.email,
    member_emails: [ALICE.email],
    kind: "inbound",
    body: "I want a human — Alice only",
  });
  await sr.entities.CustomerCase.create({
    workspace_id: wsBob,
    owner_email: BOB.email,
    member_emails: [BOB.email],
    customer_email: "cust@bob.test",
    subject: "Bob customer secret",
    status: "open",
  });

  const aliceEnv = await sr.entities.Environment.create({
    workspace_id: wsAlice,
    owner_email: ALICE.email,
    member_emails: [ALICE.email],
    label: "Alice Mac",
    machine_fingerprint: "alice-host",
    status: "online",
    tools: ["cli://claude-code"],
  });
  await sr.entities.Environment.create({
    workspace_id: wsBob,
    owner_email: BOB.email,
    member_emails: [BOB.email],
    label: "Bob Mac",
    machine_fingerprint: "bob-host",
    status: "online",
    tools: ["cli://claude-code"],
  });

  const aliceGit = await sr.entities.GitConnection.create({
    workspace_id: wsAlice,
    owner_email: ALICE.email,
    member_emails: [ALICE.email],
    provider: "github",
    token_ciphertext: "cipher-alice",
    token_iv: "iv",
    token_prefix: "ghp_a…",
    status: "active",
  });
  const aliceMail = await sr.entities.MailConnection.create({
    workspace_id: wsAlice,
    owner_email: ALICE.email,
    member_emails: [ALICE.email],
    provider: "gmail",
    status: "active",
  });

  await sr.entities.Repository.create({
    workspace_id: wsAlice,
    owner_email: ALICE.email,
    member_emails: [ALICE.email],
    full_name: "alice/secret-repo",
    provider: "github",
  });

  // Workspace-scoped entities that were missing from the original matrix (Wave 6 P3).
  await sr.entities.Stream.create({
    fleet_id: aliceMission.id,
    stream_key: "alice-a",
    goal: "Alice secret stream",
    workspace_id: wsAlice,
    owner_email: ALICE.email,
    workspace_member_emails: [ALICE.email],
    status: "pending",
  });
  const aliceObjective = await sr.entities.Objective.create({
    workspace_id: wsAlice,
    owner_email: ALICE.email,
    workspace_member_emails: [ALICE.email],
    statement: "Alice secret objective",
    source: "founder",
    status: "planning",
  });
  await sr.entities.Plan.create({
    workspace_id: wsAlice,
    objective_id: aliceObjective.id,
    owner_email: ALICE.email,
    workspace_member_emails: [ALICE.email],
  });
  await sr.entities.Policy.create({
    workspace_id: wsAlice,
    owner_email: ALICE.email,
    workspace_member_emails: [ALICE.email],
    kind: "cap_attempts",
    status: "active",
  });
  await sr.entities.Belief.create({
    workspace_id: wsAlice,
    owner_email: ALICE.email,
    workspace_member_emails: [ALICE.email],
    kind: "assumption",
    statement: "Alice-only belief",
    citations: [{ type: "Mission", id: aliceMission.id }],
  });
  await sr.entities.Deliberation.create({
    workspace_id: wsAlice,
    owner_email: ALICE.email,
    workspace_member_emails: [ALICE.email],
    decision: "no_action_required",
    why: "Alice deliberation must not leak to Bob",
  });
  await sr.entities.Checkpoint.create({
    mission_id: aliceMission.id,
    workspace_id: wsAlice,
    owner_email: ALICE.email,
    workspace_member_emails: [ALICE.email],
    size: 1,
    root: "a".repeat(64),
  });
  const aliceSa = await sr.entities.ServiceAccountToken.create({
    workspace_id: wsAlice,
    name: "alice-sa",
    token_hash: "deadbeef".repeat(8),
    token_prefix: "stsa_alice…",
    scopes: ["workspace:read"],
    status: "active",
    expires_at: new Date(Date.now() + 3600_000).toISOString(),
    created_by: ALICE.email,
  });

  return {
    sr,
    wsAlice,
    wsBob,
    aliceMission,
    bobMission,
    aliceApproval,
    aliceCase,
    aliceEnv,
    aliceGit,
    aliceMail,
    aliceObjective,
    aliceSa,
  };
}

describe("tenant isolation matrix — Alice ≠ Bob", () => {
  it("Workspace: Bob cannot get or list Alice workspace", async () => {
    const { wsAlice, wsBob } = await setupTwoTenants();
    const bob = asUser(BOB);
    assert.equal((await bob.entities.Workspace.filter({ id: wsAlice }, "-created_date", 20)).length, 0);
    await deniedGet(bob, "Workspace", wsAlice);
    assert.equal((await bob.entities.Workspace.filter({ id: wsBob }, "-created_date", 20)).length, 1);
    assert.equal(isWorkspaceMember(await createClient().asServiceRole.entities.Workspace.get(wsAlice), BOB.email), false);
    assert.equal(isWorkspaceMember(await createClient().asServiceRole.entities.Workspace.get(wsBob), ALICE.email), false);
  });

  it("Mission / ledger children: Bob sees none of Alice's", async () => {
    const { wsAlice, aliceMission } = await setupTwoTenants();
    const bob = asUser(BOB);
    assert.equal((await bob.entities.Mission.filter({ workspace_id: wsAlice }, "-created_date", 50)).length, 0);
    assert.equal((await bob.entities.Mission.filter({ id: aliceMission.id }, "-created_date", 50)).length, 0);
    await deniedGet(bob, "Mission", aliceMission.id);
    assert.equal((await bob.entities.Contract.filter({ mission_id: aliceMission.id }, "-created_date", 20)).length, 0);
    assert.equal((await bob.entities.Step.filter({ mission_id: aliceMission.id }, "seq", 20)).length, 0);
    assert.equal((await bob.entities.Verdict.filter({ mission_id: aliceMission.id }, "-created_date", 20)).length, 0);
    assert.equal((await bob.entities.Approval.filter({ mission_id: aliceMission.id }, "-created_date", 20)).length, 0);
  });

  it("Agent: Bob cannot read Alice agents", async () => {
    const { wsAlice } = await setupTwoTenants();
    const bob = asUser(BOB);
    assert.equal((await bob.entities.Agent.filter({ workspace_id: wsAlice }, "-created_date", 50)).length, 0);
  });

  it("CustomerCase + CaseMessage: Bob cannot read Alice customer data", async () => {
    const { wsAlice, aliceCase } = await setupTwoTenants();
    const bob = asUser(BOB);
    assert.equal((await bob.entities.CustomerCase.filter({ workspace_id: wsAlice }, "-created_date", 50)).length, 0);
    await deniedGet(bob, "CustomerCase", aliceCase.id);
    assert.equal((await bob.entities.CaseMessage.filter({ case_id: aliceCase.id }, "-created_date", 50)).length, 0);
    assert.equal((await bob.entities.CaseMessage.filter({ workspace_id: wsAlice }, "-created_date", 50)).length, 0);
  });

  it("Environment: Bob cannot read Alice workers", async () => {
    const { wsAlice, aliceEnv } = await setupTwoTenants();
    const bob = asUser(BOB);
    assert.equal((await bob.entities.Environment.filter({ workspace_id: wsAlice }, "-created_date", 50)).length, 0);
    await deniedGet(bob, "Environment", aliceEnv.id);
  });

  it("Repository: Bob cannot read Alice repos", async () => {
    const { wsAlice } = await setupTwoTenants();
    const bob = asUser(BOB);
    assert.equal((await bob.entities.Repository.filter({ workspace_id: wsAlice }, "-created_date", 50)).length, 0);
  });

  it("GitConnection / MailConnection: end-user RLS all false — Bob cannot get Alice secrets", async () => {
    const { aliceGit, aliceMail, sr } = await setupTwoTenants();
    const bob = asUser(BOB);
    await deniedGet(bob, "GitConnection", aliceGit.id);
    await deniedGet(bob, "MailConnection", aliceMail.id);
    // Service role can still read (control-plane) — tokens must never ship via user RLS.
    const git = await sr.entities.GitConnection.get(aliceGit.id);
    assert.equal(git.token_ciphertext, "cipher-alice");
  });

  it("access.js: stale mission ACL cannot beat live workspace membership", async () => {
    const { wsAlice, aliceMission, sr } = await setupTwoTenants();
    const ws = await sr.entities.Workspace.get(wsAlice);
    // Compromised / stale denormalized list names Bob — live membership must still deny.
    const poisoned = {
      ...aliceMission,
      workspace_member_emails: [ALICE.email, BOB.email],
    };
    assert.equal(canReadMission(poisoned, BOB.email, ws), false);
    // CLOSED 2026-08-09: previously `true`, with the comment "stale list would lie —
    // handlers must pass workspace". Relying on every caller to pass the workspace is
    // a convention; fail-closing is a guarantee. `canReadMission` now refuses a
    // workspace-scoped mission when no live workspace is supplied.
    assert.equal(canReadMission(poisoned, BOB.email, null), false);
    assert.equal(canReadMission(aliceMission, ALICE.email, ws), true);
  });

  it("billing gate: Bob is not a member of Alice workspace (403 path)", async () => {
    const { wsAlice, sr } = await setupTwoTenants();
    const ws = await sr.entities.Workspace.get(wsAlice);
    // Mirrors billing/entry.js: if (!isMember) return 403
    assert.equal(isWorkspaceMember(ws, BOB.email), false);
    assert.equal(isWorkspaceMember(ws, ALICE.email), true);
  });

  it("memory / precedents: Alice approvals do not enter Bob workspace history", async () => {
    const { aliceMission, bobMission, aliceApproval, sr } = await setupTwoTenants();
    const aliceHist = await loadWorkspaceApprovalHistory(sr, aliceMission);
    const bobHist = await loadWorkspaceApprovalHistory(sr, bobMission);
    assert.ok(aliceHist.some((a) => a.id === aliceApproval.id || a.mission_id === aliceMission.id));
    assert.equal(bobHist.some((a) => a.mission_id === aliceMission.id), false);
    assert.equal(bobHist.some((a) => /Alice/i.test(a.question || "")), false);

    const aliceMemory = buildOrganizationMemory(aliceHist);
    const bobMemory = buildOrganizationMemory(bobHist);
    const aliceBlob = JSON.stringify(aliceMemory);
    const bobBlob = JSON.stringify(bobMemory);
    assert.match(aliceBlob, /Deploy Alice|Alice/i);
    assert.equal(/Deploy Alice|Alice secret/i.test(bobBlob), false);
  });

  it("symmetric: Alice cannot read Bob tenant either", async () => {
    const { wsBob, bobMission } = await setupTwoTenants();
    const alice = asUser(ALICE);
    assert.equal((await alice.entities.Mission.filter({ workspace_id: wsBob }, "-created_date", 50)).length, 0);
    await deniedGet(alice, "Mission", bobMission.id);
    assert.equal((await alice.entities.CustomerCase.filter({ workspace_id: wsBob }, "-created_date", 50)).length, 0);
    assert.equal((await alice.entities.Environment.filter({ workspace_id: wsBob }, "-created_date", 50)).length, 0);
  });

  it("Stream / Objective / Plan / Policy / Belief / Deliberation / Checkpoint: Bob sees none of Alice's", async () => {
    const { wsAlice, aliceMission, aliceObjective } = await setupTwoTenants();
    const bob = asUser(BOB);
    assert.equal((await bob.entities.Stream.filter({ workspace_id: wsAlice }, "-created_date", 50)).length, 0);
    assert.equal((await bob.entities.Objective.filter({ workspace_id: wsAlice }, "-created_date", 50)).length, 0);
    await deniedGet(bob, "Objective", aliceObjective.id);
    assert.equal((await bob.entities.Plan.filter({ workspace_id: wsAlice }, "-created_date", 50)).length, 0);
    assert.equal((await bob.entities.Plan.filter({ objective_id: aliceObjective.id }, "-created_date", 50)).length, 0);
    assert.equal((await bob.entities.Policy.filter({ workspace_id: wsAlice }, "-created_date", 50)).length, 0);
    assert.equal((await bob.entities.Belief.filter({ workspace_id: wsAlice }, "-created_date", 50)).length, 0);
    assert.equal((await bob.entities.Deliberation.filter({ workspace_id: wsAlice }, "-created_date", 50)).length, 0);
    assert.equal((await bob.entities.Checkpoint.filter({ mission_id: aliceMission.id }, "-created_date", 50)).length, 0);
    assert.equal((await bob.entities.Checkpoint.filter({ workspace_id: wsAlice }, "-created_date", 50)).length, 0);
  });

  it("ServiceAccountToken: end-user RLS all false — Bob cannot read Alice machine credentials", async () => {
    const { aliceSa, wsAlice, sr } = await setupTwoTenants();
    const bob = asUser(BOB);
    await deniedGet(bob, "ServiceAccountToken", aliceSa.id);
    assert.equal(
      (await bob.entities.ServiceAccountToken.filter({ id: aliceSa.id }, "-created_date", 20)).length,
      0,
    );
    // Service role still sees the row — proving the seed exists and Bob's deny is not vacuous.
    const row = await sr.entities.ServiceAccountToken.get(aliceSa.id);
    assert.equal(row.workspace_id, wsAlice);
  });
});
