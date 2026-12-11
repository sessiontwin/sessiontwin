/**
 * Concurrent founder-chain advances and case ingest.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  planFounderChain,
  spawnFounderChain,
  advanceFounderChain,
} from "../base44/shared/founder-orchestrator.js";
import { ingestCaseMessage } from "../base44/shared/customer-ops.js";
import {
  reset,
  seedWorkspace,
  setUser,
  createClient,
  createClientFromRequest,
  rules,
} from "./harness/base44-fake.js";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function loadEntityRules() {
  const dir = join(root, "base44/entities");
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".json"))) {
    const schema = JSON.parse(readFileSync(join(dir, f), "utf8"));
    const name = schema.name || f.replace(".json", "");
    if (schema.rls) rules.set(name, schema.rls);
  }
}

/** Unsigned step append for concurrency tests — signature path is covered elsewhere. */
async function appendStepStub(sr, step) {
  const [last] = await sr.entities.Step.filter({ mission_id: step.mission_id }, "-seq", 1);
  const seq = last ? last.seq + 1 : 0;
  return sr.entities.Step.create({
    ...step,
    seq,
    state: "done",
    signer: "test",
    signature: "test",
    leaf_hash: `leaf-${seq}`,
  });
}

describe("concurrency reliability", () => {
  it("parallel advanceFounderChain creates at most one payment approval", async () => {
    loadEntityRules();
    reset();
    const user = { email: "founder@test.co", id: "u-f", role: "user" };
    setUser(user);
    const client = createClient();
    const sr = client.asServiceRole;
    const wsId = seedWorkspace(user);
    const ws = await sr.entities.Workspace.get(wsId);
    const identity = { runtime: "test", model: "test" };

    const { parent } = await spawnFounderChain(sr, {
      workspace: ws,
      ownerEmail: user.email,
      members: [user.email],
      instruction: "Check insurance emails and pay coverage max $200",
      identity,
      appendStepFn: appendStepStub,
    });

    const results = await Promise.all([
      advanceFounderChain(sr, parent.id, identity, appendStepStub),
      advanceFounderChain(sr, parent.id, identity, appendStepStub),
      advanceFounderChain(sr, parent.id, identity, appendStepStub),
    ]);

    const approvals = await sr.entities.Approval.filter({ kind: "payment" }, "-created_date", 50);
    const open = approvals.filter((a) => !a.answered);
    assert.ok(open.length <= 1, `expected ≤1 open payment, got ${open.length}`);
    const useful = results.filter((r) => r.paymentApproval || r.error === "chain_busy" || r.completed);
    assert.ok(useful.length >= 1);
  });

  it("parallel ingest same customer does not leave multiple open cases", async () => {
    loadEntityRules();
    reset();
    const user = { email: "founder@test.co", id: "u-f", role: "user" };
    setUser(user);
    const client = createClient();
    const sr = client.asServiceRole;
    const wsId = seedWorkspace(user);
    const ws = await sr.entities.Workspace.get(wsId);

    const payloads = Array.from({ length: 8 }, (_, i) => ({
      workspace: ws,
      ownerEmail: user.email,
      members: [user.email],
      customerEmail: "cust@acme.co",
      customerName: "Cust",
      channel: "email",
      subject: `Help ${i}`,
      body: "We need a refund urgently",
      authorEmail: "cust@acme.co",
      externalId: `ext-${i}-${Math.random().toString(36).slice(2)}`,
    }));

    await Promise.all(payloads.map((p) => ingestCaseMessage(sr, p)));

    const cases = await sr.entities.CustomerCase.filter(
      { workspace_id: wsId, customer_email: "cust@acme.co" },
      "created_date",
      50,
    );
    const open = cases.filter((c) => !["resolved", "closed"].includes(c.status));
    assert.equal(
      open.length,
      1,
      `expected 1 open case, got ${open.length}: ${open.map((c) => c.id).join(",")}`,
    );
  });

  it("planFounderChain still orders payment last under concurrent planning", () => {
    const plans = Array.from({ length: 20 }, () =>
      planFounderChain("Check email and insurance then pay max $50"));
    for (const plan of plans) {
      assert.equal(plan.steps[plan.steps.length - 1].requires_payment, true);
    }
  });

  it("invite × remove cross-churn leaves membership consistent with Agent RLS", async () => {
    loadEntityRules();
    reset();
    const alice = { email: "founder@test.co", id: "u-f", role: "user" };
    const bob = { email: "bob@test.co", id: "u-b", role: "user" };
    setUser(alice);
    const client = createClient();
    const sr = client.asServiceRole;
    const wsId = seedWorkspace(alice);
    await sr.entities.Agent.create({
      workspace_id: wsId,
      owner_email: alice.email,
      member_emails: [alice.email],
      display_name: "X",
      role_title: "E",
      department_id: "engineering",
      executor_uri: "agent://worker",
      status: "active",
      hire_phase: "ready",
      acl_epoch: 0,
      hired_at: new Date().toISOString(),
    });

    const { inviteWorkspaceMember, removeWorkspaceMember } = await import(
      "../base44/shared/hire-agent.js"
    );

    await Promise.allSettled([
      inviteWorkspaceMember(sr, wsId, bob.email),
      removeWorkspaceMember(sr, wsId, bob.email),
      inviteWorkspaceMember(sr, wsId, bob.email),
      removeWorkspaceMember(sr, wsId, bob.email),
    ]);

    // Settle: one more invite then remove so final state is definitive.
    await inviteWorkspaceMember(sr, wsId, bob.email);
    await removeWorkspaceMember(sr, wsId, bob.email);

    const ws = await sr.entities.Workspace.get(wsId);
    const members = (ws.member_emails || []).map((e) => String(e).toLowerCase());
    assert.equal(members.includes(bob.email), false);
    const bobClient = createClientFromRequest(
      new Request("http://x", { headers: { "x-user": JSON.stringify(bob) } }),
    );
    assert.equal(
      (await bobClient.entities.Agent.filter({ workspace_id: wsId }, "-hired_at", 20)).length,
      0,
    );
  });

  /* QA-39 (audit 2026-11-13): this case used to be `assert.ok(true, …)` citing a
   * README sentence that does not exist — a tautology counted toward the floor.
   * What "app-layer fence" means in code is the lease on the chain parent
   * (founder-orchestrator.js advanceFounderChain): a fresh lease held by another
   * advancer refuses the advance before any step runs, and a stale one does
   * not. The observable is `error: "chain_busy"` with no payment Approval
   * minted, against the same chain progressing once the lease is stale. */
  it("app-layer fence: a fresh lease held by another advancer refuses the advance and mints nothing", async () => {
    loadEntityRules();
    reset();
    const user = { email: "founder@test.co", id: "u-f", role: "user" };
    setUser(user);
    const client = createClient();
    const sr = client.asServiceRole;
    const wsId = seedWorkspace(user);
    const ws = await sr.entities.Workspace.get(wsId);
    const identity = { runtime: "test", model: "test" };

    const { parent } = await spawnFounderChain(sr, {
      workspace: ws,
      ownerEmail: user.email,
      members: [user.email],
      instruction: "Check insurance emails and pay coverage max $200",
      identity,
      appendStepFn: appendStepStub,
    });

    const payments = async () => sr.entities.Approval.filter({ kind: "payment" }, "-created_date", 50);
    const before = (await payments()).length;

    await sr.entities.Mission.update(parent.id, {
      lease_holder: "chain-someone-else",
      leased_at: new Date().toISOString(),
    });
    const fenced = await advanceFounderChain(sr, parent.id, identity, appendStepStub);
    assert.equal(fenced.error, "chain_busy", `a fresh foreign lease did not fence the advance: ${JSON.stringify(fenced)}`);
    assert.equal(fenced.paymentApproval, null);
    assert.equal(fenced.completed, false);
    assert.equal((await payments()).length, before, "the fenced advance minted a payment approval");
    assert.equal((await sr.entities.Mission.get(parent.id)).lease_holder, "chain-someone-else",
      "the refused advance released a lease it never held");

    /* Control: the same chain with the lease gone stale is NOT refused, so the
     * refusal above is the fence and not a chain that cannot advance at all. */
    await sr.entities.Mission.update(parent.id, {
      leased_at: new Date(Date.now() - 10 * 60_000).toISOString(),
    });
    const after = await advanceFounderChain(sr, parent.id, identity, appendStepStub);
    assert.notEqual(after.error, "chain_busy", `a stale lease still fenced the advance: ${JSON.stringify(after)}`);
    assert.ok(after.paymentApproval || after.completed,
      `the unfenced advance made no progress, so the control proves nothing: ${JSON.stringify(after)}`);
  });

  it("advanceFounderChain finds children even when workspace has >100 newer missions", async () => {
    loadEntityRules();
    reset();
    const user = { email: "founder@test.co", id: "u-f", role: "user" };
    setUser(user);
    const client = createClient();
    const sr = client.asServiceRole;
    const wsId = seedWorkspace(user);
    const ws = await sr.entities.Workspace.get(wsId);
    const identity = { runtime: "test", model: "test" };

    const { parent } = await spawnFounderChain(sr, {
      workspace: ws,
      ownerEmail: user.email,
      members: [user.email],
      instruction: "Check insurance emails and pay coverage max $200",
      identity,
      appendStepFn: appendStepStub,
    });

    // Flood workspace with newer unrelated missions (would hide children under a
    // workspace-recency filter capped at 100).
    for (let i = 0; i < 110; i++) {
      await sr.entities.Mission.create({
        workspace_id: wsId,
        owner_email: user.email,
        workspace_member_emails: [user.email],
        goal: `noise-${i}`,
        status: "completed",
        created_date: new Date(Date.now() + i * 1000).toISOString(),
      });
    }

    const result = await advanceFounderChain(sr, parent.id, identity, appendStepStub);
    assert.notEqual(result.completed, true, "must not falsely complete a chain with live children");
    const approvals = await sr.entities.Approval.filter({ kind: "payment" }, "-created_date", 20);
    assert.ok(
      result.paymentApproval || approvals.some((a) => !a.answered),
      "payment gate must still be discoverable",
    );
  });

  it("email specialist failure does not mark the child completed", async () => {
    loadEntityRules();
    reset();
    const user = { email: "founder@test.co", id: "u-f", role: "user" };
    setUser(user);
    const client = createClient();
    const sr = client.asServiceRole;
    const wsId = seedWorkspace(user);
    const ws = await sr.entities.Workspace.get(wsId);
    const identity = { runtime: "test", model: "test" };

    // Connected mail with corrupt ciphertext → decrypt throws → fail closed.
    await sr.entities.MailConnection.create({
      workspace_id: wsId,
      status: "active",
      gmail_address: "founder@test.co",
      token_ciphertext: "not-valid-base64!!!",
      token_iv: "also-bad",
    });

    const { parent } = await spawnFounderChain(sr, {
      workspace: ws,
      ownerEmail: user.email,
      members: [user.email],
      instruction: "Check insurance emails only",
      identity,
      appendStepFn: appendStepStub,
    });

    const result = await advanceFounderChain(sr, parent.id, identity, appendStepStub);
    assert.equal(result.error, "email_step_failed");
    assert.notEqual(result.completed, true);
    const emailChild = (await sr.entities.Mission.filter({ parent_mission_id: parent.id }, "chain_order", 20))
      .find((c) => c.chain_specialist === "email");
    assert.ok(emailChild);
    assert.equal(emailChild.status, "failed");
  });

  it("empty child refetch does not mark parent completed", async () => {
    loadEntityRules();
    reset();
    const user = { email: "founder2@test.co", id: "u-f2", role: "user" };
    setUser(user);
    const client = createClient();
    const sr = client.asServiceRole;
    const parent = await sr.entities.Mission.create({
      workspace_id: seedWorkspace(user),
      owner_email: user.email,
      fleet_role: "parent",
      status: "running",
      goal: "orphan parent",
    });
    const result = await advanceFounderChain(sr, parent.id, { runtime: "t" }, appendStepStub);
    assert.equal(result.completed, false);
    assert.equal(result.error, "chain_children_missing");
    const refreshed = await sr.entities.Mission.get(parent.id);
    assert.notEqual(refreshed.status, "completed");
  });
});
