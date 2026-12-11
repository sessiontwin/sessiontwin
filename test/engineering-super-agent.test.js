/**
 * The internal company — SessionTwin managed by SessionTwin — judged honestly.
 *
 * The claim under test is a dangerous one to make: *the company builds itself*.
 * It is very easy to write a loop that produces rows and looks like that. So
 * every test here is written against the difference between the two:
 *
 *   · an item is PASS only because an independent Verdict said so — a mission
 *     that closed `completed` on its own word advances nothing
 *   · a backlog with nothing eligible reports NOTHING TO DO, never success
 *   · a plan that was not read is UNKNOWN, never `0 of 0`
 *   · with nobody hired the manager escalates NOT STAFFED instead of inventing
 *     an employee
 *   · the internal company reaches the founder through the ONE judgment queue,
 *     and adds no second counter to it
 *   · and the backlog RULE is the same rule `stwin backlog` runs, proved against
 *     stwin's real module rather than asserted in a comment
 *
 * If stwin is not on disk the drift block FAILS rather than skips, exactly as
 * `done-when-drift.test.js` does: a duplication check that quietly excuses
 * itself is a failed measurement printing as a clean one.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import {
  ENGINEERING_SUPER_AGENT,
  SELF_BUILD_TARGET,
  MAX_BACKLOG_ITEMS,
  parseBacklogDocument,
  validateBacklogDocument,
  orderBacklog,
  backlogState,
  backlogSummary,
  dependenciesMet,
  nextEligibleItem,
  backlogToPlan,
  selfBuildStatus,
  tickEngineering,
  selfBuildObjectives,
} from "../base44/shared/engineering-super-agent.js";
import { decideNext, normalizePlan, missionOutcome, RECOVERY_POLICY } from "../base44/shared/super-agent.js";
import { planDelta } from "../base44/shared/super-agent-tick.js";
import { buildJudgmentQueue } from "../base44/shared/os-brief.js";
import { publicPlan } from "../base44/shared/public-sanitize.js";
import { MACHINE_ALLOWED_ACTIONS } from "../base44/shared/service-token.js";
import { DEPARTMENT_REGISTRY } from "../base44/shared/departments.js";
import { packagePath } from "../bin/packages.mjs";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * The machine's example backlog — the input both parsers are compared on.
 *
 * stwin ignores `.stwin/*`, so `stwin/.stwin/build-backlog.example.yaml` exists
 * only on the laptop that wrote it; on every other clone these blocks failed on
 * ENOENT, a check measuring the file system rather than the parsers. The
 * TRACKED fixture is the input every clone carries and it is REQUIRED — absent,
 * the test says so by path and fails. The founder's own file is read IN
 * ADDITION whenever it is on disk, never instead: one more input to agree on,
 * and no machine on which the comparison quietly has zero.
 */
const TRACKED_EXAMPLE = join(here, "fixtures", "build-backlog.example.yaml");
const FOUNDER_EXAMPLE = stwinPath(".stwin/build-backlog.example.yaml");
const EXAMPLES = [
  { name: "the tracked fixture", path: TRACKED_EXAMPLE },
  ...(existsSync(FOUNDER_EXAMPLE) ? [{ name: "the founder's own file", path: FOUNDER_EXAMPLE }] : []),
];
const MISSING_FIXTURE = `the tracked fixture is missing from this clone: ${TRACKED_EXAMPLE} — `
  + "without it the cloud/stwin agreement has no input and proves nothing";

/** A three-item backlog with a real fork: c and d both wait on b. */
const BACKLOG = {
  repo: "sessiontwin",
  parent_goal: "SessionTwin builds itself",
  items: [
    { id: "a", goal: "Add the failing regression test", done_when: "npm-test" },
    { id: "b", goal: "Fix the rounding bug", done_when: "npm-test", depends: ["a"] },
    { id: "c", goal: "Attack the fix", done_when: "npm-test", depends: ["b"] },
    { id: "d", goal: "Prepare the release", done_when: "npm-test", depends: ["b", "c"] },
  ],
};

const objective = (over = {}) => ({
  id: "obj-1",
  workspace_id: "ws-1",
  department_id: "engineering",
  statement: "SessionTwin builds itself — 4 backlog item(s) in sessiontwin",
  target: SELF_BUILD_TARGET,
  status: "planning",
  owner_super_agent: ENGINEERING_SUPER_AGENT,
  source: "founder",
  created_by: "alice@example.com",
  plan_id: "plan-1",
  evidence: [],
  ...over,
});

/** The plan a submitted backlog produces, with statuses applied by item id. */
function planWith(statuses = {}) {
  const built = backlogToPlan(BACKLOG, { createdBy: "alice@example.com" });
  assert.equal(built.ok, true, built.error);
  return {
    id: "plan-1",
    workspace_id: "ws-1",
    objective_id: "obj-1",
    owner_super_agent: ENGINEERING_SUPER_AGENT,
    revision: 0,
    revisions: [],
    mission_ids: [],
    steps: built.steps.map((s) => ({ ...s, status: statuses[s.backlog_id] || s.status })),
  };
}

