/**
 * Agent hire — intentional identity, Runtime-derived activity.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  validateHireInput,
  buildAgentRecord,
  mergeAgentsIntoTeam,
  mergeAgentsIntoDepartments,
  resolveExecutorUri,
  shouldAutoDispatchHire,
  hireBootstrapContract,
  buildHireCodeContext,
  pickHireDisplayMission,
} from "../base44/shared/hire-agent.js";
import { buildTeamView, buildOSSnapshot } from "../base44/shared/os-brief.js";
import { buildDepartments } from "../base44/shared/departments.js";
import { createDevClient } from "../src/lib/dev-client.js";

describe("hire-agent", () => {
  it("validates hire input and resolves department executor", () => {
    const bad = validateHireInput({ display_name: "", department_id: "engineering" });
    assert.equal(bad.ok, false);

    const unknown = validateHireInput({ display_name: "Jordan", department_id: "nope" });
    assert.equal(unknown.ok, false);

    const ok = validateHireInput({
      display_name: "Jordan",
      department_id: "engineering",
      role_title: "Backend Engineer",
      primary_mission_goal: "Own auth reliability",
      autonomy_level: "guided",
    });
    assert.equal(ok.ok, true);
    assert.equal(ok.data.executor_uri, resolveExecutorUri("engineering"));
    assert.equal(ok.data.autonomy_level, "guided");
  });

  it("shouldAutoDispatchHire only for agent://worker", () => {
    assert.equal(shouldAutoDispatchHire({ executor_uri: "agent://worker" }), true);
    assert.equal(shouldAutoDispatchHire({ executor_uri: "agent://worker", auto_dispatch: false }), false);
    assert.equal(shouldAutoDispatchHire({ executor_uri: "cli://gemini" }), false);
    assert.equal(shouldAutoDispatchHire({ executor_uri: "cli://claude-code" }), false);
    assert.equal(shouldAutoDispatchHire({ executor_uri: "agent://secretary" }), false);
    assert.equal(shouldAutoDispatchHire({ executor_uri: "agent://workerbee" }), false);
  });

  it("engineering defaults to Claude Code on the founder machine", () => {
    assert.equal(resolveExecutorUri("engineering"), "cli://claude-code");
    assert.equal(resolveExecutorUri("security"), "cli://claude-code");
    assert.equal(resolveExecutorUri("product"), "cli://claude-code");
  });

  it("validateHireInput rejects bogus code_context shapes and soft-false auto_dispatch", () => {
    const no = validateHireInput({
      display_name: "X",
      department_id: "engineering",
      auto_dispatch: "no",
      code_context: { lines: "not-an-array" },
    });
    assert.equal(no.ok, true);
    assert.equal(no.data.auto_dispatch, false);
    assert.equal(no.data.code_context, null);

    const ok = validateHireInput({
      display_name: "X",
      department_id: "engineering",
      code_context: { digest: "g", lines: ["- a.ts"] },
    });
    assert.equal(ok.data.code_context.lines.length, 1);
  });

  it("hireBootstrapContract is decidable without code execution", () => {
    const c = hireBootstrapContract("Own auth");
    assert.equal(c.checks.length, 2);
    assert.equal(c.checks[0].kind, "output_matches");
    assert.equal(c.checks[0].spec.expect, true);
    assert.equal(c.checks[1].id, "mission");
    assert.equal(c.checks[1].spec.expect, "Own auth");
    assert.equal(c.mode, "bootstrap");
  });

  it("hireFirstWorkContract uses repo CI when repo is set", async () => {
    const { hireFirstWorkContract } = await import("../base44/shared/hire-agent.js");
    const boot = hireFirstWorkContract({ primary_mission_goal: "Own auth" });
    assert.equal(boot.mode, "bootstrap");
    const repo = hireFirstWorkContract({ primary_mission_goal: "Own auth", repo: "acme/api" });
    assert.equal(repo.mode, "repo_ci");
    assert.equal(repo.checks[0].kind, "ci_passes");
  });

  it("buildHireCodeContext prefers client graph else standing orders", () => {
    const standing = buildHireCodeContext({
      display_name: "Jordan",
      role_title: "Eng",
      department_id: "engineering",
      primary_mission_goal: "Ship API",
      executor_uri: "agent://worker",
    });
    assert.equal(standing.digest, "hire-standing");
    assert.ok(standing.lines.some((l) => /Ship API/.test(l)));

    const client = buildHireCodeContext({
      code_context: { digest: "g1", lines: ["- src/a.ts"], shown: 1, node_count: 4 },
    });
    assert.equal(client.digest, "g1");
    assert.deepEqual(client.lines, ["- src/a.ts"]);
  });

  it("pickHireDisplayMission prefers open Runtime work over completed charter", () => {
    const display = pickHireDisplayMission([
      { id: "charter", status: "completed", created_date: "2026-01-02T00:00:00Z" },
      { id: "work", status: "running", created_date: "2026-01-01T00:00:00Z" },
    ]);
    assert.equal(display.id, "work");
  });

  it("mergeAgentsIntoTeam surfaces running first-work over charter", () => {
    const agent = {
      ...buildAgentRecord({
        workspace: { id: "ws1", acl_epoch: 0 },
        ownerEmail: "o@x.co",
        members: ["o@x.co"],
        hire: validateHireInput({
          display_name: "Jordan",
          department_id: "engineering",
          role_title: "Backend",
          primary_mission_goal: "Own auth",
        }).data,
        id: "agent-1",
        now: new Date().toISOString(),
      }),
      status: "active",
      hire_phase: "ready",
      first_mission_id: "m-work",
    };
    const missions = [
      {
        id: "m-charter",
        agent_id: "agent-1",
        goal: "Own auth",
        status: "completed",
        executor: "agent://worker",
        kind: "hire_charter",
        created_date: "2026-08-08T10:00:00Z",
        summary: "Charter · hired · identity recorded",
      },
      {
        id: "m-work",
        agent_id: "agent-1",
        goal: "Own auth",
        status: "running",
        executor: "agent://worker",
        kind: "hire_first_work",
        created_date: "2026-08-08T10:00:01Z",
        summary: "First work · auto-dispatched on hire",
      },
    ];
    const team = mergeAgentsIntoTeam([agent], [], missions, { items: [], count: 0 });
    const hired = team.find((t) => t.agent_id === "agent-1");
    assert.equal(hired.mission_id, "m-work");
    assert.equal(hired.missions_active, 1);

    /* This used to assert `eta === "Working"` and `activity === "focused"` for
     * exactly this row — a `status: "running"` mission with an empty ledger and
     * no machine. Nothing was working; `eta` was the literal string "Working"
     * written for every non-terminal mission (§38). The mission it SURFACES is
     * what this test is about, and that is unchanged. */
    assert.equal(hired.eta, "Ready", "queued cloud work with an empty ledger is not Working");
    assert.equal(hired.activity, "idle");
    assert.equal(hired.run_state, "ready");
    assert.equal(hired.run_state_source, "mission_run_state:m-work");

    // The SAME mission, once the run has written a step, does read as working.
    const working = mergeAgentsIntoTeam(
      [agent], [], missions, { items: [], count: 0 }, {}, { "m-work": [{ seq: 0, kind: "command" }] },
    ).find((t) => t.agent_id === "agent-1");
    assert.equal(working.run_state, "working");
    assert.equal(working.eta, "Working");
    assert.equal(working.activity, "focused");
  });

  it("mergeAgentsIntoTeam keeps hire standing by without stealing unlinked executor work", () => {
    const missions = [
      {
        id: "m1",
        goal: "Ship API",
        status: "running",
        executor: "agent://worker",
        created_date: new Date().toISOString(),
      },
    ];
    const judgment = { items: [], count: 0, primary: null };
    const executorCards = buildTeamView(missions, [], {}, [], judgment);
    const agent = {
      ...buildAgentRecord({
        workspace: { id: "ws1" },
        ownerEmail: "a@b.co",
        hire: validateHireInput({
          display_name: "Jordan",
          department_id: "engineering",
          role_title: "Backend Engineer",
          primary_mission_goal: "Own auth",
        }).data,
        id: "agent-1",
      }),
      hire_phase: "ready",
      status: "active",
    };
    const team = mergeAgentsIntoTeam([agent], executorCards, missions, judgment);
    const hired = team.find((t) => t.agent_id === "agent-1");
    const ephemeral = team.find((t) => !t.hired && t.executor_id === "worker");
    assert.ok(hired);
    assert.equal(hired.hired, true);
    assert.equal(hired.name, "Jordan");
    assert.equal(hired.needs_founder, false);
    assert.equal(hired.activity, "idle");
    // Unlinked mission remains its own seat — shared URI must not fold away Runtime work.
    assert.ok(ephemeral);
    assert.equal(ephemeral.mission_id, "m1");
  });

  it("mergeAgentsIntoDepartments staffs from hires with zero missions", () => {
    const depts = buildDepartments({ missions: [], judgment: { items: [], count: 0 } });
    const agent = {
      ...buildAgentRecord({
        workspace: { id: "ws1" },
        ownerEmail: "a@b.co",
        hire: validateHireInput({
          display_name: "Casey",
          department_id: "marketing",
          role_title: "Growth Strategist",
        }).data,
        id: "agent-m",
      }),
      hire_phase: "ready",
      status: "active",
    };
    const merged = mergeAgentsIntoDepartments(depts, [agent]);
    const marketing = merged.departments.find((d) => d.id === "marketing");
    assert.equal(marketing.staffed, true);
    assert.equal(marketing.hired_count, 1);
    assert.ok(marketing.agents.some((a) => a.agent_id === "agent-m"));
  });

  it("buildOSSnapshot includes agents and hired team seats", () => {
    const agent = {
      ...buildAgentRecord({
        workspace: { id: "ws1" },
        ownerEmail: "a@b.co",
        hire: validateHireInput({
          display_name: "Elena",
          department_id: "ceo",
          role_title: "Chief of Staff",
        }).data,
        id: "agent-elena",
      }),
      hire_phase: "ready",
      status: "active",
    };
    const snap = buildOSSnapshot({
      workspace: { id: "ws1", name: "Test" },
      missions: [],
      approvals: [],
      agents: [agent],
    });
    assert.equal(snap.agents.length, 1);
    assert.ok(snap.team.some((t) => t.agent_id === "agent-elena" && t.hired));
  });

  it("dev-client hire_agent persists into next OS snapshot", async () => {
    const client = createDevClient();
    const hired = await client.functions.invoke("workspace", {
      action: "hire_agent",
      workspace_id: "ws-sessiontwin",
      display_name: "Riley",
      department_id: "product",
      role_title: "Product Manager",
      primary_mission_goal: "Sequence the roadmap",
      autonomy_level: "balanced",
    });
    assert.ok(hired.agent?.id);
    assert.equal(hired.agent.display_name, "Riley");
    assert.equal(hired.agent.executor_uri, "cli://claude-code");

    const os = await client.functions.invoke("workspace", {
      action: "os",
      workspace_id: "ws-sessiontwin",
    });
    assert.ok(os.agents?.some((a) => a.id === hired.agent.id));
    assert.ok(os.team?.some((t) => t.agent_id === hired.agent.id && t.name === "Riley"));
    const product = os.departments?.departments?.find((d) => d.id === "product");
    // Vision cast already staffs product (Emma); Riley is an additional hire.
    assert.ok((product?.hired_count || 0) >= 2, `expected Riley + seed hire, got ${product?.hired_count}`);
    assert.ok(hired.charter_mission_id, "hire creates a charter mission");
    // Product runs on founder-machine Claude Code — no cloud auto-dispatch.
    assert.equal(hired.dispatched, false);
    assert.equal(hired.first_mission_id, null);
  });

  it("founder_query answers what can wait from Runtime missions", async () => {
    const client = createDevClient();
    const res = await client.functions.invoke("workspace", {
      action: "founder_query",
      workspace_id: "ws-sessiontwin",
      query: "What can wait?",
    });
    assert.match(res.answer, /can wait|deferred|Nothing/i);
  });

  it("shared executor payment gate does not stick to an unrelated hire", () => {
    const missions = [
      {
        id: "m-pay",
        goal: "Pay infra invoice",
        status: "awaiting_approval",
        executor: "agent://worker",
        created_date: new Date().toISOString(),
      },
      {
        id: "m-charter",
        goal: "Own product roadmap",
        status: "completed",
        executor: "agent://worker",
        agent_id: "agent-product",
        summary: "Charter · hired · awaiting first Runtime work",
        created_date: new Date().toISOString(),
        closed_at: new Date().toISOString(),
      },
    ];
    const approvals = [{
      id: "ap1",
      mission_id: "m-pay",
      kind: "payment",
      answered: false,
      question: "Approve $40?",
      risk: "medium",
    }];
    const snap = buildOSSnapshot({
      workspace: { id: "ws1", name: "Test" },
      missions,
      approvals,
      agents: [
        {
          ...buildAgentRecord({
            workspace: { id: "ws1" },
            ownerEmail: "a@b.co",
            hire: validateHireInput({
              display_name: "Riley",
              department_id: "product",
              role_title: "Product Manager",
              primary_mission_goal: "Own product roadmap",
            }).data,
            id: "agent-product",
          }),
          hire_phase: "ready",
          status: "active",
        },
      ],
    });
    const hire = snap.team.find((t) => t.agent_id === "agent-product");
    const payCard = snap.team.find((t) => t.mission_id === "m-pay" || t.judgment_item_id);
    assert.ok(hire);
    assert.equal(hire.needs_founder, false, "product hire must not inherit eng payment gate");
    assert.equal(hire.department_id, "product");
    assert.ok(payCard, "payment mission remains visible on team");
    assert.equal(payCard.needs_founder, true);
    assert.equal(snap.judgment.count, 1);
    const product = snap.departments.departments.find((d) => d.id === "product");
    const engineering = snap.departments.departments.find((d) => d.id === "engineering");
    assert.equal(product.needs_you, 0);
    assert.equal(engineering.needs_you, 1);
  });

  it("CLI hire charter alone does not inflate running; worker hire does", async () => {
    const client = createDevClient();
    const before = await client.functions.invoke("workspace", {
      action: "os",
      workspace_id: "ws-ashgrove",
    });
    const runningBefore = before.brief.stats.running;

    // Engineering defaults to cli://claude-code — charter only until morning claims.
    await client.functions.invoke("workspace", {
      action: "hire_agent",
      workspace_id: "ws-ashgrove",
      display_name: "Sam",
      department_id: "engineering",
      role_title: "Engineer",
      primary_mission_goal: "Ship the proof",
    });
    const afterCli = await client.functions.invoke("workspace", {
      action: "os",
      workspace_id: "ws-ashgrove",
    });
    assert.equal(afterCli.brief.stats.running, runningBefore, "cli://claude-code stays charter-only without a live enqueue");
    assert.ok(afterCli.agents.some((a) => a.display_name === "Sam"));

    const hired = await client.functions.invoke("workspace", {
      action: "hire_agent",
      workspace_id: "ws-ashgrove",
      display_name: "Alex",
      department_id: "social",
      role_title: "Social Media Manager",
      primary_mission_goal: "Own launch posts",
    });
    assert.equal(hired.dispatched, true);
    const afterWorker = await client.functions.invoke("workspace", {
      action: "os",
      workspace_id: "ws-ashgrove",
    });
    assert.equal(afterWorker.brief.stats.running, runningBefore + 1);
  });

  it("rejects unknown executor_uri overrides", () => {
    const ok = validateHireInput({
      display_name: "X",
      department_id: "engineering",
      executor_uri: "evil://remote-shell",
    });
    assert.equal(ok.ok, true);
    assert.equal(ok.data.executor_uri, resolveExecutorUri("engineering"));
  });

  it("dev clients isolate hire charters from each other", async () => {
    const a = createDevClient();
    const b = createDevClient();
    await a.functions.invoke("workspace", {
      action: "hire_agent",
      workspace_id: "ws-sessiontwin",
      display_name: "OnlyA",
      department_id: "legal",
      role_title: "General Counsel",
    });
    const snapB = await b.functions.invoke("workspace", {
      action: "os",
      workspace_id: "ws-sessiontwin",
    });
    assert.equal((snapB.agents || []).some((x) => x.display_name === "OnlyA"), false);
  });
});
