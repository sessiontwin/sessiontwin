/**
 * employee_create — the factory that makes a role a template, not a project.
 *
 * `edge-hand` landed `_shared/employee-template.ts` and wired `employee_create`
 * into `workspace/index.ts` at `9e6cad8` (criterion 7 of `docs/ACCEPTANCE-23.md`:
 * "Create employee — `employee_create` from role template → agents row + skill
 * bundle granted"). It shipped four refusal codes with nothing naming any of
 * them, which is exactly what
 * `every-refusal-this-plane-can-emit-is-named-somewhere.test.mjs` exists to
 * catch — it went from 21 recorded-uncovered to 24 the day this landed.
 *
 * `bad_template` is `_shared/employee-template.ts`'s own refusal: pure,
 * exported, drivable with plain objects, no database. This file drives it for
 * real, the way `stwin/CLAUDE.md` requires.
 *
 * `skill_retired`, `employee_create_rolled_back` and
 * `employee_create_rollback_incomplete` are not. All three live inside
 * `workspace/index.ts`'s `if (action === "employee_create")` block, behind a
 * real `sr.from(...)` read or write against Postgres — standing that up is a
 * `deno run` local-plane rig (`scripts/local-plane/`, `ST_REPO`-driven, real
 * migrations applied), not something this Node suite can reach, and building a
 * parallel copy of that rig here would be exactly the hand-copy drift this
 * repository has already been bitten by. So — following the SAME convention
 * `supabase/test/skills-edge.test.mjs` already uses for `grants_revived` and
 * `grants_now_inert` (see its "REVIVAL AND RETIREMENT" block) — this pins the
 * SOURCE SHAPE of those three refusals instead of faking a Supabase client. It
 * fails if the reason string, the status, the `rolled_back` flag or the branch
 * that chooses between them is quietly edited away, and it is a finding for
 * `edge-hand` if it ever does. This is a narrower promise than a behavioral
 * test and is reported as such.
 *
 * `workspace/index.ts` itself is `edge-hand`'s territory — nothing here edits
 * it, and nothing here reaches into it except to read the text already
 * shipped, exactly as `iam.test.mjs`'s "source wiring" block and
 * `skills-edge.test.mjs`'s "REVIVAL AND RETIREMENT" block already do.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const employeeTemplate = await import(
  pathToFileURL(join(ROOT, "functions/_shared/employee-template.ts")).href
);
const { composeEmployeeTemplate, compensationPlan, standardSlugForRole } = employeeTemplate;

const { MAX_CLAIM_SKILLS } = await import(
  pathToFileURL(join(ROOT, "functions/_shared/employee-claim.ts")).href
);

const WORKSPACE_SRC = readFileSync(join(ROOT, "functions/workspace/index.ts"), "utf8");

/**
 * The handler text between two CODE markers. Called inside each it(), never in
 * a describe body: on Node 22 a throw there prints `not ok` and still exits 0,
 * so a moved marker used to make seven tests vanish with the file green
 * (audit F138). And code, not comments: rewording a comment used to be enough
 * to do it.
 */
function block(startMarker, endMarker) {
  const start = WORKSPACE_SRC.indexOf(startMarker);
  assert.ok(start >= 0, `HARNESS: marker not found: ${startMarker}`);
  const end = WORKSPACE_SRC.indexOf(endMarker, start + startMarker.length);
  assert.ok(end > start, `HARNESS: end marker not found after: ${endMarker}`);
  return WORKSPACE_SRC.slice(start, end);
}

/* ── fixtures ─────────────────────────────────────────────────────────────── */

const STANDARD = {
  title: "The engineer's standard of work",
  trigger: "before declaring any coding mission done",
  body: "Read the law first. Every claim is either measured or says NOT_MEASURED.",
};

function skill(overrides = {}) {
  return { slug: "a-task-skill", title: "t", trigger: "when asked", body: "do the thing", ...overrides };
}

function template(overrides = {}) {
  return { role: "engineer", standard: STANDARD, skills: [], ...overrides };
}

/* ═══════════════════════════════════════════════════════════════════════════
 * REFUSAL 1 — `bad_template`, driven directly against composeEmployeeTemplate.
 * ═══════════════════════════════════════════════════════════════════════════
 */

