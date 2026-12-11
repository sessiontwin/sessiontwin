/**
 * AN UNPLANNED OBJECTIVE SAW ONLY ITS OLDEST FIVE MISSIONS.
 *
 * Audit F53, 2026-09-29. The `advance` tick reads an objective's machine_queue
 * missions `.order("created_at", { ascending: true })` and, for an objective
 * with NO plan, `.limit(5)` — the OLDEST five. The truncation guard beside it
 * was `Boolean(objectivePlan) && …`, with the comment "The no-plan branch is
 * unaffected: it places no pointer." It is affected: the no-plan branch counts
 * failures against grants, asks "is anything still running", and hands the
 * verdicts read only the ids it saw. So from the sixth mission on:
 *
 *   · the sixth mission failed — the tick counted 5 failures against 1 + 4
 *     grants, called it "retry attempt 6", nulled the dedupe key of the REAL
 *     attempt 6 (no longer running) and enqueued a seventh paid run the user never
 *     approved, with no recovery card. Every tick after the newest mission
 *     ended, until the lifetime cap.
 *   · the sixth mission PASSED — its Verdict was never read, the objective
 *     never became `achieved`, and finished work was enqueued again.
 *
 * THE FIX IS THE RULE THE FILE ALREADY WROTE DOWN, applied to the branch it
 * exempted: read OBJECTIVE_MISSION_WINDOW rows for every objective, and a full
 * window is a truncated window whether or not there is a plan — skipped, with
 * the reason stated, never advanced or closed from a partial view.
 *
 * Executed, not read: `test/harness/supabase-plane/unplanned-mission-window-probe.mjs`
 * drives the REAL `workspace/index.ts` advance handler under Deno against the
 * supabase fake.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { planeProbeResults } from "./lib/plane-probe.mjs";

const SUPA = join(dirname(fileURLToPath(import.meta.url)), "..");
const WORKSPACE = readFileSync(join(SUPA, "functions/workspace/index.ts"), "utf8");

const probe = planeProbeResults("unplanned-mission-window");
const R = probe.results;

describe("deno is present, or the executed half of this file proves nothing and says so", () => {
  it("the probe ran", () => {
    assert.ok(
      probe.denoAvailable,
      "UNVERIFIED: deno is not installed, so the real workspace/index.ts advance tick was never run. "
      + "This is not a pass — install deno or run this where the edge runtime lives.",
    );
    assert.equal(R.fetchCalls, 0, "the probe reached the real network");
  });
});

describe("the sixth mission failed — the tick must ask them, not pay again", () => {
  it("no seventh mission is enqueued: 6 failures > 1 + 4 grants", () => {
    if (!probe.denoAvailable) return;
    assert.equal(R.sixthFailed.missions, 6, "an attempt the user never approved was enqueued");
    assert.equal(R.sixthFailed.advanced, 0);
  });

  it("the recovery card is raised", () => {
    if (!probe.denoAvailable) return;
    assert.equal(R.sixthFailed.openRecoveryCards, 1, "the question the rule owes them was never asked");
  });

  it("the real attempt 6 keeps its dedupe key", () => {
    if (!probe.denoAvailable) return;
    assert.equal(
      R.sixthFailed.sixthDedupeKey,
      R.sixthFailed.expectedSixthDedupeKey,
      "the tick mistook the newest mission's key for a stale one and erased it",
    );
  });
});

describe("the sixth mission passed — the objective is achieved", () => {
  it("closes on the PASS Verdict of the newest mission", () => {
    if (!probe.denoAvailable) return;
    assert.equal(R.sixthPassed.objective, "achieved");
    assert.equal(R.sixthPassed.closed.length, 1);
    assert.equal(R.sixthPassed.closed[0].to, "achieved");
  });

  it("and finished work is not enqueued again", () => {
    if (!probe.denoAvailable) return;
    assert.equal(R.sixthPassed.missions, 6);
    assert.equal(R.sixthPassed.advanced, 0);
  });
});

describe("a full window is a truncated window without a plan, too", () => {
  it("the tick refuses to guess and says why", () => {
    if (!probe.denoAvailable) return;
    assert.equal(R.fullWindow.skipped.length, 1, "a truncated unplanned objective was decided from a prefix");
    assert.match(R.fullWindow.skipped[0], /missions read was truncated/);
  });

  it("nothing is enqueued, asked or closed while the running 41st mission is invisible", () => {
    if (!probe.denoAvailable) return;
    assert.equal(R.fullWindow.missions, 41);
    assert.equal(R.fullWindow.advanced, 0);
    assert.equal(R.fullWindow.escalated, 0);
    assert.equal(R.fullWindow.objective, "executing");
  });

  it("source: one window for both branches, and no five-row literal", () => {
    assert.doesNotMatch(
      WORKSPACE,
      /OBJECTIVE_MISSION_WINDOW : 5\)/,
      "the unplanned objective still reads only its oldest five missions",
    );
    assert.doesNotMatch(
      WORKSPACE,
      /const linkedTruncated = Boolean\(objectivePlan\)/,
      "the truncation guard still exempts the unplanned branch",
    );
  });
});
