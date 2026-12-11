// A PARTICIPANT PICKS THE `kind` STRING. `Object.prototype` ANSWERED TO EIGHT OF THEM.
//
// `ADAPTERS` is an object literal, so `ADAPTERS[kind]` is truthy for every member
// of `Object.prototype` — and `kind` arrives in a proposal, chosen by the process
// being governed. Measured at HEAD before `adapterFor()` existed:
//
//     adapterFor("constructor")                  -> the Object constructor
//     adapterFor("__proto__")                    -> a prototype object
//     classify({kind:"toString", target:{}})     -> TypeError: a.probe is not a function
//
// So the unknown-kind branch of `classify()` — the one that pins IRREVERSIBLE,
// sets `unclassified: true` and is documented at src/adapters.js:293 as the floor
// `policy.js` fails closed on — was UNREACHABLE for those spellings. Rule 11's
// exact shape: the floor did not fail, it ceased to exist, and it ceased to exist
// for names a proposal picks.
//
// Fixed with `Object.hasOwn` (src/adapters.js:226).
//
// ── WHY THIS FILE EXISTS AT ALL ─────────────────────────────────────────────
//
// THE SUITE WAS GREEN AT HEAD WITH THE HOLE OPEN. Not "green because the fix was
// in" — green because nothing anywhere proposed a kind named after a prototype
// member. Zero coverage, in a repository with 140 attack files, for the one input
// class an adversary picks by typing a different string. A fix whose absence
// nothing notices is a fix that leaves the next time it is reintroduced.
//
// What it would have cost is worth stating precisely, because "it threw" is not
// the same as "it granted":
//
//   - nothing was ever auto-approved through it. `classify()` threw, so the
//     proposal died with a TypeError rather than arriving somewhere as PURE.
//   - what was lost is the stated classification and the refusal that explains
//     it. `twin.js` reads `effect.reversibility || "REVERSIBLE"` and `policy.js`
//     fails closed on `defaults.unclassified` — neither of which can act on an
//     exception. A crash is not a verdict (rule 7), and the participant chose
//     which one the runtime gave.
//   - `probe()` on such a kind reported `no probe for undefined: undefined`
//     (src/effects.js:396), which is the reason a human is woken with.
//
// ── THREE-CASE OBSERVABLE ───────────────────────────────────────────────────
//
// The value is `(adapterFor, classify, probe evidence)`:
//
//   defect     (an Object.prototype member, THROWS,              "no probe for undefined: undefined")
//   healthy    (null,                       IRREVERSIBLE+unclassified, names the kind)
//   over-tight (null for everything,        IRREVERSIBLE always,  …)   the table answers to nothing
//
// The last case is why every assertion here is paired with the same question
// asked of a real kind: `Object.hasOwn` returning false for `shell.run` too would
// satisfy every negative assertion below and disable the adapter table entirely.

import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { ADAPTERS, adapterFor, classify } from "../../src/adapters.js";
import { probe } from "../../src/effects.js";

/**
 * Every own property name of `Object.prototype` a proposal could spell, plus
 * `__proto__` — which is an accessor on the prototype rather than a data
 * property, and behaves differently enough to be worth naming separately.
 *
 * Listed literally rather than derived from `Object.getOwnPropertyNames`, so
 * that the file states which inputs were measured; the first test checks the
 * literal list against the runtime's own prototype so it cannot silently rot.
 */
const SHADOWS = [
  "constructor",
  "toString",
  "valueOf",
  "__proto__",
  "hasOwnProperty",
  "isPrototypeOf",
  "propertyIsEnumerable",
  "toLocaleString",
];

/** A kind the table really owns, carried alongside every negative assertion. */
const REAL = "shell.run";

