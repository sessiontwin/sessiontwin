/**
 * A NETWORK BLIP TOLD THEM THE USER HAD RUN OUT OF RUNS.
 *
 * The advance reserve branch is careful, and says so at length: it raises the
 * workspace-level BILLING_EXHAUSTED approval only under
 *
 *     if (!reserveErr && !billingAsked)
 *
 * with the reason written out beside it — *"An RPC error is UNKNOWN — the limit
 * may be nowhere near — and billing their attention for a network blip is its own
 * kind of noise."* It also records the distinction in the block it pushes:
 * `why: reserveErr ? "run reserve errored: …" : "run reserve refused"`.
 *
 * Then the same tick calls `judgmentsFromBlocked(blocked)`, which keys ONLY on
 * `missing` and maps "billing capacity" through FOUNDER_MUST_ACT into an
 * approvals row of kind "payment" reading
 *
 *     "This outcome needs a run and the plan has none left.
 *      Nothing was started and nothing was charged."
 *
 * It never sees `reserveErr`. So the UNKNOWN guard one layer down was defeated
 * one layer up, and a statement timeout or an undeployed RPC put a payment
 * decision in their Needs You queue asserting a billing fact nobody established.
 *
 * THE SECOND HALF, on a genuine refusal: the handler's own comment states the
 * rule — the billing question is raised "workspace-level with objective_id
 * null, because running out of runs is a fact about the company and not about
 * the objective that happened to discover it. (Attaching it to the objective
 * would also let judgment.ts's terminal-objective filter hide it the moment
 * that objective ends.)" `judgmentsFromBlocked` produced one payment judgment
 * PER blocked objective on top of it, each attached to an objective — so N
 * objectives blocked by one billing fact asked their N + 1 times, in the exact
 * shape the comment forbids, and N of them could vanish when their objectives
 * ended.
 *
 * So "billing capacity" is not a per-objective judgment at all. The block still
 * travels to whoever called advance, with the error text intact.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SUPA = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(SUPA, rel), "utf8");
const abj = await import(pathToFileURL(join(SUPA, "functions/_shared/advance-blocked-judgment.ts")).href);

const WORKSPACE = read("functions/workspace/index.ts");

const billingBlock = (objective_id, why) => ({
  objective_id,
  missing: "billing capacity",
  why,
  do: "Founder plan should be unlimited — check workspaces.plan",
});

const ERRORED = billingBlock("obj-1", "run reserve errored: statement timeout");
const REFUSED = billingBlock("obj-2", "run reserve refused");

describe("PREMISE — the handler already treats an error as UNKNOWN", () => {
  it("the workspace-level approval is raised only when the reserve REFUSED", () => {
    assert.match(WORKSPACE, /if \(!reserveErr && !billingAsked\)/);
  });

  it("and the distinction is recorded in the block it pushes", () => {
    assert.match(
      WORKSPACE,
      /why: reserveErr \? `run reserve errored: \$\{reserveErr\.message\}` : "run reserve refused"/,
    );
  });

  it("the workspace-level question is workspace-level, with no objective", () => {
    const at = WORKSPACE.indexOf("BILLING_EXHAUSTED_PATTERN,\n                  raised_by");
    assert.ok(at > 0, "HARNESS: the billing approval insert was not found");
    const insert = WORKSPACE.slice(Math.max(0, at - 900), at);
    assert.match(insert, /objective_id: null/);
    assert.match(insert, /kind: "payment"/);
  });
});

describe("THE DEFECT — an RPC error asked them a payment question", () => {
  it("an errored reserve raises no judgment at all", () => {
    const out = abj.judgmentsFromBlocked([ERRORED]);
    const payment = out.filter((j) => j.kind === "payment");
    assert.deepEqual(
      payment,
      [],
      "a statement timeout told them the plan has none left — a fact nobody established",
    );
  });

  it("nor does a refused one, because that question is workspace-level", () => {
    const out = abj.judgmentsFromBlocked([REFUSED]);
    assert.deepEqual(out.filter((j) => j.kind === "payment"), []);
  });

  it("so N objectives blocked by one billing fact ask their once, not N + 1 times", () => {
    const many = ["a", "b", "c", "d"].map((id) => billingBlock(`obj-${id}`, "run reserve refused"));
    assert.equal(abj.judgmentsFromBlocked(many).length, 0);
  });

  it("and no payment judgment is ever attached to an objective", () => {
    // The one that could be hidden by judgment.ts's terminal-objective filter
    // the moment that objective ends — the failure mode the handler's own
    // comment names.
    for (const b of [ERRORED, REFUSED]) {
      for (const j of abj.judgmentsFromBlocked([b])) {
        assert.notEqual(j.kind, "payment", JSON.stringify(j));
      }
    }
  });
});

describe("every other block still reaches them, unchanged", () => {
  const cases = [
    ["staffed employee", "judgment"],
    ["founder-available executor", "judgment"],
    ["registered repo", "judgment"],
  ];
  for (const [missing, kind] of cases) {
    it(`${missing} still raises a ${kind}`, () => {
      const [j] = abj.judgmentsFromBlocked([{ objective_id: "o1", missing, why: "because", do: "do it" }]);
      assert.ok(j, `${missing} stopped raising anything`);
      assert.equal(j.kind, kind);
      assert.equal(j.objective_id, "o1");
      assert.ok(j.question.length > 20);
    });
  }

  it("a malformed done_when still asks them to rewrite it", () => {
    const [j] = abj.judgmentsFromBlocked([
      { objective_id: "o1", missing: "plan step done_when", why: "when it feels right", do: "fix" },
    ]);
    assert.ok(j);
    assert.match(j.question, /not something this company knows how to check/);
  });

  it("still at most one judgment per objective", () => {
    const out = abj.judgmentsFromBlocked([
      { objective_id: "o1", missing: "staffed employee", why: "x", do: "y" },
      { objective_id: "o1", missing: "registered repo", why: "x", do: "y" },
    ]);
    assert.equal(out.length, 1);
  });

  it("and an entry with no objective is still dropped", () => {
    assert.deepEqual(abj.judgmentsFromBlocked([{ missing: "staffed employee", why: "x", do: "y" }]), []);
  });
});

describe("the vocabulary keeps the entry, so the block itself stays legible", () => {
  it("FOUNDER_MUST_ACT still describes billing capacity", () => {
    const src = read("functions/_shared/advance-blocked-judgment.ts");
    assert.match(src, /"billing capacity": \{/, "the block string lost its description");
    assert.match(src, /kind: "payment"/);
  });

  it("and the advance handler still records the block for its caller", () => {
    const at = WORKSPACE.indexOf('missing: "billing capacity"', WORKSPACE.indexOf("reserve_mission_run", WORKSPACE.indexOf("ADVANCE_ENQUEUE_CAP")));
    assert.ok(at > 0, "the advance tick stopped reporting a billing block at all");
  });
});
