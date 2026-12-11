/**
 * Cross-workspace claim isolation + duplicate claim race (in-memory).
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";

/** Registered for every workspace in the in-memory store below. */
const REPO = "acme/api";
import { enqueueMachineMission } from "../base44/shared/enqueue-machine-mission.js";
import {
  isClaimableByMachine,
  mintClaimToken,
  digestClaimToken,
  claimTokenMatchesStored,
  memberMissionExposesClaimSecret,
} from "../base44/shared/machine-claim.js";

function memSr() {
  const tables = {
    Mission: new Map(),
    Contract: new Map(),
    Repository: new Map(),
    Step: new Map(),
  };
  let n = 0;
  const id = (p) => `${p}-${++n}`;
  return {
    entities: {
      Mission: {
        async create(row) {
          const rec = { id: id("mission"), ...row };
          tables.Mission.set(rec.id, rec);
          return { ...rec };
        },
        async update(mid, patch) {
          const cur = tables.Mission.get(mid);
          const next = { ...cur, ...patch };
          tables.Mission.set(mid, next);
          return { ...next };
        },
        async get(mid) { return tables.Mission.get(mid) ? { ...tables.Mission.get(mid) } : null; },
        async filter(q) {
          return [...tables.Mission.values()].filter((r) =>
            Object.entries(q || {}).every(([k, v]) => r[k] === v));
        },
      },
      Contract: {
        async create(row) {
          const rec = { id: id("contract"), ...row };
          tables.Contract.set(rec.id, rec);
          return { ...rec };
        },
        async filter(q) {
          return [...tables.Contract.values()].filter((r) =>
            Object.entries(q || {}).every(([k, v]) => r[k] === v));
        },
      },
      /* Every machine mission must name a repository the workspace registered.
       * These tests are about leases and isolation, so the store answers for
       * any workspace and `mission-rls-tenancy.test.js` owns the rule. */
      Repository: {
        async filter(q = {}) {
          return [{ id: "r1", workspace_id: q.workspace_id || "ws1", full_name: REPO, status: "active" }];
        },
      },
    },
    _tables: tables,
  };
}

describe("machine claim isolation", () => {
  it("workspace A mission is not listed under workspace B filter", async () => {
    const sr = memSr();
    const steps = [];
    const enq = await enqueueMachineMission(sr, {
      workspace: { id: "ws-a", owner_email: "alice@ex.co", member_emails: ["alice@ex.co"], acl_epoch: 1 },
      ownerEmail: "alice@ex.co",
      members: ["alice@ex.co"],
      goal: "alice secret",
      repo: REPO,
      appendStep: async (_s, step) => { steps.push(step); },
    });
    assert.equal(enq.ok, true);
    const bobView = await sr.entities.Mission.filter({
      workspace_id: "ws-b",
      source: "cli",
      status: "running",
    });
    assert.equal(bobView.length, 0);
    const aliceView = await sr.entities.Mission.filter({
      workspace_id: "ws-a",
      source: "cli",
      status: "running",
    });
    assert.equal(aliceView.length, 1);
    assert.equal(aliceView[0].id, enq.mission_id);
  });

  it("second machine cannot claim while first lease is fresh", async () => {
    const sr = memSr();
    const enq = await enqueueMachineMission(sr, {
      workspace: { id: "ws1", owner_email: "a@ex.co", member_emails: ["a@ex.co"], acl_epoch: 1 },
      ownerEmail: "a@ex.co",
      members: ["a@ex.co"],
      goal: "race",
      repo: REPO,
      appendStep: async () => {},
    });
    const tok1 = mintClaimToken("m1");
    const tok2 = mintClaimToken("m2");
    const dig1 = await digestClaimToken(tok1);
    await sr.entities.Mission.update(enq.mission_id, {
      lease_holder: dig1,
      leased_at: new Date().toISOString(),
    });
    const claimed = await sr.entities.Mission.get(enq.mission_id);
    assert.equal(await claimTokenMatchesStored(claimed.lease_holder, tok1), true);
    assert.equal(isClaimableByMachine(claimed), false);
    assert.equal(await claimTokenMatchesStored(claimed.lease_holder, tok2), false);
    assert.equal(memberMissionExposesClaimSecret(claimed, tok1), false);
  });
});
