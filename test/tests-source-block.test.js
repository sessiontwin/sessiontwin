/**
 * The reader that tells a branch from a sentence about a branch.
 *
 * `test/absent-is-not-empty.test.js` was, until 2026-09-06, four bare regexes
 * over whole JSX files. Deleting the entire absence branch from
 * `EmployeesView.jsx` and leaving a comment that QUOTED the deleted code kept
 * all four green — while an unread roster fell through to "No employees yet"
 * with a Hire button, which is the §38 offence that file exists to prevent.
 *
 * Every case here is a fixture string, so the shape can be proved without
 * writing to a component four other people are also editing.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { blankComments, branchBody } from "./tests-source-block.js";

const ABSENCE_BRANCH = `  if (!Array.isArray(team)) {
    return (
      <>
        <p className="page-sub">
          Employees could not be read just now. Nothing was changed.
        </p>
      </>
    );
  }
`;
const COMPONENT = (branch) => `export default function EmployeesView({ team, onHire }) {
  const emps = team || [];
${branch}
  if (!emps.length) {
    return <p>No employees yet. Hire someone.</p>;
  }
  return <ul>{emps.map((e) => <li key={e.id}>{e.name}</li>)}</ul>;
}
`;

const CONDITION = /^\s*!\s*(measured|Array\.isArray\(\s*team\s*\))\s*$/;

describe("a comment describing a guard is not a guard", () => {
  it("finds the real branch and bounds the slice to its own braces", () => {
    const b = branchBody(COMPONENT(ABSENCE_BRANCH), CONDITION);
    assert.ok(b, "the branch is right there");
    assert.equal(b.condition.trim(), "!Array.isArray(team)");
    assert.match(b.body, /Employees could not be read/);
    assert.match(b.body, /Nothing was changed/);
    // The window stops at the branch. Bleeding into the empty state below is
    // how a `slice(at, at + 1600)` guard passes on the wrong text.
    assert.doesNotMatch(b.body, /No employees yet|Hire someone/);
  });

  it("THE MUTATION: branch deleted, comment left quoting it", () => {
    const quoted = "  /* deleted, quoted so the reader knows what was here:\n"
      + ABSENCE_BRANCH.split("\n").map((l) => "   * " + l).join("\n")
      + "\n   */\n";
    const mutant = COMPONENT(quoted);

    // Every assertion the old guard made still passes on this file. That is
    // the defect, pinned, so nobody re-introduces the shape believing it works.
    assert.match(mutant, /Array\.isArray\((team|missions)\)/);
    assert.match(mutant, /if \(!(measured|Array\.isArray)/);
    assert.match(mutant, /could not be read/);
    assert.match(mutant, /Nothing was changed/);

    // And the reader is not fooled.
    assert.equal(branchBody(mutant, CONDITION), null, "a quoted branch was read as a branch");
    assert.doesNotMatch(blankComments(mutant), /Array\.isArray/, "the condition survived comment blanking");
  });

  it("blanking keeps every byte offset, so a reported index still points at the real line", () => {
    const src = "a();\n/* two\n   lines */\nb();\n";
    const out = blankComments(src);
    assert.equal(out.length, src.length);
    assert.equal(out.split("\n").length, src.split("\n").length);
    assert.equal(out.indexOf("b()"), src.indexOf("b()"));
  });
});

/** A single quote, built rather than written, so this file's own fixtures
 *  cannot be mistaken for the delimiters they are testing. */
const SQ = String.fromCharCode(39);