const employee = (over = {}) => ({
  id: "agent-1",
  display_name: "Claude",
  department_id: "engineering",
  executor_uri: "cli://claude-code",
  status: "active",
  hire_phase: "ready",
  environment_id: "env-1",
  ...over,
});

const snapshot = (over = {}) => ({
  agents: [employee()],
  environments: [{ id: "env-1", label: "macbook", status: "online" }],
  missions: [],
  judgment: { items: [] },
  ...over,
});

/* ── the document, and what it is allowed to be ────────────────────────────── */

describe("the backlog document", () => {
  it("is the same document shape the machine already runs", () => {
    const parsed = parseBacklogDocument(`
repo: stwin
parent_goal: "SessionTwin builds itself to Gate 2"

items:
  - id: first
    goal: "Do the thing"
    done_when: "npm-test"
  - id: second
    goal: "Do the next thing"
    done_when: "npm-test"
    depends: [first]
`);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.doc.items.length, 2);
    assert.deepEqual(parsed.doc.items[1].depends, ["first"]);
  });

  it("accepts depends_on as a spelling of depends", () => {
    const v = validateBacklogDocument({
      items: [
        { id: "a", goal: "g", done_when: "npm-test" },
        { id: "b", goal: "g", done_when: "npm-test", depends_on: ["a"] },
      ],
    });
    assert.equal(v.ok, true, v.error);
    assert.deepEqual(v.backlog.items[1].depends, ["a"]);
  });

  it("refuses an empty backlog — nothing to do is not success", () => {
    assert.equal(parseBacklogDocument("").ok, false);
    const v = validateBacklogDocument({ items: [] });
    assert.equal(v.ok, false);
    assert.match(v.error, /non-empty/);
    // And it can never become an objective that reports itself achieved.
    assert.equal(backlogToPlan({ items: [] }).ok, false);
  });

  it("refuses an unknown dependency, a duplicate id, and a missing done_when", () => {
    assert.match(validateBacklogDocument({ items: [{ id: "a", goal: "g", done_when: "npm-test", depends: ["ghost"] }] }).error, /unknown id: ghost/);
    assert.match(validateBacklogDocument({ items: [
      { id: "a", goal: "g", done_when: "npm-test" },
      { id: "a", goal: "g", done_when: "npm-test" },
    ] }).error, /duplicate item id/);
    assert.match(validateBacklogDocument({ items: [{ id: "a", goal: "g" }] }).error, /missing done_when/);
  });

  it("refuses a dependency CYCLE and names it, instead of reporting nothing eligible forever", () => {
    const v = validateBacklogDocument({
      items: [
        { id: "a", goal: "g", done_when: "npm-test", depends: ["c"] },
        { id: "b", goal: "g", done_when: "npm-test", depends: ["a"] },
        { id: "c", goal: "g", done_when: "npm-test", depends: ["b"] },
      ],
    });
    assert.equal(v.ok, false);
    assert.match(v.error, /cycle/);
    assert.ok(v.cycle.length >= 3, JSON.stringify(v.cycle));
    // The distinguishing observable: a cycle is UNSAT, and `nextEligibleItem`
    // answers "nothing" for it — which is the same answer it gives a finished
    // backlog. Refusing at the door is what keeps those two apart.
    const items = [
      { id: "a", depends: ["c"] }, { id: "b", depends: ["a"] }, { id: "c", depends: ["b"] },
    ];
    assert.equal(nextEligibleItem(items, {}), null);
  });

  it("refuses a self-dependency", () => {
    const v = validateBacklogDocument({ items: [{ id: "a", goal: "g", done_when: "npm-test", depends: ["a"] }] });
    assert.equal(v.ok, false);
    assert.match(v.error, /depends on itself/);
  });

  it("caps the backlog at a length the founder can supervise", () => {
    const items = Array.from({ length: MAX_BACKLOG_ITEMS + 1 }, (_, i) => ({ id: `i${i}`, goal: "g", done_when: "npm-test" }));
    assert.match(validateBacklogDocument({ items }).error, new RegExp(String(MAX_BACKLOG_ITEMS)));
  });
});

/* ── eligibility: the rule, and the order it produces ──────────────────────── */

