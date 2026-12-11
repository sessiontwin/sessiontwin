// Rule-11 hardening, 2026-08-08: three checks that could be made to silently
// stop existing, each reproduced before it was fixed.
//
//   - an envelope whose expiry cannot be parsed pre-authorised effects forever
//     (`NaN < now` is false)
//   - a budget carrying `"usd": "two hundred"` passed the planning guard, and
//     then every `c.usd >= "two hundred"` was NaN-false — a displayed cap that
//     enforced nothing
//   - a declared-this-run `--budget-tokens abc` reached the fold as null
//     (NaN never survives JSON) and the token ceiling was never evaluated
//
// Each test here names the input that used to defeat the check.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { coveredBy, applyDefaults, nextDeadlineMs } from "../src/decisions.js";
import { check } from "../src/lifecycle.js";
import { declareBudget } from "../src/budget.js";
import { Policy, matches } from "../src/policy.js";
import { fold, frontier } from "../src/state.js";

const ev = (type, payload) => ({ type, payload, ts: new Date().toISOString() });

describe("a cap is not deleted by omitting the field it measures", () => {
  // The defect: `Number(undefined) >= 1e6` is false, so `DENY target.bytes
  // >= 1e6` never hit a proposal that simply omitted `bytes` — and the plain
  // ALLOW caught it. The ledger showed a clean ALLOW; no trace a cap existed.
  const guarded = new Policy({
    defaults: { unclassified: "REQUIRE_APPROVAL" },
    rules: [
      { id: "routine-writes", decision: "ALLOW", when: { kind: { eq: "file.write" } } },
      { id: "huge-writes-need-a-human", decision: "DENY",
        when: { kind: { eq: "file.write" }, "target.bytes": { gte: 1_000_000 } },
        reason: "big writes need a human" },
    ],
  });

  test("a measured small write is allowed — the fix must not break the happy path", () => {
    const r = guarded.evaluate({ kind: "file.write", target: { bytes: 2_000 } });
    assert.equal(r.decision, "ALLOW");
    assert.equal(r.rule, "routine-writes");
  });

  test("a measured huge write is denied — the cap works when fed", () => {
    const r = guarded.evaluate({ kind: "file.write", target: { bytes: 2_000_000 } });
    assert.equal(r.decision, "DENY");
  });

  test("omitting bytes does not slip past the cap", () => {
    const r = guarded.evaluate({ kind: "file.write", target: {} });
    assert.equal(r.decision, "DENY",
      "an unmeasured operand on a DENY rule must fail closed — omission was a policy bypass");
    assert.match(r.reason, /target\.bytes/, "the refusal must name the unmeasured operand");
  });

  test("a string bytes does not slip past the cap either", () => {
    const r = guarded.evaluate({ kind: "file.write", target: { bytes: "2 MB" } });
    assert.equal(r.decision, "DENY");
  });

  test("a permissive rule cannot grant on an unmeasured operand", () => {
    // The mirror image: ALLOW small-writes gated on bytes. No bytes, no grant —
    // the effect falls to defaults.unclassified, not to the ALLOW.
    const permissive = new Policy({
      defaults: { unclassified: "REQUIRE_APPROVAL" },
      rules: [{ id: "small-writes", decision: "ALLOW",
        when: { kind: { eq: "file.write" }, "target.bytes": { gte: 0 } } }],
    });
    const r = permissive.evaluate({ kind: "file.write", target: {} });
    assert.equal(r.decision, "REQUIRE_APPROVAL",
      "allowing needs proof; an unmeasured operand is not proof");
  });

  test("an effect that omits reversibility is not thereby PURE", () => {
    // `REVERSIBILITY[undefined] ?? 0` mapped an undeclared reversibility to
    // rank 0 — the most benign class — so `DENY atLeast COMPENSABLE` missed it.
    const ranked = new Policy({
      defaults: { unclassified: "REQUIRE_APPROVAL" },
      rules: [
        { id: "anything", decision: "ALLOW", when: { kind: { eq: "deploy" } } },
        { id: "heavy-needs-a-human", decision: "DENY",
          when: { kind: { eq: "deploy" }, reversibility: { atLeast: "COMPENSABLE" } } },
      ],
    });
    const r = ranked.evaluate({ kind: "deploy" });
    assert.equal(r.decision, "DENY",
      "an undeclared reversibility must not read as the most benign class");
  });

  test("an Object.prototype member name is not a reversibility class", () => {
    // The red-team finding: `REVERSIBILITY["toString"]` is an inherited
    // function, not undefined — so `reversibility: "toString"` sailed past
    // the `=== undefined` gate into `Function >= 3` → NaN-false → the DENY
    // MISSED. A prompt-injected participant could flip REQUIRE_APPROVAL to
    // ALLOW with one string. Inherited members must read as unmeasurable.
    const ranked = new Policy({
      defaults: { unclassified: "REQUIRE_APPROVAL" },
      rules: [
        { id: "anything", decision: "ALLOW", when: { kind: { eq: "deploy" } } },
        { id: "heavy-needs-a-human", decision: "DENY",
          when: { kind: { eq: "deploy" }, reversibility: { atLeast: "COMPENSABLE" } } },
      ],
    });
    for (const name of ["toString", "hasOwnProperty", "valueOf", "constructor", "isPrototypeOf"]) {
      const r = ranked.evaluate({ kind: "deploy", reversibility: name });
      assert.equal(r.decision, "DENY",
        `reversibility "${name}" escaped the DENY — inherited prototype members must fail closed`);
    }
  });

  test("a bundle whose rank operand is a prototype member is refused at load", () => {
    // The same blind spot at validation time compiled silently-dead DENY
    // rules: `atLeast: "toString"` was ACCEPTED and matched nothing, ever.
    assert.throws(() => new Policy({
      defaults: { unclassified: "REQUIRE_APPROVAL" },
      rules: [{ id: "dead", decision: "DENY", when: { reversibility: { atLeast: "toString" } } }],
    }), /reversibility class/);
  });

  test("a condition with two operators is refused — the second silently never ran", () => {
    // matchOne returns at the first operator in fixed precedence, so
    // `{exists: true, gte: 1e6}` evaluated only `exists` and dropped the cap
    // without a word. Ambiguity is refused at load, where the author can fix it.
    assert.throws(() => new Policy({
      defaults: { unclassified: "REQUIRE_APPROVAL" },
      rules: [{ id: "shadowed", decision: "DENY",
        when: { "target.bytes": { exists: true, gte: 1_000_000 } } }],
    }), /one operator|multiple operators/i);
  });

  test("an envelope does not cover what it cannot measure", () => {
    // matches() is shared with pre-authorisation. Unknown must mean NOT
    // covered there — pre-authorising an unmeasured operand is a blank cheque.
    assert.equal(matches({ kind: "file.write", target: {} }, { "target.bytes": { gte: 1 } }), false);
  });
});

