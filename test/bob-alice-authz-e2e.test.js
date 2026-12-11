/**
 * Bob → Alice authz E2E (handler-level gates, no live Base44).
 *
 * Complements Deno `auth-run.js` and `tenant-isolation-matrix.test.js` by
 * exercising the same decision points answer/verify/audit/billing use:
 * canMutateMission / canReadMission / isWorkspaceMember, plus customer-ops
 * case_id isolation and machine-claim digest isolation.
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
  canReadMission,
  canMutateMission,
  isWorkspaceMember,
} from "../base44/shared/access.js";
import { usageForWorkspace, canStartMission } from "../base44/shared/billing.js";
import { ingestCaseMessage } from "../base44/shared/customer-ops.js";
import {
  mintClaimToken,
  digestClaimToken,
  claimTokenMatchesStored,
  memberMissionExposesClaimSecret,
  isClaimableByMachine,
} from "../base44/shared/machine-claim.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const ALICE = { email: "alice@authz-e2e.test", id: "u-alice", role: "user" };
const BOB = { email: "bob@authz-e2e.test", id: "u-bob", role: "user" };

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

/**
 * Mirrors answer/entry.js + verify/entry.js mutate gate (non-admin, non-internal).
 * Returns HTTP-shaped status the handlers would return.
 */
function answerVerifyMutateGate(user, mission, workspace) {
  if (!user?.email) return { status: 401, error: "Unauthorized" };
  if (mission?.workspace_id && !workspace && user.role !== "admin") {
    return { status: 403, error: "forbidden" };
  }
  const allowed = user.role === "admin" || canMutateMission(mission, user.email, workspace);
  if (!mission || !allowed) return { status: 403, error: "forbidden" };
  return { status: 200, ok: true };
}

/** Mirrors audit/entry.js read gate (non-admin). */
function auditReadGate(user, mission, workspace) {
  if (!user?.email) return { status: 401, error: "Unauthorized" };
  if (mission?.workspace_id && !workspace && user.role !== "admin") {
    return { status: 404, error: "mission not found" };
  }
  const allowed = user.role === "admin" || canReadMission(mission, user.email, workspace);
  if (!mission || !allowed) return { status: 404, error: "mission not found" };
  return { status: 200, ok: true };
}

/** Mirrors billing/entry.js membership check before status/checkout. */
function billingMemberGate(user, workspace) {
  if (!workspace) return { status: 404, error: "workspace not found" };
  if (!isWorkspaceMember(workspace, user.email)) {
    return { status: 403, error: "forbidden" };
  }
  return { status: 200, ok: true, usage: usageForWorkspace(workspace) };
}

async function setupAliceBob() {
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
    goal: "Alice private mutate target",
    status: "running",
    is_public: false,
    acl_epoch: 0,
  });
  const alicePublic = await sr.entities.Mission.create({
    workspace_id: wsAlice,
    owner_email: ALICE.email,
    workspace_member_emails: [ALICE.email],
    goal: "Alice exhibit",
    status: "completed",
    is_public: true,
    acl_epoch: 0,
  });
  const bobMission = await sr.entities.Mission.create({
    workspace_id: wsBob,
    owner_email: BOB.email,
    workspace_member_emails: [BOB.email],
    goal: "Bob own mission",
    status: "running",
    source: "cli",
    kind: "machine_queue",
    lease_holder: null,
    acl_epoch: 0,
  });

  const aliceApproval = await sr.entities.Approval.create({
    mission_id: aliceMission.id,
    owner_email: ALICE.email,
    workspace_member_emails: [ALICE.email],
    question: "Ship Alice?",
    options: ["approve", "deny"],
    answered: false,
  });

  const aliceCase = await sr.entities.CustomerCase.create({
    workspace_id: wsAlice,
    owner_email: ALICE.email,
    member_emails: [ALICE.email],
    customer_email: "cust@alice.authz",
    subject: "Alice case secret",
    status: "open",
    open_issues: [],
    resolved_issues: [],
    products_used: [],
    policy_refs: [],
    linked_mission_ids: [],
  });
  const bobCase = await sr.entities.CustomerCase.create({
    workspace_id: wsBob,
    owner_email: BOB.email,
    member_emails: [BOB.email],
    customer_email: "cust@bob.authz",
    subject: "Bob case secret",
    status: "open",
    open_issues: [],
    resolved_issues: [],
    products_used: [],
    policy_refs: [],
    linked_mission_ids: [],
  });

  return {
    sr,
    wsAlice: await sr.entities.Workspace.get(wsAlice),
    wsBob: await sr.entities.Workspace.get(wsBob),
    aliceMission,
    alicePublic,
    bobMission,
    aliceApproval,
    aliceCase,
    bobCase,
  };
}