describe("the Engineering Super Agent selects the next eligible item", () => {
  const items = BACKLOG.items;

  it("respects depends_on — a dependent item is not eligible before its dependency PASSES", () => {
    assert.equal(nextEligibleItem(items, {}).id, "a");
    assert.equal(nextEligibleItem(items, { a: "running" }), null, "one in flight, nothing else is eligible from a chain");
    assert.equal(nextEligibleItem(items, { a: "PASS" }).id, "b");
    assert.equal(nextEligibleItem(items, { a: "PASS", b: "PASS" }).id, "c");
    // d waits on BOTH b and c — c alone is not enough.
    assert.equal(nextEligibleItem(items, { a: "PASS", b: "PASS", c: "running" }), null);
    assert.equal(nextEligibleItem(items, { a: "PASS", b: "PASS", c: "PASS" }).id, "d");
  });

  it("a FAILED item is not retried by the selector — it needs a human", () => {
    assert.equal(nextEligibleItem(items, { a: "FAIL" }), null);
    assert.equal(dependenciesMet(items[1], { a: "FAIL" }), false);
  });

  it("a completed backlog reports COMPLETE; an empty one reports nothing to do", () => {
    const all = { a: "PASS", b: "PASS", c: "PASS", d: "PASS" };
    assert.equal(nextEligibleItem(items, all), null);
    assert.equal(backlogSummary(items, all).complete, true);
    // The distinguishing observable between "finished" and "nothing here":
    // `complete` is false for an empty list, because zero of zero is not done.
    assert.equal(backlogSummary([], {}).complete, false);
    assert.equal(backlogSummary([], {}).total, 0);
  });

  it("orders the steps so walking them in order cannot violate depends_on", () => {
    const ordered = orderBacklog(items);
    const seen = new Set();
    for (const item of ordered) {
      for (const dep of item.depends || []) {
        assert.ok(seen.has(dep), `${item.id} placed before its dependency ${dep}`);
      }
      seen.add(item.id);
    }
    assert.deepEqual(ordered.map((i) => i.id), ["a", "b", "c", "d"]);
  });

  it("and that order is exactly the sequence the eligibility rule produces", () => {
    // The proof that the ORDER is not a second, independent answer: run the
    // selector the way `stwin backlog run` is run — take the next eligible item,
    // mark it PASS, repeat — and the sequence is the stored plan order.
    const state = {};
    const sequence = [];
    for (let i = 0; i < items.length; i++) {
      const next = nextEligibleItem(items, state);
      if (!next) break;
      sequence.push(next.id);
      state[next.id] = "PASS";
    }
    assert.deepEqual(sequence, orderBacklog(items).map((i) => i.id));
  });
});

/* ── the mapping onto Objective + Plan ─────────────────────────────────────── */

describe("a backlog becomes ONE Objective and ONE Plan, not a new system", () => {
  const built = backlogToPlan(BACKLOG, { createdBy: "alice@example.com" });

  it("the objective owns the outcome, and the founder owns the direction", () => {
    assert.equal(built.ok, true, built.error);
    assert.equal(built.objective.owner_super_agent, ENGINEERING_SUPER_AGENT);
    assert.equal(built.objective.source, "founder", "a manager that writes its own direction has no owner");
    assert.equal(built.objective.created_by, "alice@example.com");
    assert.equal(built.objective.status, "planning");
    assert.match(built.objective.target, /INDEPENDENT verdict/);
  });

  it("each step names the backlog item it came from, and what it waited for", () => {
    assert.deepEqual(built.steps.map((s) => s.backlog_id), ["a", "b", "c", "d"]);
    assert.deepEqual(built.steps.find((s) => s.backlog_id === "d").depends_on, ["b", "c"]);
    assert.deepEqual(built.steps.map((s) => s.order), [1, 2, 3, 4]);
    assert.ok(built.steps.every((s) => s.status === "pending" && s.mission_id === null));
  });

  it("there is no cloud copy of backlog-state.json — status is read back from the plan", () => {
    const state = backlogState(planWith({ a: "verified", b: "delegated" }).steps);
    assert.deepEqual(state, { a: "PASS", b: "running", c: "pending", d: "pending" });
    // `escalated` is a human's problem, not a pass. `abandoned` is a skip.
    assert.equal(backlogState([{ backlog_id: "x", status: "escalated" }]).x, "FAIL");
    assert.equal(backlogState([{ backlog_id: "x", status: "abandoned" }]).x, "SKIP");
    // And nothing in the plan can say PASS except a step the verifier closed.
    assert.equal(backlogState([{ backlog_id: "x", status: "completed" }]).x, "pending");
  });

  it("refuses a done_when that is a COMMAND, and names the vocabulary", () => {
    const r = backlogToPlan({ items: [{ id: "a", goal: "g", done_when: "npm test && rm -rf /" }] });
    assert.equal(r.ok, false);
    assert.match(r.error, /item a:/);
    assert.ok(r.accepted.includes("npm-test"), JSON.stringify(r.accepted));
  });

  it("so the machine's own backlog file does not submit as written — and that is the point", () => {
    assert.ok(existsSync(TRACKED_EXAMPLE), MISSING_FIXTURE);
    for (const { name, path } of EXAMPLES) {
      const r = backlogToPlan(readFileSync(path, "utf8"));
      assert.equal(r.ok, false, `${name}: a cloud-stored done_when reaches a worker's shell`);
      assert.match(r.error, /done_when must name a verifier/, name);
    }
  });

  it("refuses an unknown department instead of inventing one", () => {
    const r = backlogToPlan({ items: [{ id: "a", goal: "g", done_when: "npm-test", department: "qa" }] });
    assert.equal(r.ok, false);
    assert.match(r.error, /unknown department: qa/);
    // QA and Release are ROLES on hired employees inside real departments.
    // Adding them as departments so the org chart looks fuller is §38 fabrication.
    const ids = DEPARTMENT_REGISTRY.map((d) => d.id);
    assert.ok(!ids.includes("qa") && !ids.includes("release"));
    assert.ok(ids.includes("engineering") && ids.includes("security"));
  });

  it("accepts a real department, so Security can own an item", () => {
    const r = backlogToPlan({ items: [{ id: "a", goal: "Attack it", done_when: "npm-test", department: "security" }] });
    assert.equal(r.ok, true, r.error);
    assert.equal(r.steps[0].department_id, "security");
  });

  it("the provenance survives normalizePlan — the first tick must not erase it", () => {
    // The tick writes normalizePlan's output straight back to Plan.steps, so a
    // field the normaliser drops is a field that silently disappears.
    const normalized = normalizePlan({ ...objective(), plan: built.steps });
    assert.deepEqual(normalized.map((s) => s.backlog_id), ["a", "b", "c", "d"]);
    assert.deepEqual(normalized.find((s) => s.backlog_id === "d").depends_on, ["b", "c"]);
  });

  it("and reaches the founder's client, so the user can see which item is which", () => {
    const p = publicPlan(planWith());
    assert.deepEqual(p.steps.map((s) => s.backlog_id), ["a", "b", "c", "d"]);
    assert.deepEqual(p.steps[3].depends_on, ["b", "c"]);
  });
});

