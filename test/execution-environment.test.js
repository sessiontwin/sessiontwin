import { describe, it } from "node:test";
import assert from "node:assert/strict";

/** Registered for ws1 in every fake store below. */
const REPO = "acme/api";
import {
  resolveMachineExecutor,
  WORKSPACE_DEFAULT_CLI_EXECUTOR,
  failoverSlugFromExecutor,
  toolLabelFromExecutor,
  environmentPresence,
  environmentClaimAllowed,
  executorClaimAllowed,
  ENV_ONLINE_MS,
  ENV_STALE_MS,
  upsertEnvironmentFromWorker,
  mergeWorkerToolAdvertisements,
  publicEnvironment,
} from "../base44/shared/execution-environment.js";
import { enqueueMachineMission } from "../base44/shared/enqueue-machine-mission.js";
import { validateHireInput, buildAgentRecord, mergeAgentsIntoTeam } from "../base44/shared/hire-agent.js";

describe("resolveMachineExecutor — Employee ≠ Worker ≠ Tool", () => {
  it("uses mission/body executor over agent and default", () => {
    assert.equal(
      resolveMachineExecutor({
        bodyExecutor: "cli://codex",
        agentExecutorUri: "cli://claude-code",
      }),
      "cli://codex",
    );
  });

  it("uses agent cli:// tool when body unset", () => {
    assert.equal(
      resolveMachineExecutor({ agentExecutorUri: "cli://cursor" }),
      "cli://cursor",
    );
  });

  it("ignores agent:// cloud URI and falls back to workspace default (legacy Claude)", () => {
    assert.equal(
      resolveMachineExecutor({ agentExecutorUri: "agent://worker" }),
      WORKSPACE_DEFAULT_CLI_EXECUTOR,
    );
  });

  it("mission executor override beats workspace default", () => {
    assert.equal(
      resolveMachineExecutor({
        bodyExecutor: "cli://gemini",
        workspaceDefault: "cli://claude-code",
      }),
      "cli://gemini",
    );
  });

  it("maps failover slugs for Claude/Codex/Cursor", () => {
    assert.equal(failoverSlugFromExecutor("cli://claude-code"), "claude-code");
    assert.equal(failoverSlugFromExecutor("cli://codex"), "codex");
    assert.equal(failoverSlugFromExecutor("cli://cursor"), "cursor");
  });

  it("tool labels are founder-facing", () => {
    assert.equal(toolLabelFromExecutor("cli://claude-code"), "Claude Code");
    assert.equal(toolLabelFromExecutor("cli://codex"), "Codex");
  });
});

describe("environment presence + claim gates", () => {
  it("online / stale / offline from last_seen", () => {
    const now = Date.now();
    assert.equal(environmentPresence({ last_seen_at: new Date(now).toISOString() }, now).status, "online");
    assert.equal(
      environmentPresence({ last_seen_at: new Date(now - ENV_ONLINE_MS - 1).toISOString() }, now).status,
      "stale",
    );
    assert.equal(
      environmentPresence({ last_seen_at: new Date(now - ENV_STALE_MS - 1).toISOString() }, now).status,
      "offline",
    );
    assert.equal(environmentPresence(null, now).status, "offline");
  });

  it("unpinned mission may be claimed by any worker", () => {
    assert.equal(environmentClaimAllowed({ environment_id: null }, "env-a").ok, true);
  });

  it("pinned mission refuses wrong environment", () => {
    const r = environmentClaimAllowed({ environment_id: "env-a" }, "env-b");
    assert.equal(r.ok, false);
  });

  it("pinned mission requires identifying environment", () => {
    assert.equal(environmentClaimAllowed({ environment_id: "env-a" }, null).ok, false);
  });

  it("executor mismatch when worker tools omit mission tool", () => {
    const r = executorClaimAllowed(
      { executor: "cli://codex" },
      ["cli://claude-code"],
    );
    assert.equal(r.ok, false);
  });

  /**
   * This test previously asserted the defect: `[]` refused and OMITTED allowed.
   * The polarity was inverted — the explicit "I have no tools" was refused while
   * the absent answer was waved through, so a worker with only Claude Code could
   * claim a mission pinned to Codex simply by not mentioning its tools. The
   * assertions below are the same two inputs with the correct verdicts, plus the
   * shapes the caller collapses to "absent" (`report/entry.js` maps every
   * non-array to null), which is what made a typo indistinguishable from legacy.
   */
  it("a worker that will not say which tools it has cannot claim a CLI mission", () => {
    for (const tools of [[], null, undefined, "cli://claude-code", 7, {}]) {
      const r = executorClaimAllowed({ executor: "cli://claude-code" }, tools);
      assert.equal(r.ok, false, `tools=${JSON.stringify(tools) ?? "undefined"} must be refused`);
      // A refusal you cannot investigate is a dead end — it names the way out.
      assert.match(r.blocked.do, /tools/);
    }
    // The declared, matching tool is the only thing that passes.
    assert.equal(executorClaimAllowed({ executor: "cli://claude-code" }, ["cli://claude-code"]).ok, true);
  });

  it("but a non-CLI mission is not gated on tools at all", () => {
    assert.equal(executorClaimAllowed({ executor: "agent://worker" }, null).ok, true);
    assert.equal(executorClaimAllowed({ executor: null }, null).ok, true);
  });
});

