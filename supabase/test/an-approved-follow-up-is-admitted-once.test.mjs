/**
 * ONE CARD THE USER APPROVED BECOMES ONE OBJECTIVE, HOWEVER MANY TICKS READ IT.
 *
 * The measured defect (audit F26, 2026-09-29). The Twin's ADMIT step read the
 * answered card with `objective_id` null, inserted an objective, then linked
 * it with an update that asked nothing about `objective_id`. Two `advance`
 * ticks in flight at once (pg_cron and a Mac's management tick) both read the
 * same card, both created an objective, and the second link overwrote the
 * first: one approval, two objectives, and the orphan enqueued beside the
 * linked one on the next tick.
 *
 * The losing tick may already have inserted its objective when its link loses.
 * No handler but delete_workspace deletes (g0-leftovers), so that row is not
 * removed: it is closed `cancelled`, naming the approval and
 * `admitted_by_another_tick`. "Once" is therefore measured as ONE LIVE
 * objective, and every other row must be terminal and say why.
 *
 * Reproduced through the REAL `workspace/index.ts` by the probe beside the
 * harness. This suite asserts on BEHAVIOUR (rows the ticks wrote), never on
 * the source text. The fake interleaves the two ticks the way Postgres does
 * when no row is claimed; real-Postgres interleaving is NOT_MEASURED here.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..");
const PROBE = join(
  REPO_ROOT,
  "test",
  "harness",
  "supabase-plane",
  "workspace-handler-double-admit-probe.mjs",
);

let denoAvailable = true;
let results = null;
try {
  const out = execFileSync("deno", ["run", "-A", PROBE], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: 180_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  results = JSON.parse(out.trim().split("\n").pop());
} catch (err) {
  if (/ENOENT|not found/i.test(String(err?.message))) {
    denoAvailable = false;
  } else {
    // A throw inside the probe is a HARNESS defect, not "admission works".
    throw err;
  }
}

describe("the probe ran at all", () => {
  it("deno is installed, or every assertion below is NOT_MEASURED", () => {
    assert.ok(
      denoAvailable,
      "deno is not installed — this file proved nothing. CI installs it via "
      + "denoland/setup-deno in the supabase-unit job.",
    );
  });

  it("every tick answered 200 and its ADMIT read did not fail", () => {
    for (const t of results.ticks) {
      assert.equal(t.status, 200);
      assert.equal(t.admit_error, null, `the ADMIT read failed — ${t.admit_error}`);
    }
  });
});

describe("two ticks in flight admit the approved card once", () => {
  // The objectives CHECK's terminal half (20260821090000_objective_terminal_close.sql).
  const TERMINAL = new Set(["completed", "achieved", "failed", "cancelled"]);
  const live = () => results.objectives.filter((o) => !TERMINAL.has(o.status));

  it("exactly one LIVE objective exists for one approval", () => {
    assert.equal(
      live().length,
      1,
      `one approval produced ${live().length} live objectives: ${JSON.stringify(results.objectives)}`,
    );
  });

  it("the approval links to that one live objective", () => {
    assert.ok(results.approval_objective_id, "the approval was never linked");
    assert.deepEqual(live().map((o) => o.id), [results.approval_objective_id]);
  });

  it("the loser's objective, if it exists, is closed cancelled and names why", () => {
    const others = results.objectives.filter((o) => o.id !== results.approval_objective_id);
    assert.ok(others.length <= 1, `more than one duplicate: ${JSON.stringify(others)}`);
    for (const o of others) {
      assert.equal(o.status, "cancelled", `the duplicate reads as live work: ${JSON.stringify(o)}`);
      assert.equal(o.outcome_reason, "admitted_by_another_tick");
      assert.equal(o.outcome_approval_id, results.approval_id);
      assert.ok(o.outcome_summary, "a closed duplicate with no sentence saying why");
    }
  });

  it("only one of the two ticks reports it as admitted", () => {
    const admitted = results.ticks.flatMap((t) => t.admitted);
    assert.deepEqual(admitted, [results.approval_objective_id]);
  });

  it("the other names why it admitted nothing: admitted_by_another_tick", () => {
    const refused = results.ticks.flatMap((t) => t.refused);
    assert.deepEqual(refused, ["admitted_by_another_tick"]);
  });

  it("no mission belongs to an objective the approval does not link to", () => {
    for (const m of results.missions) {
      if (m.objective_id == null) continue;
      assert.equal(m.objective_id, results.approval_objective_id, `an orphan objective was enqueued: ${JSON.stringify(m)}`);
    }
  });
});