/* ── delegation: to a real employee, through the one funnel ────────────────── */

describe("it delegates to an employee that actually exists", () => {
  it("delegates the FIRST item only, to the real hired employee", () => {
    const d = decideNext({
      objective: { ...objective(), plan: planWith().steps },
      snapshot: snapshot(),
      capabilities: { linked_machine: true },
    });
    assert.equal(d.status, "executing");
    const delegates = d.decisions.filter((x) => x.type === "delegate");
    assert.equal(delegates.length, 1, "one mission in flight, never a fan-out");
    assert.equal(delegates[0].agent_id, "agent-1");
    assert.equal(d.plan.find((s) => s.order === 1).status, "delegated");
    assert.equal(d.plan.find((s) => s.order === 2).status, "pending", "b waits for a");
  });

  it("does not delegate a dependent item before its dependency is verified", () => {
    // Item a delegated and still running: nothing else may start.
    const d = decideNext({
      objective: { ...objective({ status: "executing" }), plan: planWith({ a: "delegated" }).steps.map((s) => (s.backlog_id === "a" ? { ...s, mission_id: "m-a" } : s)) },
      snapshot: snapshot(),
      missionViews: { "m-a": { mission: { id: "m-a", workspace_id: "ws-1", status: "running" }, verdict: null, steps: [] } },
      capabilities: { linked_machine: true },
    });
    assert.equal(d.decisions.filter((x) => x.type === "delegate").length, 0);
    assert.equal(d.status, "executing");
  });

  it("with NO hired employee it escalates NOT STAFFED rather than inventing one", () => {
    const d = decideNext({
      objective: { ...objective(), plan: planWith().steps },
      snapshot: snapshot({ agents: [] }),
      capabilities: { linked_machine: true },
    });
    assert.equal(d.status, "blocked");
    assert.equal(d.blocked_reason, "not_staffed");
    assert.equal(d.decisions.filter((x) => x.type === "delegate").length, 0);
    assert.ok(d.decisions.some((x) => x.type === "escalate" && x.reason === "not_staffed"));
    assert.match(d.observations.find((o) => o.kind === "not_staffed").detail, /NOT STAFFED/);
  });

  it("an employee in another department is not quietly borrowed", () => {
    const d = decideNext({
      objective: { ...objective(), plan: planWith().steps },
      snapshot: snapshot({ agents: [employee({ department_id: "marketing" })] }),
      capabilities: { linked_machine: true },
    });
    assert.equal(d.blocked_reason, "not_staffed");
  });

  it("and with no linked machine it says so before creating work nobody could claim", () => {
    const d = decideNext({
      objective: { ...objective(), plan: planWith().steps },
      snapshot: snapshot(),
      capabilities: { linked_machine: false },
    });
    assert.equal(d.blocked_reason, "not_staffed");
    assert.equal(d.decisions.filter((x) => x.type === "delegate").length, 0);
  });
});

/* ── only a Verdict closes anything ────────────────────────────────────────── */

