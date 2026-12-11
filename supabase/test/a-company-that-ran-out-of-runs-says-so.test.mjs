/**
 * A company that stopped because it ran out of runs must say so.
 *
 * Six call sites reserve a run. Five of them answer a founder who is looking at
 * the screen: hire, instruct, enqueue, fleet, and report/start all return 402
 * "Free plan limit reached" straight to the caller, and the user knows immediately.
 *
 * The sixth is `advance`, and advance is called by a cron. Its refusal went
 * into the response's `blocked` array — read by nobody, ever. So the company
 * simply stopped: objectives the user asked for stayed open, no mission was
 * enqueued, no question was raised, and the only thing between them and a
 * working company was a number in a billing row that nothing told them about.
 * The failure mode is silence, which is precisely the failure mode this product
 * claims to have removed.
 *
 * Two rules make the question survive:
 *   · it is workspace-level (objective_id null), because running out of runs is
 *     a fact about the company, not about whichever objective hit the wall
 *     first — and cancelling that objective does not restore the runs;
 *   · judgment.ts's terminal-objective filter, which correctly hides dead
 *     decisions, must not hide a payment one.
 *
 * And it fires only on a REFUSAL. An RPC error is UNKNOWN — the limit may be
 * nowhere near — and billing their attention for a network blip is its own noise.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const judgment = await import(
  pathToFileURL(join(ROOT, "functions/_shared/judgment.ts")).href
);
const ws = readFileSync(join(ROOT, "functions/workspace/index.ts"), "utf8");

/** The advance reserve branch, isolated so a match elsewhere cannot pass for it. */
const advanceReserve = (() => {
  const at = ws.indexOf(
    'objective_id: objectiveId,\n              missing: "billing capacity",',
  );
  assert.ok(at > 0, "the advance reserve branch moved — this file is reading nothing");
  return ws.slice(at, at + 3200);
})();

describe("a company that ran out of runs says so", () => {
  it("advance raises a payment question when the reserve refuses", () => {
    assert.match(advanceReserve, /BILLING_EXHAUSTED_PATTERN/);
    assert.match(advanceReserve, /kind: "payment"/, "it must be a founder-blocking kind");
    assert.match(advanceReserve, /from\("approvals"\)\.insert/);
  });

  it("the question is about the company, not about one objective", () => {
    // objective_id null is what keeps the terminal-objective filter off it, and
    // what stops five stalled objectives reading as five billing problems.
    assert.match(advanceReserve, /objective_id: null/);
    assert.match(advanceReserve, /mission_id: null/);
  });

  it("asks once per tick however many objectives hit the wall", () => {
    assert.match(advanceReserve, /!billingAsked/);
    assert.match(ws, /let billingAsked = false;/);
  });

  it("does not ask again while an unanswered one is open", () => {
    // The GUARD, not just the word: a computed `alreadyOpen` that nothing
    // branches on reads exactly like this check and asks their every tick.
    assert.match(advanceReserve, /if \(!alreadyOpen\) \{/);
    assert.match(
      advanceReserve,
      /String\(a\.pattern \|\| ""\) === BILLING_EXHAUSTED_PATTERN/,
      "the dedupe must match on the pattern, like every other escalation here",
    );
  });

  it("stays silent when the reserve ERRORED rather than refused", () => {
    // reserve_mission_run returns no row when the limit is reached; an error is
    // a different fact entirely and proves nothing about their plan.
    assert.match(advanceReserve, /if \(!reserveErr && !billingAsked\)/);
  });

  it("says what errored, when it errored", () => {
    assert.match(advanceReserve, /run reserve errored: \$\{reserveErr\.message\}/);
  });

  it("tells their nothing was lost", () => {
    assert.match(
      advanceReserve,
      /Nothing has failed and nothing was lost/,
      "a stopped company reads as a broken one unless the question says otherwise",
    );
  });
});

describe("a payment question outlives the objective that found the wall", () => {
  const rows = (kind) => [{
    id: "a-1",
    answered: false,
    kind,
    question: "q",
    objective_id: "obj-dead",
    risk: "high",
    options: ["approve", "deny"],
  }];
  const terminal = new Set(["obj-dead"]);

  it("a judgment approval on a cancelled objective is still hidden", () => {
    // The existing rule, unchanged: dead work must not fill their queue.
    const out = judgment.judgmentFromApprovals(rows("judgment"), [], terminal);
    assert.equal(out.items.length, 0, JSON.stringify(out.items));
  });

  it("a payment approval on a cancelled objective is NOT hidden", () => {
    const out = judgment.judgmentFromApprovals(rows("payment"), [], terminal);
    assert.equal(out.items.length, 1, "cancelling an objective does not restore the runs");
    assert.equal(out.items[0].approval_id, "a-1");
  });

  it("the pattern is exported so the minter and the filter cannot drift", () => {
    assert.equal(judgment.BILLING_EXHAUSTED_PATTERN, "billing: runs_exhausted");
  });

  it("payment is still a founder-blocking kind", () => {
    assert.ok(judgment.FOUNDER_BLOCKING_APPROVAL_KINDS.includes("payment"));
  });
});
