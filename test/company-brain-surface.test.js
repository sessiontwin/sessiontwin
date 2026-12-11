/**
 * WHAT THE FOUNDER IS SHOWN OF THE BRAIN — and what the user is not.
 *
 * Two rules, and both are §38 in the management layer:
 *
 *   1. NO FABRICATED METRIC. Founder attention per verified outcome is the
 *      number this whole layer is judged by, and it is the easiest thing on the
 *      page to fake — a company that has achieved nothing has no ratio, and
 *      `0.00` would read as an excellent score. UNKNOWN is the honest word and
 *      the panel must use it.
 *
 *   2. NO NARRATED REASONING. The directive is explicit: expose decision
 *      summaries, rationale, evidence and uncertainty; do not expose hidden
 *      chain-of-thought. So `options` and `context` must not reach the surface
 *      even though they are on the row — narrated reasoning reads as insight
 *      whether or not any occurred.
 *
 * And one product rule: this panel asks for nothing. Every "needs you" in this
 * product comes from `buildJudgmentQueue` (§17), and a second count here would
 * grow the exact number §11 says the layer exists to shrink.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildBrainPanel,
  DECISION_LABEL,
  NO_BOTTLENECK_NAMED,
} from "../src/lib/company-brain-presentation.js";
import { brainView, BRAIN_DECISION_VALUES } from "../base44/shared/company-brain.js";
import { UNKNOWN } from "../src/lib/honest-display.js";

const HERE = dirname(fileURLToPath(import.meta.url));

const WORKSPACE = { id: "ws-1", owner_email: "founder@example.com", cli_token_hash: "hash" };

const snapshot = (over = {}) => ({
  agents: [],
  environments: [],
  missions: [],
  memory: [],
  judgment: { count: 0, items: [] },
  objectives: [],
  ...over,
});

describe("the panel renders nothing rather than an empty pane", () => {
  it("a snapshot with no Brain section produces no view", () => {
    assert.equal(buildBrainPanel(null), null);
    assert.equal(buildBrainPanel(undefined), null);
    assert.equal(buildBrainPanel("brain"), null);
  });
});

describe("the metric refuses to look like a score it has not earned", () => {
  it("a company with nothing verified shows UNKNOWN, not 0.00", () => {
    const view = buildBrainPanel(brainView({ snapshot: snapshot(), workspace: WORKSPACE }));
    assert.equal(view.attention.known, false);
    assert.equal(view.attention.value, UNKNOWN);
    assert.match(view.attention.detail, /no attention-per-success to state/);
  });

  it("a company with one verified outcome shows the ratio AND both counts", () => {
    // The ratio alone would hide that "1.00" can mean one decision over one
    // outcome, which is a company with almost no history rather than a stable
    // measurement.
    const view = buildBrainPanel(brainView({
      snapshot: snapshot({
        objectives: [{
          id: "o1",
          status: "achieved",
          statement: "Ship it",
          evidence: [{ type: "verdict", id: "v1" }],
          plan: [],
        }],
      }),
      workspace: WORKSPACE,
      approvals: [{ id: "a1", answered: true, answered_by: "human" }],
    }));
    assert.equal(view.attention.known, true);
    assert.equal(view.attention.value, "1.00");
    assert.match(view.attention.detail, /1 decision\(s\) across 1 verified outcome\(s\)/);
  });
});

describe("an unknown bottleneck is said in words", () => {
  it("a company whose rows name none says so instead of naming one", () => {
    const view = buildBrainPanel(brainView({
      snapshot: snapshot({
        agents: [{ id: "a", executor_uri: "cli://claude-code" }],
        objectives: [{ id: "o1", statement: "x", target: "y", status: "executing", plan: [] }],
      }),
      workspace: WORKSPACE,
    }));
    assert.equal(view.bottleneck.known, false);
    assert.equal(view.bottleneck.label, NO_BOTTLENECK_NAMED);
    assert.match(view.bottleneck.why, /not proof there is none/);
  });

  it("and when one IS named, every other candidate is listed beside it", () => {
    const view = buildBrainPanel(brainView({
      snapshot: snapshot(),
      workspace: { ...WORKSPACE, cli_token_hash: null },
    }));
    assert.equal(view.bottleneck.known, true);
    assert.equal(view.bottleneck.label, "No machine is linked");
    assert.ok(view.bottleneck.also.length > 0, "one cause was shown as if it were the only one");
  });
});

describe("decisions are summarised, never narrated", () => {
  const deliberations = [{
    objective_id: "obj-grow",
    decision: "founder_judgment_required",
    why: "This is a direction, not an outcome.",
    unknowns: ["no target is recorded"],
    challenges: [
      { question: "information_is_missing", verdict: "broken", detail: "1 unknown was named" },
      { question: "is_there_a_simpler_approach", verdict: "held", detail: "nothing simpler" },
    ],
    citations: [{ type: "objective", id: "obj-grow" }],
    /* On the row and deliberately not on the surface. */
    options: [{ option: "start it anyway", chosen: false }],
    context: ["the company has two employees"],
  }];

  const view = buildBrainPanel(brainView({
    snapshot: snapshot(),
    workspace: WORKSPACE,
    deliberations,
  }));

  it("carries the decision, the reason and the unknowns", () => {
    const d = view.decisions[0];
    assert.equal(d.label, DECISION_LABEL.founder_judgment_required);
    assert.equal(d.acting, false);
    assert.equal(d.why, "This is a direction, not an outcome.");
    assert.deepEqual(d.unknowns, ["no target is recorded"]);
  });

  it("shows only the self-challenges that did NOT hold", () => {
    // "Seven checks passed" is a reassurance, and reassurance is the one thing
    // a layer like this must not sell.
    const d = view.decisions[0];
    assert.equal(d.weakest_points.length, 1);
    assert.equal(d.weakest_points[0].question, "information_is_missing");
  });

  it("does NOT carry the intermediate reasoning", () => {
    const d = view.decisions[0];
    assert.equal(d.options, undefined);
    assert.equal(d.context, undefined);
    assert.equal(d.challenges, undefined);
    // Nor does the snapshot-level view it was built from.
    const raw = brainView({ snapshot: snapshot(), workspace: WORKSPACE, deliberations });
    assert.equal(raw.decisions[0].options, undefined);
    assert.equal(raw.decisions[0].context, undefined);
  });

  it("every decision in the vocabulary has a founder-facing label", () => {
    for (const value of BRAIN_DECISION_VALUES) {
      assert.ok(DECISION_LABEL[value], `${value} would reach the founder as its own token`);
    }
  });
});

describe("the panel asks for nothing", () => {
  const SOURCE = readFileSync(join(HERE, "..", "src", "components", "os", "CompanyBrainPanel.jsx"), "utf8");

  it("renders no button and no click handler", () => {
    // Everything the founder must ACT on reaches them through the one judgment
    // queue. A panel that grew an action would be a second place to be needed.
    assert.ok(!/<button/.test(SOURCE), "the Brain panel offers an action");
    assert.ok(!/onClick/.test(SOURCE), "the Brain panel is clickable");
  });

  it("carries no 'needs you' count of its own", () => {
    assert.ok(!/needsYou|needs_you/.test(SOURCE), "the Brain panel invented a second needs-you count");
    assert.ok(!/pill danger/.test(SOURCE), "the Brain panel raised an alarm");
  });
});