describe("the Super Agent cannot mark an item done", () => {
  const delegatedPlan = () => planWith({ a: "delegated" }).steps
    .map((s) => (s.backlog_id === "a" ? { ...s, mission_id: "m-a", attempts: 1, agent_id: "agent-1" } : s));

  it("a mission that closed 'completed' with no verdict does NOT advance the backlog", () => {
    const view = { mission: { id: "m-a", workspace_id: "ws-1", status: "completed" }, verdict: null, steps: [] };
    assert.equal(missionOutcome(view).state, "UNVERIFIED");

    const d = decideNext({
      objective: { ...objective({ status: "executing" }), plan: delegatedPlan() },
      snapshot: snapshot(),
      missionViews: { "m-a": view },
      capabilities: { linked_machine: true },
    });
    assert.equal(d.status, "blocked");
    assert.equal(d.blocked_reason, "unverified_close");
    assert.equal(backlogState(d.plan).a, "FAIL", "an agent's claim is not a PASS");
    assert.equal(nextEligibleItem(BACKLOG.items, backlogState(d.plan)), null, "and nothing moves on behind it");
  });

  it("an INDEPENDENT verdict is what turns the item PASS and releases the next one", () => {
    const view = {
      mission: { id: "m-a", workspace_id: "ws-1", status: "completed" },
      verdict: { id: "v-1", passed: true, verifier: "npm-test", executor: "cli://claude-code" },
      steps: [],
    };
    const d = decideNext({
      objective: { ...objective({ status: "executing" }), plan: delegatedPlan() },
      snapshot: snapshot(),
      missionViews: { "m-a": view },
      capabilities: { linked_machine: true },
    });
    assert.equal(backlogState(d.plan).a, "PASS");
    assert.ok(d.evidence.some((e) => e.type === "verdict" && e.id === "v-1"), JSON.stringify(d.evidence));
    // The verdict released item b, and b — not c — is what was delegated.
    const delegated = d.decisions.find((x) => x.type === "delegate");
    assert.equal(d.plan.find((s) => s.order === delegated.step_order).backlog_id, "b");
  });

  it("a whole backlog closes only when every item carries a verdict", () => {
    const d = decideNext({
      objective: { ...objective({ status: "executing" }), plan: planWith({ a: "verified", b: "verified", c: "verified", d: "verified" }).steps },
      snapshot: snapshot(),
      capabilities: { linked_machine: true },
    });
    assert.equal(d.status, "achieved");
    assert.ok(d.decisions.some((x) => x.type === "report_outcome" && x.outcome === "achieved"));
  });
});

/* ── a failing verdict produces a REPLAN, not a silent retry ───────────────── */

describe("a failing verdict is recorded as a change of plan", () => {
  it("the step is reset and re-delegated, and the delta names the retry", () => {
    const before = planWith({ a: "delegated" }).steps
      .map((s) => (s.backlog_id === "a" ? { ...s, mission_id: "m-a", attempts: 1, agent_id: "agent-1" } : s));

    const d = decideNext({
      objective: { ...objective({ status: "executing" }), plan: before },
      snapshot: snapshot(),
      missionViews: {
        "m-a": {
          mission: { id: "m-a", workspace_id: "ws-1", status: "completed" },
          verdict: { id: "v-1", passed: false, verifier: "npm-test" },
          steps: [],
        },
      },
      capabilities: { linked_machine: true },
    });

    assert.equal(d.status, "executing", "recovery, not a founder interrupt");
    const changes = planDelta(before, d.plan);
    // A revision is written only when something changed — and something did:
    // the attempt count moved, which is the record of the manager changing its
    // mind rather than quietly running the same thing again.
    assert.ok(changes.length > 0, JSON.stringify(changes));
    assert.ok(changes.some((c) => c.reason === "retry" || c.reason === "pending"), JSON.stringify(changes));
    assert.equal(d.plan.find((s) => s.backlog_id === "a").attempts, 2);
    assert.match(d.plan.find((s) => s.backlog_id === "a").last_error, /verdict/i);
    // The retry carries a NEW dedupe key, so the funnel makes a new mission
    // instead of returning the failed one.
    assert.notEqual(d.plan.find((s) => s.backlog_id === "a").dedupe_key, before[0].dedupe_key);
    // The backlog item is still not PASS.
    assert.equal(backlogState(d.plan).a, "running");
  });

  it("a tick that decided nothing writes no revision — the counter measures the manager, not the cron", () => {
    const steps = planWith({ a: "delegated" }).steps.map((s) => (s.backlog_id === "a" ? { ...s, mission_id: "m-a" } : s));
    assert.deepEqual(planDelta(steps, steps), []);
  });

  it("and when the retries are spent it escalates, with the history", () => {
    const spent = planWith({ a: "delegated" }).steps.map((s) => (s.backlog_id === "a"
      ? { ...s, mission_id: "m-a", attempts: RECOVERY_POLICY.max_attempts_per_step, last_error: "npm test — 1 failing" }
      : s));
    const d = decideNext({
      objective: { ...objective({ status: "executing" }), plan: spent },
      snapshot: snapshot(),
      missionViews: {
        "m-a": { mission: { id: "m-a", workspace_id: "ws-1", status: "failed" }, verdict: { id: "v-2", passed: false }, steps: [] },
      },
      capabilities: { linked_machine: true },
    });
    assert.equal(d.blocked_reason, "recovery_exhausted");
    assert.ok(d.decisions.some((x) => x.type === "escalate" && x.reason === "recovery_exhausted"));
  });
});