describe("bad_template — composeEmployeeTemplate refuses a malformed envelope before any write", () => {
  it("no template at all", () => {
    const r = composeEmployeeTemplate(undefined, { display_name: "X" });
    assert.equal(r.ok, false);
    assert.equal(r.reason, "bad_template");
    assert.equal(r.status, 400);
    assert.equal(r.at, undefined, "the whole envelope is wrong, not one field of it");
  });

  it("a bare array is not a template", () => {
    const r = composeEmployeeTemplate([1, 2, 3], { display_name: "X" });
    assert.equal(r.ok, false);
    assert.equal(r.reason, "bad_template");
    assert.equal(r.at, undefined);
  });

  it("no role", () => {
    const r = composeEmployeeTemplate({ standard: STANDARD, skills: [] }, { display_name: "X" });
    assert.equal(r.ok, false);
    assert.equal(r.reason, "bad_template");
    assert.equal(r.at, "template.role");
  });

  it("no display_name anywhere — template gives the role, the caller gives the person", () => {
    const r = composeEmployeeTemplate(template(), {});
    assert.equal(r.ok, false);
    assert.equal(r.reason, "bad_template");
    assert.equal(r.at, "display_name");
  });

  it("role_title over the shared MAX_EMPLOYEE_NAME_CHARS bound", () => {
    const r = composeEmployeeTemplate(template(), {
      display_name: "X", role_title: "r".repeat(employeeTemplate.MAX_EMPLOYEE_NAME_CHARS + 1),
    });
    assert.equal(r.ok, false);
    assert.equal(r.reason, "bad_template");
    assert.equal(r.at, "role_title");
  });

  it("no standard of work", () => {
    const r = composeEmployeeTemplate({ role: "engineer", skills: [] }, { display_name: "X" });
    assert.equal(r.ok, false);
    assert.equal(r.reason, "bad_template");
    assert.equal(r.at, "template.standard");
  });

  it("standard is the wrong shape (an array, not an object)", () => {
    const r = composeEmployeeTemplate({ role: "engineer", standard: [], skills: [] }, { display_name: "X" });
    assert.equal(r.ok, false);
    assert.equal(r.reason, "bad_template");
    assert.equal(r.at, "template.standard");
  });

  it("template.skills is not a list", () => {
    const r = composeEmployeeTemplate(
      { role: "engineer", standard: STANDARD, skills: "many" },
      { display_name: "X" },
    );
    assert.equal(r.ok, false);
    assert.equal(r.reason, "bad_template");
    assert.equal(r.at, "template.skills");
  });

  it("a skill entry that is not an object", () => {
    const r = composeEmployeeTemplate(template({ skills: ["not-an-object"] }), { display_name: "X" });
    assert.equal(r.ok, false);
    assert.equal(r.reason, "bad_template");
    assert.equal(r.at, "template.skills[0]");
  });

  it("the same slug twice in one template is refused, not silently overwritten", () => {
    const r = composeEmployeeTemplate(
      template({ skills: [skill({ slug: "dup" }), skill({ slug: "dup" })] }),
      { display_name: "X" },
    );
    assert.equal(r.ok, false);
    assert.equal(r.reason, "bad_template");
    assert.equal(r.at, "template.skills[1]", "the SECOND occurrence is where the collision is discovered");
  });

  it(`a bundle over MAX_CLAIM_SKILLS (${MAX_CLAIM_SKILLS}) is refused with the drop count`, () => {
    const many = Array.from({ length: MAX_CLAIM_SKILLS + 1 }, (_, i) => skill({ slug: `pack-${i}` }));
    const r = composeEmployeeTemplate(template({ skills: many }), { display_name: "X" });
    assert.equal(r.ok, false);
    assert.equal(r.reason, "bad_template");
    assert.equal(r.at, "template.skills");
    // standard + (MAX_CLAIM_SKILLS+1) task skills = MAX_CLAIM_SKILLS+2 total, two over the cap.
    assert.match(r.error, /2 of them would never reach the employee/);
  });

  it("template.schedule is the wrong shape", () => {
    const r = composeEmployeeTemplate(template({ schedule: "soon" }), { display_name: "X" });
    assert.equal(r.ok, false);
    assert.equal(r.reason, "bad_template");
    assert.equal(r.at, "template.schedule");
  });

  it("DISCRIMINATES: a well-formed template is accepted, not refused by the same code as everything else", () => {
    const r = composeEmployeeTemplate(
      template({ skills: [skill({ slug: "task-one" })] }),
      { display_name: "Ada" },
    );
    assert.equal(r.ok, true, r.ok ? "" : `${r.reason}: ${r.error}`);
    assert.equal(r.plan.display_name, "Ada");
    assert.equal(r.plan.skills.length, 2, "the standard first, then the one task skill");
    assert.equal(r.plan.skills[0].slug, standardSlugForRole("engineer"));
    assert.equal(r.plan.skills[1].slug, "task-one");
    assert.equal(
      r.plan.bundle_chars,
      r.plan.skills.reduce((n, s) => n + s.body.length, 0),
      "bundle_chars is reported, not invented",
    );
  });

  it("DISCRIMINATES: a per-skill refusal keeps ITS OWN reason, not a blanket bad_template", () => {
    const r = composeEmployeeTemplate(
      template({ skills: [skill({ slug: "employee" })] }),
      { display_name: "Eve" },
    );
    assert.equal(r.ok, false);
    assert.equal(r.reason, "reserved_slug", "composeSkill's own code, relabelled with `at`, not swallowed");
    assert.equal(r.at, "template.skills[0]");
  });
});

