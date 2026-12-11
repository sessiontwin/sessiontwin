/**
 * Local hire → prompt → verify path (no live Base44 / LLM).
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  validateHireInput,
  executeHireTransaction,
  hireBootstrapContract,
} from "../base44/shared/hire-agent.js";
import { promptFor, contractIsOutputOnly, runtimeCodeContext } from "../base44/shared/worker-prompt.js";
import { parseReply } from "../base44/shared/steps.js";
import { runContract } from "../base44/shared/verify.js";
import { diversifyByWorkspace } from "../base44/shared/twin.js";

function matchQuery(r, q) {
  return Object.entries(q || {}).every(([k, v]) => {
    if (v && typeof v === "object" && !Array.isArray(v) && "$ne" in v) {
      if (r[k] === undefined || r[k] === null) return true;
      return String(r[k]) !== String(v.$ne);
    }
    return r[k] === v;
  });
}

function memorySr() {
  const tables = {
    Agent: new Map(),
    Mission: new Map(),
    Step: new Map(),
    Contract: new Map(),
  };
  let seq = 0;
  const id = (p) => `${p}-${++seq}`;
  return {
    tables,
    entities: {
      Agent: {
        async create(row) {
          const rec = { id: id("agent"), ...row };
          tables.Agent.set(rec.id, rec);
          return { ...rec };
        },
        async update(aid, patch) {
          const cur = tables.Agent.get(aid);
          const next = { ...cur, ...patch };
          tables.Agent.set(aid, next);
          return { ...next };
        },
        async delete(aid) { tables.Agent.delete(aid); },
        async filter(q) { return [...tables.Agent.values()].filter((r) => matchQuery(r, q)); },
      },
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
        async delete(mid) { tables.Mission.delete(mid); },
        async filter(q) { return [...tables.Mission.values()].filter((r) => matchQuery(r, q)); },
      },
      Contract: {
        async create(row) {
          const rec = { id: id("contract"), ...row };
          tables.Contract.set(rec.id, rec);
          return { ...rec };
        },
        async delete(cid) { tables.Contract.delete(cid); },
      },
      Step: {
        async create(row) {
          const rec = { id: id("step"), ...row };
          tables.Step.set(rec.id, rec);
          return rec;
        },
        async filter(q) { return [...tables.Step.values()].filter((r) => matchQuery(r, q)); },
      },
    },
  };
}

describe("hire → prompt → verify (local E2E)", () => {
  it("bootstrap hire grades a correct JSON answer as pass", async () => {
    const sr = memorySr();
    const hire = validateHireInput({
      display_name: "Jordan",
      department_id: "design",
      primary_mission_goal: "Own auth",
      executor_uri: "agent://worker",
    }).data;
    const result = await executeHireTransaction(sr, {
      workspace: { id: "ws1", acl_epoch: 0 },
      ownerEmail: "owner@x.co",
      members: ["owner@x.co"],
      hire,
      appendStepFn: async (_sr, step) => sr.entities.Step.create(step),
      identity: {},
    });
    assert.equal(result.ok, true);
    assert.ok(result.first_mission_id);

    const mission = sr.tables.Mission.get(result.first_mission_id);
    const contract = [...sr.tables.Contract.values()][0];
    assert.equal(contractIsOutputOnly(contract, mission), true);

    const steps = [...sr.tables.Step.values()].filter((s) => s.mission_id === mission.id);
    const ctx = runtimeCodeContext(steps);
    assert.ok(ctx?.lines?.length);

    const prompt = promptFor(mission, contract, null, null, ctx);
    assert.match(prompt, /STANDING CONTEXT|CODE CONTEXT|MISSION:/);
    assert.match(prompt, /owned/);

    const drafted = hireBootstrapContract("Own auth");
    const reply = [
      "Confirming ownership.",
      "```json",
      JSON.stringify({ owned: true, mission: "Own auth" }),
      "```",
    ].join("\n");
    const parsed = parseReply(reply);
    assert.deepEqual(parsed.output.owned, true);
    assert.equal(parsed.output.mission, "Own auth");

    const verdict = runContract(drafted, { output: parsed.output }, {
      executor: "agent://worker",
      verifier: "test://verify",
      attempt: 1,
    });
    assert.equal(verdict.passed, true);
  });

  it("diversifyByWorkspace round-robins tenants", () => {
    const missions = [
      { id: "a1", workspace_id: "ws-a" },
      { id: "a2", workspace_id: "ws-a" },
      { id: "b1", workspace_id: "ws-b" },
      { id: "c1", workspace_id: "ws-c" },
    ];
    const picked = diversifyByWorkspace(missions, 3);
    assert.deepEqual(picked.map((m) => m.id), ["a1", "b1", "c1"]);
  });
});
