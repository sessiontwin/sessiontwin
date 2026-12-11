/**
 * Super Agents brief workers the same way hire does — CODE CONTEXT on the
 * mission ledger, Beliefs on the goal wire. Without these, a managed employee
 * flies colder than a hire's first mission, and the Company Brain's memory
 * never reaches the session.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { manageObjective } from "../base44/shared/super-agent-tick.js";
import { buildManagedCodeContext } from "../base44/shared/hire-agent.js";
import { runtimeCodeContext, promptFor } from "../base44/shared/worker-prompt.js";
import { stepDedupeKey } from "../base44/shared/super-agent.js";

const OWNER = "founder@example.com";
const KEY = stepDedupeKey("obj-1", 1, 1);

const WS = () => ({
  id: "ws-1",
  owner_email: OWNER,
  members: [{ email: OWNER, role: "owner" }],
  cli_token_hash: "hash",
  plan: "pro",
  runs_this_month: 0,
  runs_limit: 100,
  acl_epoch: 0,
});

const OBJECTIVE = () => ({
  id: "obj-1",
  workspace_id: "ws-1",
  statement: "Ship the tax rounding fix",
  target: "npm test passes on main",
  status: "planning",
  department_id: "engineering",
  owner_super_agent: "super-agent://engineering",
  plan_id: "plan-1",
  tick_count: 0,
  evidence: [],
});

const PLAN = () => ({
  id: "plan-1",
  workspace_id: "ws-1",
  objective_id: "obj-1",
  owner_super_agent: "super-agent://engineering",
  revision: 0,
  revisions: [],
  mission_ids: [],
  steps: [{
    order: 1,
    title: "Fix rounding",
    goal: "Ship the tax rounding fix",
    department_id: "engineering",
    done_when: "npm-test",
    status: "pending",
    mission_id: null,
    agent_id: null,
    environment_id: null,
    attempts: 0,
    reassignments: 0,
    dedupe_key: null,
    last_error: null,
  }],
});

const AGENT = {
  id: "agent-1",
  workspace_id: "ws-1",
  display_name: "Claude",
  role_title: "Engineer",
  department_id: "engineering",
  executor_uri: "cli://claude-code",
  environment_id: "env-1",
  status: "active",
  hire_phase: "ready",
};

function store(rows) {
  const list = (name) => {
    if (!rows[name]) rows[name] = [];
    return rows[name];
  };
  const coll = (name) => ({
    filter: async (q = {}) => {
      let out = list(name).slice();
      for (const [k, v] of Object.entries(q || {})) {
        out = out.filter((r) => r?.[k] === v);
      }
      return out;
    },
    get: async (id) => list(name).find((r) => r.id === id) || null,
    create: async (d) => {
      const row = { id: `${name.toLowerCase()}-${list(name).length + 1}`, ...d };
      list(name).push(row);
      return row;
    },
    update: async (id, patch) => {
      const row = list(name).find((r) => r.id === id);
      if (row) Object.assign(row, patch);
      return row;
    },
  });
  return { entities: new Proxy({}, { get: (_t, n) => coll(String(n)) }), rows };
}

describe("buildManagedCodeContext", () => {
  it("briefs from the outcome and employee — never empty", () => {
    const ctx = buildManagedCodeContext({
      agent: AGENT,
      objective: OBJECTIVE(),
      step: { order: 1, title: "Fix rounding" },
      why: "only hire-ready engineer in engineering",
    });
    assert.equal(ctx.digest, "managed-standing");
    assert.ok(ctx.lines.some((l) => /Ship the tax rounding fix/.test(l)));
    assert.ok(ctx.lines.some((l) => /Claude/.test(l)));
    assert.ok(ctx.lines.some((l) => /cli:\/\/claude-code/.test(l)));
  });
});

describe("Super Agent puts CODE CONTEXT on the mission ledger", () => {
  it("a real delegation writes payload.code_context the worker prompt can read", async () => {
    const rows = {
      Workspace: [WS()],
      Objective: [OBJECTIVE()],
      Plan: [PLAN()],
      Agent: [AGENT],
      /* Managed work needs somewhere to run: the funnel refuses a machine
       * mission that names no registered repository. One row, so the
       * workspace-default rule binds it without guessing. */
      Repository: [{ id: "repo-1", workspace_id: "ws-1", full_name: "acme/api", status: "active" }],
      Environment: [{
        id: "env-1",
        workspace_id: "ws-1",
        status: "online",
        last_seen_at: new Date().toISOString(),
      }],
      Mission: [],
      Step: [],
      Verdict: [],
      Approval: [],
      Contract: [],
      Belief: [{
        id: "bel-1",
        workspace_id: "ws-1",
        kind: "learning",
        standing: "evidenced",
        statement: "Rounding failures were wrong_strategy — do not retry the same approach",
      }],
      CustomerCase: [],
      CaseMessage: [],
      Deliberation: [],
    };
    const sr = store(rows);
    const appendStepFn = async (_sr, step) => {
      const row = {
        id: `step-${rows.Step.length + 1}`,
        seq: rows.Step.length + 1,
        ...step,
      };
      rows.Step.push(row);
      return row;
    };

    const out = await manageObjective(sr, rows.Objective[0], { appendStepFn });
    const delegated = (out.applied || []).find((a) => a.type === "delegate");
    assert.equal(delegated?.ok, true, JSON.stringify(out).slice(0, 400));
    assert.equal(rows.Mission.length, 1);

    const ctxStep = rows.Step.find((s) => s.payload?.code_context?.lines?.length);
    assert.ok(ctxStep, "no CODE CONTEXT step was written on Super Agent delegate");
    assert.equal(ctxStep.payload.source, "super_agent_delegate");

    const ctx = runtimeCodeContext(rows.Step);
    assert.ok(ctx?.lines?.length);
    const prompt = promptFor(
      rows.Mission[0],
      { checks: [{ id: "c1", description: "tests", kind: "command_exit_zero", spec: {} }], budget: { max_attempts: 4 } },
      null,
      null,
      ctx,
    );
    assert.match(prompt, /STANDING CONTEXT/);
    assert.match(prompt, /Ship the tax rounding fix/);

    // Beliefs reached the goal text via carry-forward.
    assert.match(String(rows.Mission[0].goal || ""), /Company Beliefs that still stand/);
    assert.match(String(rows.Mission[0].goal || ""), /wrong_strategy/);
  });
});