describe("a string literal is not a comment — the hole that made three guards green", () => {
  /* Until 2026-09-06 `blankComments` was string-blind by design, and the cost
   * was not the one its docstring named. A block-comment opener INSIDE A STRING
   * LITERAL opened block mode and blanked every byte to the next closer.
   * Measured on the real files: fencing a live
   * `loadRecentMissions(sr, workspace.id)` call in `route_question` between two
   * such string literals left
   * `supabase/test/the-model-drafts-and-never-decides.test.mjs` at 24 pass /
   * 0 fail — the founder's mission rows one prompt away from a third-party
   * model, with the cage reporting green. The same two literals defeated
   * `absent-is-not-empty` on the §38 sentence it is named for, and blinded the
   * founder-instruct drift scan. Every caller asserts with `doesNotMatch` or
   * `RegExp.test`, so the direction of that failure was always GREEN.
   *
   * These cases are the grading the instrument did not have: before this file
   * gained them its seven cases covered comments, JSX braces, brace-less `if`
   * and unterminated blocks — everything except the input that broke it. */

  const OPEN = "/" + "*";
  const CLOSE = "*" + "/";

  it("a block-comment opener inside a double-quoted string opens nothing", () => {
    const src = `const s = "${OPEN}"; const guard = !Array.isArray(team);`;
    assert.equal(blankComments(src), src);
  });

  it("a block-comment opener inside a single-quoted string opens nothing", () => {
    const src = `const s = ${SQ}${OPEN}${SQ}; const guard = !Array.isArray(team);`;
    assert.equal(blankComments(src), src);
  });

  it("THE MUTATION: a guard fenced between two string literals stays visible", () => {
    /* The exact shape that defeated the cage. `rows` must survive blanking. */
    const src = [
      `const open = "${OPEN}";`,
      `const rows = await loadRecentMissions(sr, workspace.id);`,
      `const close = "${CLOSE}";`,
    ].join("\n");
    assert.match(blankComments(src), /loadRecentMissions\(sr, workspace\.id\)/);
  });

  it("a URL's // inside a string does not blank the rest of the line", () => {
    const src = `const u = "https://api.example.com/x"; const g = !Array.isArray(team);`;
    assert.equal(blankComments(src), src);
  });

  it("a template literal's opener opens nothing, across lines", () => {
    const src = "const t = `a\n" + OPEN + " text " + CLOSE + "\nb`; const g = !Array.isArray(team);";
    assert.equal(blankComments(src), src);
  });

  it("an apostrophe in JSX prose is still text, not a string delimiter", () => {
    /* The original reason strings were left alone entirely. A quote with no
     * partner on its own line must not swallow the code that follows it. */
    const src = `<h1>Who${SQ}s on.</h1>\nconst g = !Array.isArray(team);`;
    assert.equal(blankComments(src), src);
  });

  it("an escaped quote does not end the string early", () => {
    const src = `const s = "a\\"${OPEN}b"; const g = 1;`;
    assert.equal(blankComments(src), src);
  });

  it("a real comment AFTER a string is still blanked", () => {
    const src = `const s = "ok"; // gone`;
    assert.equal(blankComments(src), `const s = "ok";` + " ".repeat(src.length - 15));
  });
});

describe("rule 11 — what makes this stop being a reader", () => {
  it("JSX expression braces inside the body do not end it early", () => {
    const src = `if (!Array.isArray(team)) {
  return <ul>{team.map((t) => <li>{t.name}</li>)}</ul>;
}
const after = 1;`;
    const b = branchBody(src, CONDITION);
    assert.ok(b);
    assert.match(b.body, /t\.name/);
    assert.doesNotMatch(b.body, /const after/);
  });

  it("a brace-less single-statement if is not mistaken for a block", () => {
    // `if (!Array.isArray(team)) return null;` followed by an unrelated block:
    // taking the next `{` would hand back somebody else's body as this guard's.
    const src = "if (!Array.isArray(team)) return null;\nfunction other() { return 1; }";
    assert.equal(branchBody(src, CONDITION), null);
  });

  it("no matching condition returns null rather than the first block it finds", () => {
    assert.equal(branchBody("if (x) { return 1; }", CONDITION), null);
  });

  it("an unterminated block does not return a half-slice", () => {
    assert.equal(branchBody("if (!Array.isArray(team)) { return (", CONDITION), null);
  });
});
