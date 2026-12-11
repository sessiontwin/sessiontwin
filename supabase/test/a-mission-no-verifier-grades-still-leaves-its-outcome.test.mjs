/**
 * A MISSION NO VERIFIER GRADES STILL LEAVES ITS OUTCOME ROW.
 *
 * `mission_outcomes` is "one row per finished mission", and the next
 * employee's brief reads "how the earlier missions on this repository ended"
 * from it (context-pack-load.ts). Its only non-ABANDONED writer was `verify`,
 * after a successful decision — so two kinds of finished mission left nothing:
 *
 *   · a machine mission closed with no verifier step of this claim (verify
 *     refuses 409 — and after close nothing can add one), and
 *   · every scan (report relabels a scan's `verify` step; no scan worker calls
 *     verify) and every fleet parent (morning's fleet.js calls no verify).
 *
 * The table's own column comment names the word: "A mission whose verifier
 * could not run is INCONCLUSIVE". Both paths now write it — verify on its
 * final refusal, and report's close for the kinds verify never grades.
 *
 * A repeated refusal writes no second row: `unique (mission_id)` answers it
 * `already_recorded`, which `a-finished-mission-leaves-exactly-one-outcome-row`
 * executes against the writer (the fake plane here models no unique key).
 *
 * Calls the REAL handlers through
 * `test/harness/supabase-plane/ungraded-outcome-probe.mjs`.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..");
const PROBE = join(REPO_ROOT, "test", "harness", "supabase-plane", "ungraded-outcome-probe.mjs");

let denoAvailable = true;
let r = null;
try {
  const out = execFileSync("deno", ["run", "-A", PROBE], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: 120_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  r = JSON.parse(out.trim().split("\n").pop());
} catch (err) {
  if (/ENOENT|not found/i.test(String(err?.message))) denoAvailable = false;
  else throw err; // a throw inside the probe is a HARNESS defect, never "refused"
}

describe("the probe ran at all", () => {
  it("deno is installed, or every assertion below is NOT_MEASURED", () => {
    assert.ok(denoAvailable, "deno is not installed — this file proved nothing");
    assert.ok(r && r.machineControlWithVerdict, "the probe printed no results");
  });

  it("PREMISE — every mission was claimed and closed, and the control records the verifier's own word", () => {
    for (const k of ["machineFailedNoVerdict", "scanCompleted", "machineControlWithVerdict"]) {
      assert.equal(r[k].claim, 200, `${k} claim`);
      assert.equal(r[k].close, 200, `${k} close`);
    }
    assert.deepEqual(r.machineControlWithVerdict.outcomeRows, ["FAIL"]);
  });
});

describe("every finished mission leaves exactly one outcome row", () => {
  it("closed missions == outcome rows", () => {
    assert.equal(r.allOutcomeRows, r.closedMissions,
      `closed=${r.closedMissions} outcome rows=${r.allOutcomeRows}; `
        + `failed-no-verdict=${JSON.stringify(r.machineFailedNoVerdict.outcomeRows)} `
        + `scan-completed=${JSON.stringify(r.scanCompleted.outcomeRows)}`);
  });

  it("a machine mission verify refuses after close is recorded INCONCLUSIVE, and verify says so", () => {
    assert.equal(r.machineFailedNoVerdict.verify.status, 409);
    assert.deepEqual(r.machineFailedNoVerdict.outcomeRows, ["INCONCLUSIVE"]);
    assert.equal(r.machineFailedNoVerdict.verify.outcome, "recorded");
  });

  it("a scan closed completed is recorded INCONCLUSIVE — not PASS, and not only ever ABANDONED", () => {
    assert.deepEqual(r.scanCompleted.outcomeRows, ["INCONCLUSIVE"]);
    assert.equal(r.scanCompleted.closeOutcome, "recorded");
  });
});
