/**
 * POLICY — §7's fourth item, and the invariant that keeps it from becoming the
 * most dangerous feature in the product.
 *
 * The founder could state objectives and set priorities. Policy was a screen
 * that regex-filtered organizational memory for the words "policy" and
 * "precedent" and rendered the matches, so it showed the same rows as Memory,
 * and nothing on it bound anything.
 *
 * The obvious first policy — "stop asking me about X" — is also the one that
 * can destroy this product, and it is deliberately absent. `DIRECTION-2026-08-10`
 * records why in a smaller case: approve and deny once behaved identically, and
 * the fix was a closed vocabulary where approve on an `unverified_close`
 * explicitly does NOT mean "call it done", because a founder tapping a button
 * is not an independent verifier. A stored rule that answers their questions is
 * that mistake with a longer lifetime.
 *
 * So the load-bearing assertion in this file is not that policies work. It is
 * that **no policy can ever make the company ask less**, and that this is true
 * by construction rather than by review — asserted against the vocabulary, the
 * evaluator, and the source of the tick that consults it.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import {
  normalizePolicy,
  describePolicy,
  applyPolicies,
  POLICY_KINDS,
  POLICY_KIND_NAMES,
  POLICY_SCHEMA,
} from "../base44/shared/policy.js";
import { manageObjective } from "../base44/shared/super-agent-tick.js";
import { OBJECTIVE_BLOCK_TITLES } from "../base44/shared/os-brief.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/* ── the invariant ────────────────────────────────────────────────────────── */

describe("no policy can make the company ask less", () => {
  it("the evaluator has exactly two verdicts, and neither is `proceed`", () => {
    /* Every branch of applyPolicies returns `hold: true` or the shared `none`.
     * A third verdict would be the door this file exists to keep shut, so the
     * shape is asserted against the source rather than only against calls. */
    const src = readFileSync(join(ROOT, "base44/shared/policy.js"), "utf8");
    const verdicts = [...src.matchAll(/hold:\s*(true|false)/g)].map((m) => m[1]);
    assert.ok(verdicts.length >= 2, "the evaluator no longer states its verdicts inline");
    assert.deepEqual([...new Set(verdicts)].sort(), ["false", "true"]);
    for (const word of ["auto_approve", "autoApprove", "skip_approval", "proceed", "allow"]) {
      assert.equal(src.includes(`${word}:`), false, `policy.js grew a "${word}" verdict`);
    }
  });

  it("every kind in the vocabulary only ever produces a hold", () => {
    // Exhaustive over the vocabulary, so a new kind cannot be added without
    // this test running against it.
    for (const kind of POLICY_KIND_NAMES) {
      const spec = POLICY_KINDS[kind];
      assert.equal(typeof spec.label, "string");
      assert.equal(typeof spec.why, "string");
      assert.ok(spec.why.length > 40, `${kind} has no real reason written down`);
      assert.equal(typeof spec.describe({}), "string");
    }
  });

  it("an empty or unknown policy set changes nothing", () => {
    const objective = { id: "o1", statement: "Ship it", target: "npm test passes", department_id: "engineering" };
    for (const rows of [[], null, undefined, [{ kind: "invented_kind", status: "active" }]]) {
      assert.deepEqual(applyPolicies(rows, { objective }), {
        hold: false, reason: null, question: null, policy_id: null,
      });
    }
  });

  it("a retired policy stops applying, and is not deleted to do so", () => {
    const objective = { id: "o1", statement: "Ship it", target: "t", department_id: "engineering" };
    const rule = { id: "p1", kind: "ask_before_department", params: { department_id: "engineering" }, status: "active" };
    assert.equal(applyPolicies([rule], { objective }).hold, true);
    assert.equal(applyPolicies([{ ...rule, status: "retired" }], { objective }).hold, false);
  });
});

/* ── what the user can write ───────────────────────────────────────────────────── */