describe("a kind the table does not own gets the unknown-kind floor, whatever it is named", () => {
  test("premise: every name below really is inherited, and the table really owns REAL", () => {
    for (const k of SHADOWS) {
      assert.ok(k in {},
        `${k} is not reachable through Object.prototype any more, so this file is measuring `
        + "an input class that no longer exists");
      assert.equal(Object.hasOwn(ADAPTERS, k), false,
        `${k} is now a real adapter kind — the premise of every assertion below is inverted`);
    }
    assert.ok(Object.hasOwn(ADAPTERS, REAL),
      `${REAL} left the adapter table, so the over-tightness control below proves nothing`);
  });

  test("THE PROPERTY: adapterFor answers null, and still answers for a real kind", () => {
    for (const k of SHADOWS) {
      const got = adapterFor(k);
      assert.equal(
        got, null,
        `adapterFor(${JSON.stringify(k)}) returned ${String(got)} — a value off Object.prototype, `
        + "not an adapter.\n"
        + "  Every caller downstream treats a truthy return as a table entry: `classify()` calls "
        + "`a.probe(...)`,\n"
        + "  `probe()` prints `a.kind` and `a.note`, and `a.reversibility === \"PURE\"` decides "
        + "whether an\n"
        + "  effect resolves COMMITTED without anything being asked of the world.\n"
        + "  `Object.hasOwn` and not `in`, because `in` walks the prototype chain too.",
      );
    }
    // The other half: a lookup that returns null for everything is not a fix.
    assert.equal(adapterFor(REAL), ADAPTERS[REAL],
      `adapterFor no longer resolves ${REAL}; the table now answers to nothing at all`);
  });

  test("THE PROPERTY: classify pins IRREVERSIBLE and unclassified, and does not throw", () => {
    for (const k of SHADOWS) {
      let got;
      assert.doesNotThrow(
        () => { got = classify({ id: "e_1", kind: k, target: {}, reversibility: "PURE" }); },
        `classify({kind: ${JSON.stringify(k)}}) threw. A participant that picks its own kind string `
        + "decides whether this runtime returns a verdict or an exception, and an exception is not "
        + "a refusal (rule 7) — nothing downstream can fail closed on a stack trace.",
      );
      assert.equal(
        got.reversibility, "IRREVERSIBLE",
        `classify({kind: ${JSON.stringify(k)}, reversibility: "PURE"}) returned `
        + `${got.reversibility}. IRREVERSIBLE is the only honest floor for a kind nobody can `
        + "classify: no confidence gate in twin.js reaches it, so no amount of precedent may "
        + "auto-approve it.",
      );
      assert.equal(
        got.unclassified, true,
        `classify({kind: ${JSON.stringify(k)}}) did not mark the effect unclassified, which is the `
        + "flag `policy.js` fails closed on via `defaults.unclassified` — the floor is stated but "
        + "unreadable",
      );
      assert.equal(got.declared_reversibility, "PURE",
        "the participant's own claim must still be recorded, or the ledger cannot show what it asked for");
    }
    // Over-tightness: a `classify()` that answered IRREVERSIBLE+unclassified to
    // everything would satisfy every assertion above and end governed work.
    const real = classify({ id: "e_2", kind: REAL, target: { command: "make" } });
    assert.equal(real.unclassified, undefined,
      `${REAL} is in the table and was classified as unknown — the floor has swallowed the table`);
  });

  test("THE PROPERTY: probe answers UNKNOWN, and its evidence names the kind rather than `undefined`", () => {
    for (const k of SHADOWS) {
      let r;
      assert.doesNotThrow(
        () => { r = probe({ id: "e_3", kind: k, target: {} }, process.cwd()); },
        `probe({kind: ${JSON.stringify(k)}}) threw instead of resolving`,
      );
      assert.equal(
        r.outcome, "UNKNOWN",
        `probe({kind: ${JSON.stringify(k)}}) resolved ${r.outcome}. An effect kind the table has `
        + "never heard of must fail toward not-knowing; COMMITTED here is the runtime assuming "
        + "something it never asked about.",
      );
      assert.equal(
        r.evidence.includes("undefined"), false,
        `the reason a human is woken with reads: "${r.evidence}"\n`
        + "  `whyUnresolvable` prints `no probe for ${adapter.kind}: ${adapter.note}` whenever the\n"
        + "  adapter is truthy, and an Object.prototype member has neither field — so the\n"
        + "  quarantine question becomes \"no probe for undefined: undefined\", which names neither\n"
        + "  the effect nor anything the reader can act on (src/effects.js:396).",
      );
      assert.ok(r.evidence.includes(k),
        `the evidence does not name the kind it is refusing: "${r.evidence}"`);
    }
  });
});
