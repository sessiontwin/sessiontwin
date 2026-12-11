/**
 * ONE READING OF THE PLAN WORD (register E8).
 *
 * "Which plan is this company on" was answered by hand at nine sites
 * (`String(ws.plan || "founder")` and `ws.plan || "founder"`) and "is it the
 * free plan" at five (`=== "free"` / `!== "free"`), across workspace, billing,
 * report, os-snapshot, plan-limits and model-lane-allowance. They agreed on
 * 2026-09-29; nothing kept them agreeing — a sixth door that forgot the
 * `founder` default, or compared `"Free"`, would cap (or free) a company the
 * others did not.
 *
 * `planOf()` and `isFreePlan()` in `_shared/plan-limits.ts` are now the one
 * reading. Executed below; and no edge function may spell either question
 * out again.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, dirname, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { blankComments } from "../../test/tests-source-block.js";

const SUPA = join(dirname(fileURLToPath(import.meta.url)), "..");
const FUNCTIONS = join(SUPA, "functions");
const HOME = "_shared/plan-limits.ts";

describe("executed: planOf and isFreePlan", () => {
  it("a row with no plan word is the founder's, as every copy read it", async () => {
    const { planOf } = await import(pathToFileURL(join(FUNCTIONS, HOME)).href);
    assert.equal(planOf(null), "founder");
    assert.equal(planOf(undefined), "founder");
    assert.equal(planOf({}), "founder");
    assert.equal(planOf({ plan: "" }), "founder");
    assert.equal(planOf({ plan: null }), "founder");
    assert.equal(planOf({ plan: "pro" }), "pro");
    assert.equal(planOf({ plan: "free" }), "free");
  });

  it("only the exact word free is the free plan", async () => {
    const { isFreePlan } = await import(pathToFileURL(join(FUNCTIONS, HOME)).href);
    assert.equal(isFreePlan({ plan: "free" }), true);
    assert.equal(isFreePlan({ plan: "pro" }), false);
    assert.equal(isFreePlan({ plan: "founder" }), false);
    assert.equal(isFreePlan({}), false, "no plan word is the founder's, not free");
    assert.equal(isFreePlan(null), false);
    assert.equal(isFreePlan({ plan: "FREE" }), false, "the copies compared the exact word; so does this");
  });
});

/* A hand-spelled plan read: the default written out, or the free word compared. */
const SPELLED = [
  /\.plan\s*\|\|\s*"founder"/,
  /[=!]==\s*"free"/,
  /"free"\s*[=!]==/,
];
const spelled = (code) => code.split("\n")
  .map((l, i) => [i + 1, l])
  .filter(([, l]) => SPELLED.some((rx) => rx.test(l)))
  .map(([n, l]) => `${n}: ${l.trim()}`);

function tsFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...tsFiles(p));
    else if (p.endsWith(".ts")) out.push(p);
  }
  return out;
}

describe("source: no edge function reads the plan word by hand", () => {
  it("every read goes through planOf / isFreePlan", () => {
    const found = [];
    for (const file of tsFiles(FUNCTIONS)) {
      const rel = relative(FUNCTIONS, file);
      if (rel === HOME) continue;
      for (const s of spelled(blankComments(readFileSync(file, "utf8")))) found.push(`${rel}:${s}`);
    }
    assert.deepEqual(found, [], "a plan read spelled out by hand — use planOf / isFreePlan");
  });

  it("PLANTED DEFECT: the scan fires on each shape the copies used", () => {
    for (const planted of [
      '      const plan = String(workspace.plan || "founder");',
      '        plan: row.plan || "founder",',
      '      if (plan === "free") {',
      '  if (String(workspace?.plan || "founder") !== "free") return null;',
    ]) {
      assert.ok(spelled(planted).length === 1, `the scan missed: ${planted.trim()}`);
    }
  });
});
