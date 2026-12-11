/**
 * Cost & model truth — THE-COMPANY.md §38.
 *
 * Mission card $ and model come from ledger accounting identity, never agent
 * self-report. Missing cost is omitted (or Unknown) — never `$0` fiction.
 *
 * Distinguishing observable:
 *   healthy   no `$` (or `$5.70 · ledger`) when a source is named
 *   broken    `$0` / `$5.70` with no named source, or missing treated as 0
 *
 * Mutation: display a dollar amount without a named source, treat missing as 0,
 * or headline an agent-claimed cost → this file goes red.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const VIEW = join(ROOT, "src/components/os/views/MissionDetailView.jsx");
const EDGE_SRC = join(ROOT, "supabase/functions/_shared/os-brief-edge.ts");

const edge = await import(pathToFileURL(EDGE_SRC).href);

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ""))
    .replace(/^[ \t]*\/\/.*$/gm, "");
}

function loadViewHonesty() {
  const src = readFileSync(VIEW, "utf8");
  const start = src.indexOf("export const LEDGER_COST_SOURCES");
  const end = src.indexOf("export default function MissionDetailView");
  assert.ok(start >= 0 && end > start, "cost honesty helpers missing from MissionDetailView");
  const slice = src.slice(start, end).replace(/^export /gm, "");
  const fn = new Function(
    `${slice}\nreturn { LEDGER_COST_SOURCES, COST_UNKNOWN, fmtMeasuredUsd, missionCostDisplay, costModelLine };`,
  );
  return fn();
}

const src = readFileSync(VIEW, "utf8");
const code = stripComments(src);
const honesty = loadViewHonesty();
const edgeSrc = readFileSync(EDGE_SRC, "utf8");
const edgeCode = stripComments(edgeSrc);

const DOLLAR = /\$\s?-?\d/;

function assertNoUnsourcedDollar(line, label) {
  if (line == null) return;
  if (!DOLLAR.test(line)) return;
  assert.match(line, /\bledger\b|accounting_identity|ParticipantLaunchResult|BudgetConsumed/,
    `${label}: dollar amount without a named ledger source: ${line}`);
}

const OPUS = "claude-opus-4-8[1m]";
const HAIKU = "claude-haiku-4-5-20251001";
const USAGE = { input_tokens: 2, output_tokens: 4 };
const MODEL_USAGE = {
  [HAIKU]: { inputTokens: 441, outputTokens: 13, costUSD: 0.000506 },
  [OPUS]: { inputTokens: 2, outputTokens: 4, costUSD: 0.019935 },
};

describe("view helpers refuse unsourced dollars and missing-as-zero", () => {
  it("missing cost is omitted — never $0, never 0", () => {
    for (const payload of [
      {},
      { cost_usd: null },
      { cost_usd: undefined },
      { cost: 0 },
      { cost_usd: 0 },
      { cost_usd: 0, cost_source: null },
      { cost_usd: 0, cost_source: "" },
    ]) {
      const d = honesty.missionCostDisplay(payload, payload);
      assert.equal(d.costText, null, JSON.stringify(payload));
      assert.notEqual(d.costText, "$0", JSON.stringify(payload));
      assert.notEqual(d.line, "$0", JSON.stringify(payload));
      assert.notEqual(d.line, "0", JSON.stringify(payload));
      assert.equal(d.unknown, true, JSON.stringify(payload));
      assert.equal(d.unknownLabel, "Unknown");
      if (d.line) assert.doesNotMatch(d.line, DOLLAR, JSON.stringify(payload));
    }
  });

  it("a dollar amount without a named source does not render", () => {
    for (const payload of [
      { cost_usd: 5.7 },
      { cost_usd: 5.7, cost_source: "agent" },
      { cost_usd: 5.7, cost_source: "claimed" },
      { cost_usd: 5.7, cost_source: "self-report" },
      { cost_usd: 5.7, cost_source: "derived" },
      { cost: 5.7 },
      { cost: "$5.70" },
    ]) {
      const line = honesty.costModelLine(payload, payload);
      assert.equal(line, null, JSON.stringify(payload));
      assertNoUnsourcedDollar(line, JSON.stringify(payload));
    }
  });

  it("agent-claimed cost is not the headline", () => {
    const claimed = {
      cost: 12.5,
      claimed_cost: 12.5,
      claimed_cost_usd: 12.5,
      agent_cost: 9,
      model: "the-model-i-say-i-am",
      requested_model: HAIKU,
      claimed_model: HAIKU,
    };
    const d = honesty.missionCostDisplay({ mission: claimed }, claimed);
    assert.equal(d.line, null);
    assert.equal(d.costText, null);
    assert.notEqual(d.model, HAIKU);
    assert.notEqual(d.model, "the-model-i-say-i-am");
    if (d.line) {
      assert.doesNotMatch(d.line, /12\.5|\$12/);
      assert.doesNotMatch(d.line, /the-model-i-say-i-am/);
    }
  });

  it("ledger accounting identity is the headline, source labelled", () => {
    const card = {
      cost_usd: 5.7,
      cost_source: "ledger",
      model: OPUS,
      model_source: "accounting_identity",
    };
    const d = honesty.missionCostDisplay(null, card);
    assert.equal(d.costText, "$5.70");
    assert.equal(d.costSource, "ledger");
    assert.equal(d.model, OPUS);
    assert.equal(d.modelSource, "accounting_identity");
    assert.match(d.line, /\$5\.70/);
    assert.match(d.line, /ledger/);
    assert.match(d.line, /accounting_identity/);
    assert.match(d.line, new RegExp(OPUS.replace(/[[\]]/g, "\\$&")));
    assertNoUnsourcedDollar(d.line, "ledger card");
  });

  it("measured $0 with a named ledger source is a real answer, not missing-as-zero", () => {
    const d = honesty.missionCostDisplay(null, { cost_usd: 0, cost_source: "ledger" });
    assert.equal(d.costText, "$0");
    assert.equal(d.costSource, "ledger");
    assert.match(d.line, /\$0/);
    assert.match(d.line, /ledger/);
  });

  it("agent claim beside a ledger measurement does not replace the headline", () => {
    const summary = {
      cost: 99,
      claimed_cost: 99,
      model: HAIKU,
      cost_usd: 0.019935,
      cost_source: "ledger",
      attributed_model: OPUS,
      model_source: "accounting_identity",
    };
    const d = honesty.missionCostDisplay({ mission: { cost: 99, model: HAIKU } }, summary);
    assert.equal(d.costText, "$0.0199");
    assert.equal(d.costSource, "ledger");
    assert.equal(d.model, OPUS);
    assert.doesNotMatch(d.line, /\$99/);
    assert.doesNotMatch(d.line, new RegExp(HAIKU.replace(/[[\]]/g, "\\$&")));
  });
});

describe("MissionDetailView source: no invented $0, agent cost is not the headline", () => {
  it("headline helper requires cost_source / model_source", () => {
    assert.match(src, /missionCostDisplay/);
    assert.match(src, /cost_source/);
    assert.match(src, /model_source/);
    assert.match(src, /LEDGER_COST_SOURCES/);
    assert.match(code, /costModelLine\(detail, m\)/);
  });

  it("does not treat missing cost as 0", () => {
    assert.doesNotMatch(code, /cost_usd\s*\?\?\s*0/);
    assert.doesNotMatch(code, /cost\s*\?\?\s*0/);
    assert.doesNotMatch(code, /costRaw\s*\?\?\s*0/);
    assert.doesNotMatch(code, /asMeasuredUsd\([^)]*\)\s*\|\|\s*0/);
  });

  it("does not headline mission.cost / claimed_cost", () => {
    assert.doesNotMatch(code, /mission\.cost\b/);
    assert.doesNotMatch(code, /summary\?\.cost\b/);
    assert.doesNotMatch(code, /claimed_cost/);
    assert.doesNotMatch(code, /agent_cost/);
    assert.match(code, /card\.cost_usd/);
  });

  it("mutation: a dollar without a named source is red", () => {
    assert.match("$5.70 with no source", DOLLAR);
    assert.doesNotMatch("Unknown", DOLLAR);
    const planted = honesty.costModelLine(null, { cost_usd: 4.2 });
    assert.equal(planted, null, "unsourced $4.20 must not render");
    assertNoUnsourcedDollar(planted, "planted unsourced");
  });
});

describe("os-brief-edge mission_cards — ledger identity, never agent self-report", () => {
  it("exports the cost truth helpers", () => {
    assert.equal(typeof edge.missionCostTruth, "function");
    assert.equal(typeof edge.attributedModelFromAccounting, "function");
    assert.equal(typeof edge.isLedgerCostSource, "function");
    assert.equal(edge.LEDGER_COST_SOURCE, "ledger");
    assert.equal(edge.ACCOUNTING_IDENTITY_SOURCE, "accounting_identity");
  });

  it("missing cost on a mission card is null — never 0", () => {
    const snap = edge.buildOsBriefSnapshot({
      missions: [{ id: "m1", goal: "Ship", status: "completed" }],
    });
    const card = snap.mission_cards[0];
    assert.equal(card.cost_usd, null);
    assert.equal(card.cost_source, null);
    assert.notEqual(card.cost_usd, 0);
    assert.equal(card.model, null);
    assert.equal(card.model_source, null);
  });

  it("agent-claimed cost/model never become the card headline", () => {
    const snap = edge.buildOsBriefSnapshot({
      missions: [{
        id: "m1",
        status: "completed",
        cost: 12.5,
        claimed_cost: 12.5,
        claimed_cost_usd: 12.5,
        agent_cost: 9,
        cost_usd: 12.5,
        model: HAIKU,
        requested_model: HAIKU,
        claimed_model: HAIKU,
      }],
    });
    const card = snap.mission_cards[0];
    assert.equal(card.cost_usd, null, "unsourced cost_usd is agent-shaped, not ledger");
    assert.equal(card.cost_source, null);
    assert.notEqual(card.cost_usd, 12.5);
    assert.notEqual(card.model, HAIKU);
    assert.equal(card.model, null);
  });

  it("ledger cost_usd + source is stamped; measured 0 is 0 not omitted-as-fiction", () => {
    const snap = edge.buildOsBriefSnapshot({
      missions: [{
        id: "m1",
        cost_usd: 0,
        cost_source: "ledger",
        attributed_model: OPUS,
        model_source: "accounting_identity",
      }],
    });
    const card = snap.mission_cards[0];
    assert.equal(card.cost_usd, 0);
    assert.equal(card.cost_source, "ledger");
    assert.equal(card.model, OPUS);
    assert.equal(card.model_source, "accounting_identity");
  });

  it("accounting nest: cost and in/out identity outrank requested_model", () => {
    const truth = edge.missionCostTruth({
      requested_model: HAIKU,
      model: HAIKU,
      cost: 99,
      accounting: {
        costUsd: 0.019935,
        modelUsage: MODEL_USAGE,
        usage: USAGE,
      },
    });
    assert.equal(truth.cost_usd, 0.019935);
    assert.equal(truth.cost_source, "accounting_identity");
    assert.equal(truth.model, OPUS);
    assert.equal(truth.model_source, "accounting_identity");
    assert.notEqual(truth.model, HAIKU);
    assert.notEqual(truth.cost_usd, 99);
  });

  it("in/out identity: helper that spent more output tokens is not the model", () => {
    const named = edge.attributedModelFromAccounting(MODEL_USAGE, USAGE);
    assert.equal(named, OPUS);
    assert.notEqual(named, HAIKU);
  });

  it("two matching table entries are not a guess — omit the model", () => {
    const named = edge.attributedModelFromAccounting({
      a: { inputTokens: 2, outputTokens: 4 },
      b: { inputTokens: 2, outputTokens: 4 },
    }, USAGE);
    assert.equal(named, null);
  });

  it("mission_cards from buildOsBriefSnapshot carry ledger accounting, not claims", () => {
    const snap = edge.buildOsBriefSnapshot({
      missions: [{
        id: "m2",
        claimed_cost: 50,
        requested_model: HAIKU,
        ledger: { costUsd: 7.1516, model: OPUS },
      }],
    });
    const card = snap.mission_cards[0];
    assert.equal(card.cost_usd, 7.1516);
    assert.equal(card.cost_source, "ledger");
    assert.equal(card.model, OPUS);
    assert.equal(card.model_source, "ledger");
    assert.notEqual(card.cost_usd, 50);
    assert.notEqual(card.model, HAIKU);
  });

  it("producer does not default missing cost to 0", () => {
    assert.doesNotMatch(edgeCode, /cost_usd:\s*0/);
    assert.doesNotMatch(edgeCode, /costUsd\s*\?\?\s*0/);
    assert.match(edgeSrc, /missionCostTruth/);
    assert.match(edgeCode, /cost_usd: cost\.cost_usd/);
    assert.match(edgeCode, /cost_source: cost\.cost_source/);
    assert.match(edgeCode, /model_source: cost\.model_source/);
  });
});

describe("display a dollar amount without a named source is red", () => {
  it("every rendered dollar from the helper names a ledger source", () => {
    const samples = [
      honesty.costModelLine(null, {}),
      honesty.costModelLine(null, { cost_usd: 1 }),
      honesty.costModelLine(null, { cost: 1 }),
      honesty.costModelLine(null, { cost_usd: 1, cost_source: "ledger" }),
      honesty.costModelLine({ mission: { cost_usd: 3.2, cost_source: "agent" } }, {}),
      honesty.costModelLine(null, {
        cost_usd: 7.1516,
        cost_source: "ParticipantLaunchResult",
        model: OPUS,
        model_source: "accounting_identity",
      }),
    ];
    for (const line of samples) {
      assertNoUnsourcedDollar(line, String(line));
    }
    assert.equal(samples[0], null);
    assert.equal(samples[1], null);
    assert.equal(samples[2], null);
    assert.match(samples[3], /\$1/);
    assert.match(samples[3], /ledger/);
    assert.equal(samples[4], null);
    assert.match(samples[5], /\$7\.1516|\$7\.15/);
    assert.match(samples[5], /ParticipantLaunchResult/);
  });
});

describe("OS.runtime feeds mission_cards into MissionDetailView", () => {
  it("missionSummary prefers snapshot.mission_cards over raw missions", () => {
    const os = readFileSync(join(ROOT, "src/pages/OS.runtime.jsx"), "utf8");
    assert.match(os, /snapshot\?\.mission_cards/);
    assert.match(os, /const missionSummary = useMemo/);
  });
});
