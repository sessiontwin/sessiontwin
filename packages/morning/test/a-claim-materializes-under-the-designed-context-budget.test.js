/**
 * THE DESIGNED CONTEXT BUDGET (docs/PLAN-EMPLOYEES.md §1).
 *
 * `a-worst-case-claim-does-not-pay-for-the-same-bytes-twice.test.js` proves
 * the two dedup cuts (trigger echo, code_context echo) against a 30,600 B
 * ceiling and is not touched here — that test still describes the
 * dedup-only behaviour and its 12/12-written assertion is now obsolete by
 * design; the decision to reshape it belongs to the founder (see this lane's
 * `needs_founder`, not this file).
 *
 * This file proves the budget that was added on top of the dedup cuts:
 *   employee/SKILL.md        <=   600 B  (EMPLOYEE_BYTE_CEILING, enforced)
 *   <role>-standard skill    written WHOLE, never dropped (orchestrator
 *                            ruling, M1 repair round 2026-09-24 — measured
 *                            against real DEPARTMENT_TEMPLATES, 17 of 18
 *                            standards exceed 4,000 B and dropping them would
 *                            strip the standard-of-work from nearly every
 *                            real hire; `standardOverCeiling` still measures
 *                            and reports the excess, it just never drops it)
 *   up to 4 task skills      <= 6,000 B total (MAX_TASK_SKILLS / TASK_SKILLS_BYTE_CEILING, enforced)
 * — degradation without throwing, drops counted rather than silent, and the
 * operator line naming the actual mechanism that dropped a task skill (never
 * "12,000 B" — no code path checks that number).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { materializeEmployee, materializeSkills, skillsLine, readPackFiles } from "../lib/knowledge-pack.js";

function repoDir() {
  return mkdtempSync(join(tmpdir(), "context-budget-"));
}

function repeatTo(base, length) {
  let s = base;
  while (s.length < length) s += base;
  return s.slice(0, length);
}

function skillOf(slug, bodyLen) {
  return {
    slug,
    title: slug,
    trigger: `${slug} trigger`,
    body: repeatTo(`${slug} filler body text standing in for a real skill. `, bodyLen),
  };
}

// ---------------------------------------------------------------------------
// materializeEmployee — 600 B ceiling, degrade without dropping role/name
// ---------------------------------------------------------------------------

test("employee/SKILL.md degrades under budget pressure by dropping department/id, not by truncating role or name", () => {
  const repo = repoDir();
  try {
    // At 80 characters each, role+name+department+id together clear 600 B
    // (measured: the full content is over budget), but role+name alone fit.
    const role = "R".repeat(80);
    const name = "N".repeat(80);
    const employee = {
      id: "ag_max_0001",
      display_name: name,
      role_title: role,
      department_id: "platform-engineering-and-something-long",
    };
    const out = materializeEmployee(employee, repo);
    assert.equal(out.ok, true, `employee context refused: ${out.error || out.reason}`);
    const text = readFileSync(out.path, "utf8");
    assert.ok(
      Buffer.byteLength(text, "utf8") <= 600,
      `employee/SKILL.md was ${Buffer.byteLength(text, "utf8")} B, over the 600 B ceiling`,
    );
    // Role and name are never dropped or truncated, however tight the budget;
    // department was the field sacrificed to make room.
    assert.ok(text.includes(role), "role must survive intact even under budget pressure");
    assert.ok(text.includes(name), "name must survive intact even under budget pressure");
    assert.ok(!text.includes("platform-engineering-and-something-long"), "department must be the field dropped to fit the budget");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a role/name near the real 120-char cap forces the leanest level — boilerplate dropped, not role or name", () => {
  // Repair-round addition: the existing 80/80 fixture above fits at level 3
  // (boilerplate kept, department/id dropped) and the 500/500 fixture in the
  // malformed-input suite is over budget at EVERY level — neither exercises
  // level 4 (`{ includeBoilerplate: false, includeDept: false, includeId:
  // false }`) as the level that actually gets SELECTED. Measured directly
  // (scratch probe against this file's own materializeEmployee): role/name
  // at 90 chars each with no department/id lands at exactly 600 B WITH
  // boilerplate (level 3); at 95 chars it no longer fits with boilerplate and
  // level 4 is selected. 100 chars — inside the real upstream cap of 120
  // (`employee-claim.ts` `text(agent.role_title, 120)`) — reliably requires
  // level 4. Deleting level 4 from the `levels` array must fail this test.
  const repo = repoDir();
  try {
    const role = "R".repeat(100);
    const name = "N".repeat(100);
    const out = materializeEmployee({ id: "ag_lvl4", display_name: name, role_title: role }, repo);
    assert.equal(out.ok, true, `employee context refused: ${out.error || out.reason}`);
    const text = readFileSync(out.path, "utf8");
    assert.ok(
      Buffer.byteLength(text, "utf8") <= 600,
      `employee/SKILL.md was ${Buffer.byteLength(text, "utf8")} B, over the 600 B ceiling`,
    );
    assert.ok(!text.includes("You are executing this mission as a named employee"),
      "level 4 (boilerplate dropped) must be the level actually selected at this length");
    assert.ok(text.includes(role), "role must survive intact even at the leanest level");
    assert.ok(text.includes(name), "name must survive intact even at the leanest level");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a small employee identity keeps department and id — degradation is conditional, not unconditional", () => {
  const repo = repoDir();
  try {
    const employee = {
      id: "ag_small_1",
      display_name: "Ada",
      role_title: "Engineer",
      department_id: "platform",
    };
    const out = materializeEmployee(employee, repo);
    assert.equal(out.ok, true);
    const text = readFileSync(out.path, "utf8");
    assert.ok(text.includes("platform"), "a small identity must not lose department it had room for");
    assert.ok(text.includes("ag_small_1"), "a small identity must not lose employee id it had room for");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a mid-size identity drops only the employee id, keeping department and boilerplate — the level between 'keeps everything' and 'drops department too'", () => {
  // `materializeEmployee`'s `levels` array has four rungs, in the order a
  // reader would miss it least: id before department before boilerplate.
  // The existing fixtures in this file land on level 1 (keeps everything),
  // level 3 (drops department too) and level 4 (drops boilerplate, the
  // floor) — none of them ever selects level 2, the id-only drop, so
  // deleting that entry from the array would not turn anything red.
  // Measured directly against this file's own `materializeEmployee`: role
  // and name at 78 characters each with a department of "platform" lands at
  // exactly 579 B with boilerplate and department intact and the id gone.
  const repo = repoDir();
  try {
    const role = "R".repeat(78);
    const name = "N".repeat(78);
    const employee = {
      id: "ag_level2_0001",
      display_name: name,
      role_title: role,
      department_id: "platform",
    };
    const out = materializeEmployee(employee, repo);
    assert.equal(out.ok, true, `employee context refused: ${out.error || out.reason}`);
    const text = readFileSync(out.path, "utf8");
    const bytes = Buffer.byteLength(text, "utf8");
    assert.ok(bytes <= 600, `employee/SKILL.md was ${bytes} B, over the 600 B ceiling`);
    assert.ok(text.includes(role), "role must survive intact at level 2");
    assert.ok(text.includes(name), "name must survive intact at level 2");
    assert.ok(text.includes("You are executing this mission as a named employee"),
      "level 2 keeps the boilerplate — only level 4 drops it");
    assert.ok(text.includes("platform"), "level 2 keeps department — only level 3 and 4 drop it");
    assert.ok(!text.includes("ag_level2_0001"), "level 2 is reached specifically by dropping the id and nothing else");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// materializeSkills — standard / task-skill split, order, drops counted
// ---------------------------------------------------------------------------

test("a <role>-standard skill over its designed 4,000 B budget is written whole, never dropped or truncated", () => {
  // M1 repair round, orchestrator ruling: "the role standard is never
  // dropped." Measured against the real DEPARTMENT_TEMPLATES, 17 of 18
  // standards exceed STANDARD_BYTE_CEILING — dropping them would strip the
  // one thing this feature carries for nearly every real hire, so the
  // ceiling is measured (`standardOverCeiling`) but no longer a write
  // condition.
  const repo = repoDir();
  try {
    // Body alone ~4,900 B before frontmatter — over STANDARD_BYTE_CEILING —
    // and it must still be admitted whole, byte-for-byte, not truncated.
    const skills = [skillOf("engineer-standard", 4900)];
    const out = materializeSkills(skills, repo);
    assert.deepEqual(out.written.map((w) => w.slug), ["engineer-standard"], "an oversized standard must still be written");
    assert.equal(out.budgetDropped, 0, "the standard must never count as a budget drop");
    assert.deepEqual(out.budgetDroppedSlugs, []);
    assert.equal(out.refused.length, 0, "an oversized standard is not a structural refusal");
    assert.ok(out.standardOverCeiling, "the over-ceiling fact must still be measured and reported");
    assert.ok(out.standardBytes > 4_000, "standardBytes must reflect the real written size");

    const written = readFileSync(out.written[0].path, "utf8");
    assert.ok(Buffer.byteLength(written, "utf8") > 4_000, "the standard must be written at its full, untruncated size");

    // `standardOverCeiling` alone is not the promise: the "measured, never
    // enforced" ruling is that the founder is TOLD. Nothing called
    // `skillsLine` on this result anywhere in the suite, so a deleted
    // `if (applied.standardOverCeiling) { ... }` block in `skillsLine` would
    // hide the fact from the operator line while every assertion above still
    // passed.
    const line = skillsLine(out, 0);
    assert.match(
      line,
      /the role standard was [\d,]+ B, over the designed 4,000 B ceiling \(docs\/PLAN-EMPLOYEES\.md §1\) — written in full anyway, never dropped or truncated/,
      "an over-ceiling standard must be named on the operator line, not only measured internally",
    );
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("the standard-over-ceiling boundary is strictly greater-than: exactly 4,000 B does not count as over, 4,001 B does", () => {
  // Measured directly against this file's own `materializeSkills`/`skillOf`:
  // a body length of 3,906 produces a written standard of exactly 4,000 B;
  // 3,907 produces exactly 4,001 B. Flipping the source's `>` to `>=` would
  // flip only the first case and nothing in the suite would notice.
  const atCeiling = (() => {
    const repo = repoDir();
    try {
      return materializeSkills([skillOf("engineer-standard", 3906)], repo);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  })();
  assert.equal(atCeiling.standardBytes, 4_000, "fixture must land exactly on the ceiling to test the boundary");
  assert.equal(atCeiling.standardOverCeiling, false, "exactly 4,000 B must not count as over the 4,000 B ceiling");
  assert.doesNotMatch(skillsLine(atCeiling, 0) || "", /over the designed/, "at the ceiling, the operator line must not claim an overage");

  const overCeiling = (() => {
    const repo = repoDir();
    try {
      return materializeSkills([skillOf("engineer-standard", 3907)], repo);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  })();
  assert.equal(overCeiling.standardBytes, 4_001, "fixture must land exactly one byte past the ceiling to test the boundary");
  assert.equal(overCeiling.standardOverCeiling, true, "4,001 B — one byte past the ceiling — must count as over");
});

test("a skill that was written last run and is budget-dropped this run is reported once, as a drop, not also as 'revoked'", () => {
  // Repair-round regression test. Before this fix: a slug that was written on
  // a prior run, is STILL GRANTED by this claim, but no longer fits the
  // budget this run, was (a) counted in `budgetDropped` AND (b) pushed into
  // `removed` because it is `previouslyManaged` and absent from `written` —
  // so `skillsLine` printed both "✦ skills revoked → x" (false: the claim
  // never withdrew it) and "✗ ... did not fit ..." for the same skill, and
  // one of the two sentences was wrong.
  const repo = repoDir();
  try {
    // Run 1: small enough to be written and managed.
    const first = materializeSkills([skillOf("task-a", 500)], repo);
    assert.deepEqual(first.written.map((w) => w.slug), ["task-a"]);

    // Run 2: same slug, still granted by the claim, now oversized for the
    // 6,000 B task pool alongside a companion skill that crowds it out.
    const second = materializeSkills([skillOf("task-a", 6500), skillOf("task-b", 500)], repo);
    assert.equal(second.budgetDropped, 1);
    assert.deepEqual(second.budgetDroppedSlugs, ["task-a"]);
    assert.deepEqual(second.removed, [], "a still-granted, budget-dropped skill must never be reported as revoked");

    // The comment above `materializeSkills`' revocation loop says the stale
    // copy "still must not keep instructing the agent" — i.e. it must
    // actually be gone from disk, not merely absent from `removed`/`written`.
    // `removed === []` alone would stay green even if the deletion itself
    // were skipped, so check the directory directly.
    assert.equal(
      existsSync(join(repo, ".claude", "skills", "task-a")),
      false,
      "a budget-dropped skill's stale directory from a prior run must actually be deleted from disk",
    );

    const line = skillsLine(second, 0);
    assert.doesNotMatch(line, /revoked/, "a budget drop must not print as a revocation");
    assert.match(line, /1 task skill arrived but did not fit/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("an in-budget standard is admitted and does not compete with task skills for their 6,000 B pool", () => {
  const repo = repoDir();
  try {
    const skills = [
      skillOf("engineer-standard", 3500), // fits under 4,000 B standard budget
      skillOf("task-a", 1300),
      skillOf("task-b", 1300),
      skillOf("task-c", 1300),
      skillOf("task-d", 1300), // 4 task skills at ~1,361 B written each, ~5,444 B total, fits
    ];
    const out = materializeSkills(skills, repo);
    assert.equal(out.refused.length, 0);
    const writtenSlugs = out.written.map((w) => w.slug).sort();
    assert.deepEqual(
      writtenSlugs,
      ["engineer-standard", "task-a", "task-b", "task-c", "task-d"].sort(),
      "a standard that fits its own budget must not shrink the task-skill pool",
    );
    assert.equal(out.budgetDropped, 0);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("task skills beyond 4 in count, or beyond 6,000 B total, are dropped in claim order — never reordered", () => {
  const repo = repoDir();
  try {
    // 5 task skills, no standard: MAX_TASK_SKILLS caps admission at 4, and the
    // 5th (last in claim order) is the one dropped.
    const skills = [
      skillOf("task-1", 1000),
      skillOf("task-2", 1000),
      skillOf("task-3", 1000),
      skillOf("task-4", 1000),
      skillOf("task-5", 1000),
    ];
    const out = materializeSkills(skills, repo);
    assert.equal(out.budgetDropped, 1);
    const writtenSlugs = out.written.map((w) => w.slug);
    assert.equal(writtenSlugs.length, 4, "at most MAX_TASK_SKILLS task skills may be admitted");
    assert.ok(writtenSlugs.includes("task-1"), "earlier claim-order skills must be preferred");
    assert.ok(!writtenSlugs.includes("task-5"), "a skill pushed out by the budget must be the one dropped, not a random one");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a task skill that alone fits under 6,000 B but pushes the running total over it is dropped, not truncated", () => {
  const repo = repoDir();
  try {
    // Two skills at ~3,500 B each: first fits alone (3,500 <= 6,000), second
    // would bring the running total to ~7,000 B > 6,000 B and must be dropped
    // whole rather than admitted partially.
    const skills = [skillOf("task-a", 3500), skillOf("task-b", 3500)];
    const out = materializeSkills(skills, repo);
    assert.equal(out.written.length, 1, "only what fits the running total is admitted");
    assert.equal(out.written[0].slug, "task-a");
    assert.equal(out.budgetDropped, 1);
    const skillsRoot = join(repo, ".claude", "skills");
    const { files } = readPackFiles(skillsRoot);
    const bText = files.find((f) => f.abs.includes("task-b"));
    assert.equal(bText, undefined, "a budget-dropped skill must never reach disk, not even partially");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("the whole worst-case claim stays under the 12,000 B designed ceiling", () => {
  const repo = repoDir();
  try {
    const employee = {
      id: "ag_worst_case_0001",
      display_name: "Ada Lovelace",
      role_title: "Senior Site Reliability Engineer",
      department_id: "platform-engineering",
    };
    const employeeOut = materializeEmployee(employee, repo);
    assert.equal(employeeOut.ok, true);

    const skills = [
      skillOf("senior-site-reliability-engineer-standard", 3800),
      ...Array.from({ length: 4 }, (_, i) => skillOf(`task-${i + 1}`, 1500)),
      // Extra skills beyond what any budget admits — the worst-case shape.
      ...Array.from({ length: 7 }, (_, i) => skillOf(`overflow-${i + 1}`, 2000)),
    ];
    const skillsOut = materializeSkills(skills, repo);

    const skillsRoot = join(repo, ".claude", "skills");
    const { files } = readPackFiles(skillsRoot);
    const totalBytes = files.reduce((n, f) => n + f.bytes, 0);
    assert.ok(
      totalBytes <= 12_000,
      `worst-case claim materialized ${totalBytes} B under ${skillsRoot}, over the designed 12,000 B ceiling`,
    );
    assert.ok(skillsOut.budgetDropped > 0, "a worst-case claim must exercise the budget, or this proves nothing");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// skillsLine — two drop sources are two different events, reported as two
// different sentences (M1 repair round: the earlier version folded them into
// one "did not fit the claim and were not sent" line, which is false for a
// locally budget-dropped skill — it WAS sent; this machine chose not to
// write it. See knowledge-pack.js `skillsLine` for the full reasoning.)
// ---------------------------------------------------------------------------

test("skillsLine reports the cloud's drop and the local budget's drop as two separate, correctly-worded sentences", () => {
  const repo = repoDir();
  try {
    const skills = [
      skillOf("task-1", 1000),
      skillOf("task-2", 1000),
      skillOf("task-3", 1000),
      skillOf("task-4", 1000),
      skillOf("task-5", 1000), // 1 dropped locally by the budget
    ];
    const out = materializeSkills(skills, repo);
    assert.equal(out.budgetDropped, 1);
    const line = skillsLine(out, 2); // cloud already reported 2 dropped
    // The cloud's own count really was never sent.
    assert.match(line, /2 more skills did not fit the claim and were not sent/);
    // The locally-dropped skill WAS sent; this machine did not write it —
    // a different sentence, and it must not also claim "not sent". Named by
    // the actual mechanism (the task-skill budget), never "12,000 B" — no
    // code path checks that number, it is only the sum of the sub-budgets.
    assert.match(
      line,
      /1 task skill arrived but did not fit this machine's task-skill budget \(at most 4 skills, 6,000 B total\), so it was not written to disk/,
    );
    assert.doesNotMatch(line, /3 more skills did not fit the claim/, "the two counts must not be folded back into one false sentence");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("skillsLine names no drop when neither the cloud nor the local budget dropped anything", () => {
  const repo = repoDir();
  try {
    const out = materializeSkills([skillOf("task-1", 500)], repo);
    assert.equal(out.budgetDropped, 0);
    const line = skillsLine(out, 0);
    assert.doesNotMatch(line || "", /did not fit/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Malformed / empty input — degrade, never throw
// ---------------------------------------------------------------------------

test("materializeSkills never throws on malformed claim input and degrades to a safe empty result", () => {
  const repo = repoDir();
  try {
    for (const bad of [null, undefined, [], {}, "not-an-array", [null, undefined, 42, "x", { slug: 123 }]]) {
      assert.doesNotThrow(() => materializeSkills(bad, repo), `materializeSkills threw on ${JSON.stringify(bad)}`);
      const out = materializeSkills(bad, repo);
      assert.equal(typeof out.budgetDropped, "number");
    }
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("materializeEmployee never throws on malformed or pathological input", () => {
  const repo = repoDir();
  try {
    for (const bad of [null, undefined, {}, { display_name: 123, role_title: [] }]) {
      assert.doesNotThrow(() => materializeEmployee(bad, repo), `materializeEmployee threw on ${JSON.stringify(bad)}`);
    }
    const pathological = {
      display_name: "N".repeat(500),
      role_title: "R".repeat(500),
      department_id: "D".repeat(500),
      id: "I".repeat(500),
    };
    assert.doesNotThrow(() => materializeEmployee(pathological, repo));
    const out = materializeEmployee(pathological, repo);
    assert.equal(out.ok, true);
    const text = readFileSync(out.path, "utf8");
    // Over budget even at the leanest level — accepted over ceiling rather
    // than corrupted, per the source's own comment. Role/name still intact.
    assert.ok(text.includes("R".repeat(500)), "role must never be truncated, even far over budget");
    assert.ok(text.includes("N".repeat(500)), "name must never be truncated, even far over budget");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
