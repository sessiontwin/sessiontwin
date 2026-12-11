// Budget exists in four dimensions because "how much did it cost" is four
// different questions. Each test below is a way a mission could have run away
// overnight if only money were counted.

import { test, describe } from "node:test";
import assert from "node:assert/strict";

import {
  parseDuration, declareBudget, consumed, check, fmt, fmtUsd, DIMENSIONS, unenforceable,
} from "../src/budget.js";
import { classify } from "../src/adapters.js";

const base = (over = {}) => ({
  startedAt: new Date(Date.now() - 60_000).toISOString(),
  spendUsd: 0,
  costReports: 0,
  effects: new Map(),
  budget: declareBudget({ usd: 100, wallClock: "2h", irreversibleEffects: 2, envs: ["staging"] }),
  ...over,
});

const withEffects = (list, over = {}) =>
  base({ effects: new Map(list.map((e, i) => [`e${i}`, e])), ...over });

describe("duration parsing", () => {
  test("suffixes convert to milliseconds", () => {
    assert.equal(parseDuration("500ms"), 500);
    assert.equal(parseDuration("90s"), 90_000);
    assert.equal(parseDuration("30m"), 1_800_000);
    assert.equal(parseDuration("8h"), 28_800_000);
    assert.equal(parseDuration("1d"), 86_400_000);
  });

  test("a bare number is milliseconds, and a number passes through", () => {
    assert.equal(parseDuration("250"), 250);
    assert.equal(parseDuration(250), 250);
  });

  test("fractional durations are supported, because 1.5h is a real answer", () => {
    assert.equal(parseDuration("1.5h"), 5_400_000);
  });

  test("garbage throws rather than silently becoming zero", () => {
    assert.throws(() => parseDuration("soon"), /unparseable duration/);
    assert.throws(() => parseDuration("8 hours"), /unparseable duration/);
  });
});

describe("declaring a budget", () => {
  test("every dimension is present even when the caller supplies none", () => {
    const b = declareBudget();
    for (const d of DIMENSIONS) assert.notEqual(b[d], undefined, `${d} must be declared`);
  });

  test("an unset dimension defaults to a limit, never to unlimited", () => {
    const b = declareBudget();
    assert.ok(b.usd > 0 && b.wallClockMs > 0 && b.irreversibleEffects >= 0);
  });

  test("declared values are honoured", () => {
    const b = declareBudget({ usd: 20, wallClock: "45m", irreversibleEffects: 0, envs: ["prod"] });
    assert.deepEqual([b.usd, b.wallClockMs, b.irreversibleEffects, b.blastRadius.envs], [20, 2_700_000, 0, ["prod"]]);
  });
});

describe("what has been consumed is derived, like everything else", () => {
  test("only irreversible effects that actually got authorised are counted", () => {
    const s = withEffects([
      { reversibility: "IRREVERSIBLE", status: "COMMITTED" },
      { reversibility: "IRREVERSIBLE", status: "DENIED" },   // never happened
      { reversibility: "IRREVERSIBLE", status: "PROPOSED" }, // not yet authorised
      { reversibility: "REVERSIBLE", status: "COMMITTED" },
    ]);
    assert.equal(consumed(s).irreversibleEffects, 1);
  });

  test("an effect still in flight already counts against the cap", () => {
    const s = withEffects([{ reversibility: "IRREVERSIBLE", status: "STARTED" }]);
    assert.equal(consumed(s).irreversibleEffects, 1);
  });

  test("an irreversible effect whose outcome is UNKNOWN still counts against the cap", () => {
    // UNKNOWN is the status of an effect that was authorised and started, and
    // whose outcome the runtime could not establish: the email may have gone
    // out. Leaving it uncounted meant the cap stopped counting exactly the
    // effects the runtime cannot account for, the backstop behind a
    // pre-authorised envelope. Absence of proof that it happened is not proof
    // that it did not.
    const s = withEffects([{ reversibility: "IRREVERSIBLE", status: "UNKNOWN" }]);
    assert.equal(consumed(s).irreversibleEffects, 1);
  });

  test("wall clock runs from mission start, not from the last command", () => {
    assert.ok(consumed(base()).wallClockMs >= 60_000);
  });
});

