/**
 * THE FOUNDER IS CHARGED FOR MISSIONS, NOT FOR ATTEMPTS TO CREATE ONE.
 *
 * `reserveMissionRun` counts a run BEFORE the mission exists, because the
 * counter is the gate and the gate has to close before the work starts. That
 * ordering is right. What was missing is the other half: giving the run back
 * when the call that reserved it did not end up creating anything.
 *
 * Two ways that happened, both found by audit, both charging real money for
 * work that did not occur:
 *
 *   DEDUPE. `enqueueMachineMission` answers `{ok: true, deduped: true}` when
 *   another writer already owns this `dedupe_key`. The mission exists — but
 *   THIS call did not make it. `delegate` released only on `!ok`, so two
 *   overlapping `advance` ticks over one plan step reserved two runs and
 *   produced one mission. On the free plan that is two of three monthly runs
 *   for one unit of work.
 *
 *   THROW. The enqueue can throw after the reserve (`Contract.create` and the
 *   follow-up `Mission.update` are unguarded). The exception escaped `delegate`,
 *   escaped `manageObjective`, and was swallowed by the tick's own `.catch` —
 *   so the run stayed spent and nothing anywhere recorded why.
 *
 * Both are asserted here against the REAL `enqueueMachineMission` and the REAL
 * `ControlStore` dedupe, driven through `manageObjective`, with the plan on the
 * free tier so the counter actually moves. The negative control is the same
 * company with nothing pre-seeded: the counter MUST reach 1, or these tests
 * would pass against a delegate that never charges at all.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { manageObjective } from "../base44/shared/super-agent-tick.js";
import { stepDedupeKey } from "../base44/shared/super-agent.js";

const OWNER = "founder@example.com";

const WS = () => ({
  id: "ws-1",
  owner_email: OWNER,
  member_emails: [OWNER],
  cli_token_hash: "hash",
  acl_epoch: 0,
  // Free tier: `reserveMissionRun` returns early for `pro` without counting, so
  // a pro workspace could not observe either leak.
  plan: "free",
  runs_this_month: 0,
  runs_month_key: null,
});

const AGENT = {
  id: "agent-1",
  workspace_id: "ws-1",
  display_name: "Claude",
  department_id: "engineering",
  executor_uri: "cli://claude-code",
  environment_id: "env-1",
  status: "active",
  hire_phase: "ready",
  acl_epoch: 0,
};

const OBJECTIVE = () => ({
  id: "obj-1",
  workspace_id: "ws-1",
  owner_email: OWNER,
  department_id: "engineering",
  statement: "Ship the tax rounding fix",
  target: "npm test passes on main",
  status: "executing",
  plan_id: "plan-1",
});

const PLAN = () => ({
  id: "plan-1",
  workspace_id: "ws-1",
  objective_id: "obj-1",
  owner_email: OWNER,
  steps: [],
  mission_ids: [],
});

/** The dedupe key `decideNext` will compute for step 1, attempt 1. */
const KEY = stepDedupeKey("obj-1", 1, 1);

/**
 * A store over plain arrays. Deliberately permissive about rules — this test is
 * about the billing counter, and the RLS half is covered elsewhere.
 */
function store(rows, { enqueueThrows = false } = {}) {
  const list = (n) => (rows[n] ||= []);
  const match = (r, w) => Object.entries(w || {}).every(([k, v]) => {
    if (v && typeof v === "object" && "$ne" in v) return String(r[k]) !== String(v.$ne);
    return r[k] === v;
  });
  const coll = (name, extra = {}) => ({
    get: async (id) => list(name).find((r) => r.id === id) || null,
    filter: async (w, sort, limit) => {
      const out = list(name).filter((r) => match(r, w));
      return typeof limit === "number" ? out.slice(0, limit) : out;
    },
    create: async (d) => {
      if (enqueueThrows && name === "Contract") throw new Error("contract store is down");
      const row = { id: `${name.toLowerCase()}-${list(name).length + 1}`, ...d };
      list(name).push(row);
      return row;
    },
    update: async (id, patch) => {
      const row = list(name).find((r) => r.id === id);
      if (row) Object.assign(row, patch);
      return row;
    },
    ...extra,
  });
  return {
    entities: new Proxy({}, { get: (_t, n) => coll(String(n)) }),
    rows,
  };
}

const world = (extra = {}) => ({
  Workspace: [WS()],
  Objective: [OBJECTIVE()],
  Plan: [PLAN()],
  Agent: [AGENT],
  Environment: [{ id: "env-1", workspace_id: "ws-1", status: "online", last_seen_at: new Date().toISOString() }],
  /* The funnel refuses a machine mission that names no repository, so a company
   * that can delegate at all has one registered. `objective-block-reasons.test.js`
   * owns the case where it does not. */
  Repository: [{ id: "repo-1", workspace_id: "ws-1", full_name: "acme/api", status: "active" }],
  Mission: [],
  Step: [],
  Verdict: [],
  Approval: [],
  Contract: [],
  ...extra,
});

const runsUsed = (rows) => Number(rows.Workspace[0].runs_this_month) || 0;

/* The funnel refuses without one — it will not create a mission whose
 * delegation leaves no ledger row. A no-op is enough here: this file is about
 * the counter, and the ledger's own guarantees are covered elsewhere. */
const appendStepFn = async () => null;

describe("a delegation that created nothing gives the run back", () => {
  it("NEGATIVE CONTROL — a delegation that DID create a mission spends exactly one run", async () => {
    const rows = world();
    const sr = store(rows);
    const out = await manageObjective(sr, rows.Objective[0], { appendStepFn });

    const delegated = (out.applied || []).find((a) => a.type === "delegate");
    assert.equal(delegated?.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(delegated.deduped, false);
    assert.equal(runsUsed(rows), 1, "a real delegation did not charge a run");
    assert.equal(rows.Mission.length, 1);
  });

  it("a deduped delegation charges nothing — one mission, one run, not two", async () => {
    // Another tick already created the mission for this exact (objective, step,
    // attempt). The real ControlStore dedupe will find it and answer `deduped`.
    const rows = world({
      Mission: [{
        id: "mission-existing",
        workspace_id: "ws-1",
        owner_email: OWNER,
        kind: "machine_queue",
        status: "running",
        dedupe_key: KEY,
        goal: "Ship the tax rounding fix",
      }],
    });
    const sr = store(rows);
    const out = await manageObjective(sr, rows.Objective[0], { appendStepFn });

    const delegated = (out.applied || []).find((a) => a.type === "delegate");
    assert.equal(delegated?.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(delegated.deduped, true, "the pre-existing mission was not deduped against");
    assert.equal(delegated.mission_id, "mission-existing");
    assert.equal(
      runsUsed(rows), 0,
      "a run was charged for a mission this call did not create — two ticks, one mission, two charges",
    );
    // And no second mission row was invented for the same work.
    assert.equal(rows.Mission.filter((m) => m.dedupe_key === KEY).length, 1);
  });

  it("an enqueue that throws after the reserve gives the run back too", async () => {
    // The unguarded window: `Contract.create` fails after the Mission row and
    // after the counter moved. The exception used to escape all the way to the
    // tick's `.catch`, leaving the run spent with nothing to show for it.
    const rows = world();
    const sr = store(rows, { enqueueThrows: true });

    await manageObjective(sr, rows.Objective[0], { appendStepFn }).catch(() => null);

    assert.equal(
      runsUsed(rows), 0,
      "a run stayed spent after the enqueue threw — the founder paid for an exception",
    );
  });
});