/* ═══════════════════════════════════════════════════════════════════════════
 * compensationPlan — the pure function `undoAndRefuse` (workspace/index.ts)
 * executes against a live database to PRODUCE the two rollback refusals below.
 * "Pure: it decides, the handler executes, and a plain-object test can watch
 * it decide without a database." (`_shared/employee-template.ts`'s own words.)
 * ═══════════════════════════════════════════════════════════════════════════
 */

describe("compensationPlan — what undoAndRefuse asks the database to undo", () => {
  const NOW = "2026-08-31T00:00:00.000Z";

  it("nothing written, nothing to undo", () => {
    const c = compensationPlan({}, NOW);
    assert.deepEqual(c.ops, []);
    assert.deepEqual(c.left_in_place, []);
  });

  it("an agent alone is archived and marked failed, never deleted", () => {
    const c = compensationPlan({ agentId: "agent-1" }, NOW);
    assert.equal(c.ops.length, 1);
    assert.equal(c.ops[0].table, "agents");
    assert.equal(c.ops[0].id, "agent-1");
    assert.deepEqual(c.ops[0].patch, { status: "archived", hire_phase: "failed", updated_at: NOW });
  });

  /* CHANGED 2026-09-29 (audit F3): this pinned the defect — created skills
   * were retired, and the retry the rollback prescribes then met its own
   * 409 skill_retired. They are now left active and reported, never retired
   * and never deleted. */
  it("created skills are left active and reported in left_in_place, never retired or deleted", () => {
    const c = compensationPlan({ createdSkillIds: ["s1", "s2"] }, NOW);
    assert.equal(c.ops.filter((o) => o.table === "skills").length, 0);
    const left = c.left_in_place.find((l) => l.table === "skills");
    assert.ok(left, "a created skill left standing is named, never silent");
    assert.deepEqual(left.ids, ["s1", "s2"]);
  });

  it("a schedule is deactivated, never deleted", () => {
    const c = compensationPlan({ scheduleId: "sched-1" }, NOW);
    assert.equal(c.ops.length, 1);
    assert.equal(c.ops[0].table, "scheduled_instructions");
    assert.deepEqual(c.ops[0].patch, { active: false, updated_at: NOW });
  });

  it("a grant row cannot be undone — reported as left in place, never silently", () => {
    const c = compensationPlan({ grantIds: ["g1", "g2"] }, NOW);
    assert.equal(c.ops.length, 0, "no op touches employee_skills — nothing in this handler deletes a row");
    assert.equal(c.left_in_place.length, 1);
    assert.equal(c.left_in_place[0].table, "employee_skills");
    assert.deepEqual(c.left_in_place[0].ids, ["g1", "g2"]);
  });

  it("full write set: ops run schedule, then agent; created skills and grants are left in place", () => {
    const c = compensationPlan(
      { scheduleId: "sched-1", agentId: "agent-1", createdSkillIds: ["s1"], grantIds: ["g1"] },
      NOW,
    );
    assert.deepEqual(c.ops.map((o) => o.table), ["scheduled_instructions", "agents"]);
    assert.deepEqual(c.left_in_place.map((l) => l.table), ["skills", "employee_skills"]);
  });
});

/* ═══════════════════════════════════════════════════════════════════════════
 * REFUSAL 2 — `skill_retired`. Reachable only through the handler (a real
 * `sr.from("skills")` read against Postgres), so pinned at the source.
 * ═══════════════════════════════════════════════════════════════════════════
 */

