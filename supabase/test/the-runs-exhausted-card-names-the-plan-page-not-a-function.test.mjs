/**
 * THE RUNS-EXHAUSTED CARD NAMES THE PLAN PAGE, NOT A FUNCTION.
 *
 * The moment a free founder can become a paying one. Until this file, the
 * card `advance` writes when the reserve refuses asked "Raise the limit to let
 * them continue, or leave it stopped?" — a question whose yes could not raise
 * anything (`answer` returns `limit_raised: false` on every approve), and the
 * toast after that yes read "Subscribe from Settings → Plan (billing
 * create_checkout)": an internal function name, on the billing moment.
 *
 * GRADED ON THE REAL HANDLERS (`lib/runs-exhausted-card-probe.mjs`, Deno, the
 * harness fake): `advance` on a free company with every run spent writes the
 * card, the row is read back, and `answer` answers that card.
 *
 *   · the card is a STATEMENT: runs for this period are used up, and
 *     subscribing on the Plan page restarts work. No question mark — the
 *     approve button is no longer an answer (the Needs You renderer turns it
 *     into a link to /settings#plan; test/the-runs-exhausted-card-opens-the-
 *     plan-page.test.js renders that);
 *   · the founder-facing `do` on approve and on deny carries no
 *     `create_checkout`, no "billing create_checkout", no snake_case;
 *   · CONTROLS: the card is still kind payment, pattern-deduped, workspace-
 *     level; `limit_raised` is still false (nothing on this door raises a
 *     limit); and the MACHINE-facing `next.function` / `next.action` still
 *     name billing create_checkout — a client that routes on them keeps
 *     working. Only the sentence for their changed.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { runsExhaustedCardProbeResults } from "./lib/runs-exhausted-card-probe.mjs";

const { denoAvailable, results } = runsExhaustedCardProbeResults();

describe("the probe ran", () => {
  it("deno is installed, or this file proves nothing and says so", () => {
    assert.ok(denoAvailable, "deno is not installed — every executed assertion below is NOT_MEASURED, not passing.");
  });

  it("HARNESS — advance wrote exactly one runs-exhausted card", () => {
    assert.equal(results.advance.status, 200);
    assert.equal(results.advance.cards, 1);
    assert.ok(results.card, "no card was written — every assertion below would grade nothing");
  });
});

describe("the card is a statement that names the Plan page", () => {
  const q = () => String(results.card.question);

  it("CONTROL — still a workspace-level payment card on the billing pattern", () => {
    assert.equal(results.card.kind, "payment");
    assert.equal(results.card.pattern, results.pattern);
    assert.equal(results.card.objective_id, null);
    assert.equal(results.card.mission_id, null);
  });

  it("says the runs for this period are used up", () => {
    assert.match(q(), /used every run on its plan/i, q());
    assert.match(q(), /this period/i, q());
  });

  it("says subscribing on the Plan page restarts work", () => {
    assert.match(q(), /Subscrib\w* on the Plan page/, q());
    assert.match(q(), /restarts work/i, q());
  });

  it("asks nothing: no question mark, no 'Raise the limit'", () => {
    assert.doesNotMatch(q(), /\?/, q());
    assert.doesNotMatch(q(), /Raise the limit/i, q());
  });

  it("still tells their nothing was lost", () => {
    assert.match(q(), /Nothing has failed and nothing was lost/, q());
  });
});

describe("the answer door's founder-facing words", () => {
  it("CONTROL — approve still raises nothing, and says so", () => {
    assert.equal(results.approve.status, 200);
    assert.equal(results.approve.billing.limit_raised, false);
    assert.equal(results.approve.billing.plan, "free");
  });

  it("CONTROL — the machine-facing route still names billing create_checkout", () => {
    assert.equal(results.approve.billing.next.function, "billing");
    assert.equal(results.approve.billing.next.action, "create_checkout");
  });

  it("approve's `do` names Settings → Plan and no function", () => {
    const d = String(results.approve.billing.next.do);
    assert.match(d, /Settings → Plan/, d);
    assert.doesNotMatch(d, /create_checkout/, d);
    assert.doesNotMatch(d, /\(billing\b/, d);
    assert.doesNotMatch(d, /\b[a-z]+_[a-z_]+\b/, d);
  });

  it("deny's `do` names no function either", () => {
    assert.equal(results.deny.status, 200);
    const d = String(results.deny.billing.next.do);
    assert.doesNotMatch(d, /create_checkout/, d);
    assert.doesNotMatch(d, /\b[a-z]+_[a-z_]+\b/, d);
  });
});