describe("hire + enqueue environment association", () => {
  it("hire accepts environment_id and cli tool override", () => {
    const v = validateHireInput({
      display_name: "Alex",
      department_id: "engineering",
      role_title: "Engineer",
      executor_uri: "cli://claude-code",
      environment_id: "env-1",
      auto_dispatch: false,
    });
    assert.equal(v.ok, true);
    assert.equal(v.data.executor_uri, "cli://claude-code");
    assert.equal(v.data.environment_id, "env-1");
    const row = buildAgentRecord({
      workspace: { id: "ws1", owner_email: "a@x.com", acl_epoch: 0 },
      ownerEmail: "a@x.com",
      hire: v.data,
    });
    assert.equal(row.environment_id, "env-1");
    assert.equal(row.executor_uri, "cli://claude-code");
  });

  it("hire refuses Cursor until LIVE-PROVEN even with environment_id", () => {
    const v = validateHireInput({
      display_name: "Alex",
      department_id: "engineering",
      role_title: "Engineer",
      executor_uri: "cli://cursor",
      environment_id: "env-1",
      auto_dispatch: false,
    });
    assert.equal(v.ok, false);
    assert.match(v.error, /Blocked until LIVE-PROVEN/i);
  });

  it("hire refuses an ungoverned Codex override even with environment_id", () => {
    const v = validateHireInput({
      display_name: "Alex",
      department_id: "engineering",
      executor_uri: "cli://codex",
      environment_id: "env-1",
    });
    assert.equal(v.ok, false);
    assert.match(v.error, /ungoverned/i);
  });

  it("enqueue stores environment_id and resolved tool (not hardcoded path)", async () => {
    const created = [];
    const sr = {
      entities: {
        Mission: {
          async create(row) { const m = { id: "m1", ...row }; created.push(m); return m; },
          async update() { return created[0]; },
        },
        Contract: {
          async create(row) { return { id: "c1", ...row }; },
        },
        /* A machine mission must name a repository the workspace registered —
         * this file is about which TOOL runs it, so the repository is seeded
         * and `mission-rls-tenancy.test.js` owns the rule itself. */
        Repository: { async filter() { return [{ id: "r1", workspace_id: "ws1", full_name: REPO, status: "active" }]; } },
      },
    };
    const steps = [];
    const res = await enqueueMachineMission(sr, {
      workspace: { id: "ws1", owner_email: "a@x.com", member_emails: ["a@x.com"], acl_epoch: 0 },
      ownerEmail: "a@x.com",
      members: ["a@x.com"],
      goal: "fix tests",
      repo: REPO,
      agentId: "ag1",
      environmentId: "env-mac",
      agentExecutorUri: "cli://cursor",
      appendStep: async (_sr, s) => { steps.push(s); },
    });
    assert.equal(res.ok, true);
    assert.equal(created[0].executor, "cli://cursor");
    assert.equal(created[0].environment_id, "env-mac");
    assert.equal(created[0].agent_id, "ag1");
    assert.match(steps[0].detail, /Tool: cli:\/\/cursor/);
  });

  it("legacy missions without agent tool still default to Claude Code", async () => {
    const created = [];
    const sr = {
      entities: {
        Mission: {
          async create(row) { const m = { id: "m2", ...row }; created.push(m); return m; },
          async update() { return created[0]; },
        },
        Contract: { async create(row) { return { id: "c2", ...row }; } },
        Repository: { async filter() { return [{ id: "r1", workspace_id: "ws1", full_name: REPO, status: "active" }]; } },
      },
    };
    const res = await enqueueMachineMission(sr, {
      workspace: { id: "ws1", owner_email: "a@x.com", member_emails: ["a@x.com"], acl_epoch: 0 },
      ownerEmail: "a@x.com",
      members: ["a@x.com"],
      goal: "legacy",
      repo: REPO,
      appendStep: async () => {},
    });
    assert.equal(res.ok, true);
    assert.equal(created[0].executor, "cli://claude-code");
  });
});

