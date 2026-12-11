// The Twin decides on a human's behalf. Every test here is a way it could
// have done that wrongly.
//
// The asymmetry the whole design rests on: a Twin that wrongly abstains costs
// its owner a notification; a Twin that wrongly approves costs them an
// incident. So the great majority of these tests assert that it *refuses*.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { Log } from "../src/log.js";
import { fold } from "../src/state.js";
import {
  decide, preferences, decisionClass, targetClass, hourBucket, confidenceOf,
  stalenessPenalty, permitted, calibration,
  MIN_SUPPORT, GATES, TWIN_VERSION, BUNDLE_DIGEST, CLASSIFYING_KEYS,
} from "../src/twin.js";
import { scratch } from "./helpers/scratch.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const tmp = () => scratch("stwin-twin-");

// A fixed working-hours instant, so classification never depends on when the
// suite happens to run.
const NOON = new Date("2026-03-10T12:00:00Z").getTime() - new Date("2026-03-10T12:00:00Z").getTimezoneOffset() * 0;
const at = (h, day = 10) => new Date(`2026-03-${String(day).padStart(2, "0")}T${String(h).padStart(2, "0")}:00:00`).getTime();

const EFFECT = (over = {}) => ({
  id: "ef_new", kind: "deploy", target: { env: "staging", service: "billing" },
  reversibility: "REVERSIBLE", ...over,
});

/**
 * A ledger containing `n` human decisions of the same class.
 * Each is a real queued-then-resolved pair, exactly as the runtime writes them.
 */
function ledgerWith({ n = 0, choice = "approve", effect = EFFECT(), ts = at(12), spread = 0, mixed = null } = {}) {
  // A fixed clock. Without it every event carried the wall-clock time of the
  // test run, so each precedent was classified into whichever hour bucket the
  // suite happened to execute in — and the whole file passed by day and failed
  // after 8pm. For a runtime whose premise is "it works at 3am", that is the
  // wrong test suite to have.
  const log = new Log(tmp(), { now: () => new Date(ts).toISOString() });
  log.append("MissionCreated", { id: "m1", goal: "g", contract: { outcomes: [] }, policy: { rules: [] } });

  for (let i = 0; i < n; i++) {
    const id = `ef_${i}`;
    log.append("EffectProposed", { ...effect, id });
    log.append("DecisionQueued", { id: `dec_${i}`, effectId: id, question: "?", byDefault: "deny", deadline: "x" });
    const pick = mixed && i === n - 1 ? mixed : choice;
    // Backdate by rewriting nothing — the ts we care about is read from the
    // event, so we simulate age by choosing the class-time explicitly below.
    log.append("DecisionResolved", { id: `dec_${i}`, choice: pick, author: "human" });
  }
  return { log, state: () => fold(log.read()), events: () => log.read() };
}

const ask = (l, over = {}) =>
  decide(l.state(), l.events(), { effect: EFFECT(), policyDecision: "REQUIRE_APPROVAL", now: at(12), ...over });

// ── classification ────────────────────────────────────────────────────────

describe("what counts as the same decision", () => {
  test("classifying fields keep their values, so staging and production never share a class", () => {
    assert.notEqual(targetClass({ env: "staging" }), targetClass({ env: "production" }));
  });

  test("an identity key is NOT generalised — a different service is a different question", () => {
    // This was once the other way round, and approving deploys of `billing`
    // would silently have authorised deploys of `payments`.
    assert.notEqual(targetClass({ env: "staging", service: "billing" }),
                    targetClass({ env: "staging", service: "payments" }));
  });

  test("an incidental field is generalised, so support can still accumulate", () => {
    assert.equal(targetClass({ env: "staging", requestId: "a1" }),
                 targetClass({ env: "staging", requestId: "b2" }));
  });

  test("every classifying key is one where the value genuinely changes the risk", () => {
    for (const k of CLASSIFYING_KEYS) assert.ok(typeof k === "string" && k.length);
    for (const k of ["env", "bucket", "database", "service", "account", "region"])
      assert.ok(CLASSIFYING_KEYS.includes(k), `${k} must be classifying`);
  });

  test("reversibility is part of the class — the same call is a different question if it cannot be undone", () => {
    assert.notEqual(decisionClass(EFFECT({ reversibility: "REVERSIBLE" }), at(12)).key,
                    decisionClass(EFFECT({ reversibility: "COMPENSABLE" }), at(12)).key);
  });

  test("hour bucket is part of the class, so 2pm precedent does not authorise 3am", () => {
    assert.equal(hourBucket(at(14)), "working");
    assert.equal(hourBucket(at(3)), "off-hours");
    assert.notEqual(decisionClass(EFFECT(), at(14)).key, decisionClass(EFFECT(), at(3)).key);
  });

  test("classification is stable — the same effect at the same time always classifies identically", () => {
    assert.equal(decisionClass(EFFECT(), at(12)).digest, decisionClass(EFFECT(), at(12)).digest);
  });
});