describe("affordability", () => {
  test("a mission inside every limit can act", () => {
    assert.equal(check(base(), { kind: "file.write", reversibility: "REVERSIBLE" }).affordable, true);
  });

  test("spend at the limit stops the next effect, not the one after", () => {
    const r = check(base({ spendUsd: 100 }), { kind: "file.write" });
    assert.equal(r.affordable, false);
    assert.match(r.exhausted[0], /^usd/);
  });

  test("an elapsed wall clock stops work even with money left", () => {
    const s = base({ startedAt: new Date(Date.now() - 3 * 3600e3).toISOString() });
    const r = check(s, { kind: "file.write" });
    assert.equal(r.affordable, false);
    assert.ok(r.exhausted.some((e) => e.startsWith("wall-clock")));
  });

  test("the irreversible cap counts the effect being asked for, not just past ones", () => {
    const s = withEffects([
      { reversibility: "IRREVERSIBLE", status: "COMMITTED" },
      { reversibility: "IRREVERSIBLE", status: "COMMITTED" },
    ]);
    // Two already spent against a cap of two: a reversible effect is still fine…
    assert.equal(check(s, { reversibility: "REVERSIBLE" }).affordable, true);
    // …but a third irreversible one is not.
    assert.equal(check(s, { reversibility: "IRREVERSIBLE" }).affordable, false);
  });

  test("the refusal reports the count it compared, not that count plus a fiction", () => {
    // §38 No Fiction, measured. Three irreversible effects are already on the
    // ledger against a cap of two — the mission is over its cap, so this branch
    // fires for EVERY effect, including a reversible one. The message hard-coded
    // `consumed + 1` and so said `4/2`: it counted an irreversible effect that
    // was never proposed and that the ledger does not hold.
    //
    // The distinguishing observable is the numerator, not the verdict: both the
    // broken and the fixed code refuse here, and both refuse for the right
    // reason. Only the number differs — 3 (the truth) against 4 (the fiction).
    const s = withEffects([
      { reversibility: "IRREVERSIBLE", status: "COMMITTED" },
      { reversibility: "IRREVERSIBLE", status: "COMMITTED" },
      { reversibility: "IRREVERSIBLE", status: "COMMITTED" },
    ]);
    const r = check(s, { kind: "file.write", reversibility: "REVERSIBLE" });
    assert.equal(r.affordable, false, "already over the cap, so nothing is affordable");
    const line = r.exhausted.find((e) => e.startsWith("irreversible-effects"));
    assert.ok(line, `the irreversible dimension must be named: ${r.exhausted.join(" | ")}`);
    assert.equal(line, "irreversible-effects 3/2");
    assert.equal(consumed(s).irreversibleEffects, 3, "and 3 is what the ledger actually holds");
  });

  test("an irreversible effect still reports the count including itself", () => {
    // The other half of the same line, so a "fix" that simply dropped the +1
    // everywhere would be caught: here the effect being asked for IS
    // irreversible, so it is counted, and 2 already spent becomes 3 of 2.
    const s = withEffects([
      { reversibility: "IRREVERSIBLE", status: "COMMITTED" },
      { reversibility: "IRREVERSIBLE", status: "COMMITTED" },
    ]);
    const r = check(s, { reversibility: "IRREVERSIBLE" });
    assert.equal(r.affordable, false);
    assert.ok(r.exhausted.includes("irreversible-effects 3/2"), r.exhausted.join(" | "));
  });

  test("an email.send whose outcome is UNKNOWN uses up a cap of one, so a second is refused", () => {
    const s = withEffects(
      [{ ...classify({ kind: "email.send", target: { to: "customer@example.test" } }), status: "UNKNOWN" }],
      { budget: declareBudget({ usd: 100, wallClock: "2h", irreversibleEffects: 1, envs: ["staging"] }) }
    );
    const r = check(s, classify({ kind: "email.send" }));
    assert.equal(r.affordable, false,
      "the first send may have gone out; a cap of one must not admit a second on the strength of not knowing");
    assert.ok(r.exhausted.includes("irreversible-effects 2/1"), r.exhausted.join(" | "));
  });

  test("an effect outside the declared blast radius is refused however much money remains", () => {
    const r = check(base(), { kind: "deploy", target: { env: "production" } });
    assert.equal(r.affordable, false);
    assert.match(r.exhausted.join(" "), /outside declared blast radius/);
  });

  test("an effect inside the blast radius is allowed", () => {
    assert.equal(check(base(), { kind: "deploy", target: { env: "staging" } }).affordable, true);
  });

  test("several dimensions can be exhausted at once, and all are reported", () => {
    const s = withEffects(
      [{ reversibility: "IRREVERSIBLE", status: "COMMITTED" }, { reversibility: "IRREVERSIBLE", status: "COMMITTED" }],
      { spendUsd: 500, startedAt: new Date(Date.now() - 9 * 3600e3).toISOString() }
    );
    const r = check(s, { reversibility: "IRREVERSIBLE", target: { env: "production" } });
    assert.equal(r.exhausted.length, 4, "every exhausted dimension should be named, not just the first");
  });

  test("a mission with no budget is reported as such rather than silently unlimited", () => {
    const r = check(base({ budget: null }));
    assert.equal(r.affordable, true);
    assert.match(r.reason, /no budget declared/);
  });
});

