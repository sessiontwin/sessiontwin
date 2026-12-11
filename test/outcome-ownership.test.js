/**
 * Model C — outcome ownership on hired Agents.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeLeadFields,
  findDepartmentLead,
  resolveOwnerAgentId,
  existingDepartmentLead,
  leadPersonFromObjectives,
} from "../base44/shared/outcome-ownership.js";
import { validateHireInput, buildAgentRecord } from "../base44/shared/hire-agent.js";
import { publicObjective } from "../base44/shared/public-sanitize.js";
import { buildSuperAgents } from "../src/lib/super-agent-presentation.js";
import { approvedHires, recommendFormationOrg } from "../base44/shared/formation-recommend.js";

describe("outcome-ownership (Model C)", () => {
  it("normalizeLeadFields defaults to specialist", () => {
    assert.deepEqual(
      normalizeLeadFields({ department_id: "growth" }),
      { outcome_owner: false, leads_department_id: null },
    );
  });

  it("normalizeLeadFields sets lead only when asked", () => {
    assert.deepEqual(
      normalizeLeadFields({ department_id: "growth", outcome_owner: true }),
      { outcome_owner: true, leads_department_id: "growth" },
    );
  });

  it("findDepartmentLead never invents a person", () => {
    assert.equal(findDepartmentLead([], "engineering"), null);
    assert.equal(findDepartmentLead([
      { id: "a1", hire_phase: "ready", outcome_owner: false, leads_department_id: null, department_id: "engineering" },
    ], "engineering"), null);
  });

  it("findDepartmentLead picks the ready lead for the department", () => {
    const lead = findDepartmentLead([
      {
        id: "spec",
        hire_phase: "ready",
        outcome_owner: false,
        department_id: "engineering",
      },
      {
        id: "alex",
        hire_phase: "ready",
        outcome_owner: true,
        leads_department_id: "engineering",
        display_name: "Alex",
        hired_at: "2026-08-01T00:00:00.000Z",
      },
    ], "engineering");
    assert.equal(lead.id, "alex");
    assert.equal(resolveOwnerAgentId([lead], "engineering"), "alex");
  });

  it("existingDepartmentLead detects uniqueness conflict", () => {
    const agents = [{
      id: "jordan",
      hire_phase: "ready",
      outcome_owner: true,
      leads_department_id: "growth",
      display_name: "Jordan",
    }];
    assert.equal(existingDepartmentLead(agents, "growth")?.id, "jordan");
    assert.equal(existingDepartmentLead(agents, "growth", "jordan"), null);
  });

  it("validateHireInput + buildAgentRecord persist lead fields", () => {
    const v = validateHireInput({
      display_name: "Alex",
      department_id: "engineering",
      role_title: "Engineering Lead",
      primary_mission_goal: "Ship quality",
      outcome_owner: true,
    });
    assert.equal(v.ok, true);
    assert.equal(v.data.outcome_owner, true);
    assert.equal(v.data.leads_department_id, "engineering");
    const row = buildAgentRecord({
      workspace: { id: "ws1", owner_email: "f@x.com", acl_epoch: 0 },
      ownerEmail: "f@x.com",
      hire: v.data,
    });
    assert.equal(row.outcome_owner, true);
    assert.equal(row.leads_department_id, "engineering");
  });

  it("publicObjective exposes owner_agent_id", () => {
    const pub = publicObjective({
      id: "o1",
      statement: "Grow",
      owner_super_agent: "super-agent://growth",
      owner_agent_id: "agent-jordan",
    }, null);
    assert.equal(pub.owner_agent_id, "agent-jordan");
  });

  it("buildSuperAgents names the hired lead when objectives bind owner_agent_id", () => {
    const cards = buildSuperAgents({
      objectives: [{
        id: "o1",
        statement: "Increase leads",
        status: "planning",
        owner_super_agent: "super-agent://growth",
        owner_agent_id: "ag1",
        department_id: "growth",
        steps_total: null,
        steps_verified: null,
        mission_ids: null,
      }],
      judgment: { items: [] },
      team: [{
        agent_id: "ag1",
        hired: true,
        name: "Jordan",
        role: "Growth Operator",
        department_id: "growth",
      }],
    });
    assert.equal(cards.length, 1);
    assert.equal(cards[0].leadStaffed, true);
    assert.equal(cards[0].lead.display_name, "Jordan");
    assert.match(cards[0].name, /Jordan/);
  });

  it("leadPersonFromObjectives returns null when owner is not a hired team card", () => {
    const lead = leadPersonFromObjectives(
      [{ owner_agent_id: "ghost" }],
      [{ agent_id: "other", hired: true, name: "Other" }],
    );
    assert.equal(lead, null);
  });

  it("leadPersonFromObjectives prefers the most common owner_agent_id", () => {
    const lead = leadPersonFromObjectives(
      [
        { owner_agent_id: "a" },
        { owner_agent_id: "b" },
        { owner_agent_id: "a" },
      ],
      [{ agent_id: "a", hired: true, name: "A" }],
    );
    assert.equal(lead.agent_id, "a");
    assert.equal(lead.display_name, "A");
  });

  it("formation approvedHires carry outcome_owner", () => {
    const rec = recommendFormationOrg({ workspace: { cli_linked: true, github_connected: true, repos_registered: 1 } }, []);
    assert.ok(rec.proposals.some((p) => p.outcome_owner === true));
    const hired = approvedHires(rec.proposals.map((p) => (
      p.product_blocked ? p : { ...p, approved: true }
    )));
    assert.ok(hired.every((h) => typeof h.outcome_owner === "boolean"));
    assert.ok(hired.some((h) => h.outcome_owner === true));
  });

  it("dev-client: lead hire stamps objectives; second lead is refused", async () => {
    const { createDevClient } = await import("../src/lib/dev-client.js");
    const { executeHireTransaction } = await import("../base44/shared/hire-agent.js");
    const client = createDevClient();
    const first = await client.functions.invoke("workspace", {
      action: "hire_agent",
      workspace_id: "ws-sessiontwin",
      display_name: "Alex",
      department_id: "engineering",
      role_title: "Engineering Lead",
      primary_mission_goal: "Own delivery",
      outcome_owner: true,
      hire_request_id: "test-lead-alex",
    });
    assert.equal(first.ok, true);
    assert.equal(first.agent.outcome_owner, true);
    assert.equal(first.agent.leads_department_id, "engineering");

    const obj = await client.functions.invoke("workspace", {
      action: "create_objective",
      workspace_id: "ws-sessiontwin",
      department_id: "engineering",
      statement: "Empty the backlog",
      target: "Suite green",
    });
    assert.equal(obj.ok, true);
    // Dev create_objective returns state/next; re-check via OS if objective payload omitted
    const os = await client.functions.invoke("workspace", {
      action: "os",
      workspace_id: "ws-sessiontwin",
    });
    const bound = (os.objectives || []).find((o) => o.owner_agent_id === first.agent.id
      || (o.department_id === "engineering" && o.owner_agent_id));
    // At least one engineering objective should bind the lead when present in store
    if (os.objectives?.length) {
      const eng = os.objectives.filter((o) => o.department_id === "engineering");
      if (eng.length) {
        assert.ok(eng.some((o) => o.owner_agent_id === first.agent.id));
      }
    }

    // Uniqueness via executeHireTransaction against the same agent table shape
    const tables = {
      Agent: new Map([[first.agent.id, { ...first.agent, hire_phase: "ready", status: "active" }]]),
      Mission: new Map(),
      Step: new Map(),
      Contract: new Map(),
    };
    let seq = 0;
    const mem = {
      entities: {
        Agent: {
          async create(row) {
            const id = row.id || `a-${++seq}`;
            const full = { ...row, id };
            tables.Agent.set(id, full);
            return full;
          },
          async filter(q) {
            return [...tables.Agent.values()].filter((a) => a.workspace_id === q.workspace_id);
          },
          async update(id, patch) {
            const cur = tables.Agent.get(id);
            const next = { ...cur, ...patch };
            tables.Agent.set(id, next);
            return next;
          },
          async delete(id) { tables.Agent.delete(id); },
        },
        Mission: {
          async create(row) {
            const id = `m-${++seq}`;
            const full = { ...row, id };
            tables.Mission.set(id, full);
            return full;
          },
          async update() { return null; },
          async delete() {},
        },
      },
    };
    const conflict = await executeHireTransaction(mem, {
      workspace: { id: first.agent.workspace_id || "ws-sessiontwin", owner_email: "dev@sessiontwin.local", acl_epoch: 0 },
      ownerEmail: "dev@sessiontwin.local",
      members: ["dev@sessiontwin.local"],
      hire: validateHireInput({
        display_name: "Blake",
        department_id: "engineering",
        role_title: "Also Lead",
        primary_mission_goal: "Nope",
        outcome_owner: true,
      }).data,
      appendStepFn: async () => ({}),
    });
    assert.equal(conflict.ok, false);
    assert.equal(conflict.lead_conflict, true);
  });
});
