/**
 * THE MACHINE THAT DOES THE WORK STILL TOLD A PAYING CUSTOMER THE USER HAD 0 RUNS LEFT.
 *
 * `runs_limit` is written once at signup and never rewritten — which is why the
 * gate and the browser were both changed to DERIVE the allowance from the plan
 * word instead. `report status` was not. It echoed the stored column straight
 * out:
 *
 *     limit: workspace.runs_limit,
 *     remaining: runs_limit == null ? null : max(0, runs_limit - used)
 *
 * So a Pro workspace carrying the signup-time `runs_limit = 3` reported
 * "limit 3 / remaining 0" on the founder's own linked machine — the surface the user
 * reads while the work is happening — at the same moment `reserve_mission_run`
 * was granting every run and the browser said unlimited. Two answers to one
 * question about money, in the direction that makes a paying customer believe
 * the user is out of what the user bought.
 *
 * Four payloads were each assembling their own usage object out of the same raw
 * column, which is how one of them was missed. There is one object now:
 * `runsAllowance(ws)` — plan, spent-IN-PERIOD, limit, remaining, and the period
 * the count belongs to.
 *
 * `limit` and `remaining` are NULL on an unlimited plan rather than some large
 * number. An unlimited allowance has no limit, and inventing one would be the
 * same class of lie the stored column already was.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SUPA = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(SUPA, rel), "utf8");
const limits = await import(pathToFileURL(join(SUPA, "functions/_shared/plan-limits.ts")).href);

const NOW = new Date("2026-08-24T12:00:00.000Z");
const PERIOD = limits.monthKey(NOW);

const paid = { plan: "pro", runs_used: 3, runs_limit: 3, runs_month_key: PERIOD };
const free = { plan: "free", runs_used: 3, runs_limit: 3, runs_month_key: PERIOD };

describe("THE DEFECT — a paid plan reported as spent", () => {
  it("Pro at 3/3 has no limit and no remaining, because it has no cap", () => {
    const a = limits.runsAllowance(paid, NOW);
    assert.equal(a.unlimited, true);
    assert.equal(a.limit, null, "a paying customer was told their limit was 3");
    assert.equal(a.remaining, null, "…and that 0 of it was left");
    assert.notEqual(a.remaining, 0);
  });

  it("and it still reports what the user has SPENT — that number is real", () => {
    assert.equal(limits.runsAllowance(paid, NOW).used, 3);
  });

  it("free at 3/3 is capped, and says so exactly", () => {
    const a = limits.runsAllowance(free, NOW);
    assert.equal(a.unlimited, false);
    assert.equal(a.limit, 3);
    assert.equal(a.remaining, 0);
    assert.equal(a.used, 3);
  });

  it("free at 1/3 has two left", () => {
    assert.equal(limits.runsAllowance({ ...free, runs_used: 1 }, NOW).remaining, 2);
  });

  it("a new month gives a free workspace its allowance back", () => {
    const a = limits.runsAllowance(free, new Date("2026-09-01T00:00:01.000Z"));
    assert.equal(a.used, 0);
    assert.equal(a.remaining, 3);
  });

  it("the period travels with the number", () => {
    assert.equal(limits.runsAllowance(free, NOW).month_key, "2026-08");
    assert.equal(limits.runsAllowance(free, NOW).unit, "started_run");
    assert.equal(limits.runsAllowance(free, NOW).counted_at, "mission_enqueue");
  });

  it("a founder row with no stored limit is unlimited, as it always was", () => {
    const a = limits.runsAllowance({ plan: "founder", runs_used: 99, runs_limit: null }, NOW);
    assert.equal(a.unlimited, true);
    assert.equal(a.limit, null);
    assert.equal(a.remaining, null);
  });

  it("an unknown plan word with a stored limit is still capped", () => {
    const a = limits.runsAllowance({ plan: "enterprise", runs_used: 3, runs_limit: 3, runs_month_key: PERIOD }, NOW);
    assert.equal(a.unlimited, false);
    assert.equal(a.remaining, 0);
  });

  it("no workspace at all answers rather than throwing", () => {
    const a = limits.runsAllowance(null, NOW);
    assert.equal(typeof a.plan, "string");
    assert.equal(a.used, 0);
  });
});

describe("one object, and every surface reads it", () => {
  const SURFACES = [
    ["functions/report/index.ts", /usage: runsAllowance\(workspace\)/],
    ["functions/billing/index.ts", /usage: \{ \.\.\.runsAllowance\(ws\)/],
    ["functions/workspace/index.ts", /usage: runsAllowance\(reserved\)/],
    ["functions/workspace/index.ts", /usage: runsAllowance\(fleetReserved\)/],
  ];

  for (const [rel, re] of SURFACES) {
    it(`${rel} :: ${re.source.slice(0, 40)}`, () => {
      assert.match(read(rel), re);
    });
  }

  it("and none of them builds a usage object out of the stored column any more", () => {
    for (const rel of ["functions/report/index.ts", "functions/billing/index.ts", "functions/workspace/index.ts"]) {
      const code = read(rel).replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
      assert.doesNotMatch(
        code,
        /limit: (workspace|ws|reserved|fleetReserved)\.runs_limit/,
        `${rel} echoes the signup-time runs_limit raw — a paying customer reads a cap of 3`,
      );
    }
  });
});