describe("skill_retired — reachable only through the handler, so pinned at the source", () => {
  const slugBlock = () => block(
    "const templateSlugs = plan.skills.map((s) => s.slug);",
    "const written: WrittenRows = {",
  );

  it("the slug lookup is scoped to THIS workspace — a retired slug in another company is invisible here", () => {
    assert.match(slugBlock(), /\.eq\("workspace_id", workspaceId\)/);
    assert.match(slugBlock(), /\.in\("slug", templateSlugs\)/);
  });

  it("a found skill that is not active is refused rather than revived", () => {
    assert.match(slugBlock(), /String\(found\.status \|\| "active"\) !== "active"/);
    assert.match(slugBlock(), /reason: "skill_retired"/);
    assert.match(slugBlock(), /at: `template\.skills:\$\{s\.slug\}`/);
  });

  it("the refusal is 409 (conflict), not 400 (malformed) — the template is well-formed, the world moved", () => {
    const idx = slugBlock().indexOf('reason: "skill_retired"');
    assert.match(slugBlock().slice(idx, idx + 150), /}, 409\);/);
  });

  it("the check runs BEFORE the write section — nothing is written and then undone for this refusal", () => {
    const retiredIdx = slugBlock().indexOf('reason: "skill_retired"');
    assert.ok(retiredIdx > 0);
    // block() already stops at the first write-section statement, so surviving to this point proves it.
    assert.ok(retiredIdx < slugBlock().length);
  });
});

/* ═══════════════════════════════════════════════════════════════════════════
 * REFUSAL 3 & 4 — `employee_create_rolled_back` and
 * `employee_create_rollback_incomplete`. Which one fires depends on whether
 * the COMPENSATING WRITE against Postgres itself succeeds — reachable only
 * through the handler, so pinned at the source, same as REFUSAL 2 above.
 * ═══════════════════════════════════════════════════════════════════════════
 */

describe("employee_create_rolled_back / employee_create_rollback_incomplete — pinned at the source", () => {
  const undoBlock = () => block(
    "const undoAndRefuse = async (",
    "for (const s of plan.skills) {",
  );

  it("undoAndRefuse asks compensationPlan what to undo — the same pure function tested above", () => {
    assert.match(undoBlock(), /compensationPlan\(written, new Date\(\)\.toISOString\(\)\)/);
  });

  it("every compensating write is attempted and split into neutralised vs unrepaired", () => {
    assert.match(undoBlock(), /for \(const op of compensation\.ops\) {/);
    assert.match(undoBlock(), /sr\.from\(op\.table\)\.update\(op\.patch\)/);
    assert.match(undoBlock(), /\.eq\("id", op\.id\)\.eq\("workspace_id", workspaceId\)/);
  });

  it("when a compensating write ALSO fails: employee_create_rollback_incomplete, rolled_back: false, 500", () => {
    assert.match(undoBlock(), /if \(unrepaired\.length\) {/);
    assert.match(undoBlock(), /reason: "employee_create_rollback_incomplete"/);
    assert.match(undoBlock(), /rolled_back: false/);
    const idx = undoBlock().indexOf('reason: "employee_create_rollback_incomplete"');
    assert.match(undoBlock().slice(idx, idx + 700), /}, 500\);/);
  });

  it("...and it names the rows a human now has to deal with — neutralised, unrepaired, left_in_place", () => {
    const idx = undoBlock().indexOf('reason: "employee_create_rollback_incomplete"');
    const near = undoBlock().slice(Math.max(0, idx - 400), idx + 700);
    assert.match(near, /neutralised: neutralised\.map/);
    assert.match(near, /unrepaired,/);
    assert.match(near, /left_in_place: compensation\.left_in_place/);
  });

  it("when every compensating write succeeds: employee_create_rolled_back, rolled_back: true", () => {
    assert.match(undoBlock(), /reason: "employee_create_rolled_back"/);
    assert.match(undoBlock(), /rolled_back: true/);
  });

  it("the rolled_back branch carries the CALLER's status, not a hardcoded one — free_agent_cap can be 402, not only 500", () => {
    const idx = undoBlock().indexOf('reason: "employee_create_rolled_back"');
    assert.match(undoBlock().slice(idx, idx + 700), /}, status\);/);
  });

  it("employee_create_rollback_incomplete is checked FIRST — the honest-worst-case is not a fallthrough of the good case", () => {
    const incompleteIdx = undoBlock().indexOf('reason: "employee_create_rollback_incomplete"');
    const rolledBackIdx = undoBlock().indexOf('reason: "employee_create_rolled_back"');
    assert.ok(incompleteIdx > 0 && rolledBackIdx > 0);
    assert.ok(incompleteIdx < rolledBackIdx);
  });
});
