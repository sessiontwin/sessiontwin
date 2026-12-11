/**
 * ADVANCE MUST READ THE CARD THAT DECIDES — not a page that might contain it.
 *
 * The measured defect (2026-09-06). Every advance tick took two workspace-wide
 * reads of `approvals`, `.limit(80)` each, and filtered them per objective in
 * memory. Both answer per-PATTERN questions:
 *
 *   · "is a card already open for `mission_stalled:<mission>`?" — the ONLY
 *     dedupe behind three escalation sites in the tick.
 *   · "did the user already answer about this pattern?" — the input to
 *     `grantedAttempts` and to the reap branch of `inflightDecision`.
 *
 * Eighty unanswered approvals is not an exotic workspace. It is eighty stalled
 * missions the user has not answered yet, in a product whose whole promise is that
 * the user stopped watching. Past that line the genuine row falls off the page and:
 *
 *   · the tick raises a SECOND identical, unanswerable card for a stall it
 *     already asked about — and the insert enlarges the same window, so the
 *     next tick is worse. Nothing in this product ever deletes an approval
 *     (`_shared/open-approval.ts`), so the state never recovers. A five-minute
 *     cron makes it 288 cards a day.
 *   · the answer the user already gave is invisible, so the mission the user approved
 *     stopping is never reaped and the user is asked again — the exact defect
 *     `super-agent-observe-edge.ts` documents as fixed ("The user answered a
 *     question the manager threw away").
 *
 * Both were REPRODUCED through the real `workspace/index.ts`, not reasoned
 * about: the probe beside this file drives the handler with `Deno.serve`
 * intercepted and counts the rows the tick actually wrote.
 *
 * This suite asserts on BEHAVIOUR, never on the source text. A source regex
 * would have said the dedupe was written; it was written, and it did not work.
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
  "workspace-handler-advance-approvals-probe.mjs",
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
    // A throw inside the probe is a HARNESS defect, not "the tick is correct".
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

  it("the fixture is a workspace advance can actually work on", () => {
    // Without this control, a fixture that refuses or 500s every call would
    // make the whole file look like a working dedupe.
    for (const name of ["control", "duplicate", "answered", "flood", "billing"]) {
      assert.equal(results[name].status, 200, `${name} did not reach the advance tick`);
    }
  });

  it("and it buried the real row under enough noise to matter", () => {
    // The noise is derived from the handler's own window, so this cannot
    // silently collapse to a fixture that never truncated anything.
    assert.ok(results.windowSize >= 100, `approval window is only ${results.windowSize}`);
    assert.ok(
      results.withinCount > 80,
      `the "within window" fixture holds only ${results.withinCount} approvals — the read this `
      + "file is about was .limit(80), so a smaller fixture would pass on the old code too",
    );
    assert.ok(
      results.floodCount > results.windowSize,
      "the flood fixture does not exceed the window",
    );
  });
});

describe("an open card is never asked twice", () => {
  it("with no noise, the tick recognises its own open escalation", () => {
    assert.equal(results.control.openForPattern, 1);
    assert.equal(results.control.escalated, null, "asked again with nothing in the way");
  });

  it("and still recognises it when the objective is nearly full of approvals", () => {
    assert.equal(
      results.duplicate.openForPattern,
      1,
      "a SECOND unanswerable card was raised for a stall the user already has open — "
      + "this is the flood, and every tick makes it worse",
    );
    assert.equal(results.duplicate.escalated, null);
  });
});

describe("an answer the user already gave is acted on, not re-asked", () => {
  it("the approved mission is actually stopped", () => {
    assert.equal(
      results.answered.missionStatus,
      "failed",
      "the user approved stopping a mission silent for three hours and it is still running — "
      + "their decision was read out of a page too small to hold it",
    );
  });

  it("and no new card was raised asking them the same thing", () => {
    assert.equal(results.answered.escalated, null);
    assert.equal(results.answered.openForPattern, 0);
  });
});

describe("past the window, it refuses instead of guessing", () => {
  it("no duplicate card, and the objective is skipped with the reason", () => {
    assert.equal(
      results.flood.openForPattern,
      1,
      "the truncated read decided anyway and duplicated the card",
    );
    const why = (results.flood.skipped || []).map((s) => s.why).join(" | ");
    assert.match(
      why,
      /truncated/,
      `a truncated approvals read must say so; got: ${why || "(nothing skipped)"}`,
    );
  });
});

describe("the runs-exhausted card is not duplicated either", () => {
  /* The one question in the tick that is workspace-level (objective_id null),
   * so it can never come from the per-objective reads. It had the same hole:
   * a `.some()` over a page of every unanswered approval in the workspace. */
  it("the fixture actually reached the run reserve and was refused", () => {
    // Without this the next assertion passes on a tick that never got there.
    const missing = (results.billing.blocked || []).map((b) => b.missing).join(" | ");
    assert.match(
      missing,
      /billing capacity/,
      `the reserve was never refused, so nothing asked about it; blocked: ${missing || "(none)"}`,
    );
  });

  it("and one already-open card stays one, under a page of other approvals", () => {
    assert.equal(
      results.billing.openBilling,
      1,
      "a second runs-exhausted card was raised while one was already open — the read that "
      + "deduped it could not see past the workspace's other unanswered approvals",
    );
  });
});