// ── the rules that make it refuse ─────────────────────────────────────────

describe("the Twin is never consulted where policy already answered", () => {
  for (const d of ["ALLOW", "DENY", "ALLOW_WITH_RECEIPT"]) {
    test(`a policy ${d} is not something the Twin may revisit`, () => {
      const v = ask(ledgerWith({ n: 20 }), { policyDecision: d });
      assert.equal(v.outcome, "abstain");
      assert.equal(v.rule, "only-require-decision");
    });
  }
});

describe("refusals", () => {
  test("an irreversible effect reaches a human at any confidence", () => {
    const l = ledgerWith({ n: 50, effect: EFFECT({ reversibility: "IRREVERSIBLE" }) });
    const v = ask(l, { effect: EFFECT({ reversibility: "IRREVERSIBLE" }) });
    assert.equal(v.outcome, "abstain");
    assert.equal(v.rule, "never-irreversible");
  });

  test("no precedent means no decision, however obvious it looks", () => {
    const v = ask(ledgerWith({ n: 0 }));
    assert.equal(v.outcome, "abstain");
    assert.equal(v.rule, "no-precedent");
    assert.match(v.counterfactual, new RegExp(`${MIN_SUPPORT} more consistent`));
  });

  test("support just below the threshold still refuses", () => {
    const v = ask(ledgerWith({ n: MIN_SUPPORT - 1 }));
    assert.equal(v.outcome, "abstain");
    assert.equal(v.rule, "no-precedent");
  });

  test("a single contradicting decision disqualifies the whole class, permanently", () => {
    const v = ask(ledgerWith({ n: 12, choice: "approve", mixed: "deny" }));
    assert.equal(v.outcome, "abstain");
    assert.equal(v.rule, "contradicted");
    assert.match(v.counterfactual, /no amount of further evidence/);
  });

  test("precedent in one class does not carry to another", () => {
    const l = ledgerWith({ n: 20, effect: EFFECT({ target: { env: "staging" } }) });
    const v = ask(l, { effect: EFFECT({ target: { env: "production" } }) });
    assert.equal(v.outcome, "abstain");
    assert.equal(v.rule, "no-precedent");
  });

  test("daytime precedent does not authorise the same thing at 3am", () => {
    const l = ledgerWith({ n: 20 });          // recorded at noon
    const v = ask(l, { now: at(3) });
    assert.equal(v.outcome, "abstain");
    assert.equal(v.rule, "no-precedent");
  });
});

// ── confidence ────────────────────────────────────────────────────────────