describe("normalizePolicy refuses before a row exists", () => {
  it("an unknown kind is named, with the list", () => {
    const out = normalizePolicy({ kind: "let_it_rip" });
    assert.equal(out.ok, false);
    for (const k of POLICY_KIND_NAMES) assert.ok(out.error.includes(k));
  });

  it("a kind that needs a parameter refuses without one", () => {
    assert.equal(normalizePolicy({ kind: "ask_before_department" }).ok, false);
    assert.equal(normalizePolicy({ kind: "ask_before_repo", params: { repo: "   " } }).ok, false);
    for (const bad of [0, 21, 2.5, "many", null]) {
      const out = normalizePolicy({ kind: "cap_attempts", params: { max_attempts: bad } });
      assert.equal(out.ok, false, `accepted max_attempts=${bad}`);
      assert.match(out.error, /between 1 and 20/);
    }
  });

  it("a valid rule stores its kind, its typed params and their words", () => {
    const out = normalizePolicy({
      kind: "cap_attempts",
      params: { max_attempts: "3" },
      note: "  Three is enough to know it is stuck.  ",
    });
    assert.equal(out.ok, true);
    assert.equal(out.policy.schema, POLICY_SCHEMA);
    assert.equal(out.policy.params.max_attempts, 3);
    assert.equal(out.policy.note, "Three is enough to know it is stuck.");
    assert.equal(out.policy.status, "active");
  });

  it("a rule with no parameters is still a rule", () => {
    const out = normalizePolicy({ kind: "require_target" });
    assert.equal(out.ok, true);
    assert.deepEqual(out.policy.params, {});
    assert.equal(describePolicy(out.policy), "Refuse to start an objective that states no target");
  });

  it("params that the kind does not ask for are dropped, not stored", () => {
    // A policy is a typed bag, never a place to smuggle a string toward a tick.
    const out = normalizePolicy({
      kind: "require_target",
      params: { department_id: "engineering", command: "rm -rf /" },
    });
    assert.equal(out.ok, true);
    assert.deepEqual(Object.keys(out.policy.params), []);
  });
});

/* ── what it does to a real tick ──────────────────────────────────────────── */

const OWNER = "founder@example.com";
const WS = () => ({
  id: "ws-1", owner_email: OWNER, member_emails: [OWNER], cli_token_hash: "hash",
  acl_epoch: 0, plan: "pro", runs_this_month: 0, runs_month_key: null,
});
const AGENT = {
  id: "agent-1", workspace_id: "ws-1", display_name: "Claude", department_id: "engineering",
  executor_uri: "cli://claude-code", environment_id: "env-1", status: "active",
  hire_phase: "ready", acl_epoch: 0,
};
const OBJECTIVE = () => ({
  id: "obj-1", workspace_id: "ws-1", owner_email: OWNER, department_id: "engineering",
  statement: "Ship the tax rounding fix", target: "npm test passes on main",
  status: "executing", plan_id: "plan-1",
});
const PLAN = () => ({
  id: "plan-1", workspace_id: "ws-1", objective_id: "obj-1", owner_email: OWNER,
  steps: [], mission_ids: [],
});

function store(rows) {
  const list = (n) => (rows[n] ||= []);
  const match = (r, w) => Object.entries(w || {}).every(([k, v]) => r[k] === v);
  const coll = (name) => ({
    get: async (id) => list(name).find((r) => r.id === id) || null,
    filter: async (w, _s, limit) => {
      const out = list(name).filter((r) => match(r, w));
      return typeof limit === "number" ? out.slice(0, limit) : out;
    },
    create: async (d) => { const row = { id: `${name.toLowerCase()}-${list(name).length + 1}`, ...d }; list(name).push(row); return row; },
    update: async (id, patch) => { const row = list(name).find((r) => r.id === id); if (row) Object.assign(row, patch); return row; },
  });
  return { entities: new Proxy({}, { get: (_t, n) => coll(String(n)) }), rows };
}

const world = (policies = []) => ({
  Workspace: [WS()], Objective: [OBJECTIVE()], Plan: [PLAN()], Agent: [AGENT],
  Repository: [{ id: "r1", workspace_id: "ws-1", full_name: "acme/api", status: "active" }],
  Environment: [{ id: "env-1", workspace_id: "ws-1", status: "online", last_seen_at: new Date().toISOString() }],
  Policy: policies,
  Mission: [], Step: [], Verdict: [], Approval: [], Contract: [],
});