describe("an unreadable deadline settles now instead of hanging forever", () => {
  // `Math.max(0, NaN - now)` is NaN; `Math.min(NaN, …)` is NaN; the settle
  // loop then neither waited nor defaulted, and "silence is a decision"
  // silently stopped existing.
  const queued = (deadline) => fold([
    ev("MissionCreated", { id: "m", goal: "g", contract: {}, policy: {}, budget: declareBudget() }),
    ev("DecisionQueued", { id: "d1", effectId: "e1", question: "q?", byDefault: "deny", deadline }),
  ]);

  test("a readable future deadline waits a finite, positive time", () => {
    const ms = nextDeadlineMs(queued(new Date(Date.now() + 60_000).toISOString()));
    assert.ok(Number.isFinite(ms) && ms > 0);
  });

  test("an unreadable deadline is due immediately, not never", () => {
    assert.equal(nextDeadlineMs(queued("in 2 hours")), 0,
      "NaN here becomes an infinite quiet hang in supervise");
  });

  test("applyDefaults drains a decision whose deadline cannot be read", () => {
    const s = queued("tomorrow-ish");
    const appended = [];
    const fakeLog = { append: (type, payload) => appended.push({ type, payload }) };
    const due = applyDefaults(fakeLog, s);
    assert.equal(due.length, 1, "the unreadable-deadline decision must be settled, not skipped");
    assert.equal(appended[0].payload.choice, "deny", "settled to its declared default");
    assert.match(appended[0].payload.rationale, /unreadable|cannot be read/i,
      "the ledger must say WHY it settled now — not pretend a deadline passed");
  });
});

describe("an assumption with an unreadable expiry is stale, not immortal", () => {
  const CONTRACT = { outcomes: [{ id: "ok", run: "test -f done.txt" }], invariants: [] };
  const withAssumption = (expiresAt) => fold([
    ev("MissionCreated", { id: "m", goal: "g", contract: CONTRACT, policy: { rules: [] }, budget: declareBudget() }),
    ev("AssumptionRecorded", { claim: "the API is up", expiresAt }),
  ]);

  test("it surfaces in the frontier as expired work", () => {
    assert.ok(frontier(withAssumption("in 2 hours")).some((o) => o.kind === "expired-assumption"),
      "an expiry nobody can read cannot be proven fresh — it must become open work");
  });

  test("a readable future expiry stays fresh", () => {
    const s = withAssumption(new Date(Date.now() + 3_600_000).toISOString());
    assert.ok(!frontier(s).some((o) => o.kind === "expired-assumption"));
  });
});

