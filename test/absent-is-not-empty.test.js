/**
 * The edge omits a collection when its read failed, and writes an empty array
 * when the company genuinely has none. `os-brief-edge.ts` states the contract
 * in its own doc comment:
 *
 *     Missing collections are omitted (not empty-claimed).
 *     Empty loaded arrays are facts.
 *
 * Three surfaces then did `x || []` and collapsed the distinction, turning a
 * failed SELECT into a measured claim about the founder's company:
 *
 *   · Overview:  "0 missions · 0 completed"
 *   · People:    "No employees yet" — with a Hire button offered as the cure
 *   · Missions:  "No missions in this Runtime window yet"
 *
 * The worst of those invites them to fix a problem the user does not have, on
 * evidence the product never gathered. Absent and empty are different facts
 * and only one of them is about their company — the same rule as absent time
 * not being recent time, and absent evidence not being zero evidence. §38.
 *
 * ── AND THEN THE GUARD ITSELF WAS SATISFIED BY PROSE ─────────────────────────
 *
 * MEASURED 2026-09-06. Until now the People/Missions case was four bare regexes
 * over whole files — `/Array\.isArray\((team|missions)\)/`, `/if \(!(measured|
 * Array\.isArray)/`, `/could not be read/`, `/Nothing was changed/`. The entire
 * absence branch was deleted from `EmployeesView.jsx` and replaced by a comment
 * QUOTING the deleted code. All four still matched. The unread roster fell
 * through to "No employees yet" with a Hire button — the precise defect the
 * twenty lines above say this file exists to prevent — and this file said it
 * was fine.
 *
 * Two other suites did catch it, so the product was defended. It was not
 * defended by the file whose name claims to defend it, and a guard that is
 * green for the wrong reason is worse than no guard: it is the reason nobody
 * looks again.
 *
 * The assertions now read the branch, not the file. Comments are blanked
 * first, and the window is the branch's own braces — never a character count,
 * and never the whole file. The ONE assertion still made against raw text is
 * the producer's doc comment, because there the prose IS the subject.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { overviewEmployeeGlance } from "../src/lib/os-presentation.js";
import { NOT_STAFFED, NOT_MEASURED } from "../src/lib/honest-display.js";
import { blankComments, branchBody } from "./tests-source-block.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");
/** Live code only — a sentence about the guard is not the guard. */
const readCode = (rel) => blankComments(read(rel));

describe("absent is not empty", () => {
  it("the producer still omits rather than empty-claims", () => {
    const ws = readCode("supabase/functions/workspace/index.ts");
    assert.match(ws, /if \(!missionsErr\) snapRows\.missions = missions;/);
    assert.match(ws, /if \(!agentsErr\) snapRows\.agents = agents \|\| \[\];/);
    // Raw, on purpose, and the only one: this asserts the CONTRACT the edge
    // module states in its own doc comment. Blanking comments here would be
    // asserting that a sentence is absent from the place it is meant to be.
    const edge = read("supabase/functions/_shared/os-brief-edge.ts");
    assert.match(edge, /Missing collections are omitted \(not empty-claimed\)/);
  });

  it("an unread roster is Not measured; an empty one is Not staffed", () => {
    const unread = overviewEmployeeGlance(undefined);
    assert.equal(unread.numberText, NOT_MEASURED);
    assert.equal(unread.count, null, "a count nobody took is not zero");
    assert.match(unread.detail, /could not be read/);

    const empty = overviewEmployeeGlance([]);
    assert.equal(empty.numberText, NOT_STAFFED);
    assert.equal(empty.count, 0, "an empty loaded array IS a fact");
  });

  it("the Overview missions tile goes Unknown, not zero", () => {
    const src = readCode("src/components/os/views/OverviewView.jsx");
    assert.match(src, /const missionsMeasured = Array\.isArray\(missions\)/);
    assert.match(src, /missionsMeasured \? missionList\.length : null/);
    assert.match(src, /\{missionTotal \?\? UNKNOWN\}/);
    assert.match(src, /Missions could not be read/);
  });

  /* The two views the defect actually shipped in, and the two whose guard was
   * satisfiable by a comment. `mustNotSay` is the half that matters: telling a
   * founder their company is empty, on a read that failed, is the §38 offence —
   * so the sentence is asserted ABSENT from the branch that handles the failed
   * read, which is a thing a deleted branch cannot be. */
  const VIEWS = [
    {
      rel: "src/components/os/views/EmployeesView.jsx",
      prop: "team",
      says: /Employees could not be read/,
      mustNotSay: /No employees yet|Hire someone|onHire/,
    },
    {
      rel: "src/components/os/views/MissionsView.jsx",
      prop: "missions",
      says: /Missions could not be read/,
      mustNotSay: /No missions in this (Runtime )?window/,
    },
  ];

  for (const { rel, prop, says, mustNotSay } of VIEWS) {
    it(`${rel.split("/").pop()} refuses to describe a company it did not read`, () => {
      const code = readCode(rel);
      // Either spelling — a direct guard or a named `measured` const. The rule
      // is that absence is branched on at all, not how it is written; what is
      // not optional is that it be CODE.
      assert.match(
        code,
        new RegExp(`Array\\.isArray\\(\\s*${prop}\\s*\\)`),
        `${rel} must distinguish an absent collection from an empty one`,
      );

      const branch = branchBody(code, new RegExp(`^\\s*!\\s*(measured|Array\\.isArray\\(\\s*${prop}\\s*\\))\\s*$`));
      assert.ok(
        branch,
        `${rel} has no early branch on an absent ${prop}. A comment describing one `
          + "is not one — this assertion used to pass on exactly that.",
      );
      assert.match(branch.body, /\breturn\b/, `${rel}'s absence branch must return, not fall through`);
      assert.match(branch.body, says, `${rel}'s absence branch must say the read failed`);
      assert.match(branch.body, /Nothing was changed/, `${rel}'s absence branch must reassure, not alarm`);
      assert.doesNotMatch(
        branch.body,
        mustNotSay,
        `${rel} tells a founder their company is empty on a read that failed — §38`,
      );
    });
  }
});
