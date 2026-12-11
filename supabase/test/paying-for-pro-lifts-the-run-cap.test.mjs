/**
 * THE USER PAID FOR PRO AND THE RUN CAP DID NOT MOVE.
 *
 * `runs_limit` is a stored column with exactly two writers in the whole tree —
 * the signup INSERT (`internal ? null : 3`) and the founder seed script. No
 * upgrade path rewrites it: `upgradeWorkspaceToPro` patches
 * `{plan:"pro", stripe_*}`, the verified webhook patches `{plan, stripe_*}`, and
 * there is no trigger on `workspaces`. But the gate that spends the money read
 * the COLUMN:
 *
 *     plan = 'founder' or runs_limit is null or runs_used < runs_limit
 *
 * A workspace on `pro` with `runs_limit = 3, runs_used = 3` matched none of the
 * three. Checkout succeeded, `plan` became `pro`, and their fourth run was refused
 * 402 "Free plan limit reached" — a plan the user no longer had — while
 * `usageDisplay` printed "3 started runs · unlimited" with a full bar and
 * Dashboard suppressed the upgrade CTA because the user was pro. Nothing on screen
 * could have explained it to them.
 *
 * THIS WAS LATENT UNTIL 20260824090000. Before that migration the function
 * returned a composite of nulls that PostgREST handed back as a truthy object,
 * so the cap never fired for anybody. Making the cap real is what would have
 * made this live for the first time — the two changes must ship together, and
 * this file exists partly to make that impossible to forget.
 *
 * THE FIX IS TO DERIVE, not to add a second writer to a column nobody rewrites.
 * base44/shared/billing.js:124 — the plane this product LEFT — already did:
 * `limit = plan === "pro" ? null : FREE_RUNS_PER_MONTH`. The employee cap was
 * ported that way too, which is exactly why paying lifted the employee cap and
 * not the run cap. Deriving is self-correcting as well: the webhook writes
 * `plan` back to `free` on a cancelled subscription, so a lapsed customer is
 * capped again with no second column to reset.
 *
 * The rule is asserted three ways, because no Postgres is available here: the
 * SQL text of the live function, a JS mirror of the same WHERE run over rows,
 * and the agreement of every surface that answers "is this plan unlimited".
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
const readRepo = (rel) => readFileSync(join(REPO, rel), "utf8");

const limits = await import(pathToFileURL(join(SUPA, "functions/_shared/plan-limits.ts")).href);
const { usageDisplay } = await import(pathToFileURL(join(REPO, "src/lib/honest-display.js")).href);

/** The latest definition of reserve_mission_run across all migrations. */
function liveReserveSql() {
  let body = null;
  for (const f of readdirSync(join(SUPA, "migrations")).filter((x) => x.endsWith(".sql")).sort()) {
    const sql = read(join("migrations", f));
    const at = sql.indexOf("create or replace function public.reserve_mission_run");
    if (at < 0) continue;
    const end = sql.indexOf("\n$$;", at);
    assert.ok(end > at, `HARNESS: ${f} has no body terminator`);
    body = { file: f, sql: sql.slice(at, end) };
  }
  assert.ok(body, "HARNESS: reserve_mission_run was not found in any migration");
  return body;
}

describe("PREMISE — nothing rewrites runs_limit when the user pays", () => {
  it("the column has exactly two writers, and neither is an upgrade path", () => {
    const writers = [];
    for (const rel of [
      "functions/workspace/index.ts",
      "functions/report/index.ts",
      "functions/billing/index.ts",
      "functions/_shared/stripe-checkout.ts",
      "functions/_shared/stripe-webhook.ts",
    ]) {
      for (const line of read(rel).split("\n")) {
        if (/runs_limit\s*:/.test(line)) writers.push(`${rel}: ${line.trim()}`);
      }
    }
    assert.deepEqual(
      writers,
      ["functions/workspace/index.ts: runs_limit: internal ? null : FREE_PLAN_STARTED_RUNS,"],
      "a payment path started writing runs_limit — then the column and the plan word can disagree again",
    );
  });

  it("both payment paths patch the plan word only", () => {
    const checkout = read("functions/_shared/stripe-checkout.ts");
    assert.match(checkout, /const withIds: Record<string, unknown> = \{ plan: "pro" \}/);
    assert.doesNotMatch(checkout, /runs_limit/, "stripe-checkout now writes runs_limit");
    assert.doesNotMatch(read("functions/_shared/stripe-webhook.ts"), /runs_limit/);
  });
});