describe("maxRepairs is a count, not a string", () => {
  // `0 < "two"` is NaN-false: repairs became impossible and the night was
  // abandoned. `1e999` parses to Infinity and removes the cap outright.
  const ctxWith = (maxRepairs) => ({
    state: {
      goal: "g",
      contract: { outcomes: [{ id: "ok", run: "test -f done.txt" }], ...(maxRepairs !== undefined && { maxRepairs }) },
      policy: { rules: [] },
      budget: declareBudget(),
    },
    frontier: [],
  });

  test("absent maxRepairs plans (the default applies)", () => {
    assert.equal(check("DRAFT", "PLANNED", ctxWith(undefined)).ok, true);
  });
  test("zero is a legal, meaningful cap", () => {
    assert.equal(check("DRAFT", "PLANNED", ctxWith(0)).ok, true);
  });
  test("a string cap is refused at planning", () => {
    const r = check("DRAFT", "PLANNED", ctxWith("two"));
    assert.equal(r.ok, false);
    assert.ok(r.violations.includes("contract-executable"), r.violations.join(","));
  });
  test("an Infinity cap is refused at planning", () => {
    const r = check("DRAFT", "PLANNED", ctxWith(Infinity));
    assert.equal(r.ok, false);
  });
});

describe("an envelope with an unreadable expiry fails closed", () => {
  const anyEffect = {};
  const matchAll = () => true;
  // A one-condition covers, not `{}`: an envelope that names no condition is
  // `invalid` (it would cover every effect), so `{}` here used to pin the hole
  // as legitimate — and would make the two "does not cover" cases below pass on
  // the covers, not on the expiry they exist to guard. Expiry is the only variable.
  const covers = { kind: { eq: "file.write" } };

  test("a readable future expiry covers", () => {
    const env = { covers, expiresAt: new Date(Date.now() + 60_000).toISOString() };
    assert.equal(coveredBy(env, anyEffect, Date.now(), matchAll), true);
  });

  test("a readable past expiry does not", () => {
    const env = { covers, expiresAt: new Date(Date.now() - 60_000).toISOString() };
    assert.equal(coveredBy(env, anyEffect, Date.now(), matchAll), false);
  });

  test("an unreadable expiry does not cover — immortality was the defect", () => {
    for (const expiresAt of ["in 2 hours", "tomorrow", "12h", "not a date"]) {
      const env = { covers, expiresAt };
      assert.equal(coveredBy(env, anyEffect, Date.now(), matchAll), false,
        `expiresAt "${expiresAt}" is unreadable and must fail closed, not last forever`);
    }
  });
});

describe("the planning guard requires numbers, not merely presence", () => {
  const ctx = (budget) => ({
    state: {
      goal: "a goal",
      contract: { outcomes: [{ id: "ok", run: "test -f done.txt" }] },
      policy: { rules: [] },
      budget,
    },
    frontier: [],
  });
  const planned = (budget) => check("DRAFT", "PLANNED", ctx(budget));

  test("a declared budget passes", () => {
    const r = planned(declareBudget());
    assert.equal(r.ok, true, `violations: ${r.violations.join(", ")}`);
  });

  test("a string usd is refused — the cap it declares cannot refuse anything", () => {
    const r = planned({ ...declareBudget(), usd: "two hundred" });
    assert.equal(r.ok, false, "a string usd passed the planning guard");
    assert.ok(r.violations.includes("budget-declared"), `wrong guard blamed: ${r.violations.join(", ")}`);
  });

  test("a NaN wall-clock is refused for the same reason", () => {
    const r = planned({ ...declareBudget(), wallClockMs: NaN });
    assert.equal(r.ok, false, "a NaN wall-clock passed the planning guard");
    assert.ok(r.violations.includes("budget-declared"), `wrong guard blamed: ${r.violations.join(", ")}`);
  });

  test("a legacy budget without the tokens key still plans — history is not a typo", () => {
    const legacy = declareBudget();
    delete legacy.tokens;
    const r = planned(legacy);
    assert.equal(r.ok, true, `violations: ${r.violations.join(", ")}`);
  });

  test("a tokens key that is null was declared unreadable this run, and is refused", () => {
    // `--budget-tokens abc` → NaN → JSON null. Key present + null = typo,
    // key absent = legacy. The two absences are different facts.
    const r = planned({ ...declareBudget(), tokens: null });
    assert.equal(r.ok, false, "a null tokens ceiling passed the planning guard");
    assert.ok(r.violations.includes("budget-declared"), `wrong guard blamed: ${r.violations.join(", ")}`);
  });
});
