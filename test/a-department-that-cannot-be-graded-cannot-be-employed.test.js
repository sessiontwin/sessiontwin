/**
 * A department that cannot be graded cannot be employed.
 *
 * THE MEASUREMENT (2026-09-04). This repository offers 18 departments. One —
 * engineering — can be finished by the runtime. The reason is not motivational:
 * the closed done-when vocabulary the cloud accepts is 14 keys, and 13 of them
 * run a test suite or a build. Nothing in the system could say what "finished"
 * meant for a document, so nothing in the system could employ a writer, and a
 * marketing employee was a name, an icon and a culture string.
 *
 * `docs/PLAN-EMPLOYEES.md` §2 already held the answer as prose: W1-W8, the
 * writer-standard, which a model is asked to follow. `src/lib/writer-standard.js`
 * decides the five of those that are decidable. This suite grades that module.
 *
 * THE DISTINGUISHING OBSERVABLE. Not "does the checker run" — it runs against
 * anything. The observable is whether a document that BREAKS each rule is
 * refused by the check written for that rule, and whether a document that obeys
 * them all passes. Both directions, because a checker that refuses everything
 * is as useless as one that refuses nothing, and only the second is obvious.
 *
 * WHAT THIS PROVES: W2, W3, W4 and W5 decide the thing they name.
 * WHAT IT DOES NOT PROVE: that a document passing them is good, true, or worth
 * publishing. W6 — whether a described capability actually runs — is the rule
 * that matters most and is not decidable by reading the prose that claims it.
 * `checkAll` returns the string "NOT_MEASURED" for it rather than a boolean, so
 * that a caller cannot let an absent check read as a passing one. One test below
 * exists solely to keep that property from being quietly turned into `true`.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdtempSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

import { checkAll, checkW2, checkW3, checkW4, checkW5, VERDICT_WORDS }
  from "../src/lib/writer-standard.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "writer-standard-"));
const doc = (name, body) => {
  const p = join(dir, name);
  writeFileSync(p, body);
  return p;
};

const COMPLIANT = `2026-09-04 — DRAFT, launch note

The run finished with no human in the loop. From its own ledger:

\`\`\`
exit 0 · 45s · 24,754 tok · $0.1702
✓ COMPLETE — verified, 1 participant launch(es)
\`\`\`

The predicate lives at \`src/lib/writer-standard.js\`.
`;

describe("a department that cannot be graded cannot be employed", () => {
  describe("the standard passes a document that obeys it", () => {
    it("a compliant document clears every decidable rule", () => {
      const r = checkAll(doc("good.md", COMPLIANT), ROOT);
      assert.equal(r.ok, true,
        `a compliant document must pass, or the standard refuses everything and decides nothing:\n` +
        ["W2", "W3", "W4", "W5", "AD"].map((k) => `  ${k}: ${r[k].detail}`).join("\n"));
    });

    it("the banner date is not mistaken for an unsupported number", () => {
      // The regression this caught on its first run: `\b\d[\d,.]*\b` does not
      // span a hyphen, so 2026-09-04 arrived as 2026, 09 and 04 and W2 refused
      // the exact banner shape W5 demands. A checker that fails its sibling's
      // requirement is worse than no checker.
      const r = checkW2(COMPLIANT);
      assert.deepEqual(r.unsupported, [],
        `the banner date must not read as a claim: ${r.detail}`);
    });
  });

  describe("each rule refuses the thing it names", () => {
    it("an ordered-list marker is not a claim, at the start of its own line", () => {
      /* The exemption for list markers tested `line + raw`, where `line` is the
       * text BEFORE the match — so for "2. Then this." it tested "2" against a
       * pattern requiring a trailing ". " and never fired. Dead from the first
       * commit. A runbook failed W2 on its own step numbers, and the agent that
       * hit it worked around the checker rather than loosening it, which is the
       * only reason it was reported instead of quietly edited away.
       *
       * Same mistake as the date one eight lines above it in the source:
       * filtering after extraction instead of stripping before. I fixed the
       * first and did not look at the line below. */
      const r = checkW2("2026-09-04 — DRAFT\n\n1. one\n2. two\n3. three\n");
      assert.deepEqual(r.unsupported, [],
        `step numbers are labels, not claims: ${r.detail}`);
      assert.deepEqual(checkW2("2026-09-04 — DRAFT\n\n1) one\n2) two\n").unsupported, [],
        "paren-style markers too");
    });

    it("W2 refuses a number that no printed output carries", () => {
      const r = checkW2("2026-09-04 — DRAFT\n\nIt handles 4200 missions a month.\n");
      assert.equal(r.ok, false);
      assert.ok(r.unsupported.includes("4200"), `expected 4200 to be named: ${r.detail}`);
    });

    it("W3 refuses a path that does not exist at HEAD", () => {
      const r = checkW3("See `src/lib/this-file-does-not-exist.js` for details.", ROOT);
      assert.equal(r.ok, false);
      assert.ok(r.missing.some((p) => p.includes("this-file-does-not-exist")), r.detail);
    });

    it("W3 accepts a path that does exist", () => {
      const r = checkW3("See `src/lib/writer-standard.js`.", ROOT);
      assert.equal(r.ok, true, r.detail);
    });

    it("W3 resolves a citation to the parent repository that defines this standard", () => {
      /* This workspace has two repositories: sessiontwin/ is nested inside the
       * workspace repo, and the documents that DEFINE the writer-standard live
       * in the parent. Resolving against one root only, W3 called
       * `docs/PLAN-EMPLOYEES.md` a stale path — the standard refusing a
       * citation to the plan that defines it. Found by the agent building the
       * marketing department, which had to cite the file without a slash to
       * get past it. A checker that forces a workaround teaches the workaround. */
      const r = checkW3("The standard is written in `docs/PLAN-EMPLOYEES.md`.", ROOT);
      assert.equal(r.ok, true,
        `a document in the parent repository is a real path, not a false claim: ${r.detail}`);
    });

    it("W3 reports an unreachable workspace document as unmeasurable, not absent", () => {
      /* A mission runs in a worktree off iCloud, by this project's own recipe,
       * and a worktree of sessiontwin has NO enclosing repository — its disk
       * parent is an ordinary directory. So docs/PLAN-EMPLOYEES.md, which
       * defines this standard, is genuinely unreachable from where the work
       * happens, and the first version told the writer their true citation was
       * a false claim. Measured when the first real marketing mission printed
       * that failure in its own launch note rather than choosing a cleaner run.
       *
       * From the main checkout the path resolves and `unmeasurable` is empty;
       * the shape of the answer is what this pins, in the only location a test
       * here can run. "I measured it absent" and "I could not measure it here"
       * are different answers and only one of them is the document's fault. */
      /* This suite runs in BOTH places, and the answer differs correctly by
       * place — which is the module's whole point and was very nearly the
       * test's undoing. From the main checkout the workspace document resolves
       * and `unmeasurable` is empty. From a mission worktree, which has no
       * enclosing repository, the same citation is unmeasurable. The first
       * version asserted the main-checkout half unconditionally and went red
       * in a worktree, inside a mission, on a document that was correct.
       *
       * So the shared property is asserted instead: the path is never reported
       * as a false claim, wherever this runs. */
      const here = checkW3("See `docs/PLAN-EMPLOYEES.md`.", ROOT);
      assert.equal(here.ok, true, here.detail);
      assert.deepEqual(here.missing, [],
        "a workspace document is never a false claim - it either resolves or is unmeasurable");

      /* The case that matters cannot be exercised from here, so it is built:
       * a git repository with no enclosing repository, which is exactly the
       * shape of a mission worktree. The first version of this test asserted
       * only the main-checkout half and could not fail — collapsing
       * `unmeasurable` to a constant empty array left it green. A test that
       * pins a property in the one location where the property is invisible
       * is the defect this repository's own skill corpus is named after. */
      const lone = mkdtempSync(join(tmpdir(), "no-parent-repo-"));
      execFileSync("git", ["init", "-q"], { cwd: lone });
      mkdirSync(join(lone, "src", "lib"), { recursive: true });
      writeFileSync(join(lone, "src", "lib", "real.js"), "export const x = 1;\n");

      const away = checkW3(
        "See `docs/PLAN-EMPLOYEES.md` and `src/lib/real.js` and `src/lib/never.js`.",
        lone,
      );
      assert.deepEqual(away.unmeasurable, ["docs/PLAN-EMPLOYEES.md"],
        `a workspace document unreachable from a parentless repo is unmeasurable, not absent: ${away.detail}`);
      assert.deepEqual(away.missing, ["src/lib/never.js"],
        "a path this repo could have held and does not is still a real absence");
      assert.equal(away.ok, false, "and one real absence still fails the check");
    });

    it("W3 still refuses a path that is in neither repository", () => {
      const r = checkW3("See `src/lib/no-such-file-anywhere.js`.", ROOT);
      assert.equal(r.ok, false,
        "widening to two roots must not widen to everything — the negative case is what makes the positive one mean something");
      assert.ok(r.missing.some((p) => p.includes("no-such-file-anywhere")), r.detail);
    });

    it("W4 refuses a verdict word no output carries", () => {
      const r = checkW4("2026-09-04 — DRAFT\n\nOur tests are green and the work is verified.\n");
      assert.equal(r.ok, false);
      assert.ok(r.uncited.includes("green"), r.detail);
      assert.ok(r.uncited.includes("verified"), r.detail);
    });

    it("W4 allows a verdict word the printed output does carry", () => {
      const r = checkW4("2026-09-04 — DRAFT\n\nThe suite is green.\n\n```\n# fail 0 — green\n```\n");
      assert.equal(r.ok, true, r.detail);
    });

    it("W5 refuses a first line that is not a banner", () => {
      assert.equal(checkW5("# Launch announcement\n\nbody").ok, false);
      assert.equal(checkW5("2026-09-04 — DRAFT, launch note\n").ok, true);
    });
  });

  describe("an absent artifact is FALSE, which is what it must be before the work", () => {
    it("checkAll on a missing file is not a pass", () => {
      const r = checkAll(join(dir, "never-written.md"), ROOT);
      assert.equal(r.ok, false);
      assert.equal(r.missingArtifact, true);
    });
  });

  describe("the rule that cannot be decided says so, and cannot be read as green", () => {
    it("W6 is the string NOT_MEASURED, never a boolean", () => {
      const r = checkAll(doc("w6.md", COMPLIANT), ROOT);
      assert.equal(r.W6, "NOT_MEASURED",
        "W6 asks whether a described capability actually runs. A regex cannot " +
        "reach that, and a boolean there would let an absent check read as a " +
        "passing one — the defect this repository names as its own.");
      assert.notEqual(r.W6, true);
      assert.equal(r.ok, true, "and it must not block an otherwise compliant document either");
    });

    it("the verdict vocabulary is closed and non-empty", () => {
      assert.ok(VERDICT_WORDS.length >= 5);
      assert.ok(Object.isFrozen(VERDICT_WORDS));
    });
  });
});
