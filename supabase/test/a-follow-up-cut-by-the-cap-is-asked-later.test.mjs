/**
 * A FOLLOW-UP QUESTION CUT BY THE PER-TICK CAP IS ASKED ON A LATER TICK.
 *
 * The measured defect (audit F25, 2026-09-29). PROPOSE raised at most
 * TWIN_PROPOSE_CAP cards per tick and recorded the rest as `propose_cap` —
 * "the rest wait for the next one". But proposals were derived only from this
 * tick's diffTwin(prev, next), and the snapshot holding those deltas is
 * written before the cards are raised: the next tick's diff was empty, and
 * the capped question was never asked. Six PASS verdicts, five cards, for
 * ever. The same loss followed every other skip that implies a retry
 * (open_unknown, answered_unknown, approval_create_failed, a failed
 * subscriptions read, propose_error).
 *
 * Reproduced through the REAL `workspace/index.ts` by the probe beside the
 * harness. This suite asserts on BEHAVIOUR (cards the ticks wrote), never on
 * the source text.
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
  "workspace-handler-propose-cap-probe.mjs",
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
    // A throw inside the probe is a HARNESS defect, not "nothing is lost".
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

  it("the subscriptions were created and every tick answered 200 without a Twin error", () => {
    for (const name of ["capped", "before"]) {
      const s = results[name];
      assert.equal(s.create_status, 200, `${name}: subscription create`);
      for (const t of s.ticks) {
        assert.equal(t.status, 200, `${name}: advance did not answer 200`);
        assert.equal(t.error, null, `${name}: ${t.error}`);
        assert.equal(t.propose_error, null, `${name}: ${t.propose_error}`);
      }
    }
  });

  it("the tick the verdicts landed on hit the cap", () => {
    const s = results.capped;
    assert.equal(s.cards_after_t2, results.cap);
    assert.ok(s.ticks[1].skipped.includes("propose_cap"), JSON.stringify(s.ticks[1]));
  });
});

describe("the capped question waits and is asked", () => {
  it("every PASS verdict has its card two ticks later", () => {
    const s = results.capped;
    assert.equal(
      s.cards_after_t4,
      results.verdicts,
      `${results.verdicts} PASS verdicts, ${s.cards_after_t4} cards after two more ticks — the capped one was dropped`,
    );
  });

  it("and no question is asked twice", () => {
    const s = results.capped;
    assert.equal(s.distinct_patterns_after_t4, s.cards_after_t4);
  });
});

describe("the wait does not reach back past the subscription", () => {
  it("verdicts folded before the user subscribed raise no cards afterwards", () => {
    assert.equal(results.before.cards_after_t4, 0, JSON.stringify(results.before.ticks));
  });
});
