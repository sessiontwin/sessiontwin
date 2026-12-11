/**
 * Every department standard now carries a "deliverable first" rule.
 *
 * `src/lib/department-templates.js` was edited (lane S7, 2026-09-24) to add
 * one rule to each of the 18 `standard.body` strings: the deliverable comes
 * first and is usable/sendable as it stands wherever the facts allow; checks,
 * notes and open questions follow afterward in a separate block; where one
 * founder (or, for `cs`, reviewer) decision is open, both versions go in
 * place instead of a placeholder; HOLD is permitted only for a named legal,
 * safety or send-gate reason. The trial in
 * `docs/evidence-department-trial-2026-09-23/README.md` found employees
 * handing back a note with a HOLD placeholder instead of the deliverable —
 * this rule is the fix, and this suite is the only thing that checks it
 * landed, and stayed landed, in every department's own words.
 *
 * `test/every-department-template-composes.test.js` proves every template
 * still composes and fits the wire limits; it does not read what the rule
 * SAYS. This file does.
 *
 * WHAT THIS DOES NOT PROVE: that the rule changes what a hired employee
 * actually sends back. No mechanical check grades that — the trial that
 * found the HOLD placeholder was n=1 per department, and re-running it
 * against these standards is future work, not this suite's job.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { DEPARTMENT_TEMPLATES } from "../src/lib/department-templates.js";

const ids = Object.keys(DEPARTMENT_TEMPLATES);

// A rule announcing "THE <NOUN> COME(S) FIRST" — every department phrases the
// noun differently ("THE WORK", "THE DOCUMENT", "THE DRAFTS", "THE SENDABLE
// TEXT", ...), so only the fixed frame is matched.
const COMES_FIRST = /THE [A-Z ]+ COMES? FIRST/;
const BOTH_VERSIONS = /both\s+versions in place/;
const HOLD_CLAUSE = /HOLD\s+(?:a passage\s+)?only for a\s+(?:named\s+)?legal,\s*safety or send-gate reason/;
const OPEN_DECISION = /(founder|reviewer) (choice|decision)/i;

describe("every department standard puts the deliverable first", () => {
  it("the catalogue is not empty", () => {
    assert.ok(ids.length > 0, "DEPARTMENT_TEMPLATES is empty — this suite would grade nothing");
  });

  for (const id of ids) {
    it(`${id}: carries a deliverable-first rule with all four required clauses`, () => {
      const body = DEPARTMENT_TEMPLATES[id].standard.body.replace(/\s+/g, " ");
      const start = body.search(COMES_FIRST);
      assert.ok(
        start !== -1,
        `${id}'s standard has no "THE ... COMES FIRST" rule. The deliverable-first ` +
        "rule added 2026-09-24 to answer the department trial's HOLD-placeholder finding is missing.",
      );
      // The rule is short (one paragraph); a 500-char window from its start
      // is generous enough to hold the rest of it and nothing further.
      const rule = body.slice(start, start + 500);
      assert.ok(
        BOTH_VERSIONS.test(rule),
        `${id}'s deliverable-first rule does not say "both versions in place" — ` +
        "the fix for one open founder decision is missing, so the old failure mode " +
        "(a note with a placeholder instead of the deliverable) is still legal here.",
      );
      assert.ok(
        HOLD_CLAUSE.test(rule),
        `${id}'s deliverable-first rule does not bound HOLD to a named legal, safety ` +
        "or send-gate reason — without that bound, HOLD is unrestricted again, which is " +
        "exactly the escape hatch the trial found being used.",
      );
      assert.ok(
        OPEN_DECISION.test(rule),
        `${id}'s deliverable-first rule does not name whose open decision it is ` +
        "(founder's or reviewer's) — an unattributed \"one decision open\" cannot be routed.",
      );
    });
  }

  it("marketing's rule is counted among the rules that win, not lost beneath one that already allowed the old HOLD", () => {
    const body = DEPARTMENT_TEMPLATES.marketing.standard.body;
    // The department already had a numbered "SECOND" rule permitting HOLD
    // whenever a piece cannot exist without an unsettled claim — the exact
    // path the trial's marketing HOLD placeholder took. A plain numbered
    // rule below SECOND would lose to it and do nothing; the fix must be
    // counted among the rules that win, in ordinal position after SECOND,
    // and must say explicitly that it narrows SECOND.
    assert.match(body, /FOUR RULES WIN WHENEVER ANYTHING BELOW THEM COLLIDES/,
      "marketing's winning-rules count was not raised to FOUR when the new rule was added");
    const iFirst = body.indexOf("FIRST, YOU ALWAYS DELIVER");
    const iSecond = body.indexOf("SECOND, NOTHING UNSETTLED TRAVELS");
    const iThird = body.indexOf("THIRD, THE SOURCE RULES");
    const iFourth = body.indexOf("FOURTH, THE SENDABLE TEXT COMES FIRST");
    for (const [name, idx] of [["FIRST", iFirst], ["SECOND", iSecond], ["THIRD", iThird], ["FOURTH", iFourth]]) {
      assert.ok(idx !== -1, `marketing standard is missing its "${name}" winning rule`);
    }
    assert.ok(iFirst < iSecond && iSecond < iThird && iThird < iFourth,
      "marketing's winning rules are out of order — FOURTH must sit after SECOND to narrow it, not before it");
    const fourthParagraph = body.slice(iFourth, iFourth + 300);
    assert.match(fourthParagraph, /this narrows SECOND/,
      "marketing's FOURTH rule does not say it narrows SECOND — without that sentence, " +
      "SECOND's own \"put HOLD on the first line whenever a piece cannot exist without an " +
      "unsettled claim\" still reads as an unqualified license to hand back a HOLD instead of a draft");
  });

  it("legal's deliverable-first rule follows its status-line rule and leaves it untouched", () => {
    const body = DEPARTMENT_TEMPLATES.legal.standard.body;
    // Rule 4 (pre-existing): every draft opens with a status line naming it a
    // draft, who reviews it, and what is unresolved — that line is legal's
    // send-gate, and the new deliverable-first rule must sit AFTER it, never
    // replace or precede it, or a draft could go out with no counsel-review
    // marker at all.
    const STATUS_LINE_RULE = "4. IT MARKS ITS OWN STATUS. Every draft opens with a line naming it a draft,\n   who must review it, and what is unresolved. Delete that line only when a\n   human tells you to.";
    assert.ok(
      body.includes(STATUS_LINE_RULE),
      "legal's rule 4 (the counsel-review status line) is missing or was edited — " +
      "it must stay exactly as it was; only a new rule 5 was meant to be added after it",
    );
    const iStatus = body.indexOf(STATUS_LINE_RULE);
    const iDeliverable = body.search(/THE DRAFT ITSELF COMES FIRST/);
    assert.ok(iDeliverable !== -1, "legal's deliverable-first rule is missing");
    assert.ok(iStatus < iDeliverable,
      "legal's deliverable-first rule sits before the status-line rule — a draft could " +
      "then be handed back before it is marked with who must review it");
    const deliverableRule = body.slice(iDeliverable, iDeliverable + 300);
    assert.match(deliverableRule, /after its status line/,
      "legal's deliverable-first rule does not say it comes after the status line — " +
      "without that phrase the two rules can drift apart silently");
  });

  // The rule-count edit touched several departments' opening summary line
  // ("Good work has N properties") as well as the numbered list itself. A
  // count that drifts from the list it summarizes teaches the wrong number to
  // a customer's employee reading only the summary line — which is exactly
  // what happened to product ("Six") and analytics ("Eight") in this lane's
  // first round. So the checked set is DERIVED from every body, never a
  // hand-written list of departments: a department that states a count is
  // checked whether or not anyone remembered to add it here.
  const WORD_TO_NUMBER = {
    one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
    eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
    seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
  };
  const COUNT_CLAIM = /\b([A-Za-z]+|\d+) properties\b/gi;
  // A top-level list item: an unindented "N. " at the start of a line.
  // Indented continuation lines and lettered lists (E1., E2.) are not items.
  const TOP_LEVEL_ITEM = /^(\d+)\.\s/gm;

  function statedCounts(body) {
    const out = [];
    for (const m of body.matchAll(COUNT_CLAIM)) {
      const w = m[1].toLowerCase();
      const n = /^\d+$/.test(w) ? Number(w) : WORD_TO_NUMBER[w];
      if (n) out.push({ word: m[1], n });
    }
    return out;
  }
  const topLevelItems = (body) => [...body.matchAll(TOP_LEVEL_ITEM)].map((m) => Number(m[1]));
  const oneToN = (n) => Array.from({ length: n }, (_, i) => i + 1);

  const claimed = ids.filter((id) => statedCounts(DEPARTMENT_TEMPLATES[id].standard.body).length > 0);

  it("the stated-count check is derived from the catalogue and covers the departments whose count went wrong", () => {
    // If the claim pattern stopped matching, every per-department check below
    // would pass by iterating nothing (rule 11). Product and analytics are
    // named because they are the two whose count words were wrong before.
    for (const id of ["product", "analytics"]) {
      assert.ok(claimed.includes(id),
        `${id} no longer reads as stating a property count — either its "N properties" ` +
        "sentence was removed or this suite's claim pattern went blind");
    }
    assert.ok(claimed.length >= 7,
      `only ${claimed.length} department(s) read as stating a property count (${claimed.join(", ")}); ` +
      "seven did on 2026-09-24 — the claim pattern may have gone blind");
  });

  for (const id of claimed) {
    it(`${id}: its stated property count equals the numbered list, numbered exactly 1..n`, () => {
      const body = DEPARTMENT_TEMPLATES[id].standard.body;
      const items = topLevelItems(body);
      assert.deepEqual(items, oneToN(items.length),
        `${id}: the numbered list reads ${JSON.stringify(items)} — a gap, a duplicate or an ` +
        "out-of-order number means the list and its count cannot both be right");
      for (const { word, n } of statedCounts(body)) {
        assert.equal(n, items.length,
          `${id}: standard says "${word} properties" (${n}) but the numbered list has ${items.length} items`);
      }
    });
  }

  it("every numbered list in every standard runs 1..n with no gap or repeat", () => {
    // Applies to departments that state no count too: a list that skips a
    // number reads as a rule deleted without its neighbours being renumbered.
    for (const id of ids) {
      const items = topLevelItems(DEPARTMENT_TEMPLATES[id].standard.body);
      assert.deepEqual(items, oneToN(items.length),
        `${id}: the numbered list reads ${JSON.stringify(items)}, not 1..${items.length}`);
    }
  });
});