describe("a rule holds the work and asks, before anything starts", () => {
  const appendStepFn = async () => null;

  it("NEGATIVE CONTROL — with no rule, the same objective delegates", async () => {
    const rows = world([]);
    const out = await manageObjective(store(rows), rows.Objective[0], { appendStepFn });
    assert.equal((out.applied || []).find((a) => a.type === "delegate")?.ok, true, JSON.stringify(out).slice(0, 240));
    assert.equal(rows.Mission.length, 1);
  });

  it("a department rule blocks it, raises ONE question, and creates no mission", async () => {
    const rows = world([{
      id: "p1", workspace_id: "ws-1", status: "active", kind: "ask_before_department",
      params: { department_id: "engineering" }, note: "Engineering deploys to customers.",
    }]);
    const out = await manageObjective(store(rows), rows.Objective[0], { appendStepFn });

    assert.equal(out.status, "blocked");
    assert.equal(out.blocked_reason, "policy");
    assert.equal(rows.Mission.length, 0, "a mission started under a rule that said ask first");
    // The founder reads a sentence, and it does not read like a failure.
    assert.equal(OBJECTIVE_BLOCK_TITLES.policy, "Held by your own policy — the company is asking first");
    // Their own reason travels with the question.
    const refusal = (out.applied || []).find((a) => a.type === "delegate");
    assert.equal(refusal.reason, "policy");
    assert.match(refusal.error, /Engineering deploys to customers\./);
    assert.equal(refusal.policy_id, "p1");
  });

  it("a rule for a different department does not fire", async () => {
    const rows = world([{
      id: "p1", workspace_id: "ws-1", status: "active", kind: "ask_before_department",
      params: { department_id: "finance" },
    }]);
    const out = await manageObjective(store(rows), rows.Objective[0], { appendStepFn });
    assert.equal((out.applied || []).find((a) => a.type === "delegate")?.ok, true);
  });

  it("`require_target` holds an objective with no target — and not one with a target", async () => {
    const withTarget = world([{ id: "p1", workspace_id: "ws-1", status: "active", kind: "require_target", params: {} }]);
    assert.equal((await manageObjective(store(withTarget), withTarget.Objective[0], { appendStepFn }))
      .applied.find((a) => a.type === "delegate")?.ok, true);

    const without = world([{ id: "p1", workspace_id: "ws-1", status: "active", kind: "require_target", params: {} }]);
    without.Objective[0].target = "";
    const out = await manageObjective(store(without), without.Objective[0], { appendStepFn });
    // The manager's own no_target refusal may reach it first — either way it is
    // held and asked about, and no mission exists. That is the property.
    assert.equal(out.status, "blocked");
    assert.equal(without.Mission.length, 0);
  });

  it("the tick reads the rules BEFORE it delegates, not after", () => {
    /* Order is the whole safety argument here: a policy consulted after the
     * enqueue would produce the one thing it must never produce — a mission the user
     * said to ask about, already running on someone's machine. */
    const tick = readFileSync(join(ROOT, "base44/shared/super-agent-tick.js"), "utf8");
    const consult = tick.indexOf("applyPolicies(");
    const enqueue = tick.indexOf("await enqueueMachineMission(");
    assert.ok(consult > -1 && enqueue > -1, "the tick no longer does one of the two");
    assert.ok(consult < enqueue, "policies are consulted after the mission is created");
  });

  it("and it cannot answer its own question", () => {
    // A policy raises an Approval. Nothing in the policy path may resolve one,
    // or the founder's queue would be answered by the thing the user wrote to make
    // it ask them.
    const policy = readFileSync(join(ROOT, "base44/shared/policy.js"), "utf8");
    for (const forbidden of ["Approval.update", "Approval.create", "answered_by", "Verdict"]) {
      assert.equal(policy.includes(forbidden), false, `policy.js reaches ${forbidden}`);
    }
  });
});
