/**
 * AN ANSWER TO A BLOCKED OUTCOME IS ACTED ON, AND NOT ASKED AGAIN EVERY TICK.
 *
 * `advance` raises a Needs You card when an objective cannot proceed without
 * them (`_shared/advance-blocked-judgment.ts`), and every card offers "stop this
 * outcome". Until 2026-09-29 nothing read that answer: `answer/index.ts`
 * recorded it and the objective stayed open. And because the dedupe asked only
 * for an UNANSWERED card, the next tick (pg_cron, every five minutes) raised an
 * identical card — so every answer the user gave produced a fresh copy of the same
 * question.
 *
 * Calls the REAL handlers through
 * `test/harness/supabase-plane/advance-blocked-answer-probe.mjs`.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..");
const PROBE = join(REPO_ROOT, "test", "harness", "supabase-plane", "advance-blocked-answer-probe.mjs");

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
    assert.ok(r && r.firstTick, "the probe printed no results");
  });

  it("PREMISE — the first tick asked their once per blocked objective, offering the stop", () => {
    assert.equal(r.firstTick.stopCards, 1);
    assert.equal(r.firstTick.laterCards, 1);
    assert.ok(r.firstTick.stopOptions.includes("stop this outcome"), JSON.stringify(r.firstTick));
    assert.equal(r.stopAnswer.status, 200);
    assert.equal(r.laterAnswer.status, 200);
  });
});

describe("\"stop this outcome\" stops it", () => {
  it("the objective is cancelled, and the response says so", () => {
    assert.equal(r.stoppedStatusAfter, "cancelled",
      `the user answered "stop this outcome" and the objective is ${r.stoppedStatusAfter}`);
    assert.equal(r.stopAnswer.objective_stopped, true);
    assert.match(String(r.stoppedSummaryAfter), /stop@example\.com/);
  });

  it("the stopped outcome is not asked about again", () => {
    assert.equal(r.stopCardsAfterSecondTick.length, 1,
      `the same question was raised again: ${JSON.stringify(r.stopCardsAfterSecondTick)}`);
  });
});

describe("any other answer is theirs to carry out, and is not re-asked on the next tick", () => {
  it("the objective is left as it was, and the response says nothing was stopped", () => {
    assert.equal(r.laterStatusAfter, "open");
    assert.equal(r.laterAnswer.objective_stopped, null);
  });

  it("the next tick does not raise a fresh copy of the question the user just answered", () => {
    assert.equal(r.laterCardsAfterSecondTick.length, 1,
      `the same question was raised again: ${JSON.stringify(r.laterCardsAfterSecondTick)}`);
  });
});
