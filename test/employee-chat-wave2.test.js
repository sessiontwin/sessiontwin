/**
 * People · Chat — Wave 2 hardened: founder-only append + verified effects.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import {
  normalizeChatRole,
  normalizeChatStatus,
  scopeInstructForAgent,
  listEmployeeChat,
  appendEmployeeChat,
  appendEmployeeChatEffect,
  resolveWorkspaceAgent,
} from "../base44/shared/employee-chat.js";
import { publicWorkspace } from "../base44/shared/public-sanitize.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

describe("Employee Chat Wave 2 helpers", () => {
  it("normalizes roles and statuses", () => {
    assert.equal(normalizeChatRole("founder"), "founder");
    assert.equal(normalizeChatRole("USER"), null);
    assert.equal(normalizeChatStatus("applied"), "applied");
    assert.equal(normalizeChatStatus("weird"), "recorded");
  });

  it("scopes instruct text to a named employee without duplicating", () => {
    const agent = { id: "ag-1", display_name: "Sarah" };
    assert.match(scopeInstructForAgent("Ship the auth PR", agent), /Sarah/);
    assert.match(scopeInstructForAgent("Ship the auth PR", agent), /ag-1/);
    const already = "For employee Sarah (ag-1): Ship it";
    assert.equal(scopeInstructForAgent(already, agent), already);
  });
});

describe("Employee Chat persistence store (hardened)", () => {
  function makeSr({ entity = false, agents = [], missions = [], objectives = [], approvals = [] } = {}) {
    const messages = [];
    return {
      entities: {
        Agent: {
          async get(id) {
            return agents.find((a) => a.id === id) || null;
          },
          async filter(q) {
            return agents.filter((a) => a.workspace_id === q.workspace_id);
          },
        },
        Mission: {
          async get(id) {
            return missions.find((m) => m.id === id) || null;
          },
        },
        Objective: {
          async get(id) {
            return objectives.find((o) => o.id === id) || null;
          },
        },
        Approval: {
          async get(id) {
            return approvals.find((a) => a.id === id) || null;
          },
        },
        Workspace: {
          async update(id, patch) {
            return { id, ...patch };
          },
        },
        ...(entity
          ? {
              EmployeeChatMessage: {
                async create(row) {
                  const rec = {
                    id: `m-${messages.length + 1}`,
                    created_date: "2026-08-12T00:00:00.000Z",
                    ...row,
                  };
                  messages.push(rec);
                  return rec;
                },
                async filter(q) {
                  return messages
                    .filter((m) => m.workspace_id === q.workspace_id && m.agent_id === q.agent_id)
                    .slice()
                    .reverse();
                },
                async delete(id) {
                  const i = messages.findIndex((m) => m.id === id);
                  if (i >= 0) messages.splice(i, 1);
                },
              },
            }
          : {}),
      },
      _messages: messages,
    };
  }

  const ws = { id: "ws-1", owner_email: "a@b.c", acl_epoch: 1, employee_chat: {} };
  const agent = {
    id: "sarah",
    workspace_id: "ws-1",
    display_name: "Sarah",
    status: "active",
    hire_phase: "ready",
  };

  it("resolves agents only inside the workspace", async () => {
    const sr = makeSr({ agents: [agent] });
    const ok = await resolveWorkspaceAgent(sr, ws, "sarah");
    assert.equal(ok.ok, true);
    const miss = await resolveWorkspaceAgent(sr, ws, "blake");
    assert.equal(miss.ok, false);
    assert.equal(miss.status, 404);
  });

  it("client append forces founder/recorded and never returns the chat bag", async () => {
    const sr = makeSr({ agents: [agent] });
    const a = await appendEmployeeChat(sr, {
      workspace: ws,
      ownerEmail: "a@b.c",
      members: ["a@b.c"],
      agentId: "sarah",
      text: "Ship auth",
      cite: "Chat · founder",
    });
    assert.equal(a.ok, true);
    assert.equal(a.storage, "workspace");
    assert.equal(a.message.role, "user");
    assert.equal(a.message.status, "recorded");
    assert.equal(a.workspace, undefined);

    const listed = await listEmployeeChat(sr, {
      workspace: {
        ...ws,
        employee_chat: {
          sarah: [{
            id: a.message.id,
            agent_id: "sarah",
            role: "founder",
            text: "Ship auth",
            status: "recorded",
            created_date: "2026-08-12T00:00:00.000Z",
          }],
        },
      },
      agentId: "sarah",
    });
    assert.equal(listed.ok, true);
    assert.equal(listed.messages[0].text, "Ship auth");
  });

  it("rejects unverified applied effects and accepts mission-backed queued", async () => {
    const sr = makeSr({
      agents: [agent],
      missions: [{ id: "m-1", workspace_id: "ws-1", agent_id: "sarah", status: "running" }],
    });
    const bad = await appendEmployeeChatEffect(sr, {
      workspace: ws,
      ownerEmail: "a@b.c",
      members: ["a@b.c"],
      agentId: "sarah",
      text: "Done!",
      effect: { kind: "invented" },
    });
    assert.equal(bad.ok, false);

    const ok = await appendEmployeeChatEffect(sr, {
      workspace: ws,
      ownerEmail: "a@b.c",
      members: ["a@b.c"],
      agentId: "sarah",
      text: "Queued on the chain.",
      cite: "Instruct · 2 steps",
      effect: { parent_mission_id: "m-1" },
    });
    assert.equal(ok.ok, true);
    assert.equal(ok.message.status, "queued");
  });

  it("bare kind effects force system role (no employee voice spoof)", async () => {
    const sr = makeSr({ agents: [agent] });
    const note = await appendEmployeeChatEffect(sr, {
      workspace: ws,
      ownerEmail: "a@b.c",
      members: ["a@b.c"],
      agentId: "sarah",
      text: "Soft consent refused.",
      role: "employee",
      effect: { kind: "refuse" },
    });
    assert.equal(note.ok, true);
    assert.equal(note.message.role, "system");
    assert.equal(note.message.status, "refused");
  });

  it("mission effect for another agent is rejected", async () => {
    const sr = makeSr({
      agents: [
        agent,
        { ...agent, id: "blake", display_name: "Blake" },
      ],
      missions: [{ id: "m-2", workspace_id: "ws-1", agent_id: "blake", status: "running" }],
    });
    const cross = await appendEmployeeChatEffect(sr, {
      workspace: ws,
      ownerEmail: "a@b.c",
      members: ["a@b.c"],
      agentId: "sarah",
      text: "Stolen credit",
      effect: { parent_mission_id: "m-2" },
    });
    assert.equal(cross.ok, false);
  });

  it("uses EmployeeChatMessage entity when deployed", async () => {
    const sr = makeSr({
      entity: true,
      agents: [agent],
      objectives: [{ id: "o-1", workspace_id: "ws-1" }],
    });
    const a = await appendEmployeeChatEffect(sr, {
      workspace: ws,
      ownerEmail: "a@b.c",
      members: ["a@b.c"],
      agentId: "sarah",
      text: "Objective recorded.",
      cite: "Objective · recorded",
      effect: { objective_id: "o-1" },
    });
    assert.equal(a.ok, true);
    assert.equal(a.storage, "entity");
    assert.equal(a.message.status, "recorded");

    const listed = await listEmployeeChat(sr, { workspace: ws, agentId: "sarah" });
    assert.equal(listed.storage, "entity");
    assert.equal(listed.messages[0].cite, "Objective · recorded");
  });

  it("publicWorkspace strips employee_chat", () => {
    const pub = publicWorkspace({
      id: "ws-1",
      name: "Acme",
      slug: "acme",
      owner_email: "a@b.c",
      employee_chat: { sarah: [{ text: "secret" }] },
      cli_token_hash: "hash",
    });
    assert.equal(pub.employee_chat, undefined);
    assert.equal(pub.cli_token_hash, undefined);
    assert.equal(pub.cli_linked, true);
  });
});

describe("Employee Chat Wave 2 product surface", () => {
  it("workspace founder_instruct accepts agent_id and chat actions are IAM-gated", () => {
    const src = read("base44/functions/workspace/entry.js");
    assert.match(src, /action === "founder_instruct"/);
    assert.match(src, /body\.agent_id/);
    assert.match(src, /resolveWorkspaceAgent/);
    assert.match(src, /scopeInstructForAgent/);
    assert.match(src, /agentId: targetAgent\?\.id/);
    assert.match(src, /action === "employee_chat_list"/);
    assert.match(src, /action === "employee_chat_append"/);
    assert.match(src, /action === "employee_chat_effect"/);
    assert.match(src, /employee_chat_list[\s\S]*?iam\("workspace:read"/);
    assert.match(src, /employee_chat_append[\s\S]*?iam\("mission:enqueue"/);
    assert.match(src, /employee_chat_effect[\s\S]*?iam\("mission:enqueue"/);
    assert.match(src, /client may only append founder messages/);
  });

  it("spawnFounderChain stamps Mission.agent_id when targeted", () => {
    const src = read("base44/shared/founder-orchestrator.js");
    assert.match(src, /agentId = null/);
    assert.match(src, /targetAgentId \? \{ agent_id: targetAgentId \}/);
  });

  it("EmployeeChatView loads/saves via founder append + verified effect", () => {
    const src = read("src/components/os/views/EmployeeChatView.jsx");
    assert.match(src, /fetchEmployeeChat/);
    assert.match(src, /appendEmployeeChatMessage/);
    assert.match(src, /appendEmployeeChatEffect/);
    assert.match(src, /fetchFounderInstruct\([^)]*selected\.agent_id/);
    assert.match(src, /employeeExecutorKind\(selected\) !== "claude"/);
    assert.match(src, /department_id: selected\.department_id/);
    assert.doesNotMatch(src, /25 drafts ready/);
  });

  it("os-api exposes chat list/append/effect and agent_id on instruct", () => {
    const src = read("src/lib/os-api.js");
    assert.match(src, /fetchEmployeeChat/);
    assert.match(src, /appendEmployeeChatMessage/);
    assert.match(src, /appendEmployeeChatEffect/);
    assert.match(src, /agent_id: agentId/);
  });

  it("EmployeeChatMessage entity exists as append-only", () => {
    const ent = JSON.parse(read("base44/entities/EmployeeChatMessage.json"));
    assert.equal(ent.name, "EmployeeChatMessage");
    assert.equal(ent.rls.create, false);
    assert.equal(ent.rls.update, false);
    assert.equal(ent.rls.delete, false);
    assert.ok(ent.properties.agent_id);
    assert.ok(ent.properties.status);
  });
});
