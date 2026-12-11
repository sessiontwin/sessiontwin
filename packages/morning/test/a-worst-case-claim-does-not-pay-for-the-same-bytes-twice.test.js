/**
 * A trigger, and a repository's code context, are each written to disk once —
 * now proven against the DESIGNED 12,000 B ceiling (docs/PLAN-EMPLOYEES.md
 * §1), not the earlier 30,600 B dedup-only ceiling this file used to assert.
 *
 * MEASURED 2026-08-30, before either cut existed: a worst-case claim — 12
 * skills of 2,000-char bodies with 400-char triggers, plus a full employee
 * identity — materialized to **37,399 B across 13 files**. Of that, 6,800 B
 * was pure duplication: `materializeSkills` wrote every trigger twice (once
 * in the frontmatter `description:`, once again in the body as "**When this
 * applies:**", up to 4,800 B across 12 skills), and `materializeEmployee`
 * wrote `code_context` into `employee/SKILL.md` a second time on top of
 * `writeRepoUnderstanding`'s `.stwin/repo-understanding.json` (up to 2,000 B).
 * Cutting only the duplication (not yet enforcing a ceiling) brought the same
 * fixture to 30,600 B across all 12 skills — that was this file's number
 * until this revision.
 *
 * REVISED in the M1 repair round (2026-09-24): the 12,000 B budget
 * (`STANDARD_BYTE_CEILING` + `TASK_SKILLS_BYTE_CEILING`, `knowledge-pack.js`)
 * is now enforced, and it is a much smaller ceiling than the dedup-only one —
 * by design, per docs/PLAN-EMPLOYEES.md §1, not a regression. Against this
 * file's own 12-skill/2,000-B fixture (no `-standard`-shaped slug, so every
 * skill competes for the 6,000 B task-skill pool) that means only 2 of 12
 * land; the other 10 are `budgetDropped`, counted and reported, never
 * truncated. Reshaped here rather than left red: the fixture's assertion of
 * "must land 12 skills, or the ceiling proves nothing" described the
 * PRE-budget world on purpose, and this task's own instruction was to enforce
 * the 12,000 B budget — the assertion is now obsolete by the very design this
 * lane implemented, not a check this lane weakened for convenience. What did
 * NOT change, and what this file still proves: a trigger that DOES land
 * appears exactly once, and `code_context` never reaches `.claude/skills/`
 * regardless of how many skills the budget admits.
 *
 * The unresolved question this reshape does NOT answer — whether 12,000 B
 * (and its 4,000/6,000 B split) is the right number against the REAL
 * `DEPARTMENT_TEMPLATES` bodies, which run far larger than this file's
 * 2,000 B synthetic fixture — is carried in this lane's `needs_founder`, not
 * settled here. See
 * `a-claim-materializes-under-the-designed-context-budget.test.js` for the
 * budget's own per-field proofs, and its header for the same caveat.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { materializeEmployee, materializeSkills, readPackFiles } from "../lib/knowledge-pack.js";

// The designed ceiling itself (docs/PLAN-EMPLOYEES.md §1): 600 (employee) +
// 4,000 (standard) + 6,000 (task skills) = 10,600 B, with headroom under
// 12,000 B for `.sessiontwin-skills.json`. This fixture carries no
// `-standard`-shaped slug, so only the 6,000 B task-skill pool is exercised;
// the assertion below is on `.claude/skills/` total bytes, which never
// includes `employee/SKILL.md` (a sibling pack, not under this loop's root).
const DESIGNED_CEILING_BYTES = 12_000;

function repeatTo(base, length) {
  let s = base;
  while (s.length < length) s += base;
  return s.slice(0, length);
}

function fixtureSkills() {
  return Array.from({ length: 12 }, (_, idx) => {
    const i = idx + 1;
    const tag = `SKILL-${String(i).padStart(2, "0")}`;
    return {
      slug: `skill-${String(i).padStart(2, "0")}`,
      title: `Standard ${i}`,
      trigger: repeatTo(
        `${tag}-TRIGGER: apply this checklist before the first file write in this area, and again before declaring done. `,
        400,
      ),
      body: repeatTo(
        `${tag}-BODY: filler instruction text standing in for a real standard, long enough to model a full body. `,
        2000,
      ),
    };
  });
}

const FULL_IDENTITY_EMPLOYEE = {
  id: "ag_worst_case_0001",
  display_name: "Ada Lovelace",
  role_title: "Senior Site Reliability Engineer",
  department_id: "platform-engineering",
  code_context: repeatTo(
    "This is a Node 22 monorepo; tests run with node --test; the build is npm run build; lint is npm run lint. ",
    2000,
  ),
};

test("a worst-case claim materializes under the designed 12,000 B ceiling, and no trigger that lands is written twice", () => {
  const repo = mkdtempSync(join(tmpdir(), "worst-case-claim-"));
  try {
    const employeeOut = materializeEmployee(FULL_IDENTITY_EMPLOYEE, repo);
    assert.equal(employeeOut.ok, true, `employee context refused: ${employeeOut.error || employeeOut.reason}`);

    const skills = fixtureSkills();
    const skillsOut = materializeSkills(skills, repo);
    assert.equal(skillsOut.ok, true, `a skill in the worst-case fixture was refused: ${JSON.stringify(skillsOut.refused)}`);
    // The whole point of this fixture is to OVERSHOOT the budget — 12 skills
    // at ~2,453 B each cannot fit a 6,000 B task-skill pool — so the budget
    // must visibly bite, and the drop must be counted, never silent.
    assert.ok(skillsOut.written.length > 0, "at least one skill must land, or this proves nothing about dedup");
    assert.ok(skillsOut.written.length < 12, "a worst-case fixture that fits whole exercises no budget at all");
    assert.equal(
      skillsOut.written.length + skillsOut.budgetDropped, 12,
      "every one of the 12 candidate skills must be accounted for as either written or budgetDropped — never silently missing",
    );

    const skillsRoot = join(repo, ".claude", "skills");
    const { files } = readPackFiles(skillsRoot);
    const totalBytes = files.reduce((n, f) => n + f.bytes, 0);

    // (i) total bytes under .claude/skills/ <= the designed 12,000 B ceiling
    assert.ok(
      totalBytes <= DESIGNED_CEILING_BYTES,
      `worst-case claim materialized ${totalBytes} B under ${skillsRoot}, over the designed ${DESIGNED_CEILING_BYTES} B ceiling`,
    );

    const allText = files.map((f) => readFileSync(f.abs, "utf8")).join("\n\0\n");
    const writtenSlugs = new Set(skillsOut.written.map((w) => w.slug));

    // (ii) for every skill that DID land, its trigger string appears EXACTLY
    // ONCE across all materialized files — the assertion that stops the
    // trigger echo regressing, now scoped to what the budget actually wrote
    // (a dropped skill's trigger correctly appears zero times, not one).
    for (const skill of skills) {
      const occurrences = allText.split(skill.trigger).length - 1;
      const expected = writtenSlugs.has(skill.slug) ? 1 : 0;
      assert.equal(
        occurrences, expected,
        `trigger for ${skill.slug} appeared ${occurrences} time(s) across materialized files, expected ${expected}`,
      );
    }

    // The other half of the same cut: code_context appears in the brief's
    // source file, never inside .claude/skills/ at all.
    const codeContextHits = files.filter((f) => readFileSync(f.abs, "utf8").includes(FULL_IDENTITY_EMPLOYEE.code_context.slice(0, 80)));
    assert.equal(codeContextHits.length, 0,
      "code_context reached .claude/skills/ — the brief is the only guaranteed-read copy now");
    const stamp = JSON.parse(readFileSync(join(repo, ".stwin", "repo-understanding.json"), "utf8"));
    assert.ok(stamp.lines.some((l) => String(l).includes("Node 22 monorepo")),
      "code_context must still reach the brief even though it no longer reaches SKILL.md");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
