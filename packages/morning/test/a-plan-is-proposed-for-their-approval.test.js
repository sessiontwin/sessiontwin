/**
 * A PLAN IS PROPOSED ON AN IDLE MAC, AND ONLY PROPOSED.
 *
 * `objective-plan.js` could decompose an objective and nothing called it.
 * lib/plan-tick.js now does, on idle cycles, and sends the result to
 * `propose_plan` — which stores a proposal and raises one approval; only them
 * answer makes it the plan (sessiontwin answer/index.ts). This drives the tick
 * against a counting fake plane and an injected planner, so no token is spent.
 */
import { it, beforeEach, afterEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  planTick, planTickLine, planTickEnabled,
  PLAN_TICK_MIN_INTERVAL_MS, PLAN_RETRY_AFTER_MS,
} from "../lib/plan-tick.js";

const CRED = { token: "stwin_fake", workspaceId: "ws_plan", url: "https://cloud.invalid/functions/v1/workspace" };
const STEPS = [
  { goal: "Add a rate limiter middleware", title: "Rate limiter", done_when: "npm-test" },
  { goal: "Wire it to the public routes", title: "Wire routes", done_when: "npm-test" },
];

let dir;
let journalPath;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "plan-tick-")); journalPath = join(dir, "plans.json"); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function plane(objectives = [{ id: "obj_1", statement: "Add rate limiting to the public API" }]) {
  const calls = [];
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    const ok = (data) => ({ ok: true, status: 200, json: async () => data });
    if (body.action === "objectives_to_plan") return ok({ ok: true, objectives });
    if (body.action === "propose_plan") return ok({ ok: true, approval_id: "apr_plan_1", steps: body.plan.length, objective_id: body.objective_id });
    return { ok: false, status: 400, json: async () => ({ error: `unknown action ${body.action}` }) };
  };
  return { calls, fetchImpl };
}

const planner = (result) => {
  const seen = [];
  return { seen, propose: (args) => { seen.push(args); return result; } };
};

describe("when it runs", () => {
  it("never while a mission is running", async () => {
    const p = plane();
    const r = await planTick({ idle: false, credential: CRED, fetchImpl: p.fetchImpl, journalPath, propose: planner({ ok: true, plan: STEPS }).propose });
    assert.equal(r.ran, false);
    assert.equal(p.calls.length, 0);
  });
  it("never with MORNING_PLAN=0; on by default otherwise", async () => {
    assert.equal(planTickEnabled({ MORNING_PLAN: "0" }), false);
    assert.equal(planTickEnabled({}), true);
    const p = plane();
    const r = await planTick({ idle: true, env: { MORNING_PLAN: "0" }, credential: CRED, fetchImpl: p.fetchImpl, journalPath });
    assert.equal(r.ran, false);
    assert.equal(p.calls.length, 0);
  });
});

describe("what it does", () => {
  it("lists, plans with the planner turned on, and sends a PROPOSAL", async () => {
    const p = plane();
    const pl = planner({ ok: true, plan: STEPS, source: "model" });
    const r = await planTick({ idle: true, env: {}, credential: CRED, fetchImpl: p.fetchImpl, journalPath, propose: pl.propose, nowMs: 1_000_000 });
    assert.deepEqual(p.calls.map((c) => c.action), ["objectives_to_plan", "propose_plan"]);
    assert.equal(p.calls[1].objective_id, "obj_1");
    assert.deepEqual(p.calls[1].plan, STEPS);
    assert.equal(pl.seen[0].env.MORNING_PLAN, "1", "the library planner was not turned on for the worker");
    assert.equal(pl.seen[0].statement, "Add rate limiting to the public API");
    assert.deepEqual(r.proposed, { objective_id: "obj_1", approval_id: "apr_plan_1", steps: 2 });
    assert.match(planTickLine(r), /waiting for them in Needs You/);
  });

  it("a planner that declines sends nothing, and the line says it runs as one mission", async () => {
    const p = plane();
    const r = await planTick({ idle: true, env: {}, credential: CRED, fetchImpl: p.fetchImpl, journalPath,
      propose: planner({ ok: false, reason: "only one step came back" }).propose, nowMs: 1_000_000 });
    assert.deepEqual(p.calls.map((c) => c.action), ["objectives_to_plan"]);
    assert.match(planTickLine(r), /runs as one mission, as before/);
  });
});

