/**
 * Adversarial LWW failure modes under Base44-shaped storage.
 *
 * This file pins the RAW behaviour of the platform: what happens when writers
 * go straight at the entity layer, with no ControlStore in the way. Every
 * failure demonstrated here is real and still reachable by new code that
 * bypasses ControlStore — that is why the demonstrations stay.
 *
 * The closures live next door in test/control-plane-soft-cas.test.js, which
 * reproduces each race and then shows the ControlStore path surviving the same
 * interleaving:
 *   - lost update on ACL member_emails  → closed by casSetUnion (add/add)
 *   - duplicate mission enqueue         → closed for dispatch by enqueue({dedupeKey})
 *   - stale ACL denorm read             → closed at every call site (guard test)
 *   - free-tier cap not enforced        → closed by the two-phase reserve lock
 *
 * What remains genuinely OPEN under Base44 LWW is enumerated as OPEN_RACES in
 * base44/shared/control-store.js, with the exact interleaving, the missing
 * platform primitive and the migration step for each:
 *   dual-claim-late-write · acl-add-remove-same-member ·
 *   duplicate-enqueue-rows · billing-no-atomic-increment
 * (`stale-acl-denorm-read` was CLOSED 2026-08-09 and removed from OPEN_RACES.)
 *
 * Soft-CAS mitigations are not atomic / not serializable — see concurrencyCeiling.
 * See docs/CONTROL-PLANE-MIGRATION.md (OPEN races, §8 measured numbers).
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  Base44LwwAdapter,
  concurrencyCeiling,
  preimageMatches,
  softCasSettle,
  SOFT_CAS_SETTLE_MS,
} from "../base44/shared/control-store.js";
import {
  digestClaimToken,
  expectedLeasePreimage,
  leasePreimageMatches,
  mintClaimToken,
} from "../base44/shared/machine-claim.js";
import { bumpUsage, canStartMission, usageForWorkspace } from "../base44/shared/billing.js";
import { canMutateMission, canReadMission, isWorkspaceMember } from "../base44/shared/access.js";

function memoryEntities() {
  const tables = {
    Mission: new Map(),
    Workspace: new Map(),
  };
  let seq = 0;
  const nextId = (p) => `${p}-${++seq}`;

  function entity(name) {
    const map = tables[name];
    return {
      async get(id) {
        return map.get(id) ? { ...map.get(id) } : null;
      },
      async update(id, patch) {
        const cur = map.get(id);
        if (!cur) throw new Error("missing");
        // LWW: last write wins — no version check.
        const next = { ...cur, ...patch };
        map.set(id, next);
        return { ...next };
      },
      async create(row) {
        const rec = { id: row.id || nextId(name.toLowerCase()), ...row };
        map.set(rec.id, rec);
        return { ...rec };
      },
      async filter(q) {
        return [...map.values()]
          .filter((r) => Object.entries(q).every(([k, v]) => r[k] === v))
          .map((r) => ({ ...r }));
      },
    };
  }

  return {
    tables,
    entities: {
      Mission: entity("Mission"),
      Workspace: entity("Workspace"),
    },
  };
}

describe("ControlStore concurrencyCeiling honesty", () => {
  it("declares soft-CAS only — not serializable", () => {
    assert.equal(concurrencyCeiling.model, "soft-CAS");
    assert.equal(concurrencyCeiling.serializable, false);
    assert.match(concurrencyCeiling.note, /not provide serializable/i);
    const store = new Base44LwwAdapter(memoryEntities());
    assert.equal(store.concurrencyCeiling.serializable, false);
  });
});

describe("LWW attack: dual claim race", () => {
  it("OPEN without settle: two writers both overwrite lease_holder (classic LWW)", async () => {
    const sr = memoryEntities();
    const m = await sr.entities.Mission.create({
      id: "m-dual",
      kind: "machine_queue",
      status: "running",
      lease_holder: null,
      leased_at: null,
    });
    const tokA = mintClaimToken("a");
    const tokB = mintClaimToken("b");
    const digA = await digestClaimToken(tokA);
    const digB = await digestClaimToken(tokB);

    // Both read empty lease, both write — last writer wins; both believe they hold.
    const expected = expectedLeasePreimage(m);
    const freshA = await sr.entities.Mission.get(m.id);
    const freshB = await sr.entities.Mission.get(m.id);
    assert.equal(leasePreimageMatches(freshA, expected), true);
    assert.equal(leasePreimageMatches(freshB, expected), true);

    await sr.entities.Mission.update(m.id, {
      lease_holder: digA,
      leased_at: "2026-08-09T12:00:00.000Z",
    });
    await sr.entities.Mission.update(m.id, {
      lease_holder: digB,
      leased_at: "2026-08-09T12:00:01.000Z",
    });

    const final = await sr.entities.Mission.get(m.id);
    assert.equal(final.lease_holder, digB, "LWW last writer wins");
    // Writer A still holds digA locally — dual claim failure mode.
    assert.notEqual(digA, digB);
    assert.equal(final.lease_holder === digA, false);
  });

  it("MITIGATED by soft-CAS settle: loser detects overwrite after settle", async () => {
    const sr = memoryEntities();
    await sr.entities.Mission.create({
      id: "m-cas",
      kind: "machine_queue",
      status: "running",
      lease_holder: null,
      leased_at: null,
    });
    const store = new Base44LwwAdapter(sr, { settleMs: 5 });
    const digA = await digestClaimToken(mintClaimToken("a"));
    const digB = await digestClaimToken(mintClaimToken("b"));

    // A writes; before A's settle completes, B overwrites (simulated).
    await sr.entities.Mission.update("m-cas", {
      lease_holder: digA,
      leased_at: "2026-08-09T12:00:00.000Z",
    });
    await sr.entities.Mission.update("m-cas", {
      lease_holder: digB,
      leased_at: "2026-08-09T12:00:01.000Z",
    });

    const settleA = await softCasSettle(
      () => sr.entities.Mission.get("m-cas"),
      { lease_holder: digA },
      5,
    );
    assert.equal(settleA.ok, false, "A must refuse after settle sees B");
    assert.equal(settleA.value.lease_holder, digB);

    // Full cas() path: second writer with stale null preimage loses.
    const lost = await store.cas(
      "Mission",
      "m-cas",
      { lease_holder: null, leased_at: null },
      { lease_holder: digA, leased_at: "2026-08-09T12:00:02.000Z" },
    );
    assert.equal(lost.ok, false);
    assert.equal(lost.code, "cas_mismatch");
  });
});

describe("LWW attack: lost update on ACL member_emails", () => {
  it("OPEN: concurrent invite patches drop a member (no soft-CAS on ACL write)", async () => {
    const sr = memoryEntities();
    await sr.entities.Workspace.create({
      id: "ws-acl",
      owner_email: "owner@x.co",
      member_emails: ["owner@x.co"],
      acl_epoch: 0,
    });

    const snap1 = await sr.entities.Workspace.get("ws-acl");
    const snap2 = await sr.entities.Workspace.get("ws-acl");

    // Writer1 adds alice; writer2 adds bob — both base on [owner].
    await sr.entities.Workspace.update("ws-acl", {
      member_emails: [...snap1.member_emails, "alice@x.co"],
      acl_epoch: 1,
    });
    await sr.entities.Workspace.update("ws-acl", {
      member_emails: [...snap2.member_emails, "bob@x.co"],
      acl_epoch: 1,
    });

    const final = await sr.entities.Workspace.get("ws-acl");
    assert.equal(final.member_emails.includes("alice@x.co"), false, "alice lost — OPEN under LWW");
    assert.equal(final.member_emails.includes("bob@x.co"), true);
    assert.equal(
      preimageMatches(snap1, { member_emails: ["owner@x.co", "alice@x.co"] }),
      false,
    );
  });
});

describe("LWW attack: duplicate mission enqueue race", () => {
  it("OPEN: two enqueue creates with same idempotency intent both succeed", async () => {
    const sr = memoryEntities();
    const store = new Base44LwwAdapter(sr, { settleMs: 1 });
    const fields = {
      workspace_id: "ws1",
      goal: "same goal",
      kind: "machine_queue",
      status: "running",
      hire_request_id: "req-dup", // intent key — Base44 does not enforce uniqueness
    };
    const a = await store.enqueue("machine_queue", fields);
    const b = await store.enqueue("machine_queue", fields);
    assert.equal(a.ok, true);
    assert.equal(b.ok, true);
    assert.notEqual(a.id, b.id, "two Mission rows — OPEN duplicate enqueue");
    const all = await sr.entities.Mission.filter({ hire_request_id: "req-dup" });
    assert.equal(all.length, 2);
  });
});

describe("LWW attack: stale ACL after remove_member (heal lag)", () => {
  it("OPEN read via stale denorm; mutate fail-closed without workspace; live ws blocks", () => {
    const workspace = {
      id: "ws1",
      owner_email: "owner@x.co",
      member_emails: ["owner@x.co"], // bob removed on Workspace
      acl_epoch: 3,
    };
    const mission = {
      id: "m1",
      owner_email: "owner@x.co",
      workspace_id: "ws1",
      workspace_member_emails: ["owner@x.co", "bob@x.co"], // stale denorm
      acl_epoch: 2, // behind workspace
    };

    // Live workspace check blocks when workspace provided (mitigated path).
    assert.equal(isWorkspaceMember(workspace, "bob@x.co"), false);
    assert.equal(canMutateMission(mission, "bob@x.co", workspace), false);
    assert.equal(canReadMission(mission, "bob@x.co", workspace), false);

    // CLOSED 2026-08-09: this asserted `true` and was labelled an OPEN heal-lag
    // window — a removed teammate kept read access via the stale denormalized list
    // whenever a caller omitted the live workspace. `canReadMission` now fail-closes
    // on a workspace-scoped mission with no workspace, exactly as `canMutateMission`
    // always did. The assertion is inverted because the behaviour improved, not to
    // accommodate a change: `false` is what this test's own comment wanted.
    assert.equal(
      canReadMission(mission, "bob@x.co", null),
      false,
      "scoped mission + no live workspace must fail closed, not fall back to the stale denorm list",
    );
    // MITIGATED: canMutateMission fail-closes when workspace omitted but mission is scoped.
    assert.equal(
      canMutateMission(mission, "bob@x.co", null),
      false,
      "mutate without workspace is fail-closed when workspace_id set",
    );
  });
});

describe("LWW attack: billing counter lost update", () => {
  it("OPEN without usage_claim: two bumpUsage writes both from used=0 → undercount", async () => {
    const sr = memoryEntities();
    await sr.entities.Workspace.create({
      id: "ws-bill",
      plan: "free",
      runs_this_month: 0,
      runs_month_key: usageForWorkspace({}).month_key,
      member_emails: ["o@x.co"],
      owner_email: "o@x.co",
    });

    const a = await sr.entities.Workspace.get("ws-bill");
    const b = await sr.entities.Workspace.get("ws-bill");
    assert.equal(canStartMission(a).allowed, true);

    await sr.entities.Workspace.update("ws-bill", bumpUsage(a));
    await sr.entities.Workspace.update("ws-bill", bumpUsage(b));

    const final = await sr.entities.Workspace.get("ws-bill");
    assert.equal(
      final.runs_this_month,
      1,
      "two free runs reserved but counter shows 1 — OPEN lost update",
    );
  });

  it("MITIGATED (best-effort): usage_claim soft-CAS detects lost write like reserveMissionRun", async () => {
    const sr = memoryEntities();
    const mk = usageForWorkspace({}).month_key;
    await sr.entities.Workspace.create({
      id: "ws-bill2",
      plan: "free",
      runs_this_month: 0,
      runs_month_key: mk,
      usage_claim: null,
      owner_email: "o@x.co",
      member_emails: ["o@x.co"],
    });

    // Simulate two reserves: both compute used=0; first settles with token-a;
    // second writes token-b — first's settle re-read fails.
    await sr.entities.Workspace.update("ws-bill2", {
      ...bumpUsage({ runs_this_month: 0, runs_month_key: mk }),
      usage_claim: "token-a",
    });
    await sr.entities.Workspace.update("ws-bill2", {
      ...bumpUsage({ runs_this_month: 0, runs_month_key: mk }),
      usage_claim: "token-b",
    });

    const settleA = await softCasSettle(
      () => sr.entities.Workspace.get("ws-bill2"),
      { usage_claim: "token-a" },
      5,
    );
    assert.equal(settleA.ok, false, "first writer must retry / refuse");
    assert.equal(settleA.value.usage_claim, "token-b");
    // Counter still undercounted (OPEN residual) — soft-CAS detects conflict
    // but does not merge increments without retry loop.
    assert.equal(settleA.value.runs_this_month, 1);
  });
});

describe("Base44LwwAdapter cas contract", () => {
  it("cas succeeds when preimage matches and settle holds", async () => {
    const sr = memoryEntities();
    await sr.entities.Mission.create({
      id: "m-ok",
      lease_holder: null,
      leased_at: null,
    });
    const store = new Base44LwwAdapter(sr, { settleMs: Math.min(5, SOFT_CAS_SETTLE_MS) });
    const dig = await digestClaimToken(mintClaimToken("host"));
    const r = await store.cas(
      "Mission",
      "m-ok",
      { lease_holder: null, leased_at: null },
      { lease_holder: dig, leased_at: "2026-08-09T00:00:00.000Z" },
    );
    assert.equal(r.ok, true);
    assert.equal(r.value.lease_holder, dig);
  });
});