describe("reporting", () => {
  test("the summary names all three spendable dimensions once cost is reported", () => {
    const out = fmt(base({ spendUsd: 12, costReports: 1 }));
    assert.match(out, /\$12\/100/);
    assert.match(out, /m\/120m/);
    assert.match(out, /irreversible 0\/2/);
  });

  test("with nothing reporting cost it says so, rather than showing $0", () => {
    // $0 and "unmeasured" are indistinguishable on a dashboard, which is how a
    // budget dimension quietly stops being enforced while still being displayed.
    const out = fmt(base({ spendUsd: 0, costReports: 0 }));
    assert.match(out, /nothing reporting cost/);
    assert.ok(!/\$0\//.test(out));
  });

  // Added with the money-state work. `toFixed(0)` on this line meant every
  // spend under a dollar printed as `$0` — the same string the test above
  // exists to forbid, arrived at from the opposite direction.
  test("a sub-dollar spend keeps enough digits to not be a zero", () => {
    const out = fmt(base({ spendUsd: 0.0038, costReports: 1 }));
    assert.match(out, /\$0\.0038\/100/);
    assert.ok(!/\$0\/100/.test(out), "a measured $0.0038 rendered as `$0`");
  });

  test("the formatter is scannable for whole dollars and honest for fractions", () => {
    assert.equal(fmtUsd(0), "$0");
    assert.equal(fmtUsd(12), "$12");
    assert.equal(fmtUsd(12.5), "$12.50");
    assert.equal(fmtUsd(0.0038), "$0.0038");
    assert.equal(fmtUsd(0.00004), "$<0.0001");
    assert.equal(fmtUsd(NaN), "$—");
  });
});

describe("a cap nothing has measured is named rather than silently permissive", () => {
  // `c.usd >= b.usd` is `0 >= 100` forever when nothing reports cost — the cap
  // has not failed, it has ceased to exist (CLAUDE.md rule 11). It stays
  // permissive on purpose: refusing would end every mission whose participant
  // cannot report. It stops being silent.
  test("an unmeasured money dimension is reported by the check, and still affordable", () => {
    const r = check(base({ spendUsd: 0, costReports: 0 }), { kind: "file.write" });
    assert.equal(r.affordable, true, "an unmeasured dimension must not refuse the mission");
    assert.ok(r.unenforceable.includes("usd"),
      "the check permitted against a cap nothing could have tripped and said nothing");
  });

  test("a measured dimension is enforceable again", () => {
    assert.ok(!unenforceable(base({ spendUsd: 12, costReports: 1, tokenReports: 1 })).includes("usd"));
  });

  test("a mission with no budget declares nothing, so nothing is unenforceable", () => {
    assert.deepEqual(unenforceable(base({ budget: null })), []);
  });
});