describe("what it will not spend", () => {
  it("at most once a minute", async () => {
    const p = plane([]);
    await planTick({ idle: true, env: {}, credential: CRED, fetchImpl: p.fetchImpl, journalPath, nowMs: 1_000_000 });
    const r = await planTick({ idle: true, env: {}, credential: CRED, fetchImpl: p.fetchImpl, journalPath, nowMs: 1_000_000 + PLAN_TICK_MIN_INTERVAL_MS - 1 });
    assert.equal(r.why, "cooldown");
    assert.equal(p.calls.length, 1);
  });

  it("an objective the planner keeps failing is tried twice, an hour apart, then left alone", async () => {
    const p = plane();
    const pl = planner({ ok: false, reason: "no plan" });
    let t = 1_000_000;
    const tick = () => planTick({ idle: true, env: {}, credential: CRED, fetchImpl: p.fetchImpl, journalPath, propose: pl.propose, nowMs: t });
    await tick();
    t += PLAN_TICK_MIN_INTERVAL_MS;
    await tick();
    assert.equal(pl.seen.length, 1, "retried inside the hour");
    t += PLAN_RETRY_AFTER_MS;
    await tick();
    assert.equal(pl.seen.length, 2);
    t += PLAN_RETRY_AFTER_MS;
    const r = await tick();
    assert.equal(pl.seen.length, 2, "tried a third time");
    assert.equal(r.why, "every objective waiting was already tried");
    assert.equal(JSON.parse(readFileSync(journalPath, "utf8")).objectives.obj_1.attempts, 2);
  });
});

describe("an empty list from a cut scan is not an empty company", () => {
  /* audit F201: objectives_to_plan pages, and says `truncated` when it
   * stopped before the rows ran out. An empty list then means "none among
   * the ones it read", never "no objective needs a plan". */
  it("truncated: true with no objectives does not say no objective needs a plan", async () => {
    const calls = [];
    const fetchImpl = async (_url, init) => {
      const body = JSON.parse(init.body);
      calls.push(body);
      return { ok: true, status: 200, json: async () => ({ ok: true, objectives: [], truncated: true }) };
    };
    const r = await planTick({ idle: true, env: {}, credential: CRED, fetchImpl, journalPath, nowMs: 1_000_000 });
    assert.deepEqual(calls.map((c) => c.action), ["objectives_to_plan"]);
    assert.notEqual(r.why, "no objective needs a plan");
    assert.match(String(r.why), /did not read them all/);
  });
  it("control: an uncut empty list still says no objective needs a plan", async () => {
    const p = plane([]);
    const r = await planTick({ idle: true, env: {}, credential: CRED, fetchImpl: p.fetchImpl, journalPath, nowMs: 1_000_000 });
    assert.equal(r.why, "no objective needs a plan");
  });
});

describe("the loop is wired to it", () => {
  it("idle cycles only, and before the management tick that would start the one-mission fallback", () => {
    const src = readFileSync(new URL("../lib/watch.js", import.meta.url), "utf8");
    const planAt = src.indexOf("const planned = await planObjectives({ repo, idle: true, nowMs: now() });");
    const tickAt = src.indexOf("tick = await managementTick({ nowMs: now() });");
    assert.ok(planAt > 0, "the loop no longer calls the planner");
    assert.ok(planAt < tickAt, "planning runs after the tick that starts the fallback mission");
    assert.match(src.slice(src.lastIndexOf("if (result?.empty) {", planAt), planAt), /if \(result\?\.empty\) \{/);
  });
});
