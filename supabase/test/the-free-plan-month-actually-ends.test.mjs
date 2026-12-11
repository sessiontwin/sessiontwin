/**
 * "3 STARTED RUNS PER MONTH" NEVER RESET.
 *
 * `public.workspaces` carried `runs_used integer not null default 0` and NO
 * period key. Nothing zeroed it: the only writers are `reserve_mission_run`
 * (+1), `release_mission_run` (-1 on an enqueue that created nothing), the
 * signup INSERT and the founder seed. No cron, no trigger — the pg_cron
 * migration schedules `advance` and nothing else.
 *
 * So a free customer who spent their three runs in week one was blocked for ever.
 * The user reads "3 started runs per month" (Settings `planSummary`, and
 * base44/shared/billing.js `freeCapReason` sells it in exactly those words),
 * waits for the first of the month, comes back, and the meter still says 3/3 and
 * the 402 still fires. The number was real; the word "month" beside it was a
 * claim the runtime did not implement, and it quietly turned a recurring trial
 * into a one-shot one.
 *
 * The plane this product LEFT had the missing half — `monthKey()` plus
 * `used = ws.runs_month_key === mk ? runs_this_month : 0`. The port took the
 * counter and left the key. This is that key, restored.
 *
 * THE DECISION, stated because it is a pricing decision and it was taken here:
 * the runtime is changed to match the words, not the words changed to match the
 * runtime. The product sells a monthly allowance; a product at this bar does
 * what it says.
 *
 * TWO HALVES, and the second is where the lie would have survived a gate-only
 * fix: the GATE must let their run again in a new month, and every SURFACE must
 * report zero spent until the user does. Between the 1st and them first run the stored
 * counter still holds last month's three, so a meter printing 3/3 over a
 * workspace with three runs available is the same lie one layer up.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SUPA = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = join(SUPA, "..");
const read = (rel) => readFileSync(join(SUPA, rel), "utf8");

const limits = await import(pathToFileURL(join(SUPA, "functions/_shared/plan-limits.ts")).href);
const base44 = await import(pathToFileURL(join(REPO, "base44/shared/billing.js")).href);

const AUG = new Date("2026-08-24T12:00:00.000Z");
const SEP = new Date("2026-09-01T00:00:01.000Z");

function liveReserveSql() {
  let body = null;
  for (const f of readdirSync(join(SUPA, "migrations")).filter((x) => x.endsWith(".sql")).sort()) {
    const sql = read(join("migrations", f));
    const at = sql.indexOf("create or replace function public.reserve_mission_run");
    if (at < 0) continue;
    body = { file: f, sql: sql.slice(at, sql.indexOf("\n$$;", at)) };
  }
  assert.ok(body, "HARNESS: reserve_mission_run not found");
  return body;
}

describe("PREMISE — the product sells a month", () => {
  it("the copy the customer is sold says per month", () => {
    assert.match(base44.freeCapReason(), /runs per month/);
    assert.match(readFileSync(join(REPO, "src/pages/Settings.jsx"), "utf8"), /per month/);
  });

  it("and the plane we left already knew how to end one", () => {
    assert.equal(typeof base44.monthKey, "function");
    assert.equal(base44.monthKey(AUG), "2026-08");
  });
});

describe("one period key, spelled the same in all three places", () => {
  it("the TS helper and base44 agree, including across a year boundary", () => {
    for (const d of [AUG, SEP, new Date("2026-12-31T23:59:59.000Z"), new Date("2027-01-01T00:00:00.000Z")]) {
      assert.equal(limits.monthKey(d), base44.monthKey(d), d.toISOString());
    }
    assert.equal(limits.monthKey(new Date("2026-09-01T00:00:00.000Z")), "2026-09");
    assert.equal(limits.monthKey(new Date("2027-01-01T00:00:00.000Z")), "2027-01");
  });

  it("and the SQL computes the same key, in UTC", () => {
    const { sql } = liveReserveSql();
    assert.match(
      sql,
      /to_char\(timezone\('utc', now\(\)\), 'YYYY-MM'\)/,
      "the SQL period key drifted from monthKey() — a month that ends at a different"
        + " moment in two places is worse than one that never ends",
    );
  });
});

describe("THE DEFECT — the gate lets their run again in a new month", () => {
  const spent = { plan: "free", runs_limit: 3, runs_used: 3, runs_month_key: "2026-08" };

  it("three runs spent in August: refused in August", () => {
    assert.equal(limits.workspaceHasRunLeft(spent, AUG), false);
  });

  it("the same row in September: allowed", () => {
    assert.equal(
      limits.workspaceHasRunLeft(spent, SEP),
      true,
      "the user was told three runs per month and got three runs, once, for ever",
    );
  });

  it("and the SQL says so too — a stale key admits on its own", () => {
    const { sql } = liveReserveSql();
    assert.match(sql, /or runs_month_key is distinct from mk/);
    assert.match(
      sql,
      /runs_used = case when runs_month_key is distinct from mk then 1 else runs_used \+ 1 end/,
      "the new month must restart the count AT this run, in the same statement that grants it",
    );
  });

  it("the reset rides the grant — no second write to race a month boundary", () => {
    const { sql } = liveReserveSql();
    const updates = sql.match(/update public\.workspaces/g) || [];
    assert.equal(updates.length, 1, "a separate reset write reopens the read-modify-write gap");
  });

  it("a row from before the column existed reads as a fresh period, not as spent", () => {
    // Every workspace alive today has runs_month_key null. UNKNOWN history gets
    // its chances — the rule 20260821170000 already settled for claim_count.
    assert.equal(limits.workspaceHasRunLeft({ ...spent, runs_month_key: null }, AUG), true);
    assert.equal(limits.runsUsedThisPeriod({ ...spent, runs_month_key: null }, AUG), 0);
  });

  it("and the cap is still a cap INSIDE a period", () => {
    assert.equal(limits.workspaceHasRunLeft({ ...spent, runs_used: 2 }, AUG), true);
    assert.equal(limits.workspaceHasRunLeft(spent, AUG), false);
    assert.equal(limits.workspaceHasRunLeft({ ...spent, runs_used: 99 }, AUG), false);
    // A paid plan is unaffected by periods at all.
    assert.equal(limits.workspaceHasRunLeft({ ...spent, plan: "pro" }, AUG), true);
  });
});

describe("and every surface reports the period, not the lifetime", () => {
  const spent = { plan: "free", runs_limit: 3, runs_used: 3, runs_month_key: "2026-08" };

  it("spent-in-period is zero the moment the month turns", () => {
    assert.equal(limits.runsUsedThisPeriod(spent, AUG), 3);
    assert.equal(limits.runsUsedThisPeriod(spent, SEP), 0);
  });

  it("billing status reads it, so the meter cannot say 3/3 over three available runs", () => {
    const src = read("functions/billing/index.ts");
    const assignment = src.match(/const runsUsed = ([^;]+);/);
    assert.ok(assignment, "HARNESS: billing status no longer computes runsUsed");
    assert.match(assignment[1], /runsUsedThisPeriod\(ws\)/);
    assert.doesNotMatch(assignment[1], /Number\(ws\.runs_used\)/);
  });

  it("report status reads it too", () => {
    /* Restated: the four usage payloads were later collapsed into ONE object,
     * `runsAllowance`, because echoing the stored `runs_limit` raw told a paying
     * Pro customer the user was capped at 3 on the machine that does the work. That
     * object is built from `runsUsedThisPeriod`, so the rule this test is named
     * for is the same and is asserted at its source. */
    const src = read("functions/report/index.ts");
    const at = src.indexOf('if (action === "status")');
    assert.ok(at > 0, "HARNESS: report status not found");
    const block = src.slice(at, src.indexOf('if (action === "pending")', at));
    assert.match(block, /usage: runsAllowance\(workspace\)/);
    assert.doesNotMatch(block, /used: workspace\.runs_used/);
    const limits = read("functions/_shared/plan-limits.ts");
    const at2 = limits.indexOf("export function runsAllowance");
    assert.ok(at2 > 0, "HARNESS: runsAllowance not found");
    assert.match(limits.slice(at2, limits.indexOf("\n}", at2)), /runsUsedThisPeriod\(ws, now\)/);
  });

  it("and the number carries the period it belongs to, rather than implying one", () => {
    // The same rule every other figure here follows: a count whose unit or window
    // lives only in the prose beside it will be rendered under a different one.
    const limits = read("functions/_shared/plan-limits.ts");
    const at = limits.indexOf("export function runsAllowance");
    assert.match(limits.slice(at, limits.indexOf("\n}", at)), /month_key: monthKey\(now\)/);
    for (const rel of ["functions/billing/index.ts", "functions/report/index.ts", "functions/workspace/index.ts"]) {
      assert.match(read(rel), /runsAllowance\(/, `${rel} builds its own usage object`);
    }
  });
});