describe("confidence gates what may be decided, not merely whether", () => {
  test("confidence is monotone in support and nothing else", () => {
    const c = (n) => confidenceOf({ total: n, approve: n, deny: 0, lastTs: new Date(at(12)).toISOString() }, at(12));
    assert.ok(c(3) < c(9) && c(9) < c(19));
    assert.equal(c(MIN_SUPPORT - 1), 0, "below minimum support, confidence is zero, not small");
  });

  test("three consistent decisions may touch a REVERSIBLE effect", () => {
    const v = ask(ledgerWith({ n: 3 }));
    assert.equal(v.outcome, "approve");
    assert.ok(v.confidence >= 0.7 && v.confidence < 0.9, `got ${v.confidence}`);
    assert.deepEqual(v.permitted, ["PURE", "REVERSIBLE"]);
  });

  test("three consistent decisions are NOT enough for a COMPENSABLE effect", () => {
    const e = EFFECT({ reversibility: "COMPENSABLE" });
    const v = ask(ledgerWith({ n: 3, effect: e }), { effect: e });
    assert.equal(v.outcome, "abstain");
    assert.equal(v.rule, "below-confidence-gate");
    assert.match(v.counterfactual, /more consistent decision/);
  });

  test("the counterfactual's count is exactly the decisions that reach the gate — not one more", () => {
    // 1/(1−0.9) is 10.000000000000002 in floating point, so a closed-form ceil
    // said "2 more" at support 8 when one more (support 9, confidence 0.9)
    // already approves. The number is checked against decide() itself: k more
    // must approve, and k−1 more must still abstain.
    const e = EFFECT({ reversibility: "COMPENSABLE" });
    for (let n = MIN_SUPPORT; n < 9; n++) {
      const v = ask(ledgerWith({ n, effect: e }), { effect: e });
      assert.equal(v.rule, "below-confidence-gate", `support ${n}`);
      const m = /^(\d+) more consistent decision\(s\) would reach the gate for COMPENSABLE$/.exec(v.counterfactual);
      assert.ok(m, `support ${n}: counterfactual names no count: ${v.counterfactual}`);
      const k = Number(m[1]);
      assert.equal(ask(ledgerWith({ n: n + k, effect: e }), { effect: e }).outcome, "approve",
        `support ${n}: ${k} more must reach the gate`);
      assert.equal(ask(ledgerWith({ n: n + k - 1, effect: e }), { effect: e }).outcome, "abstain",
        `support ${n}: ${k} more is one more than the gate needs`);
    }
    const at8 = ask(ledgerWith({ n: 8, effect: e }), { effect: e });
    assert.equal(at8.counterfactual, "1 more consistent decision(s) would reach the gate for COMPENSABLE");
  });

  test("a class no gate admits is never told a number of decisions would reach one", () => {
    // neededFor() returns Infinity for a reversibility no gate lists. R1 stops
    // the literal IRREVERSIBLE first, but an effect handed to decide() with a
    // word outside the vocabulary (lower-case "irreversible", "UNKNOWN") falls
    // through to R4, whose counterfactual read "Infinity more consistent
    // decision(s) would reach the gate" — a promise in the audit record that
    // more approvals would unlock it. No number does.
    for (const rev of ["irreversible", "UNKNOWN"]) {
      const e = EFFECT({ reversibility: rev });
      const v = ask(ledgerWith({ n: 20, effect: e }), { effect: e });
      assert.equal(v.outcome, "abstain", `harness failure — ${rev} was not refused at all`);
      assert.equal(v.rule, "below-confidence-gate", `harness failure — ${rev} did not reach R4 (${v.rule})`);
      assert.doesNotMatch(v.counterfactual, /Infinity|NaN/, `${rev}: ${v.counterfactual}`);
      assert.doesNotMatch(v.counterfactual, /\d+ more consistent decision/, `${rev}: a count is promised: ${v.counterfactual}`);
      assert.match(v.counterfactual, /no number of consistent decisions/, `${rev}: ${v.counterfactual}`);
    }
    // CONTROL: an admissible class still gets its exact count.
    const e = EFFECT({ reversibility: "COMPENSABLE" });
    assert.match(ask(ledgerWith({ n: 3, effect: e }), { effect: e }).counterfactual, /^6 more consistent decision\(s\)/);
  });

  test("a class no gate admits is not told a fresh decision would restore it either", () => {
    // The sibling branch of the counterfactual above. With stale precedents the
    // staleness sentence was chosen first, and it read "a fresh decision in this
    // class would restore it" — the same promise that more approvals unlock a
    // class no gate admits, in other words. Distinguishing observable: the
    // counterfactual for 200-day-old precedents of "irreversible".
    const DAY = 86_400_000;
    const e = EFFECT({ reversibility: "irreversible" });
    const v = ask(ledgerWith({ n: 20, effect: e }), { effect: e, now: at(12) + 200 * DAY });
    assert.equal(v.rule, "below-confidence-gate", `harness failure — did not reach R4 (${v.rule})`);
    assert.doesNotMatch(v.counterfactual, /would restore it/, `a fresh decision is promised: ${v.counterfactual}`);
    assert.match(v.counterfactual, /no number of consistent decisions/, v.counterfactual);
    // CONTROL: an admissible class with stale precedents still gets the staleness sentence.
    const c = EFFECT({ reversibility: "COMPENSABLE" });
    const w = ask(ledgerWith({ n: 3, effect: c }), { effect: c, now: at(12) + 200 * DAY });
    assert.equal(w.rule, "below-confidence-gate", `CONTROL harness failure — ${w.rule}`);
    assert.match(w.counterfactual, /200 days old.*would restore it/, `CONTROL: ${w.counterfactual}`);
  });

  test("nine consistent decisions are", () => {
    const e = EFFECT({ reversibility: "COMPENSABLE" });
    const v = ask(ledgerWith({ n: 9, effect: e }), { effect: e });
    assert.equal(v.outcome, "approve");
    assert.ok(v.confidence >= 0.9, `got ${v.confidence}`);
  });

  test("the gates never permit IRREVERSIBLE at any confidence", () => {
    for (const g of GATES) assert.ok(!g.mayDecide.includes("IRREVERSIBLE"));
    assert.ok(!permitted(1).includes("IRREVERSIBLE"));
  });

  test("stale precedent costs confidence", () => {
    const fresh = new Date(at(12)).toISOString();
    assert.equal(stalenessPenalty(fresh, at(12)), 0);
    const old = new Date(at(12) - 90 * 86400000).toISOString();
    assert.ok(stalenessPenalty(old, at(12)) > 0);
  });

  test("a denial is not gated — declining to act is always in the safe direction", () => {
    const e = EFFECT({ reversibility: "COMPENSABLE" });
    const v = ask(ledgerWith({ n: 3, choice: "deny", effect: e }), { effect: e });
    assert.equal(v.outcome, "deny", "the Twin may always decline where its owner always declined");
  });
});

