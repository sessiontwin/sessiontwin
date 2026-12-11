/**
 * ONE UNLIMITED-RUNS LIST, TWO PLACES IT MUST NOT DISAGREE.
 *
 * Measured 2026-08-30: `morning/lib/license.js`'s `cloudProActive()` checked
 * `cfg.plan !== "pro"` — a single hardcoded string. The cloud's own source of
 * truth, `sessiontwin/supabase/functions/_shared/plan-limits.ts`, has always
 * defined
 *
 *     export const UNLIMITED_RUN_PLANS = Object.freeze(["founder", "pro"] as const);
 *
 * — a LIST of two. A workspace on `plan: "founder"` (linked cloud.json, valid
 * token, fresh plan_checked_at) was told "free tier: 3 verified runs per
 * month — upgrade at morning upgrade" while running the product against its
 * own repository. The cloud counted "founder" as unlimited; the machine did
 * not.
 *
 * `morning` cannot import `plan-limits.ts` directly — it is TypeScript
 * written for a Deno edge-function runtime, and this is a plain-Node CLI with
 * no TS toolchain and no Deno (see `helpers/macos/` and the rest of this
 * repo's territory notes on what a worker may and may not reach into). So
 * `lib/license.js`'s `UNLIMITED_RUN_PLANS` is, unavoidably, a second copy.
 * What this file exists to prevent is a second copy nothing checks — the
 * exact shape of the original defect.
 *
 * This is NOT a digest pin like
 * `sessiontwin/supabase/test/a-hand-copy-does-not-quietly-outlive-its-migration.test.mjs`
 * (whitespace-normalized hash of a whole SQL function body) — there is no
 * "whole function body" here worth hashing; the fact that matters is three
 * words in an array literal. So instead this file does what
 * `sessiontwin/test/done-when-drift.test.js` does for the done-when
 * vocabulary: it reads the ACTUAL SOURCE TEXT of plan-limits.ts off disk at
 * test time, re-derives the same array with a small regex, and asserts the
 * two lists are identical, in order. A migration — sorry, an edit — that adds
 * a third plan word to `UNLIMITED_RUN_PLANS` on the cloud side and not here
 * fails this test by name, listing both lists, rather than failing silently
 * on the founder's laptop the next time the user is on that plan.
 *
 * FAILS rather than skips when sessiontwin is not checked out beside morning.
 * A drift check that quietly excuses itself is a failed measurement printing
 * as a clean one (`sessiontwin/test/done-when-drift.test.js`'s own rule).
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { UNLIMITED_RUN_PLANS, planHasUnlimitedRuns } from "../lib/license.js";
import { siblingPath, siblingSkip } from "./helpers/sibling.mjs";

/** sessiontwin is a sibling package in the founder's working tree, found by
 *  test/helpers/sibling.mjs's two-depth search (the same one
 *  sessiontwin/test/done-when-drift.test.js uses to find morning, because both
 *  worktree layouts are real on this machine), and missed loudly. */
const PLAN_LIMITS = ["supabase", "functions", "_shared", "plan-limits.ts"];

/**
 * Escape hatch for the proof step only: point this guard at a scratch copy of
 * plan-limits.ts and watch it fail red without ever touching the real
 * sessiontwin file. Unset in every normal run, including CI and `npm test` —
 * the default is always the real path resolved above.
 */
const planLimitsPath = () => process.env.MORNING_TEST_PLAN_LIMITS_PATH || siblingPath(...PLAN_LIMITS);

/**
 * The same extraction a human re-pinning a digest by eye would do: pull the
 * quoted plan words out of
 * `UNLIMITED_RUN_PLANS = Object.freeze([...] as const)`, in source order.
 * Exported so the "guard the guard" test below can call it on a synthetic
 * string, with no file on disk at all — proof that the parser itself is
 * sensitive to a changed list, not just that two constants happen to match
 * today.
 */
export function parseUnlimitedRunPlans(source) {
  const m = /UNLIMITED_RUN_PLANS\s*=\s*Object\.freeze\(\s*\[([^\]]*)\]/.exec(source);
  if (!m) return null;
  return [...m[1].matchAll(/"([^"]*)"|'([^']*)'/g)].map((x) => x[1] ?? x[2]);
}

describe("machine and cloud agree on which plan words lift the run cap", () => {
  it("plan-limits.ts is found beside morning — looked in both candidate depths", { skip: siblingSkip(...PLAN_LIMITS) }, () => {
    // siblingPath throws HARNESS, naming both depths, when it is not there.
    // This test is the only thing binding morning's run cap to the cloud's. It
    // fails rather than skips on purpose.
    assert.ok(existsSync(siblingPath(...PLAN_LIMITS)));
  });

  it("license.js's UNLIMITED_RUN_PLANS is exactly what plan-limits.ts currently exports", {
    skip: process.env.MORNING_TEST_PLAN_LIMITS_PATH ? false : siblingSkip(...PLAN_LIMITS),
  }, () => {
    const PLAN_LIMITS_PATH = planLimitsPath();
    const source = readFileSync(PLAN_LIMITS_PATH, "utf8");
    const cloudPlans = parseUnlimitedRunPlans(source);
    assert.ok(
      cloudPlans,
      `could not find "UNLIMITED_RUN_PLANS = Object.freeze([...])" in ${PLAN_LIMITS_PATH} `
        + "— the export changed shape and this parser needs updating first.",
    );
    assert.deepEqual(
      [...UNLIMITED_RUN_PLANS],
      cloudPlans,
      "morning/lib/license.js's UNLIMITED_RUN_PLANS has drifted from "
        + `${PLAN_LIMITS_PATH}'s UNLIMITED_RUN_PLANS `
        + `(cloud: ${JSON.stringify(cloudPlans)}, machine: ${JSON.stringify(UNLIMITED_RUN_PLANS)}) — `
        + "update lib/license.js's list (and re-derive, never hand-patch the vendor copy) to match.",
    );
  });

  it("planHasUnlimitedRuns agrees for every listed word, and refuses a stranger", () => {
    for (const word of UNLIMITED_RUN_PLANS) assert.equal(planHasUnlimitedRuns(word), true, word);
    assert.equal(planHasUnlimitedRuns("free"), false);
    assert.equal(planHasUnlimitedRuns("enterprise"), false);
    assert.equal(planHasUnlimitedRuns(undefined), false);
    assert.equal(planHasUnlimitedRuns(null), false);
    assert.equal(planHasUnlimitedRuns(""), false);
  });

  it("guards the guard: a plan word added on the cloud side is CAUGHT, not shrugged at", () => {
    // Never touches the real file — a synthetic source string standing in
    // for a future plan-limits.ts that added a third plan word.
    const drifted = 'export const UNLIMITED_RUN_PLANS = Object.freeze(["founder", "pro", "enterprise"] as const);';
    const parsed = parseUnlimitedRunPlans(drifted);
    assert.deepEqual(parsed, ["founder", "pro", "enterprise"]);
    assert.notDeepEqual(
      parsed,
      [...UNLIMITED_RUN_PLANS],
      "the parser did not notice a third plan word — this guard would be decorative",
    );
  });
});
