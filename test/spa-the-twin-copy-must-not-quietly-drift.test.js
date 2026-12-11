/**
 * A SYNC OBLIGATION THAT ONLY EXISTS IN A COMMENT IS NOT A GUARD.
 *
 * `src/lib/twin.js` declares its own duty in its header:
 *
 *   "First-class SPA copy (2026-08-30, base44 cutover step 2) … The
 *    `base44/shared/twin.js` copy still exists and is still the one every other
 *    current importer … reads … Keep the two in sync until every importer is
 *    repointed here and the base44 copy can be removed."
 *
 * Nothing enforced it. `diff base44/shared/twin.js src/lib/twin.js` differs
 * today by exactly the eight lines of that note and nothing else — the code is
 * identical — but no test in `test/` or `supabase/test/` compares the two, so
 * the day one side gains a token, a terminal state or a precedent rule, both
 * planes keep running and quietly disagree about the same question. This is the
 * shape `a-client-copy-of-*-must-not-quietly-drift.test.js` already guards for
 * five other symbols; `twin` was the one without a guard.
 *
 * The comparison is strict on purpose. The note is the ONE declared divergence;
 * everything else, comments included, must match, because "keep the two in
 * sync" is what the file itself asks for and a prose divergence is how a code
 * divergence gets explained away. When the extraction finally happens and the
 * base44 copy is deleted, this guard FAILS rather than skips — retire it
 * deliberately, the way `test/done-when-drift.test.js` requires.
 *
 * MUTATIONS THAT MUST TURN THIS FILE RED:
 *   · change any line of code in either copy without changing the other
 *   · add a fifth TERMINAL state to one side only
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BASE44_PATH = join(ROOT, "base44/shared/twin.js");
const SPA_PATH = join(ROOT, "src/lib/twin.js");

/**
 * The one divergence `src/lib/twin.js` declares, pinned by its own first and
 * last line rather than by a length. Everything outside it must match.
 */
const NOTE_FIRST = " * First-class SPA copy (2026-08-30, base44 cutover step 2). `departments.js`";
const NOTE_LAST = " * repointed here and the base44 copy can be removed.";

/** SPA source with the declared note removed; throws if the note is not there. */
function withoutDeclaredNote(lines) {
  const from = lines.indexOf(NOTE_FIRST);
  const to = lines.indexOf(NOTE_LAST);
  assert.ok(from > -1 && to >= from,
    "src/lib/twin.js no longer carries the SPA-copy note this guard is calibrated to. "
    + "If the note was reworded, re-pin NOTE_FIRST/NOTE_LAST here on the evidence of the change; "
    + "if the base44 copy is gone, retire this guard deliberately.");
  // The note is preceded by a lone " *" spacer line that belongs to it.
  const start = lines[from - 1] === " *" ? from - 1 : from;
  return [...lines.slice(0, start), ...lines.slice(to + 1)];
}

const exportsOf = (src) => [...src.matchAll(/^export (?:async )?(?:function|const) (\w+)/gm)]
  .map((m) => m[1]).sort();

describe("PREMISE — there really are two copies and one is the SPA's", () => {
  it("both files are on disk; this guard fails rather than skips if base44's is gone", () => {
    assert.ok(existsSync(BASE44_PATH),
      `${BASE44_PATH} not found. If the base44 copy was finally deleted, this guard's job is `
      + "done — retire it deliberately rather than letting it pass silently.");
    assert.ok(existsSync(SPA_PATH));
  });

  it("neither copy imports anything, so each really is self-contained", () => {
    // The note's claim. If one side grew an import, "verbatim copy" stopped
    // being true in a way byte comparison alone would not explain.
    assert.doesNotMatch(readFileSync(BASE44_PATH, "utf8"), /^import /m);
    assert.doesNotMatch(readFileSync(SPA_PATH, "utf8"), /^import /m);
  });

  it("the SPA copy is the one the SPA actually reads", () => {
    const departments = readFileSync(join(ROOT, "src/lib/departments.js"), "utf8");
    assert.match(departments, /from "\.\/twin\.js"/);
  });
});

describe("the two copies say the same thing", () => {
  const base = readFileSync(BASE44_PATH, "utf8");
  const spa = readFileSync(SPA_PATH, "utf8");

  it("they export the same surface", () => {
    assert.deepEqual(exportsOf(spa), exportsOf(base));
  });

  it("THE DEFECT THIS PREVENTS: nothing differs but the declared SPA-copy note", () => {
    const baseLines = base.split("\n");
    const spaLines = withoutDeclaredNote(spa.split("\n"));
    const firstDiff = spaLines.findIndex((line, i) => line !== baseLines[i]);
    assert.equal(
      firstDiff,
      -1,
      firstDiff === -1 ? "" : [
        "base44/shared/twin.js and src/lib/twin.js have drifted.",
        `first difference at line ${firstDiff + 1} of the compared text:`,
        `  base44: ${JSON.stringify(baseLines[firstDiff])}`,
        `  src   : ${JSON.stringify(spaLines[firstDiff])}`,
        "The browser runs the src copy and every base44 importer runs the other,",
        "so a divergence here is two planes disagreeing about the same precedent.",
      ].join("\n"),
    );
    assert.equal(spaLines.length, baseLines.length, "one copy has lines the other does not");
  });

  it("and the terminal vocabulary in particular is identical", () => {
    const terminal = /export const TERMINAL = \[([^\]]*)\]/;
    assert.deepEqual(terminal.exec(spa)?.[1], terminal.exec(base)?.[1]);
  });
});

describe("guards the guard", () => {
  it("a single changed code line is caught", () => {
    const base = readFileSync(BASE44_PATH, "utf8").split("\n");
    const drifted = withoutDeclaredNote(readFileSync(SPA_PATH, "utf8").split("\n"));
    const at = drifted.findIndex((l) => l.includes('export const TERMINAL'));
    assert.ok(at > -1, "HARNESS: TERMINAL not found in the compared text");
    drifted[at] = drifted[at].replace('"inconclusive"', '"inconclusive", "abandoned"');
    assert.notEqual(drifted.findIndex((line, i) => line !== base[i]), -1,
      "the comparison did not notice a fifth terminal state on one side only");
  });

  it("removing the note removes exactly the note and nothing else", () => {
    const spaLines = readFileSync(SPA_PATH, "utf8").split("\n");
    const trimmed = withoutDeclaredNote(spaLines);
    const removed = spaLines.length - trimmed.length;
    assert.equal(removed, 8, `the declared note is 8 lines; ${removed} were removed`);
    assert.ok(!trimmed.some((l) => l === NOTE_FIRST));
  });
});
