// Money is the fifth thing a mission spends and the first one it could lie
// about with a straight face.
//
// `test/attack/a-token-count-nobody-measured-is-not-zero.test.js` closed this
// hole for TOKENS. Money kept it, one level down, and the mechanism that closed
// it for tokens is the mechanism that reopened it for money:
//
//     supervise.js      a launch reported tokens and no cost
//                       → BudgetConsumed { usd: null, tokens: {…} }
//     state.js          spendUsd += 0   AND   costReports++
//     budget.js         costIsReported() counts ARRIVALS, not MEASUREMENTS
//     every surface     $0/200 · SPEND: $0 · spend_usd: 0
//
// Nobody measured a cent and three surfaces said zero. The repository already
// knew: the measuring participant wrapper under `bin/` refuses to report
// without a cost precisely because "`cost --usd 0` would increment costReports
// and turn 'nothing reporting cost' into a lying $0". The mechanism was built
// there and wired backwards in the newer path — this repository's one defect
// class, on the file that names it.
//
// THE DISTINGUISHING OBSERVABLE (rule 4), stated once for the whole file:
//
//     healthy   $—     the mission says nobody measured
//     broken    $0     the mission says it was free
//
// Those two strings cannot be confused, they appear on every money surface, and
// a mission that shows the second one has a $200 ceiling that `0 >= 200` can
// never trip. Every test below asserts BOTH halves of a pair — a measured run
// that must show a number and an unmeasured run that must not — because a test
// that only asserts an absence passes hardest when nothing ran at all (rule 5).
//
// HOW TO RUN THIS FILE. The supervised blocks launch a real child process, so
// they are subject to participant isolation. `npm test` sets
// `STWIN_ALLOW_SAME_UID_PARTICIPANT=1`; a bare `node --test` on this file does
// not, and the launch is REFUSED with `code: PARTICIPANT_ISOLATION`. That
// refusal is the isolation guard working, not a failure of this file — see
// `harness()` below, which says so rather than letting it read as a defect in
// the meter.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync, mkdirSync, cpSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { ran } from "../helpers/spawn.js";
import { scratch } from "../helpers/scratch.js";

import { Log } from "../../src/log.js";
import { fold, usdMeasurement } from "../../src/state.js";
import {
  declareBudget, check, consumed, fmt, fmtUsd, fmtSpend,
  costIsReported, costState, unenforceable,
} from "../../src/budget.js";
import { compileBrief } from "../../src/brief.js";
import { compileReportSnapshot } from "../../src/report-snapshot.js";
import { tokensFrom, attributedModel, parseAgentResult } from "../../src/observe.js";
import { Supervisor } from "../../src/supervise.js";
import { ParticipantRegistry } from "../../src/participant.js";
import { transition } from "../../src/lifecycle.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");

// ───────────────────────────────────────────────────────── the fold ──

const ev = (type, payload) => ({ type, payload, ts: new Date().toISOString() });
const missionWith = (...costs) =>
  fold([ev("MissionCreated", {
    id: "m", goal: "spend something", contract: { outcomes: [] }, policy: {},
    budget: declareBudget({ usd: 200 }),
  }), ...costs.map((c) => ev("BudgetConsumed", c))]);

// The exact payload `src/supervise.js:726` writes when a launch reported tokens
// and no money. Not invented for this test — copied from the producer.
const TOKENS_ONLY = { usd: null, tokens: { input: 2, output: 4, cachedInput: 7 }, note: "agent launch 1" };
const MEASURED = { usd: 2, tokens: { input: 2, output: 4, cachedInput: 7 }, note: "agent launch 1" };

