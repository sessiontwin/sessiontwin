/**
 * A `start` NAMING AN AGENT MUST BE REFUSED, NOT SILENTLY UNBOUND — AND A
 * REFUSED START MUST NOT SPEND A RUN.
 *
 * `report/index.ts`'s `start` action validates `body.agent_id` through
 * `_shared/employee-chat.ts:resolveWorkspaceAgent` BEFORE
 * `reserve_mission_run`, deliberately (report/index.ts:648-651): a caller
 * naming a bad id must not be charged one of a free workspace's three runs
 * for the privilege of being refused. These three cases are the ones
 * `resolveWorkspaceAgent` and that ordering exist to cover:
 *
 *   1. an `agent_id` that names a real `agents` row in ANOTHER workspace;
 *   2. an `agent_id` that names no row anywhere;
 *   3. an `agent_id` that names an ARCHIVED agent of the caller's OWN
 *      workspace.
 *
 * All three are driven through the REAL `report/index.ts` handler via
 * `test/harness/supabase-plane/employee-binding-probe.mjs` (Deno, the same
 * `Deno.serve` interception `run.js` uses) — Node cannot import the handler
 * directly. Each case also asserts the negative that would make the refusal
 * a different bug: no `missions` row landed, and `runs_used` did not move.
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { employeeBindingProbeResults } from "./lib/employee-binding-probe.mjs";

let probe;
before(() => { probe = employeeBindingProbeResults(); });

describe("a start naming an employee it may not name is refused, not unbound", () => {
  it("deno is present, or this file proves nothing and says so", () => {
    assert.ok(
      probe.denoAvailable,
      "UNVERIFIED: deno is not installed, so the real report/index.ts handler was never "
      + "run. This is not a pass — install deno or run this where the edge runtime lives.",
    );
  });

  it("an agent_id belonging to ANOTHER workspace is refused 404, and spends nothing", () => {
    if (!probe.denoAvailable) return;
    const { crossWorkspace } = probe.results;
    assert.equal(crossWorkspace.status, 404);
    assert.equal(crossWorkspace.body.blocked?.missing, "the employee this run named");
    assert.match(crossWorkspace.body.blocked?.why, /nothing to read a role or a skill grant from/);
    assert.match(crossWorkspace.body.blocked?.do, /Send the agent_id of an active employee/);
    assert.deepEqual(crossWorkspace.before, crossWorkspace.after,
      "a refusal that still inserted a mission or moved runs_used is a different bug");
    assert.equal(crossWorkspace.after.missions, 0);
    assert.equal(crossWorkspace.after.runs_used, 0);
  });

  it("an agent_id naming no row anywhere is refused 404, and spends nothing", () => {
    if (!probe.denoAvailable) return;
    const { nonexistent } = probe.results;
    assert.equal(nonexistent.status, 404);
    assert.equal(nonexistent.body.blocked?.missing, "the employee this run named");
    assert.match(nonexistent.body.blocked?.why, /nothing to read a role or a skill grant from/);
    assert.deepEqual(nonexistent.before, nonexistent.after);
    assert.equal(nonexistent.after.missions, 0);
    assert.equal(nonexistent.after.runs_used, 0);
  });

  it("an archived agent of THIS workspace is refused 400 'agent is not active', and spends nothing", () => {
    if (!probe.denoAvailable) return;
    const { archived } = probe.results;
    assert.equal(archived.status, 400);
    assert.equal(archived.body.error, "agent is not active");
    assert.match(archived.body.blocked?.why, /archived or failed/);
    assert.deepEqual(archived.before, archived.after);
    assert.equal(archived.after.missions, 0);
    assert.equal(archived.after.runs_used, 0);
  });

  it("the three refusals are not the same status — 404 for absence, 400 for an inactive row", () => {
    if (!probe.denoAvailable) return;
    const { crossWorkspace, nonexistent, archived } = probe.results;
    assert.equal(crossWorkspace.status, nonexistent.status, "both absences read the same to the caller");
    assert.notEqual(archived.status, crossWorkspace.status, "a row that exists but is inactive is a different refusal than one that was never found");
  });

  it("nothing in the probe touched the real network", () => {
    if (!probe.denoAvailable) return;
    assert.equal(probe.results.fetchCalls, 0);
  });
});