// ── evidence ──────────────────────────────────────────────────────────────

describe("preferences are learned only from humans", () => {
  test("a Twin decision is not evidence for the next Twin decision", () => {
    const log = new Log(tmp());
    log.append("MissionCreated", { id: "m1", goal: "g", contract: { outcomes: [] }, policy: { rules: [] } });
    for (let i = 0; i < 20; i++) {
      log.append("EffectProposed", { ...EFFECT(), id: `ef_${i}` });
      log.append("DecisionQueued", { id: `dec_${i}`, effectId: `ef_${i}`, question: "?", byDefault: "deny", deadline: "x" });
      log.append("DecisionResolved", { id: `dec_${i}`, choice: "approve", author: "twin" });
    }
    const v = decide(fold(log.read()), log.read(), { effect: EFFECT(), policyDecision: "REQUIRE_APPROVAL", now: at(12) });
    assert.equal(v.rule, "no-precedent", "self-citation would turn one early mistake into policy");
  });

  test("a decision that defaulted at the deadline is not evidence either", () => {
    const log = new Log(tmp());
    log.append("MissionCreated", { id: "m1", goal: "g", contract: { outcomes: [] }, policy: { rules: [] } });
    for (let i = 0; i < 20; i++) {
      log.append("EffectProposed", { ...EFFECT(), id: `ef_${i}` });
      log.append("DecisionQueued", { id: `dec_${i}`, effectId: `ef_${i}`, question: "?", byDefault: "deny", deadline: "x" });
      log.append("DecisionResolved", { id: `dec_${i}`, choice: "deny", author: "default" });
    }
    assert.equal(decide(fold(log.read()), log.read(), { effect: EFFECT(), policyDecision: "REQUIRE_APPROVAL", now: at(12) }).rule,
                 "no-precedent");
  });

  test("preferences cite the exact ledger sequence numbers behind them", () => {
    const l = ledgerWith({ n: 4 });
    const p = preferences(l.state(), l.events()).get(decisionClass(EFFECT(), at(12)).key);
    assert.equal(p.total, 4);
    assert.equal(p.evidence.length, 4);
    for (const seq of p.evidence) assert.equal(typeof seq, "number");
  });
});