describe("a cost nobody measured is not zero — at the fold", () => {
  test("a tokens-only report is an ARRIVAL, and is not a MEASUREMENT", () => {
    const s = missionWith(TOKENS_ONLY);

    // The arrival is still recorded. `test/tokens.test.js` pins this and it is
    // right: a report reached the ledger, and that is a fact about the mission
    // whatever it carried. The defect was never that arrivals are counted — it
    // was that the money surfaces read the arrival counter.
    assert.equal(s.costReports, 1, "the arrival must still be recorded");
    assert.equal(s.costMeasured, 0, "a `usd: null` report was counted as a measurement");
    assert.equal(s.costUnavailable, 1, "the unmeasured report must be countable, not merely absent");
    assert.equal(s.spendUsd, 0, "an unmeasured report must add nothing to the sum");

    // …and the tokens in the same report ARE measured. This is what makes the
    // case sharp: the launch was observed, it was not silent, and the money is
    // still unknown.
    assert.equal(s.tokenReports, 1, "harness failure: the tokens in this report are supposed to be measured");

    assert.equal(costState(s), "unavailable");
    assert.equal(costIsReported(s), false,
      "one tokens-only launch turned `nothing reporting cost` into a measured mission");
  });

  test("a measured report is measured — the healthy half of the pair", () => {
    const s = missionWith(MEASURED);
    assert.equal(s.costMeasured, 1);
    assert.equal(s.costUnavailable, 0);
    assert.equal(s.spendUsd, 2);
    assert.equal(costState(s), "measured");
    assert.equal(costIsReported(s), true);
  });

  test("measured beside unmeasured keeps the sum clean and confesses the rest", () => {
    const s = missionWith(MEASURED, TOKENS_ONLY);
    assert.equal(s.spendUsd, 2, "an unmeasured report contaminated the measured sum");
    assert.equal(s.costMeasured, 1);
    assert.equal(s.costUnavailable, 1);
    assert.equal(s.costReports, 2);
    assert.match(fmt(s), /\(\+1 unmeasured\)/,
      "a partially measured mission must confess the remainder, as tokens already do");
  });

  test("the three states are derived from the value, never declared beside it", () => {
    // A `{usd: 5, usdState: "unavailable"}` record disagrees with itself and no
    // reader can tell which half is the lie. Presence and shape IS the state.
    assert.deepEqual(usdMeasurement({ usd: 5 }), { state: "measured", usd: 5 });
    assert.deepEqual(usdMeasurement({ usd: 0 }), { state: "measured", usd: 0 });
    assert.deepEqual(usdMeasurement({ usd: null, usdEstimated: 3.5 }), { state: "estimated", usd: 3.5 });
    for (const p of [{}, { usd: null }, { usd: NaN }, { usd: "5" }, { usd: -1 }, { usd: Infinity }, null]) {
      assert.equal(usdMeasurement(p).state, "unavailable",
        `${JSON.stringify(p)} was read as a cost measurement`);
    }
  });

  test("an estimate is carried, summed apart, and never impersonates a measurement", () => {
    const s = missionWith({ usd: null, usdEstimated: 3.5 });
    assert.equal(s.spendUsd, 0, "an estimate reached the measured sum");
    assert.equal(s.spendUsdEstimated, 3.5);
    assert.equal(s.costEstimated, 1);
    assert.equal(costState(s), "estimated");
    assert.equal(costIsReported(s), false, "an estimate must not read as a measurement");
    assert.match(fmt(s), /~\$3\.50\/200 \(estimated, nothing measured\)/);
    assert.equal(compileReportSnapshot([
      ev("MissionCreated", { id: "m", goal: "g", contract: { outcomes: [] }, policy: {}, budget: declareBudget() }),
      ev("BudgetConsumed", { usd: null, usdEstimated: 3.5 }),
    ]).spend_usd, null, "an estimate was published as a measured spend");
  });

  test("a state written before these counters existed falls back, it does not read as zero", () => {
    // Unknown is not zero — this repository's most-repeated lesson. An old
    // snapshot or a hand-built fixture carries `costReports` and nothing else,
    // and must keep behaving exactly as it did when it was written.
    assert.equal(costState({ costReports: 1 }), "measured");
    assert.equal(costState({ costReports: 0 }), "unavailable");
    assert.equal(costState({}), "unavailable");
    // …while anything `fold()` produced always carries a real number, so the
    // fold governs and the fallback can never override it.
    assert.equal(typeof missionWith(TOKENS_ONLY).costMeasured, "number");
  });
});

// ─────────────────────────────────────────────────── every display ──