describe("Bob→Alice authz E2E — handler gates without live Base44", () => {
  it("Bob denied Alice mission mutate; Alice ok (answer/verify path)", async () => {
    const { wsAlice, aliceMission } = await setupAliceBob();

    const bobGate = answerVerifyMutateGate(BOB, aliceMission, wsAlice);
    assert.equal(bobGate.status, 403, "Bob must not answer/verify Alice mission");
    assert.equal(canMutateMission(aliceMission, BOB.email, wsAlice), false);

    const aliceGate = answerVerifyMutateGate(ALICE, aliceMission, wsAlice);
    assert.equal(aliceGate.status, 200);
    assert.equal(canMutateMission(aliceMission, ALICE.email, wsAlice), true);

    // Stale denormalized ACL naming Bob must not open mutate when live membership denies.
    const poisoned = {
      ...aliceMission,
      workspace_member_emails: [ALICE.email, BOB.email],
    };
    assert.equal(answerVerifyMutateGate(BOB, poisoned, wsAlice).status, 403);
  });

  it("public mission: Bob can read, cannot mutate (answer/verify vs audit)", async () => {
    const { wsAlice, alicePublic } = await setupAliceBob();

    assert.equal(canReadMission(alicePublic, BOB.email, wsAlice), true, "is_public opens read");
    assert.equal(auditReadGate(BOB, alicePublic, wsAlice).status, 200);

    assert.equal(canMutateMission(alicePublic, BOB.email, wsAlice), false);
    assert.equal(answerVerifyMutateGate(BOB, alicePublic, wsAlice).status, 403);

    assert.equal(answerVerifyMutateGate(ALICE, alicePublic, wsAlice).status, 200);
    assert.equal(auditReadGate(ALICE, alicePublic, wsAlice).status, 200);
  });

  it("private mission: Bob audit/read denied; Alice ok", async () => {
    const { wsAlice, aliceMission } = await setupAliceBob();
    assert.equal(auditReadGate(BOB, aliceMission, wsAlice).status, 404);
    assert.equal(canReadMission(aliceMission, BOB.email, wsAlice), false);
    assert.equal(auditReadGate(ALICE, aliceMission, wsAlice).status, 200);
  });

  it("billing: Bob is not a member of Alice workspace (403 path)", async () => {
    const { wsAlice, wsBob } = await setupAliceBob();
    assert.equal(billingMemberGate(BOB, wsAlice).status, 403);
    assert.equal(billingMemberGate(ALICE, wsAlice).status, 200);
    assert.equal(billingMemberGate(BOB, wsBob).status, 200);
    // Bob's free plan still gates his own starts — isolation, not free rides on Alice pro.
    assert.equal(canStartMission(wsAlice).allowed, true);
    assert.equal(isWorkspaceMember(wsAlice, BOB.email), false);
  });

  it("case_id cross-tenant: Alice ingest cannot attach to Bob's CustomerCase", async () => {
    const { sr, wsAlice, bobCase, aliceCase } = await setupAliceBob();
    const messages = [];
    // Thin wrapper: reuse real ingest + harness CaseMessage create.
    const wrap = {
      entities: {
        CustomerCase: sr.entities.CustomerCase,
        CaseMessage: {
          filter: (...a) => sr.entities.CaseMessage.filter(...a),
          create: async (row) => {
            const m = await sr.entities.CaseMessage.create(row);
            messages.push(m);
            return m;
          },
        },
      },
    };

    const result = await ingestCaseMessage(wrap, {
      workspace: wsAlice,
      ownerEmail: ALICE.email,
      members: [ALICE.email],
      customerEmail: "cust@alice.authz",
      channel: "email",
      subject: "Forged case_id attempt",
      body: "Please help — attaching Bob's case id",
      existingCaseId: bobCase.id,
    });

    assert.notEqual(result.case.id, bobCase.id, "must not write into Bob's case");
    assert.equal(result.case.workspace_id, wsAlice.id);
    // Prefer attach/open under Alice; may reuse aliceCase or create sibling in Alice ws.
    assert.ok(
      result.case.id === aliceCase.id || result.case.workspace_id === wsAlice.id,
    );
    const bobFresh = await sr.entities.CustomerCase.get(bobCase.id);
    assert.equal(bobFresh.subject, "Bob case secret");
    assert.ok(messages.every((m) => m.workspace_id === wsAlice.id));
  });

  it("claim token digest isolation: Alice digest ≠ Bob token; member row hides secret", async () => {
    const { sr, bobMission, aliceMission, wsAlice } = await setupAliceBob();

    const aliceTok = mintClaimToken("alice-host");
    const bobTok = mintClaimToken("bob-host");
    const aliceDig = await digestClaimToken(aliceTok);
    const bobDig = await digestClaimToken(bobTok);
    assert.notEqual(aliceDig, bobDig);
    assert.notEqual(aliceTok, bobTok);

    // Alice machine_queue mission with digest-only lease.
    const aliceQueue = await sr.entities.Mission.create({
      workspace_id: wsAlice.id,
      owner_email: ALICE.email,
      workspace_member_emails: [ALICE.email],
      goal: "Alice machine queue",
      status: "running",
      source: "cli",
      kind: "machine_queue",
      lease_holder: aliceDig,
      leased_at: new Date().toISOString(),
      acl_epoch: 0,
    });

    assert.equal(await claimTokenMatchesStored(aliceDig, aliceTok), true);
    assert.equal(await claimTokenMatchesStored(aliceDig, bobTok), false, "Bob token must not match Alice digest");
    assert.equal(await claimTokenMatchesStored(bobDig, aliceTok), false);
    assert.equal(isClaimableByMachine(aliceQueue), false);

    // Bob cannot mutate Alice's leased mission via answer/verify gate either.
    assert.equal(answerVerifyMutateGate(BOB, aliceQueue, wsAlice).status, 403);

    const aliceRow = await sr.entities.Mission.get(aliceQueue.id);
    assert.equal(memberMissionExposesClaimSecret(aliceRow, aliceTok), false);
    assert.ok(String(aliceRow.lease_holder).startsWith("claimdig:"));

    // Cross-tenant: Bob's mission digest never validates Alice's token.
    await sr.entities.Mission.update(bobMission.id, {
      lease_holder: bobDig,
      leased_at: new Date().toISOString(),
    });
    const bobRow = await sr.entities.Mission.get(bobMission.id);
    assert.equal(await claimTokenMatchesStored(bobRow.lease_holder, aliceTok), false);
    assert.equal(await claimTokenMatchesStored(bobRow.lease_holder, bobTok), true);

    // Entity RLS: Bob user client cannot get Alice mission by id.
    const bobClient = asUser(BOB);
    await assert.rejects(
      () => bobClient.entities.Mission.get(aliceQueue.id),
      (err) => /denied|forbidden|not found|404/i.test(String(err?.message || err)),
    );
    assert.equal(
      (await bobClient.entities.Mission.filter({ id: aliceMission.id }, "-created_date", 10)).length,
      0,
    );
  });

  it("fail-closed: workspace_id set but workspace missing blocks mutate", async () => {
    const mission = {
      id: "orphan",
      workspace_id: "ws-missing",
      owner_email: ALICE.email,
      workspace_member_emails: [ALICE.email],
    };
    assert.equal(answerVerifyMutateGate(ALICE, mission, null).status, 403);
    assert.equal(canMutateMission(mission, ALICE.email, null), false);
  });
});
