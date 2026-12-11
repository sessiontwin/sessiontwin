/**
 * A `scan_queue` MISSION WHOSE LEASE IS LOST DURING THE STEP WRITE MUST GET
 * 409 WITH THE `written` ARRAY, THE SAME AS A `machine_queue` ONE — `8b3c712`.
 *
 * `report/index.ts`'s `step`/`steps` action writes each item, THEN re-checks
 * the lease with a second heartbeat call — the comment above that second gate
 * names the reason plainly: "this re-check is what turns a lease that expired
 * DURING the write into a 409 instead of an `ok`". Until `8b3c712` that second
 * gate named `machine_queue` and `fleet_queue` only, so a scan worker whose
 * lease was taken mid-write was told `{ ok: true }` — it still held the
 * repository, when it did not. The write itself was never lost (`written`
 * already reflects what was actually stored); what was lost was the caller
 * being told, and a worker that believes it still holds a lease keeps writing
 * evidence nobody may write.
 *
 * This is the THIRD instance of the same drift named in `_shared/
 * mission-kinds.ts`: a rule written down twice, and only one copy learning
 * about `scan_queue` when it was added. The pre-write gate (checked before any
 * step is written) already covered all three kinds; only the post-write
 * re-check had fallen behind.
 *
 * BEHAVIOURAL: this compiles and RUNS the actual post-write guard expression
 * out of the shipped source (see `lib/enclosing-if.mjs`) against the real
 * `isFleetMission` / `isScanMission` from `_shared/fleet-streams.ts` and
 * `_shared/repo-scan.ts` — not a copy of the rule re-typed into this file.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { outermostIfCondition, compileBooleanExpr, withModuleBindings } from "./lib/enclosing-if.mjs";

const SUPA = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(SUPA, rel), "utf8");

const claim = await import(pathToFileURL(join(SUPA, "functions/_shared/claim.ts")).href);
const fleet = await import(pathToFileURL(join(SUPA, "functions/_shared/fleet-streams.ts")).href);
const repoScan = await import(pathToFileURL(join(SUPA, "functions/_shared/repo-scan.ts")).href);
const missionKinds = await import(pathToFileURL(join(SUPA, "functions/_shared/mission-kinds.ts")).href);

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ""))
    .replace(/^[ \t]*\/\/.*$/gm, "");
}
const REPORT_CODE = stripComments(read("functions/report/index.ts"));

const stepAt = REPORT_CODE.indexOf('action === "step" || action === "steps"');
assert.ok(stepAt > 0, "HARNESS: report has no step/steps action");
const STEP_BLOCK = REPORT_CODE.slice(stepAt, REPORT_CODE.indexOf('action === "release"', stepAt));

const REFUSAL_TEXT = "claim lease lost during step write — reclaim before continuing";

describe("the post-write re-check exists and refuses with the written array", () => {
  it("the refusal is a 409 naming `written`, not a string that merely mentions it", () => {
    const at = STEP_BLOCK.indexOf(REFUSAL_TEXT);
    assert.ok(at > 0, "HARNESS: the post-write refusal message changed or was removed");
    const stmt = STEP_BLOCK.slice(STEP_BLOCK.lastIndexOf("return", at), STEP_BLOCK.indexOf(";", at) + 1);
    assert.match(stmt, /json\(\{\s*error:\s*"claim lease lost during step write/);
    assert.match(stmt, /,\s*written\s*\}/, "the response object must carry the written array by reference, not a copy re-described");
    assert.match(stmt, /\},\s*409\)/);
  });

  it("`written` is declared exactly once in this block — the refusal cannot be citing an empty shadow", () => {
    const decls = STEP_BLOCK.match(/\bwritten\s*:\s*Array</g) || [];
    assert.equal(decls.length, 1, "written must be declared once and accumulated, not re-declared near the refusal");
  });
});

describe("the guard the refusal lives inside covers all three leased kinds — behaviourally, not by grep", () => {
  const cond = outermostIfCondition(STEP_BLOCK, REFUSAL_TEXT);
  /* `withModuleBindings` adds every export of mission-kinds.ts not already
   * named below, so a predicate landing there later (its own documented
   * future home) is picked up with no edit to this file. */
  const { names, values } = withModuleBindings(
    {
      names: ["mission", "body", "MACHINE_QUEUE_KIND", "isFleetMission", "isScanMission"],
      values: [claim.MACHINE_QUEUE_KIND, fleet.isFleetMission, repoScan.isScanMission],
    },
    missionKinds,
  );
  const guard = (mission, body) => compileBooleanExpr(cond, names)(mission, body, ...values);

  const withToken = { claim_token: "tok-1" };

  it("machine_queue: the re-check fires", () => {
    assert.equal(guard({ kind: "machine_queue" }, withToken), true);
  });

  it("fleet_queue: the re-check fires", () => {
    assert.equal(guard({ kind: "fleet_queue" }, withToken), true);
  });

  it("MEASURED (8b3c712): scan_queue: the re-check fires — before the fix this was false, "
    + "and a scan worker that lost its lease mid-write was answered ok", () => {
    assert.equal(
      guard({ kind: "scan_queue" }, withToken),
      true,
      "a scan_queue mission's lease loss during a step write is not re-checked — the historic bug is back",
    );
  });

  it("a plain (non-leased) CLI mission is not re-checked — the set is the three leased kinds, not everything", () => {
    assert.equal(guard({ kind: null }, withToken), false);
  });

  it("with no claim_token on the request at all, the re-check does not fire for any leased kind "
    + "(nothing to re-check a lease against)", () => {
    for (const kind of ["machine_queue", "fleet_queue", "scan_queue"]) {
      assert.equal(guard({ kind }, {}), false, kind);
    }
  });
});

describe("the pre-write gate already covered scan_queue — only the post-write side had drifted", () => {
  it("PREMISE: the pre-write gate fires for scan_queue too, so the regression is isolated to the re-check", () => {
    const preCond = outermostIfCondition(STEP_BLOCK, "claim_token required for machine_queue steps");
    const { names, values } = withModuleBindings(
      {
        names: ["mission", "MACHINE_QUEUE_KIND", "isFleetMission", "isScanMission"],
        values: [claim.MACHINE_QUEUE_KIND, fleet.isFleetMission, repoScan.isScanMission],
      },
      missionKinds,
    );
    const preGuard = (mission) => compileBooleanExpr(preCond, names)(mission, ...values);
    assert.equal(preGuard({ kind: "scan_queue" }), true);
  });
});