describe("a cost nobody measured is not zero — on every surface a human or a model reads", () => {
  // Rule 6: F1 existed because a unit test covered the fold and nothing covered
  // what the founder reads. Three surfaces, one pair of runs, asserted side by
  // side so the difference is the assertion.
  const blind = missionWith(TOKENS_ONLY);
  const seeing = missionWith(MEASURED);
  const evs = (...c) => [ev("MissionCreated", {
    id: "m", goal: "spend something", contract: { outcomes: [] }, policy: {}, budget: declareBudget({ usd: 200 }),
  }), ...c.map((x) => ev("BudgetConsumed", x))];

  test("the status budget line", () => {
    assert.match(fmt(blind), /\$—\/200 \(nothing reporting cost\)/);
    assert.doesNotMatch(fmt(blind), /\$0\//,
      "`$0/200` for a mission nobody metered is the exact lie this dimension exists to prevent");
    assert.match(fmt(seeing), /\$2\/200/,
      "harness failure: the measured half must show a number, or the assertion above is vacuous");
  });

  test("the brief — the document a model reads with no human watching", () => {
    const dark = compileBrief(evs(TOKENS_ONLY));
    const lit = compileBrief(evs(MEASURED));
    assert.match(dark, /SPEND: \$—/);
    assert.doesNotMatch(dark, /SPEND: \$0/,
      "the brief told an unattended model the mission was free");
    assert.match(lit, /SPEND: \$2/,
      "harness failure: the measured half must show a number");
  });

  test("the morning report snapshot", () => {
    const dark = compileReportSnapshot(evs(TOKENS_ONLY));
    const lit = compileReportSnapshot(evs(MEASURED));
    assert.equal(dark.spend_usd, null, "spend_usd: 0 for an unmetered mission is the dashboard lie");
    assert.equal(dark.spend_usd_state, "unavailable");
    assert.equal(dark.cost_reports, 1, "the arrival is still published");
    assert.equal(dark.cost_measured, 0);
    assert.equal(dark.cost_unavailable, 1);
    assert.equal(lit.spend_usd, 2, "harness failure: the measured half must publish a number");
    assert.equal(lit.spend_usd_state, "measured");
  });

  test("a consumer holding `null` can tell 'nobody reported' from 'reports carried no money'", () => {
    // Two different findings about a mission, and `spend_usd: null` alone
    // collapses them. The counters beside it are what separate them.
    const nobody = compileReportSnapshot(evs());
    const arrived = compileReportSnapshot(evs(TOKENS_ONLY));
    assert.equal(nobody.spend_usd, null);
    assert.equal(arrived.spend_usd, null);
    assert.notDeepEqual(
      [nobody.cost_reports, nobody.cost_unavailable],
      [arrived.cost_reports, arrived.cost_unavailable],
      "two different findings produced identical JSON — the snapshot cannot tell them apart");
  });
});

// ──────────────────────────────────── a declared cap nothing can enforce ──

describe("an unenforceable cap is visible rather than silent", () => {
  // `c.usd >= b.usd` is `0 >= 200` forever for four of the five built-in
  // adapters, because only `claude-code` declares `result: "claude-json"` and
  // cost is read from a declared result format or not at all. That is CLAUDE.md
  // rule 11's shape exactly — the check has not failed, it has ceased to exist.
  //
  // The chosen answer is NOT to refuse: hard-blocking would end every `script`,
  // `codex`, `gemini-cli` and `cursor` mission, and this runtime's own law is
  // that a participant which reports nothing is a legal participant whose
  // mission honestly SAYS so. So the cap stays permissive and stops being
  // silent — named, per dimension, on the check and on every surface.
  test("the budget check names the dimension it cannot enforce", () => {
    const blind = missionWith(TOKENS_ONLY);
    blind.startedAt = new Date().toISOString();
    const r = check(blind);
    assert.equal(r.affordable, true, "an unmeasured dimension must not refuse the mission");
    assert.ok(r.unenforceable.includes("usd"),
      "the check permitted on a dimension nothing measured and said nothing about it");
  });

  test("a measured dimension is enforceable again — the flag is a measurement, not a mood", () => {
    const seeing = missionWith(MEASURED);
    seeing.startedAt = new Date().toISOString();
    assert.ok(!check(seeing).unenforceable.includes("usd"),
      "a measured mission was still reported as unenforceable");
    // Both dimensions measured ⇒ nothing unenforceable at all.
    assert.deepEqual(unenforceable(seeing), []);
  });

  test("the brief tells the participant which cap is decorative, and how to fix it", () => {
    const evs = (...c) => [ev("MissionCreated", {
      id: "m", goal: "g", contract: { outcomes: [] }, policy: {}, budget: declareBudget({ usd: 200 }),
    }), ...c.map((x) => ev("BudgetConsumed", x))];
    const dark = compileBrief(evs(TOKENS_ONLY));
    assert.match(dark, /UNENFORCEABLE: usd/,
      "the one document a participant is guaranteed to read did not mention that the money cap cannot refuse anything");
    assert.match(dark, /stwin cost --usd/, "the refusal must name the way out (rule: a refusal names its exit)");
    assert.doesNotMatch(compileBrief(evs(MEASURED)), /UNENFORCEABLE: usd/,
      "harness failure: a measured mission must NOT carry the warning, or it is wallpaper");
  });

  test("the snapshot publishes it, so a morning report cannot show a gate nobody could trip", () => {
    const evs = (...c) => [ev("MissionCreated", {
      id: "m", goal: "g", contract: { outcomes: [] }, policy: {}, budget: declareBudget({ usd: 200 }),
    }), ...c.map((x) => ev("BudgetConsumed", x))];
    assert.deepEqual(compileReportSnapshot(evs(TOKENS_ONLY)).budget_unenforceable, ["usd"]);
    assert.deepEqual(compileReportSnapshot(evs(MEASURED)).budget_unenforceable, []);
  });
});

