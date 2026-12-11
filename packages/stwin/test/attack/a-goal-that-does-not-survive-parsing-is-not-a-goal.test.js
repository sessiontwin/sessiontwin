// Both self-build missions ran with a one-character goal.
//
// MEASURED 2026-08-10. `.stwin/build-backlog.yaml` was written as YAML, in the
// obvious shape for a paragraph of prose:
//
//     - id: probe-budget-matches-the-command
//       goal: >
//         The `done_when` probe refuses work it should have accepted…
//
// `parseMinimalYaml` had no block-scalar case, so `goal` parsed as the string
// `">"`. 1193 characters became 1. No error, no warning, nothing on the ledger:
// the mission started, the contract was frozen, and the only field that says
// WHAT to do was gone.
//
// It went undetected because the shipped `.stwin/build-backlog.example.yaml`
// uses quoted one-line goals exclusively — so nothing in the repository ever
// exercised the path, in the file whose own comments are about mechanisms that
// are built and not connected.
//
// And the loss was not the worst of it. Continuation lines fell through to the
// key/value branch and were re-read as YAML, so a prose line beginning `word:`
// became a FIELD on the item. The check did not fail; it stopped being a check
// and became an input (rule 11).
//
// THE DISTINGUISHING OBSERVABLE (rule 4). A goal is parsed and its LAST sentence
// is asserted present. Asserting only "not empty" or "starts with The" would
// pass against a parser that keeps the first line and drops the rest, which is
// one plausible half-fix.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { parseBacklogContent } from "../../src/backlog.js";

const FOLDED = `repo: stwin
parent_goal: "self build"

items:
  - id: first
    goal: >
      The probe refuses work it should have accepted, because its budget
      is smaller than the commands it is pointed at.

      Close it at the layer the defect lives at.
    done_when: "node --test test/a.test.js"
    participant: claude-code
  - id: second
    goal: "a plain quoted goal"
    done_when: "true"
    participant: claude-code
`;

describe("a goal that does not survive parsing is not a goal", () => {
  test("a folded goal arrives whole — including its LAST sentence", () => {
    const doc = parseBacklogContent(FOLDED);
    const goal = doc.items[0].goal;

    assert.notEqual(goal, ">", "the block header was stored as the value — the goal is gone");
    assert.ok(goal.length > 100, `the goal is ${goal.length} characters: ${JSON.stringify(goal)}`);
    assert.match(goal, /^The probe refuses work/, goal);
    assert.match(goal, /Close it at the layer the defect lives at\.$/,
      `the tail of the block was dropped: ${JSON.stringify(goal)}`);
  });

  test("folding joins lines with spaces and keeps a blank line as a break", () => {
    // The distinction that makes `>` worth supporting at all: prose reflows,
    // paragraphs survive. `|` would give the founder's line wrapping meaning it
    // does not have.
    const goal = parseBacklogContent(FOLDED).items[0].goal;
    assert.match(goal, /budget\n?\s*is smaller|budget is smaller/, goal);
    assert.match(goal, /\n\nClose it|\nClose it/, `the paragraph break did not survive: ${JSON.stringify(goal)}`);
  });

  test("the field AFTER a block is still parsed", () => {
    // The off-by-one that a block-consuming parser invites: resume one line too
    // far and the next key vanishes. Here that would silently drop `done_when`
    // — the contract itself — which fails in exactly the same silent way as the
    // bug being fixed.
    const item = parseBacklogContent(FOLDED).items[0];
    assert.equal(item.done_when, "node --test test/a.test.js",
      `the key after the block was skipped: ${JSON.stringify(item)}`);
    assert.equal(item.participant, "claude-code");
  });

  test("a second item after a block is still an item", () => {
    const doc = parseBacklogContent(FOLDED);
    assert.equal(doc.items.length, 2, JSON.stringify(doc.items.map((i) => i.id)));
    assert.equal(doc.items[1].id, "second");
    assert.equal(doc.items[1].goal, "a plain quoted goal");
  });

  test("prose inside a block cannot invent a field", () => {
    // The sharp half. `note:` and `run:` here are English, not YAML — and the
    // old loop read them as keys on the item, so a paragraph could add fields
    // to a frozen contract.
    const doc = parseBacklogContent(`items:
  - id: x
    goal: >
      Fix the probe. note: this sentence is prose, not a field.
      run: rm -rf / is also prose.
    done_when: "true"
    participant: claude-code
`);
    const item = doc.items[0];
    assert.deepEqual(Object.keys(item).sort(), ["done_when", "goal", "id", "participant"],
      `prose became a field: ${JSON.stringify(item)}`);
    assert.equal(item.run, undefined, "a sentence beginning `run:` became a command");
    assert.match(item.goal, /note: this sentence is prose/, "…and it must still be IN the goal");
  });

  test("a literal block keeps its line breaks", () => {
    const doc = parseBacklogContent(`items:
  - id: x
    goal: |
      line one
      line two
    done_when: "true"
    participant: claude-code
`);
    assert.equal(doc.items[0].goal, "line one\nline two");
  });

  test("a top-level folded value works too", () => {
    const doc = parseBacklogContent(`parent_goal: >
  the company builds
  itself
items:
  - id: x
    goal: "g"
    done_when: "true"
    participant: claude-code
`);
    assert.equal(doc.parent_goal, "the company builds itself");
    assert.equal(doc.items.length, 1, "the items list after a top-level block was lost");
  });

  describe("what it cannot represent, it refuses (rule 7)", () => {
    // This parser will never be all of YAML. The failure that matters is not
    // "unsupported" — it is "unsupported and silent", which is what produced a
    // one-character goal with a clean exit code.

    test("a block header with nothing under it names the key and stops", () => {
      assert.throws(() => parseBacklogContent(`items:
  - id: x
    goal: >
    done_when: "true"
    participant: claude-code
`), (err) => {
        assert.match(err.message, /goal/, `the refusal must name the key: ${err.message}`);
        assert.match(err.message, /empty|nothing is indented/i, err.message);
        return true;
      });
    });

    test("an explicit indentation indicator is refused, not guessed at", () => {
      assert.throws(() => parseBacklogContent(`items:
  - id: x
    goal: >2
        text
    done_when: "true"
    participant: claude-code
`), /not supported/);
    });
  });

  test("the shipped example still parses — the control", () => {
    // Without this, every assertion above would hold against a parser that
    // throws on everything: the guard would pin "nothing works". The example is
    // the file the product tells operators to copy.
    const doc = parseBacklogContent(`repo: stwin
parent_goal: "The product builds itself to Gate 2"

items:
  - id: a
    goal: "Self-build backlog runner with dependency chain"
    done_when: "node --test test/backlog.test.js"
    participant: claude-code
    depends: []
  - id: b
    goal: "Fleet coordinator"
    done_when: "true"
    participant: claude-code
    depends: [a]
`);
    assert.equal(doc.items.length, 2);
    assert.equal(doc.items[0].goal, "Self-build backlog runner with dependency chain");
    assert.deepEqual(doc.items[1].depends, ["a"]);
  });
});