describe("team cards expose Runs on / Using", () => {
  it("mergeAgentsIntoTeam attaches environment + tool", () => {
    const agents = [{
      id: "ag1",
      display_name: "Alex",
      role_title: "Engineer",
      department_id: "engineering",
      executor_uri: "cli://claude-code",
      environment_id: "env1",
      hire_phase: "ready",
      status: "active",
      primary_mission_goal: "Ship",
    }];
    const envs = {
      env1: {
        id: "env1",
        label: "MacBook Pro",
        last_seen_at: new Date().toISOString(),
      },
    };
    const team = mergeAgentsIntoTeam(agents, [], [], null, envs);
    assert.equal(team[0].environment_label, "MacBook Pro");
    assert.equal(team[0].tool, "Claude Code");
    assert.equal(team[0].environment_status, "online");
  });
});

describe("upsertEnvironmentFromWorker — workspace isolation", () => {
  it("creates environment under claiming workspace only", async () => {
    const rows = [];
    const sr = {
      entities: {
        Environment: {
          async filter() { return []; },
          async create(row) {
            const r = { id: "e1", ...row };
            rows.push(r);
            return r;
          },
        },
      },
    };
    const out = await upsertEnvironmentFromWorker(sr, {
      workspace: { id: "ws-A", owner_email: "a@x.com", acl_epoch: 1 },
      members: ["a@x.com"],
      machineFingerprint: "host:sessiontwin-e2e/calc-total",
      tools: ["cli://claude-code", "cli://codex"],
    });
    assert.equal(out.ok, true);
    assert.equal(rows[0].workspace_id, "ws-A");
    assert.deepEqual(rows[0].tools, ["cli://claude-code", "cli://codex"]);
    const pub = publicEnvironment(rows[0]);
    assert.equal(pub.status, "online");
  });

  it("merges tool advertisements on update — partial claim must not erase Codex", async () => {
    const rows = [{
      id: "e1",
      workspace_id: "ws-A",
      tools: ["cli://claude-code", "cli://codex"],
      label: "Mac A",
    }];
    const sr = {
      entities: {
        Environment: {
          async filter() { return rows; },
          async update(_id, patch) {
            Object.assign(rows[0], patch);
            return rows[0];
          },
        },
      },
    };
    const out = await upsertEnvironmentFromWorker(sr, {
      workspace: { id: "ws-A", owner_email: "a@x.com", acl_epoch: 1 },
      members: ["a@x.com"],
      machineFingerprint: "host-a",
      tools: ["cli://claude-code"],
    });
    assert.equal(out.ok, true);
    assert.deepEqual(rows[0].tools, ["cli://claude-code", "cli://codex"]);
  });
});

describe("mergeWorkerToolAdvertisements", () => {
  it("unions prior and incoming cli tools without duplicates", () => {
    assert.deepEqual(
      mergeWorkerToolAdvertisements(
        ["cli://claude-code", "cli://codex"],
        ["cli://claude-code"],
      ),
      ["cli://claude-code", "cli://codex"],
    );
  });
});