describe("the gate reads the plan the user is on", () => {
  const live = liveReserveSql();

  it("THE DEFECT: a paid plan is not capped by a number written at signup", () => {
    assert.match(
      live.sql,
      /plan in \('founder', 'pro'\)/,
      `${live.file}: reserve_mission_run still caps a pro workspace on its signup runs_limit`,
    );
    assert.doesNotMatch(
      live.sql,
      /plan = 'founder'\s*\n\s*or runs_limit is null/,
      "the old founder-only WHERE is back",
    );
  });

  it("and it still answers NULL rather than a row of nulls", () => {
    assert.match(live.sql, /if ws\.id is null then\s+return null;/);
  });

  it("the SQL literal and UNLIMITED_RUN_PLANS name the same plans", () => {
    for (const plan of limits.UNLIMITED_RUN_PLANS) {
      assert.match(live.sql, new RegExp(`'${plan}'`), `SQL does not exempt ${plan}`);
    }
    const inSql = [...live.sql.matchAll(/plan in \(([^)]*)\)/g)]
      .flatMap((m) => [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]));
    assert.deepEqual(
      inSql.sort(),
      [...limits.UNLIMITED_RUN_PLANS].sort(),
      "the SQL and plan-limits.ts disagree about which plans are unlimited",
    );
  });
});

describe("the rule itself, run over rows", () => {
  /* `runs_month_key` is on these fixtures because the cap became a PERIOD cap
   * (20260824140000): a row whose key is stale — or null, as every row was
   * before the column existed — is a fresh period and has its runs back. These
   * fixtures are about the plan, so they pin the period to now and let the
   * period rule be tested where it belongs, in
   * the-free-plan-month-actually-ends.test.mjs. Restated, not weakened: every
   * assertion below is the one it was written for. */
  const THIS_PERIOD = limits.monthKey();
  const pro = { plan: "pro", runs_used: 3, runs_limit: 3, runs_month_key: THIS_PERIOD };
  const free = { plan: "free", runs_used: 3, runs_limit: 3, runs_month_key: THIS_PERIOD };

  it("THE DEFECT, executable: pro at 3/3 may still start a run", () => {
    assert.equal(limits.workspaceHasRunLeft(pro), true);
  });

  it("free at 3/3 may not — the cap is still a cap", () => {
    assert.equal(limits.workspaceHasRunLeft(free), false);
    assert.equal(limits.workspaceHasRunLeft({ ...free, runs_used: 2 }), true);
  });

  it("founder and an unset limit stay unlimited", () => {
    assert.equal(
      limits.workspaceHasRunLeft({ plan: "founder", runs_used: 99, runs_limit: 3, runs_month_key: THIS_PERIOD }),
      true,
    );
    assert.equal(
      limits.workspaceHasRunLeft({ plan: "free", runs_used: 99, runs_limit: null, runs_month_key: THIS_PERIOD }),
      true,
    );
  });

  it("a lapsed subscription is capped again with no column to reset", () => {
    // The webhook writes plan back to `free` on cancelled/deleted, and that is
    // the whole reset: nothing has to remember to restore runs_limit.
    assert.equal(limits.workspaceHasRunLeft({ ...pro, plan: "free" }), false);
  });

  it("an unknown plan word is capped, not exempted", () => {
    for (const plan of ["", null, undefined, "PRO", "enterprise", "founder-plus"]) {
      assert.equal(
        limits.workspaceHasRunLeft({ plan, runs_used: 3, runs_limit: 3, runs_month_key: THIS_PERIOD }),
        false,
        `${String(plan)} was treated as unlimited`,
      );
    }
  });
});

describe("and the surfaces stop contradicting each other", () => {
  it("billing status calls the same plans unlimited as the gate does", () => {
    const billing = read("functions/billing/index.ts");
    /* Anchored on the ASSIGNMENT, not on the file containing the identifier.
     * The first version of this matched `/planHasUnlimitedRuns/` anywhere, and
     * reverting the expression left the import line behind — so the mutation
     * that restores the defect kept the test green. A check that its own
     * mutation cannot turn red is not a check. */
    const assignment = billing.match(/const unlimited = ([^;]+);/);
    assert.ok(assignment, "HARNESS: billing status no longer computes `unlimited`");
    assert.match(
      assignment[1],
      /planHasUnlimitedRuns\(plan\)/,
      "billing status computes `unlimited` its own way, so it would report a paying"
        + " customer as capped while the gate lets them through",
    );
    assert.doesNotMatch(assignment[1], /plan === "founder"/);
  });

  it("the client's meter agrees with the gate for every plan word it renders", () => {
    for (const plan of ["free", "pro"]) {
      const d = usageDisplay({ usage: { plan, used: 3, limit: 3, remaining: 0 } });
      assert.ok(d, `${plan} rendered nothing`);
      assert.equal(
        d.unlimited,
        limits.planHasUnlimitedRuns(plan),
        `the screen says unlimited=${d.unlimited} for ${plan} and the gate says `
          + `${limits.planHasUnlimitedRuns(plan)}`,
      );
    }
  });

  it("the refusal names the plan the user is actually on", () => {
    assert.match(limits.runCapRefusal("free"), /free/);
    assert.match(limits.runCapRefusal("pro"), /pro/);
    assert.doesNotMatch(limits.runCapRefusal("pro"), /free/i, "a pro customer told to leave the free plan");
    assert.match(limits.runCapRefusal(null), /this workspace/);
  });

  it("no caller still hardcodes the free plan into the refusal", () => {
    for (const rel of ["functions/workspace/index.ts", "functions/report/index.ts"]) {
      assert.doesNotMatch(
        read(rel),
        /error: "Free plan limit reached"/,
        `${rel} tells every plan it is on the free one`,
      );
    }
  });
});