/* ── the ONE judgment queue ────────────────────────────────────────────────── */

describe("a stuck internal mission reaches the founder through the one queue", () => {
  it("a lease-expired worker on a backlog item escalates immediately, never re-delegates", () => {
    const steps = planWith({ a: "delegated" }).steps.map((s) => (s.backlog_id === "a" ? { ...s, mission_id: "m-a" } : s));
    const d = decideNext({
      objective: { ...objective({ status: "executing" }), plan: steps },
      snapshot: snapshot({
        judgment: {
          items: [{ kind: "stuck_worker", mission_id: "m-a", title: "Worker vanished", evidence: { stuck_reason: "lease_expired" } }],
        },
      }),
      missionViews: { "m-a": { mission: { id: "m-a", workspace_id: "ws-1", status: "running" }, verdict: null, steps: [] } },
      capabilities: { linked_machine: true },
    });
    assert.equal(d.blocked_reason, "lease_expired");
    assert.equal(d.decisions.filter((x) => x.type === "delegate").length, 0, "a dropped worker may still hold a worktree");
  });

  it("the blocked self-build objective enters buildJudgmentQueue and adds no second counter", () => {
    const q = buildJudgmentQueue({
      objectives: [objective({ status: "blocked", blocked_reason: "not_staffed" })],
      plans: [planWith()],
    });
    assert.equal(q.count, 1);
    assert.equal(q.primary.kind, "objective");
    assert.equal(q.primary.objective_id, "obj-1");
    assert.match(q.primary.title, /NOT STAFFED/);
    assert.equal(q.citations.blocked_objectives, 1);
    // Real step counts read off the Plan row, never a rollup stored on the row.
    assert.equal(q.primary.evidence.step_count, 4);
    // One row for one decision. The internal company is not exempt: its item is
    // in the same list, counted once, under the same total.
    assert.equal(q.items.length, q.count);
  });

  it("a self-build objective that is merely working is not an item in the queue", () => {
    const q = buildJudgmentQueue({ objectives: [objective({ status: "executing" })], plans: [planWith()] });
    assert.equal(q.count, 0);
  });
});

/* ── the honest report ─────────────────────────────────────────────────────── */

describe("the internal company reports what is true and nothing else", () => {
  it("an unread plan is UNKNOWN, never 0 of 0", () => {
    const s = selfBuildStatus(objective(), null);
    assert.equal(s.state, "UNKNOWN");
    assert.equal(s.total, null);
    assert.equal(s.passed, null);
    assert.equal(s.items, null);
    assert.equal(s.complete, false);
    assert.match(s.note, /UNKNOWN, not zero/);
  });

  it("an objective with no backlog items says NOTHING TO DO, not success", () => {
    const s = selfBuildStatus(objective(), { id: "plan-1", workspace_id: "ws-1", objective_id: "obj-1", steps: [] });
    assert.equal(s.state, "NOTHING TO DO");
    assert.equal(s.complete, false);
    assert.equal(s.total, 0);
    assert.match(s.note, /Nothing to do/);
  });

  it("a running backlog names the next item and counts only what a verdict closed", () => {
    const s = selfBuildStatus(objective({ status: "executing" }), planWith({ a: "verified" }));
    assert.equal(s.state, "RUNNING");
    assert.equal(s.total, 4);
    assert.equal(s.passed, 1);
    assert.equal(s.next.id, "b");
    assert.equal(s.complete, false);
    assert.deepEqual(s.items.find((i) => i.id === "d").blocked_by, ["b", "c"]);
  });

  it("'the suite is green' is only ever said with a verdict id attached", () => {
    const none = selfBuildStatus(objective(), planWith());
    assert.equal(none.suite.observed, false);
    assert.match(none.suite.why, /No verdict/);

    const withVerdict = selfBuildStatus(
      objective({ evidence: [{ type: "verdict", id: "v-1" }, { type: "mission", id: "m-a" }] }),
      planWith({ a: "verified", b: "verified", c: "verified", d: "verified" }),
    );
    assert.equal(withVerdict.state, "COMPLETE");
    assert.equal(withVerdict.complete, true);
    assert.deepEqual(withVerdict.suite.verdicts, ["v-1"]);
  });

  it("an unstaffed internal company says NOT STAFFED, and a working one says nothing it does not know", () => {
    assert.equal(selfBuildStatus(objective({ status: "blocked", blocked_reason: "not_staffed" }), planWith()).staffing, "NOT STAFFED");
    assert.equal(selfBuildStatus(objective({ status: "executing" }), planWith()).staffing, null);
  });

  it("nothing in the report is a score, a percentage or a confidence", () => {
    const text = JSON.stringify(selfBuildStatus(objective({ status: "executing" }), planWith({ a: "verified" })));
    assert.ok(!/confidence|health|\d+%/i.test(text), text);
  });
});