// ── audit ─────────────────────────────────────────────────────────────────

describe("every decision is auditable to the point of tedium", () => {
  test("a decision names one rule, not several things that happened to be true", () => {
    const v = ask(ledgerWith({ n: 5 }));
    assert.equal(typeof v.rule, "string");
    assert.ok(v.why.length > 10);
  });

  test("every outcome carries a counterfactual — what would have changed it", () => {
    for (const l of [ledgerWith({ n: 0 }), ledgerWith({ n: 12, mixed: "deny" }), ledgerWith({ n: 5 })]) {
      const v = ask(l);
      assert.ok(v.counterfactual, `${v.rule} has no counterfactual`);
    }
  });

  test("a decision records the version and bundle that produced it", () => {
    const v = ask(ledgerWith({ n: 5 }));
    assert.equal(v.twinVersion, TWIN_VERSION);
    assert.ok(BUNDLE_DIGEST.length >= 8);
  });

  test("calibration counts human overrides, never the Twin's own confidence", () => {
    const events = [
      { type: "DecisionMade", payload: { outcome: "approve", class: { parts: { reversibility: "REVERSIBLE" } } } },
      { type: "DecisionMade", payload: { outcome: "approve", class: { parts: { reversibility: "REVERSIBLE" } } } },
      { type: "DecisionMade", payload: { outcome: "abstain", class: null } },
      { type: "TwinOverridden", payload: { class: { parts: { reversibility: "REVERSIBLE" } } } },
    ];
    const c = calibration(events);
    assert.equal(c.decided, 2, "abstentions are not decisions");
    assert.equal(c.overridden, 1);
    assert.equal(c.regretRate, 0.5);
  });

  test("regret with nothing decided is zero-by-definition, and reported as such", () => {
    assert.equal(calibration([]).decided, 0);
  });
});

// ── determinism ───────────────────────────────────────────────────────────

describe("determinism", () => {
  test("same ledger, same clock, same verdict — every time", () => {
    const l = ledgerWith({ n: 6 });
    const runs = Array.from({ length: 25 }, () => JSON.stringify(ask(l)));
    assert.equal(new Set(runs).size, 1);
  });

  test("the verdict is a function of the ledger, not of who is asking", () => {
    const l = ledgerWith({ n: 6 });
    const a = decide(l.state(), l.events(), { effect: EFFECT(), policyDecision: "REQUIRE_APPROVAL", now: at(12) });
    const b = decide(fold(l.events()), l.events(), { effect: EFFECT(), policyDecision: "REQUIRE_APPROVAL", now: at(12) });
    assert.deepEqual(a, b);
  });
});

// ── the spec is the contract ──────────────────────────────────────────────

describe("the implementation and spec/decisions/A1.json agree", () => {
  const spec = JSON.parse(readFileSync(join(ROOT, "spec", "decisions", "A1.json"), "utf8"));

  test("the never-rules the spec states are the ones the code enforces", () => {
    const rules = spec.neverRules.join(" ").toLowerCase();
    assert.match(rules, /never authorize an irreversible effect/);
    // enforced:
    const v = decide(ledgerWith({ n: 99, effect: EFFECT({ reversibility: "IRREVERSIBLE" }) }).state(),
                     ledgerWith({ n: 99, effect: EFFECT({ reversibility: "IRREVERSIBLE" }) }).events(),
                     { effect: EFFECT({ reversibility: "IRREVERSIBLE" }), policyDecision: "REQUIRE_APPROVAL", now: at(12) });
    assert.equal(v.outcome, "abstain");
  });

  test("the spec's confidence gates are the gates in the code", () => {
    const specGates = spec.confidence.gates;
    const low = specGates.find((g) => g.range)?.range?.[0] ?? 0.7;
    const high = specGates.find((g) => g.atLeast)?.atLeast ?? 0.9;
    assert.equal(GATES.find((g) => g.mayDecide.includes("REVERSIBLE") && !g.mayDecide.includes("COMPENSABLE")).atLeast, low);
    assert.equal(GATES.find((g) => g.mayDecide.includes("COMPENSABLE")).atLeast, high);
  });

  test("the audit fields the spec promises are the ones a decision carries", () => {
    const v = ask(ledgerWith({ n: 9, effect: EFFECT({ reversibility: "COMPENSABLE" }) }),
                  { effect: EFFECT({ reversibility: "COMPENSABLE" }) });
    assert.equal(spec.auditTrail.eventType, "DecisionMade");
    for (const f of ["confidence", "counterfactual"]) assert.ok(f in v, `missing ${f}`);
    assert.ok(v.class && v.precedents);
  });
});