// ────────────────────────────────────────────── cache creation tokens ──

describe("a billed token nobody counted is not a free one", () => {
  test("cache creation is an input token — 50,000 of them used to vanish", () => {
    // THE DISTINGUISHING OBSERVABLE: 50,100 vs 100. The broken meter reported
    // `{input: 100, …}` for a launch that was billed for 50,100 input tokens.
    assert.deepEqual(
      tokensFrom({ input_tokens: 100, output_tokens: 10, cache_creation_input_tokens: 50_000, cache_read_input_tokens: 900 }),
      { input: 50_100, output: 10, cachedInput: 900 });
  });

  test("the two meters in this repository agree on what an input token is", () => {
    // The wrapper under `bin/` computes `input_tokens + cache_creation_input_tokens`.
    // Read from the file rather than restated here, so the day someone changes
    // one meter this goes red instead of the ledger going quietly wrong.
    const wrapper = readFileSync(join(ROOT, "bin", "participant-claude.mjs"), "utf8");
    assert.match(wrapper, /input_tokens \+ created|input_tokens \+ \(?count\(u\.cache_creation/,
      "harness failure: the wrapper no longer folds cache creation into input, so this comparison is meaningless");
    const u = { input_tokens: 1000, output_tokens: 300, cache_creation_input_tokens: 200, cache_read_input_tokens: 4000 };
    assert.equal(tokensFrom(u).input, u.input_tokens + u.cache_creation_input_tokens,
      "the runtime meter and the participant meter disagree about what an input token IS");
  });

  test("an absent cache field is the documented zero; a present unreadable one is unmeasured", () => {
    // `x ?? 0` cannot tell those apart, and not telling them apart is how the
    // 50,000 disappeared without anything going red.
    assert.deepEqual(tokensFrom({ input_tokens: 5, output_tokens: 7 }), { input: 5, output: 7, cachedInput: 0 });
    for (const bad of ["50000", NaN, -1, {}, Infinity]) {
      assert.equal(tokensFrom({ input_tokens: 5, output_tokens: 7, cache_creation_input_tokens: bad }), null,
        `cache_creation_input_tokens: ${String(bad)} was silently read as zero`);
      assert.equal(tokensFrom({ input_tokens: 5, output_tokens: 7, cache_read_input_tokens: bad }), null,
        `cache_read_input_tokens: ${String(bad)} was silently read as zero`);
    }
  });

  test("cache creation counts against the token ceiling", () => {
    // The question the design decision had to answer: does `consumed()` enforce
    // them? It does, because they are inside `input` — and a ceiling that
    // ignored the largest component of a long run is a ceiling the biggest
    // spender walks straight through.
    const s = missionWith({ usd: 1, tokens: tokensFrom({
      input_tokens: 100, output_tokens: 10, cache_creation_input_tokens: 50_000,
    }) });
    s.startedAt = new Date().toISOString();
    s.budget = declareBudget({ usd: 200, tokens: 50_000 });
    assert.equal(consumed(s).tokens, 50_110);
    const r = check(s);
    assert.equal(r.affordable, false, "a launch billed for 50,110 tokens slipped under a 50,000 ceiling");
    assert.match(r.exhausted.join(" · "), /tokens 50,110\/50,000/);

    // The contrast that makes it a difference rather than an absence: the same
    // launch WITHOUT the cache-creation block is comfortably under.
    const light = missionWith({ usd: 1, tokens: tokensFrom({ input_tokens: 100, output_tokens: 10 }) });
    light.startedAt = new Date().toISOString();
    light.budget = declareBudget({ usd: 200, tokens: 50_000 });
    assert.equal(check(light).affordable, true, "harness failure: the small launch must fit");
  });

  test("cache READ tokens still stay out of the ceiling — an old cap keeps its meaning", () => {
    const s = missionWith({ usd: 1, tokens: tokensFrom({
      input_tokens: 100, output_tokens: 10, cache_read_input_tokens: 9_000_000,
    }) });
    s.startedAt = new Date().toISOString();
    s.budget = declareBudget({ usd: 200, tokens: 50_000 });
    assert.equal(check(s).affordable, true,
      "cache reads were pulled into the ceiling, silently redefining every already-declared --budget-tokens");
    assert.equal(s.spendTokens.cachedInput, 9_000_000, "…while still being recorded, because they are real");
  });
});

// ──────────────────────────────────────────────── sub-dollar money ──

describe("sub-dollar spend is not zero", () => {
  test("the formatter shows as many digits as it takes to not be a lie", () => {
    // `toFixed(0)` sat nine lines under a comment saying `$0` and "nobody has
    // ever measured this" must not look the same, and printed `$0` for both.
    assert.equal(fmtUsd(0.0038), "$0.0038");
    assert.equal(fmtUsd(0.019935), "$0.0199");
    assert.equal(fmtUsd(0.00004), "$<0.0001", "below the resolution, said as a bound rather than rounded into `$0`");
    assert.equal(fmtUsd(0), "$0", "a MEASURED zero is a real answer");
    assert.equal(fmtUsd(12), "$12", "a whole number must stay scannable on a status line");
    assert.equal(fmtUsd(12.5), "$12.50");
    for (const bad of [NaN, null, undefined, "3", Infinity]) {
      assert.equal(fmtUsd(bad), "$—", `${String(bad)} was formatted as a number`);
    }
  });

  test("a measured $0.0038 reaches the status line and the brief as itself", () => {
    const s = missionWith({ usd: 0.0038, tokens: null });
    assert.match(fmt(s), /\$0\.0038\/200/);
    assert.doesNotMatch(fmt(s), /\$0\/200/, "a real sub-dollar spend rendered as `$0`");
    assert.equal(fmtSpend(s), "$0.0038");
    assert.match(compileBrief([
      ev("MissionCreated", { id: "m", goal: "g", contract: { outcomes: [] }, policy: {}, budget: declareBudget({ usd: 200 }) }),
      ev("BudgetConsumed", { usd: 0.0038, tokens: null }),
    ]), /SPEND: \$0\.0038/);
  });

  test("one formatter for every surface — the operator's launch line cannot drift", () => {
    // This file printed four decimals in `observe.js` while the brief printed
    // none, so the same launch read `$0.0199` to a human and `$0` to a model.
    const line = (usd) => {
      const r = parseAgentResult(JSON.stringify({
        type: "result", session_id: "3f7c1b52-9d4a-4e18-8c2b-7a1e5d0f6b93",
        usage: { input_tokens: 2, output_tokens: 4 }, total_cost_usd: usd,
      }), "claude-json");
      return r;
    };
    assert.equal(fmtUsd(line(0.0038).costUsd), fmtSpend(missionWith({ usd: 0.0038 })),
      "the operator's line and the brief formatted the same figure differently");
    assert.equal(line(undefined).costUsd, null);
  });
});

// ────────────────────────────────────────── attribution: rung order ──

describe("the accounting outranks the operator's flag", () => {
  // A `requested` name that appears in the table ONLY as the CLI helper used to
  // win over the model the in/out identity says actually answered. `--model` is
  // intent; the usage table is what happened. Low reachability today — no
  // built-in adapter sets `model` — and that is why it is worth closing before
  // routing exists rather than after.
  const TABLE = {
    "helper-mini": { inputTokens: 441, outputTokens: 13, costUSD: 0.000506 },
    "the-model-that-answered": { inputTokens: 2, outputTokens: 4, costUSD: 0.019935 },
  };

  test("the identity wins when the requested name is only the helper", () => {
    assert.equal(
      attributedModel(TABLE, { requested: "helper-mini", usage: { input_tokens: 2, output_tokens: 4 } }),
      "the-model-that-answered",
      "the ledger credited the housekeeping model because the operator had named it");
  });

  test("the flag still answers when the accounting cannot — the rung survived, it moved", () => {
    // No usage block ⇒ no identity ⇒ the operator's word is the best evidence
    // there is. Deleting rung 2 instead of reordering would have been a
    // regression wearing a fix's clothes.
    assert.equal(attributedModel(TABLE, { requested: "helper-mini" }), "helper-mini");
  });

  test("an ambiguous identity does not let the flag be overruled by a guess", () => {
    const tie = { a: { inputTokens: 2, outputTokens: 4 }, b: { inputTokens: 2, outputTokens: 4 } };
    assert.equal(attributedModel(tie, { requested: "b", usage: { input_tokens: 2, output_tokens: 4 } }), "b",
      "two entries the identity cannot separate must fall through to the operator, not to a coin flip");
  });
});

// ──────────────────────────────────────── the real supervised path ──

/**
 * A participant that speaks the declared result dialect and reports whatever
 * this test needs it to report.
 *
 * Written into scratch rather than into `test/fixtures/`, because the shapes
 * under test here — usage with no `total_cost_usd`, usage with a large
 * cache-creation block — are this file's business and nothing else's.
 *
 * It contains no governed binary's name in an invocation position, which the
 * wrapper scan reads for.
 */
function agentFixture(result) {
  const dir = scratch("stwin-cost-fixture-");
  const path = join(dir, "reporting-agent.js");
  writeFileSync(path, [
    `const emit = (o) => process.stdout.write(JSON.stringify(o) + "\\n");`,
    `emit({ type: "system", subtype: "init", session_id: ${JSON.stringify(result.session_id)} });`,
    `emit({ type: "assistant", message: { content: [{ type: "text", text: "working" }] } });`,
    `emit(${JSON.stringify(result)});`,
    `process.exit(0);`,
  ].join("\n"));
  return path;
}

const CONTRACT = { outcomes: [{ id: "seeded", run: "test -f seed.txt" }], invariants: [], maxRepairs: 1 };
const POLICY = { defaults: { unclassified: "REQUIRE_APPROVAL" },
                 rules: [{ id: "routine", decision: "ALLOW", when: { kind: { in: ["file.write"] } } }] };

function supervised({ result, model = null, budget = declareBudget({ usd: 200, wallClock: "1h" }) }) {
  const repo = scratch("stwin-cost-");
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"],
                   ["config", "commit.gpgsign", "false"]]) spawnSync("git", a, { cwd: repo, stdio: "ignore" });
  writeFileSync(join(repo, "seed.txt"), "seed\n");
  spawnSync("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
  spawnSync("git", ["commit", "-q", "-m", "init"], { cwd: repo, stdio: "ignore" });

  mkdirSync(join(repo, ".stwin"), { recursive: true });
  const log = new Log(join(repo, ".stwin"));
  log.append("MissionCreated", { id: "mi_COST", goal: "spend something measurable", contract: CONTRACT, policy: POLICY, budget });
  const ctx = () => ({ state: fold(log.read()), frontier: [{ kind: "seed", id: "x", detail: "" }] });
  transition(log, "DRAFT", "PLANNED", ctx());
  log.append("LeaseAcquired", { participant: "agent", fencingToken: 1 });
  log.append("ComprehensionGatePassed", { participant: "agent" });
  transition(log, "PLANNED", "EXECUTING", ctx());

  const registry = new ParticipantRegistry([{
    id: "agent", command: "node", args: [agentFixture(result), "-p", "${BRIEF}"],
    brief: "arg", result: "claude-json", ...(model ? { model } : {}),
    env: { STWIN_KEY_HOME: join(repo, ".keys") },
  }]);
  return { repo, log, registry, adapter: registry.get("agent") };
}

/** Run one launch, and say `harness failure` when the harness is what broke. */
async function launch(s) {
  const sv = new Supervisor({
    log: s.log, repo: s.repo, registry: s.registry, failover: ["agent"],
    pollMs: 25, stallMs: 20_000, maxLaunches: 1, maxWaitMs: 200, stdio: "ignore",
  });
  let r;
  try {
    r = await sv.runOnce(s.adapter);
  } catch (e) {
    assert.fail(
      e?.code === "PARTICIPANT_ISOLATION"
        ? "harness failure, not a product failure — this file's supervised blocks need " +
          "STWIN_ALLOW_SAME_UID_PARTICIPANT=1, which `npm test` sets and a bare `node --test` does not. " +
          `The refusal itself is the isolation guard working: ${e.message}`
        : `harness failure — the supervised launch threw: ${e?.message}`);
  }
  assert.equal(r.reason, "exit", `harness failure: the fixture did not exit normally (${r.reason})`);
  assert.equal(r.code, 0, `harness failure: the fixture exited ${r.code}`);
  return r;
}

const RESULT_BASE = {
  type: "result", subtype: "success", is_error: false,
  session_id: "3f7c1b52-9d4a-4e18-8c2b-7a1e5d0f6b93",
  num_turns: 2, duration_ms: 1234, result: "done",
  modelUsage: {
    "helper-mini": { inputTokens: 441, outputTokens: 13, costUSD: 0.000506 },
    "the-model-that-answered": { inputTokens: 2, outputTokens: 4, costUSD: 0.019935 },
  },
};

describe("the real supervised path — where the defect was produced", () => {
  test("a launch that measured tokens and not money lands as unmeasured on every surface", async () => {
    // The exact live shape: a provider that reports usage and omits
    // `total_cost_usd`. `supervise.js` writes `usd: null`, and before this fix
    // the fold turned that into a mission that had measured $0.
    const s = supervised({ result: { ...RESULT_BASE, usage: { input_tokens: 2, output_tokens: 4, cache_read_input_tokens: 7 } } });
    const r = await launch(s);

    // R5: the launch really happened, and really was measured — for tokens.
    assert.equal(r.costUsd, null, "harness failure: this fixture is supposed to omit the cost");
    assert.deepEqual(r.tokens, { input: 2, output: 4, cachedInput: 7 },
      "harness failure: this fixture is supposed to report usage");

    const spend = s.log.read().filter((e) => e.type === "BudgetConsumed");
    assert.equal(spend.length, 1, "a launch that measured tokens told the budget nothing");
    assert.equal(spend[0].payload.usd, null, "harness failure: the producer no longer writes `usd: null`");

    const st = fold(s.log.read());
    assert.equal(st.costMeasured, 0, "a launch with no cost was folded as a cost measurement");
    assert.equal(st.tokenReports, 1, "the tokens in the same launch must still be measured");
    assert.equal(costIsReported(st), false);

    assert.match(fmt(st), /\$—\/200 \(nothing reporting cost\)/);
    assert.doesNotMatch(fmt(st), /\$0\//, "the status line said a $200 mission had spent $0");
    assert.match(compileBrief(s.log.read()), /SPEND: \$—/);
    assert.equal(compileReportSnapshot(s.log.read()).spend_usd, null);
    // `usd` only: the tokens in this same launch WERE measured, so that cap is
    // enforceable and must not be swept into the warning.
    assert.deepEqual(compileReportSnapshot(s.log.read()).budget_unenforceable, ["usd"]);
  });

  test("the same launch WITH a cost reads as measured — the difference is the assertion", async () => {
    const s = supervised({ result: { ...RESULT_BASE, usage: { input_tokens: 2, output_tokens: 4, cache_read_input_tokens: 7 }, total_cost_usd: 0.019935 } });
    const r = await launch(s);
    assert.equal(r.costUsd, 0.019935);

    const st = fold(s.log.read());
    assert.equal(st.costMeasured, 1);
    assert.equal(costIsReported(st), true);
    assert.match(fmt(st), /\$0\.0199\/200/,
      "a measured sub-dollar launch rendered as `$0` on the status line");
    assert.match(compileBrief(s.log.read()), /SPEND: \$0\.0199/);
    assert.equal(compileReportSnapshot(s.log.read()).spend_usd, 0.019935);
    assert.deepEqual(compileReportSnapshot(s.log.read()).budget_unenforceable, []);
  });

  test("cache-creation tokens survive the whole path onto the ledger", async () => {
    const s = supervised({
      result: { ...RESULT_BASE, total_cost_usd: 0.5,
                usage: { input_tokens: 100, output_tokens: 10, cache_creation_input_tokens: 50_000, cache_read_input_tokens: 900 } },
      budget: declareBudget({ usd: 200, wallClock: "1h", tokens: 50_000 }),
    });
    const r = await launch(s);

    assert.deepEqual(r.tokens, { input: 50_100, output: 10, cachedInput: 900 },
      "50,000 billed tokens vanished between the provider and the runtime");
    const spend = s.log.read().filter((e) => e.type === "BudgetConsumed");
    assert.deepEqual(spend[0].payload.tokens, { input: 50_100, output: 10, cachedInput: 900 },
      "the ledger recorded a launch as 200× cheaper than it was");

    const st = fold(s.log.read());
    st.startedAt = new Date().toISOString();
    const c = check(st);
    assert.equal(c.affordable, false, "a launch that blew the token ceiling by 50,000 was affordable");
    assert.match(c.exhausted.join(" · "), /tokens 50,110\/50,000/);
  });

  test("attribution on the real path is not overruled by the adapter's --model", async () => {
    const s = supervised({
      model: "helper-mini",
      result: { ...RESULT_BASE, total_cost_usd: 0.019935, usage: { input_tokens: 2, output_tokens: 4 } },
    });
    const r = await launch(s);
    assert.equal(r.model, "the-model-that-answered",
      "the adapter's requested model overruled the accounting that says which model answered");
    assert.deepEqual(r.helperModels, ["helper-mini"]);
  });
});

// ────────────────────────────────── through the real CLI, end to end ──

// Against a snapshot, not the working tree — same reasoning as tokens.test.js:
// this block spawns the CLI repeatedly, and a mutation campaign restoring files
// mid-run must not change the binary under a test in flight.
const SNAPSHOT = scratch("stwin-cost-snap-");
for (const d of ["bin", "src", "hooks"]) cpSync(join(ROOT, d), join(SNAPSHOT, d), { recursive: true });
cpSync(join(ROOT, "package.json"), join(SNAPSHOT, "package.json"));
const CLI = join(SNAPSHOT, "bin", "stwin.js");

function cliRepo() {
  const repo = scratch("stwin-cost-cli-");
  const keyHome = scratch("stwin-cost-keys-");
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"],
                   ["config", "commit.gpgsign", "false"]]) spawnSync("git", a, { cwd: repo, stdio: "ignore" });
  writeFileSync(join(repo, "work.txt"), "seed\n");
  writeFileSync(join(repo, "contract.json"), JSON.stringify({
    version: 1, constraints: [], invariants: [],
    outcomes: [{ id: "ok", run: "test -f done.txt", expect: { exit: 0 } }], maxRepairs: 1,
  }));
  writeFileSync(join(repo, "stwin.policy.json"), JSON.stringify({
    defaults: { unclassified: "REQUIRE_APPROVAL" },
    rules: [{ id: "routine-development", decision: "ALLOW", when: { kind: { in: ["file.write"] } } }],
  }));
  spawnSync("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
  spawnSync("git", ["commit", "-q", "-m", "init"], { cwd: repo, stdio: "ignore" });
  const s = { repo, keyHome };
  const start = cli(s, ["start", "spend a fraction", "--budget-irreversible", "1", "--budget-usd", "200"]);
  assert.equal(start.status, 0, `harness failure — the mission did not start: ${start.stderr}`);
  return s;
}

function cli(s, args) {
  return ran("node", [CLI, ...args], {
    cwd: s.repo, env: { ...process.env, STWIN_REPO: s.repo, STWIN_KEY_HOME: s.keyHome },
  }, `stwin ${args.join(" ")}`);
}

describe("what the founder actually reads, through the real command", () => {
  test("a measured sub-dollar spend prints as itself on the status line and in the brief", () => {
    const s = cliRepo();
    const r = cli(s, ["cost", "--usd", "0.0038", "--note", "a real fraction of a dollar"]);
    assert.equal(r.status, 0, `harness failure — a measured cost report was refused: ${r.stderr}`);

    const st = cli(s, ["status"]);
    assert.equal(st.status, 0, `harness failure — status: ${st.stderr}`);
    assert.match(st.stdout, /\$0\.0038\/200/,
      "status rendered a real measured spend as `$0` — the founder cannot tell it from a free mission");
    assert.doesNotMatch(st.stdout, /\$0\/200/);

    const b = cli(s, ["brief"]);
    assert.equal(b.status, 0, `harness failure — brief: ${b.stderr}`);
    assert.match(b.stdout, /SPEND: \$0\.0038/,
      "the brief is what a model reads unattended, and it said the mission was free");
  });

  test("a mission nobody has metered says so, at the same two surfaces", () => {
    const s = cliRepo();
    const st = cli(s, ["status"]);
    assert.match(st.stdout, /nothing reporting cost/);
    assert.doesNotMatch(st.stdout, /\$0\/200/);
    const b = cli(s, ["brief"]);
    assert.match(b.stdout, /SPEND: \$—/);
    assert.match(b.stdout, /UNENFORCEABLE: usd/,
      "the participant was never told that the money cap in its own brief cannot refuse anything");
  });
});