/* ── the tick: it observes, and it is scoped ───────────────────────────────── */

describe("the internal company's tick", () => {
  const store = (objectives, plans) => ({
    entities: {
      Objective: {
        get: async (id) => objectives.find((o) => o.id === id) || null,
        filter: async () => objectives,
      },
      Plan: { get: async (id) => plans.find((p) => p.id === id) || null },
    },
  });

  it("reports on the objectives this manager owns", async () => {
    const out = await tickEngineering(store([objective({ status: "executing" })], [planWith({ a: "verified" })]));
    assert.equal(out.available, true);
    assert.equal(out.self_build.length, 1);
    assert.equal(out.self_build[0].passed, 1);
    assert.equal(out.self_build[0].next.id, "b");
  });

  it("does not claim a customer's defect as its own self-build work", async () => {
    const fromCase = objective({
      id: "obj-2", source: "customer_case", customer_case_id: "case-1",
      owner_super_agent: "super-agent://cs",
    });
    const rows = await selfBuildObjectives(store([objective(), fromCase], []));
    assert.deepEqual(rows.map((o) => o.id), ["obj-1"]);
  });

  it("is scoped to one tenant — another workspace's objective is not reported", async () => {
    const other = objective({ id: "obj-9", workspace_id: "ws-2", plan_id: "plan-9" });
    const out = await tickEngineering(store([objective(), other], [planWith()]), { workspaceId: "ws-1" });
    assert.deepEqual(out.self_build.map((s) => s.objective_id), ["obj-1"]);
  });

  it("a plan belonging to another workspace reads as NO plan, never as an empty one", async () => {
    const stolen = { ...planWith(), workspace_id: "ws-2" };
    const out = await tickEngineering(store([objective()], [stolen]));
    assert.equal(out.self_build[0].state, "UNKNOWN");
    assert.equal(out.self_build[0].total, null, "an empty plan would claim there is no work");
  });

  it("degrades to 'no internal company' when the entity is not deployed, never to a 500", async () => {
    const out = await tickEngineering({ entities: {} });
    assert.equal(out.available, false);
    assert.deepEqual(out.self_build, []);
  });

  it("writes nothing at all — a store with no writers is enough for it to run", async () => {
    // The store above exposes no create/update on any entity. If the tick ever
    // grows a write, this throws instead of quietly succeeding.
    const out = await tickEngineering(store([objective({ status: "blocked", blocked_reason: "not_staffed" })], [planWith()]));
    assert.equal(out.self_build[0].staffing, "NOT STAFFED");
  });
});

/* ── the manager's ceiling ─────────────────────────────────────────────────── */

describe("the internal company is not exempt from governance", () => {
  it("submitting a backlog is not a machine action — a manager cannot hand itself work", () => {
    for (const action of ["submit_backlog", "create_objective", "hire_agent"]) {
      assert.ok(!MACHINE_ALLOWED_ACTIONS.includes(action), action);
    }
  });

  it("and reading its own status is not a way in either", () => {
    assert.ok(!MACHINE_ALLOWED_ACTIONS.includes("self_build_status"));
  });
});

/* ── drift: the cloud and the machine run ONE backlog rule ─────────────────── */