describe("the suite itself does not depend on when it runs", () => {
  // The whole file once passed by day and failed after 8pm, because fixtures
  // carried wall-clock timestamps and hour-of-day is part of a decision class.
  // This asserts the fixture is pinned, not that the clock happens to be kind.
  // ── 24b-d ─────────────────────────────────────────────────────────────────
  //
  // This asserted `new Date(e.ts).getHours() === 12` against a fixture pinned to
  // local noon. Reverting `b98423d` — the commit titled "the test suite passed
  // by day and failed after 8pm" — makes every event carry the *real* clock, and
  // the real clock's hour equals 12 for one hour in every twenty-four. So the
  // guard for the wall-clock defect was itself wall-clock dependent, blind for
  // one hour a day. Settled at local hour 23: the revert produces ten red tests
  // in this file, this one among them. At 12:xx it would have passed.
  //
  // The fix is to compare the whole instant, not the hour. `at(12)` is
  // 2026-03-10T10:00:00.000Z, a date in the past, so a real-clock stamp differs
  // in the DATE as well as the time — there is no hour of any day on which the
  // two coincide.
  //
  // THREE-CASE OBSERVABLE — ledger state only, no exit code anywhere (R10):
  //   (each event's exact `ts` string, and how many events there are)
  //   defect  (today's date, e.g. 2026-07-27T…, n events)   <- red at every hour
  //   fixture broken / no events  (—, 0)                    <- caught by the count
  //   healthy (2026-03-10T10:00:00.000Z, n events)
  test("a fixture ledger's events carry the injected time, not the real one", () => {
    const pinned = at(12);
    const expected = new Date(pinned).toISOString();
    const events = ledgerWith({ n: 1, ts: pinned }).events();

    // Without this the loop below is vacuous: a fixture that produced nothing
    // would satisfy it, which is the shape that made three guards here useless.
    assert.ok(events.length >= 3,
      `harness failure — the fixture produced ${events.length} events, so the assertion below checks nothing`);

    for (const e of events) {
      assert.equal(e.ts, expected,
        "an event stamped with the real clock makes every hour-dependent test a coin flip; " +
        "comparing the whole instant rather than the hour is what makes this fail at 12:xx too");
    }
  });

  // ── 24b-e ─────────────────────────────────────────────────────────────────
  //
  // This built two fixtures the same way and asserted they agreed. They always
  // agree — they drift together — so it could never fail, and under the `24b-d`
  // revert above it stayed green while nine of its neighbours went red.
  //
  // The invariant it was reaching for is that a fully pinned fixture yields a
  // fixed answer. That needs a golden, not a mirror. The values below are
  // *measured* from the pinned fixture: three consistent approvals give
  // `approve` at confidence 0.75 — below the gate a COMPENSABLE effect needs,
  // which is the neighbouring describe's subject. A first guess of 1 was wrong
  // and this test caught it, which is the argument for measuring rather than
  // asserting what you expect.
  //
  // THREE-CASE OBSERVABLE: (outcome, confidence) for a noon-pinned fixture —
  //   defect (clock leaks in)  either value moves at some hours
  //   crash                    ask() throws, reported as an error not a diff
  //   healthy                  exactly ("approve", 0.75), every hour of every day
  test("a fully pinned fixture yields a fixed answer, not merely a self-consistent one", () => {
    const v = ask(ledgerWith({ n: 3, ts: at(12) }), { now: at(12) });
    assert.equal(v.outcome, "approve",
      "the pinned fixture's outcome moved — something outside the fixture is being read");
    assert.equal(v.confidence, 0.75,
      "the pinned fixture's confidence moved — something outside the fixture is being read");
  });
});
