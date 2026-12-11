/**
 * A fleet whose parent has no verifier must be refused at the wire.
 *
 * MEASURED 2026-08-17 on this machine: the cloud accepted a fleet whose parent
 * carried no `done_when`. The claim returned `done_when: null`, `morning` wrote
 * `"done_when": null` into the parent of its streams file, and `stwin fleet
 * init` refused it — so `morning watch` re-claimed and re-refused the same fleet
 * every cycle. A queue that looked busy and produced nothing.
 *
 * `start_fleet_mission` gates every STREAM's done_when (fleet-queue.test.mjs
 * owns that) but let the PARENT through as null, because `doneWhenGate` allows
 * an absent value — correct for a single machine_queue mission, which falls
 * back to the machine default, and wrong for a fleet, which has no such
 * fallback for its merged result.
 *
 * This is the cloud half of that guard. The morning half (refuse to WRITE a
 * null parent done_when) belongs to the session that found it. Like its
 * neighbours, nothing here touches the network: the Edge handler is asserted on
 * its source, and the vocabulary it names is exercised for real.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, ".."); // sessiontwin/supabase
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

const dw = await import(pathToFileURL(join(ROOT, "functions/_shared/done-when.ts")).href);

const WORKSPACE_SRC = read("functions/workspace/index.ts");

/** Comments may cite a rule; only code can break one. */
function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ""))
    .replace(/^[ \t]*\/\/.*$/gm, "");
}

const WORKSPACE_CODE = stripComments(WORKSPACE_SRC);

/** The `start_fleet_mission` handler, bounded by the next action. */
const FLEET_BLOCK = (() => {
  const at = WORKSPACE_CODE.indexOf('action === "start_fleet_mission"');
  assert.ok(at > 0, "workspace has no start_fleet_mission action");
  const next = WORKSPACE_CODE.indexOf('action === "list_environments"', at);
  assert.ok(next > at, "start_fleet_mission is followed by list_environments");
  return WORKSPACE_CODE.slice(at, next);
})();

describe("a fleet with no parent verifier is refused before anything is written", () => {
  it("the parent done_when is checked, and only 'absent' can trip it", () => {
    /* The check exists and reads the GATE's verdict, not a value set beside it.
     * `doneWhenGate` returns { verifier: null } for an absent done_when and
     * { error } for an unrecognised one — so a null verifier here means the
     * caller sent nothing, never that they sent something wrong. That is why
     * `!fleetDoneWhen.verifier` is a real check and not a vacuous one. */
    assert.match(
      FLEET_BLOCK,
      /if \(!fleetDoneWhen\.verifier\)\s*\{[\s\S]{0,600}fleet_parent_done_when_missing/,
      "nothing refuses a fleet parent with no verifier",
    );
    /* Absent really does yield a null verifier (the state we refuse) ... */
    const absent = dw.doneWhenGate(undefined);
    assert.equal(absent.error, undefined);
    assert.equal(absent.verifier, null);
    /* ... an unrecognised string is stopped earlier with an error Response, so
     * it never reaches the null-verifier branch and is not silently absorbed. */
    const bogus = dw.doneWhenGate("do the thing");
    assert.ok(bogus.error instanceof Response);
    assert.equal(bogus.verifier, undefined);
    /* ... and a real name passes the branch, so a legal fleet is not refused. */
    const good = dw.doneWhenGate("npm-test");
    assert.equal(good.error, undefined);
    assert.equal(good.verifier, "npm-test");
  });

  it("the refusal names the fix, and never echoes a command to run", () => {
    /* The refusal must offer the accepted vocabulary by NAME — the same set the
     * wire chooses among (G-4: a string off the network is never executed). */
    assert.match(FLEET_BLOCK, /accepted: DONE_WHEN_VERIFIER_NAMES/);
    assert.match(FLEET_BLOCK, /DONE_WHEN_VERIFIER_NAMES\.join\(", "\)/);
    /* The blocked shape the neighbours use — three keys, each saying something. */
    const at = FLEET_BLOCK.indexOf("fleet_parent_done_when_missing");
    const block = FLEET_BLOCK.slice(at - 200, at + 700);
    for (const k of ["missing:", "why:", "do:"]) {
      assert.ok(block.includes(k), `the blocked shape is missing ${k}`);
    }
    /* It must not read as "there is no work" — the shape a founder skips over. */
    assert.doesNotMatch(block, /"empty":\s*true|ok:\s*true/);
    /* And the token this vocabulary exists to keep off the machine is the same
     * one the drift test binds cloud↔morning to. */
    assert.ok(dw.DONE_WHEN_VERIFIER_NAMES.includes("npm-test"));
    assert.ok(dw.DONE_WHEN_VERIFIER_NAMES.length >= 12);
  });

  it("the parent check happens before the billing reserve and the mission row", () => {
    /* A fleet the runtime could not run must leave nothing behind — the refusal
     * comes before `reserve_mission_run` and before the missions insert, exactly
     * where the stream validation and the shell-text gate already sit. */
    const gateAt = FLEET_BLOCK.indexOf("if (!fleetDoneWhen.verifier)");
    assert.ok(gateAt > 0, "the parent verifier check is absent");
    for (const write of ["reserve_mission_run", '.from("missions").insert', '.from("fleet_streams")']) {
      const at = FLEET_BLOCK.indexOf(write);
      assert.ok(at > 0, `the handler never reaches ${write}`);
      assert.ok(gateAt < at, `${write} happens before the parent verifier is checked`);
    }
    /* And it comes AFTER the gate that turns an unrecognised string into an
     * error Response — the null branch is only reachable once that is past. */
    const gateCallAt = FLEET_BLOCK.indexOf("doneWhenGate(body.done_when)");
    assert.ok(gateCallAt > 0 && gateCallAt < gateAt);
  });

  it("the stored parent done_when is the verifier NAME, never null on the happy path", () => {
    /* The insert stamps `done_when: fleetDoneWhen.verifier`. Once the null
     * branch refuses, that value can only be a name — the exact thing morning
     * needs so `stwin fleet init` does not refuse it. */
    const insertAt = FLEET_BLOCK.indexOf('.from("missions").insert');
    assert.ok(insertAt > 0);
    const insert = FLEET_BLOCK.slice(insertAt, FLEET_BLOCK.indexOf("}).select", insertAt));
    assert.match(insert, /done_when: fleetDoneWhen\.verifier/);
  });
});