describe("the cloud and `stwin backlog` agree about what a backlog is", () => {
  /**
   * stwin is a sibling package in the founder's working tree. If it is not on
   * disk this FAILS — a duplication check that skips itself has measured
   * nothing, and the whole point of this block is that the rule exists twice.
   */
  const stwinBacklog = stwinPath("src/backlog.js");

  it("stwin is on disk, so the comparison is real", () => {
    assert.ok(existsSync(stwinBacklog), `stwin/src/backlog.js not found at ${stwinBacklog}`);
    assert.ok(existsSync(TRACKED_EXAMPLE), MISSING_FIXTURE);
    // Rule 11: a loop over zero examples below would pass by running nothing.
    assert.ok(EXAMPLES.length >= 1 && EXAMPLES[0].path === TRACKED_EXAMPLE, "HARNESS: no example to compare on");
  });

  for (const { name, path: exampleFile } of EXAMPLES) {
    it(`both parsers read ${name} identically`, async () => {
      const stwin = await import(`file://${stwinBacklog}`);
      const raw = readFileSync(exampleFile, "utf8");
      const mine = parseBacklogDocument(raw);
      assert.equal(mine.ok, true, mine.error);
      assert.deepEqual(mine.doc, stwin.parseBacklogContent(raw));
      // The input has to be a backlog worth disagreeing over — a file that
      // parsed to nothing would make the deepEqual above agree on nothing.
      assert.ok(Array.isArray(mine.doc.items) && mine.doc.items.length >= 2, `${name} carries fewer than two items`);
    });

    it(`and validate ${name} to the same items, ids and dependencies`, async () => {
      const stwin = await import(`file://${stwinBacklog}`);
      const raw = readFileSync(exampleFile, "utf8");
      const theirs = stwin.validateBacklog(stwin.parseBacklogContent(raw));
      const mine = validateBacklogDocument(parseBacklogDocument(raw).doc);
      assert.equal(mine.ok, true, mine.error);
      assert.deepEqual(
        mine.backlog.items.map((i) => ({ id: i.id, goal: i.goal, done_when: i.done_when, depends: i.depends })),
        theirs.items.map((i) => ({ id: i.id, goal: i.goal, done_when: i.done_when, depends: i.depends })),
      );
    });

    it(`and pick the SAME next item at every point of a whole run of ${name}`, async () => {
      const stwin = await import(`file://${stwinBacklog}`);
      const raw = readFileSync(exampleFile, "utf8");
      const theirBacklog = stwin.validateBacklog(stwin.parseBacklogContent(raw));
      const myItems = validateBacklogDocument(parseBacklogDocument(raw).doc).backlog.items;

      // Walk a complete run, and every intermediate state where an item failed or
      // was skipped, comparing verdict for verdict. Same rule, or this goes red.
      for (const terminal of ["PASS", "FAIL", "SKIP"]) {
        const theirState = { items: {} };
        const myState = {};
        for (let i = 0; i <= theirBacklog.items.length; i++) {
          const theirs = stwin.nextEligibleItem(theirBacklog, theirState);
          const mine = nextEligibleItem(myItems, myState);
          assert.equal(mine?.id ?? null, theirs?.id ?? null, `step ${i} of a ${terminal} run`);
          assert.equal(
            stwin.backlogSummary(theirBacklog, theirState).done,
            backlogSummary(myItems, myState).done,
            `done count at step ${i} of a ${terminal} run`,
          );
          if (!theirs) break;
          theirState.items[theirs.id] = terminal;
          myState[mine.id] = terminal;
        }
      }
    });
  }

  it("including the corpus of shapes a founder can actually write", async () => {
    const stwin = await import(`file://${stwinBacklog}`);
    const corpus = [
      { items: [{ id: "solo", goal: "g", done_when: "npm-test" }] },
      { items: [
        { id: "a", goal: "g", done_when: "npm-test" },
        { id: "b", goal: "g", done_when: "npm-test", depends: ["a"] },
        { id: "c", goal: "g", done_when: "npm-test", depends: ["a"] },
        { id: "d", goal: "g", done_when: "npm-test", depends: ["b", "c"] },
      ] },
      // Declared out of dependency order on purpose: the file order is the
      // tiebreak both sides use, and a later item may unblock an earlier one.
      { items: [
        { id: "late", goal: "g", done_when: "npm-test", depends: ["early"] },
        { id: "early", goal: "g", done_when: "npm-test" },
      ] },
    ];
    for (const doc of corpus) {
      const theirBacklog = stwin.validateBacklog(JSON.parse(JSON.stringify(doc)));
      const myItems = validateBacklogDocument(doc).backlog.items;
      const theirState = { items: {} };
      const myState = {};
      for (let i = 0; i <= doc.items.length; i++) {
        const theirs = stwin.nextEligibleItem(theirBacklog, theirState);
        const mine = nextEligibleItem(myItems, myState);
        assert.equal(mine?.id ?? null, theirs?.id ?? null, JSON.stringify(doc));
        if (!theirs) break;
        theirState.items[theirs.id] = "PASS";
        myState[mine.id] = "PASS";
      }
    }
  });

  it("the cloud is STRICTER in the two places it must be, and says which", async () => {
    const stwin = await import(`file://${stwinBacklog}`);
    const cyclic = { items: [
      { id: "a", goal: "g", done_when: "npm-test", depends: ["b"] },
      { id: "b", goal: "g", done_when: "npm-test", depends: ["a"] },
    ] };
    // 1. stwin accepts a cycle and then answers "nothing eligible" forever —
    //    indistinguishable from a finished backlog. The cloud refuses it.
    const theirs = stwin.validateBacklog(JSON.parse(JSON.stringify(cyclic)));
    assert.equal(stwin.nextEligibleItem(theirs, { items: {} }), null);
    assert.equal(validateBacklogDocument(cyclic).ok, false);

    // 2. stwin's done_when is a COMMAND run on the founder's own machine by the
    //    founder's own file. The cloud's would be a network-supplied string
    //    handed to somebody's shell, so it must name a verifier instead.
    const commandBacklog = { items: [{ id: "a", goal: "g", done_when: "node --test test/backlog.test.js" }] };
    assert.equal(stwin.validateBacklog(JSON.parse(JSON.stringify(commandBacklog))).items[0].done_when,
      "node --test test/backlog.test.js");
    assert.equal(backlogToPlan(commandBacklog).ok, false);
  });
});

/** stwin is packages/stwin in this repository (bin/packages.mjs). */
function stwinPath(rel) {
  const candidates = [packagePath("stwin", rel)];
  return candidates.find((p) => existsSync(p)) || candidates[0];
}
