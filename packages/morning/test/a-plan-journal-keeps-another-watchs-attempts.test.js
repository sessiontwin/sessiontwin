/**
 * Audit F260 — THE PLAN JOURNAL KEEPS ANOTHER WATCH'S ATTEMPTS.
 *
 * Several `morning watch` processes (one per repo) share ~/.morning/plans.json.
 * `planTick` read it once, then held that copy across the objectives_to_plan
 * call, the planner (up to 90 s of `claude`) and propose_plan, and renamed the
 * whole stale copy over the file at the end. An attempt another watch recorded
 * meanwhile was erased and last_tick_ms went backwards, so the objective whose
 * planner had just failed was planned again on the next cycle: the
 * PLAN_MAX_ATTEMPTS / PLAN_RETRY_AFTER_MS cap on their subscription stopped
 * bounding anything while ticks interleave.
 *
 * Two ticks in one process, interleaved exactly where two processes interleave:
 * watch B's whole tick runs while watch A is waiting on propose_plan.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { planTick, PLAN_TICK_MIN_INTERVAL_MS } from "../lib/plan-tick.js";

const credential = { token: "stwin_test", workspaceId: "ws-t", url: "https://plane.invalid/workspace" };
const reply = (data) => ({ ok: true, status: 200, json: async () => data });
const OBJECTIVES = [{ id: "X", statement: "Objective X" }, { id: "Y", statement: "Objective Y" }];
const GOOD_PLAN = { ok: true, plan: [{ goal: "a" }, { goal: "b" }] };

test("an attempt recorded by another watch during this tick's planner survives this tick's write", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "morning-plans-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const journalPath = join(dir, "plans.json");
  const T = 1_000_000_000;
  const TB = T + PLAN_TICK_MIN_INTERVAL_MS + 1_000;
  const plannedOn = [];

  const tickB = () => planTick({
    idle: true, env: {}, credential, journalPath, nowMs: TB,
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      if (body.action === "objectives_to_plan") return reply({ objectives: OBJECTIVES });
      throw new Error(`watch B posted ${body.action}`);
    },
    propose: ({ statement }) => { plannedOn.push(statement); return { ok: false, reason: "planner failed" }; },
  });

  let bResult;
  const a = await planTick({
    idle: true, env: {}, credential, journalPath, nowMs: T,
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      if (body.action === "objectives_to_plan") return reply({ objectives: OBJECTIVES });
      if (body.action === "propose_plan") {
        bResult = await tickB(); // watch B's whole tick, while A waits on the plane
        return reply({ approval_id: "ap-1", steps: 2 });
      }
      throw new Error(`watch A posted ${body.action}`);
    },
    propose: ({ statement }) => { plannedOn.push(statement); return GOOD_PLAN; },
  });

  assert.equal(a.proposed?.objective_id, "X", `harness — watch A must have proposed X: ${JSON.stringify(a)}`);
  assert.equal(bResult?.refused?.objective_id, "Y", `harness — watch B must have tried Y and failed: ${JSON.stringify(bResult)}`);

  const journal = JSON.parse(readFileSync(journalPath, "utf8"));
  assert.equal(journal.objectives?.Y?.attempts, 1,
    `the attempt watch B recorded on objective Y was erased by watch A's write: ${JSON.stringify(journal)}`);
  assert.equal(journal.objectives?.X?.proposed, true, JSON.stringify(journal));
  assert.equal(journal.last_tick_ms, TB, `last_tick_ms went backwards: ${JSON.stringify(journal)}`);

  // The next cycle, past the cooldown: Y failed an hour-cap ago, not an hour ago.
  const third = await planTick({
    idle: true, env: {}, credential, journalPath, nowMs: TB + PLAN_TICK_MIN_INTERVAL_MS + 1_000,
    fetchImpl: async () => reply({ objectives: OBJECTIVES }),
    propose: ({ statement }) => { plannedOn.push(statement); return { ok: false, reason: "planner failed" }; },
  });
  assert.equal(plannedOn.filter((s) => s === "Objective Y").length, 1,
    `third tick: ${JSON.stringify(third)} — planner spawned ${plannedOn.filter((s) => s === "Objective Y").length} times on Y`);
});
