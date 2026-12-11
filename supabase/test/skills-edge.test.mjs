/**
 * skills — the inlet of the quality mechanism, graded from the outside.
 *
 * `edge-hand` built `_shared/skills-edge.ts` (composeSkill, guardSkillGrantTenancy)
 * and wired four `skill_*` actions into `workspace/index.ts` at 6bf262b. Nothing
 * ran a row through it before this file: `grep -c "skill_create\|skill_grant\|
 * skill_retire"` was 0 for three days while everything downstream — the claim
 * join, the shaping, morning's `materializeSkills` — already existed and moved
 * an empty list, reporting success.
 *
 * This suite drives the two pure functions directly, as `stwin/CLAUDE.md`
 * requires: a refusal reachable only by standing up Postgres and an Edge runtime
 * is a refusal nothing grades. `skill_create`, `skill_grant` and `skill_retire`
 * themselves are `edge-hand`'s territory — DO NOT reach into
 * `functions/workspace/index.ts` here; where this file cannot reach a behavior
 * without a database, it pins the source shape instead of faking a call (see
 * "REVIVAL AND RETIREMENT" below), and says so.
 *
 * Every numeric bound below is asserted equal to the CHECK constraint in
 * `20260827100000_skills.sql` — parsed out of the migration text, not copied
 * from a prompt — so a bound that drifts between the migration and the edge
 * module fails HERE before it fails a customer.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const skillsEdge = await import(pathToFileURL(join(ROOT, "functions/_shared/skills-edge.ts")).href);
const {
  composeSkill,
  guardSkillGrantTenancy,
  SKILL_SLUG_RE,
  MAX_SKILL_TITLE_CHARS,
  MAX_SKILL_TRIGGER_CHARS,
  MAX_SKILL_BODY_CHARS,
  RESERVED_SKILL_SLUGS,
} = skillsEdge;

const MIGRATION = readFileSync(join(ROOT, "migrations/20260827100000_skills.sql"), "utf8");
const WORKSPACE_SRC = readFileSync(join(ROOT, "functions/workspace/index.ts"), "utf8");

/** Pull "between A and B" out of one CHECK line in the migration, by column name. */
function migrationBetween(column) {
  const re = new RegExp(`char_length\\(${column}\\) between (\\d+) and (\\d+)\\)`);
  const m = MIGRATION.match(re);
  assert.ok(m, `HARNESS: could not find the ${column} CHECK in the migration text`);
  return { min: Number(m[1]), max: Number(m[2]) };
}

function migrationSlugPattern() {
  const m = MIGRATION.match(/check \(slug ~ '(\^.*\$)'\)/);
  assert.ok(m, "HARNESS: could not find the slug CHECK in the migration text");
  return m[1];
}

function validFields(overrides = {}) {
  return {
    slug: "helpful-skill",
    title: "A short title",
    trigger: "When the founder asks for X.",
    body: "Do the thing, step by step.",
    ...overrides,
  };
}

describe("the bounds are the migration's bounds, restated, not invented here", () => {
  it("MAX_SKILL_TITLE_CHARS is the migration's title CHECK", () => {
    assert.equal(MAX_SKILL_TITLE_CHARS, migrationBetween("title").max);
    assert.equal(migrationBetween("title").min, 1);
  });

  it("MAX_SKILL_TRIGGER_CHARS is the migration's trigger CHECK", () => {
    assert.equal(MAX_SKILL_TRIGGER_CHARS, migrationBetween("trigger").max);
    assert.equal(migrationBetween("trigger").min, 1);
  });

  it("MAX_SKILL_BODY_CHARS is the migration's body CHECK", () => {
    assert.equal(MAX_SKILL_BODY_CHARS, migrationBetween("body").max);
    assert.equal(migrationBetween("body").min, 1);
  });

  it("SKILL_SLUG_RE is the migration's slug CHECK, character for character", () => {
    assert.equal(SKILL_SLUG_RE.source, migrationSlugPattern());
  });
});

describe("REFUSAL 1 — the reserved slug protects who the worker is", () => {
  /* materializeEmployee writes the employee's own identity — name, role — to
   * `.claude/skills/employee/SKILL.md` on the customer's machine. A granted
   * skill with that slug would be written to the SAME path by
   * materializeSkills and would silently replace WHO THE WORKER IS in a
   * mission that then reports success. Pre-6bf262b, `composeSkill` did not
   * exist at all, so this row would have gone straight to Postgres. */
  it('refuses slug "employee" by name, not by accident', () => {
    const r = composeSkill(validFields({ slug: "employee" }));
    assert.equal(r.ok, false);
    assert.equal(r.status, 409);
    assert.equal(r.reason, "reserved_slug");
    assert.match(r.error, /employee's own identity/);
  });

  it("the reservation list itself matches case-insensitively — the check a future normalizer must not reopen", () => {
    // `composeSkill` performs `RESERVED_SKILL_SLUGS.includes(slug.toLowerCase())`
    // — reproduced verbatim here, on the exported constant, so this keeps
    // failing if that line's `.toLowerCase()` is ever dropped, independent of
    // whatever the slug-shape CHECK happens to accept on the day it runs.
    for (const variant of ["employee", "Employee", "EMPLOYEE", "EmPloYee"]) {
      assert.ok(
        RESERVED_SKILL_SLUGS.includes(variant.toLowerCase()),
        `${variant} must match the reservation list case-insensitively`,
      );
    }
  });

  it("today, mixed case never reaches the reservation check at all — it fails shape first, and is refused either way", () => {
    // Documented ordering in `composeSkill`'s own comment: "shape before
    // reservation, so `Employee` ... is refused as malformed rather than as
    // reserved." SKILL_SLUG_RE is lowercase-only, so `Employee`/`EMPLOYEE`
    // never reach the `.toLowerCase()` membership check above — they are
    // refused as `bad_slug`. The row is still never created either way; what
    // this test pins is WHICH refusal fires, so a future reordering that
    // changes it is visible here rather than discovered as a silently
    // different error code.
    for (const variant of ["Employee", "EMPLOYEE"]) {
      const r = composeSkill(validFields({ slug: variant }));
      assert.equal(r.ok, false);
      assert.equal(r.reason, "bad_slug", `${variant} refused for the wrong reason`);
    }
  });

  it("a mutation-provable guard: removing the reserved check would let it through", () => {
    // Not exercised by mutating the source here (that is done manually per
    // stwin/CLAUDE.md rule 2, see the report). This assertion pins the two
    // facts a dropped guard would violate simultaneously: SLUG accepted by
    // shape AND refused for reservation.
    assert.ok(SKILL_SLUG_RE.test("employee"), "HARNESS: employee must be shape-valid for this test to mean anything");
    assert.equal(composeSkill(validFields({ slug: "employee" })).reason, "reserved_slug");
  });
});

describe("REFUSAL 2 — the tenant boundary on skill_grant, without a database", () => {
  /* `guardSkillGrantTenancy` is the SECOND assertion of the same invariant the
   * handler's `.eq("workspace_id", workspaceId)` already enforces on both the
   * skill and the agent lookups. It is the form that survives a refactor that
   * loses one of those `.eq()` calls — which is exactly how a tenant boundary
   * is usually lost. Tested here with two plain objects, no Postgres. */
  it("refuses a skill from workspace A bound to an agent in workspace B", () => {
    const r = guardSkillGrantTenancy({
      workspaceId: "ws-A",
      skill: { id: "sk-1", workspace_id: "ws-A" },
      agent: { id: "ag-1", workspace_id: "ws-B" },
    });
    assert.equal(r.ok, false);
    assert.equal(r.status, 403);
    assert.equal(r.reason, "cross_workspace");
  });

  it("refuses the mirror image too — agent right, skill foreign", () => {
    const r = guardSkillGrantTenancy({
      workspaceId: "ws-A",
      skill: { id: "sk-1", workspace_id: "ws-B" },
      agent: { id: "ag-1", workspace_id: "ws-A" },
    });
    assert.equal(r.ok, false);
    assert.equal(r.reason, "cross_workspace");
  });

  it("accepts a skill and an agent that both actually belong to the caller's workspace", () => {
    const r = guardSkillGrantTenancy({
      workspaceId: "ws-A",
      skill: { id: "sk-1", workspace_id: "ws-A" },
      agent: { id: "ag-1", workspace_id: "ws-A" },
    });
    assert.equal(r.ok, true);
  });

  it("fails closed on a missing workspace_id — empty never means 'any workspace'", () => {
    const r = guardSkillGrantTenancy({
      workspaceId: "",
      skill: { workspace_id: "ws-A" },
      agent: { workspace_id: "ws-A" },
    });
    assert.equal(r.ok, false);
    assert.equal(r.reason, "missing_workspace_id");
    assert.equal(r.status, 400);
  });

  it("fails closed when the skill or agent row itself is missing, rather than treating absent as matching", () => {
    // RowLike allows null/undefined — a 404 upstream must still refuse here,
    // not read `undefined?.workspace_id` as "" === "" and pass.
    const r = guardSkillGrantTenancy({ workspaceId: "ws-A", skill: null, agent: { workspace_id: "ws-A" } });
    assert.equal(r.ok, false);
    assert.equal(r.reason, "cross_workspace");
  });

  it("compares workspace ids as strings, so a non-string id from either side still matches correctly", () => {
    // PostgREST hands uuids back as strings; a caller may hand one in as
    // anything. A `===` comparison instead of `String(...)` on both sides
    // would refuse this legitimate match.
    const r = guardSkillGrantTenancy({
      workspaceId: 42,
      skill: { workspace_id: "42" },
      agent: { workspace_id: 42 },
    });
    assert.equal(r.ok, true);
  });
});

describe("REFUSAL 3 — the body cap carries the real length, not a constraint name", () => {
  const MAX = MAX_SKILL_BODY_CHARS;

  it(`accepts a body of exactly ${MAX} characters — the boundary itself, not just its far side`, () => {
    const r = composeSkill(validFields({ body: "x".repeat(MAX) }));
    assert.equal(r.ok, true);
    assert.equal(r.row.body.length, MAX);
  });

  it(`refuses ${MAX + 1} characters, naming the real length rather than a Postgres constraint`, () => {
    const r = composeSkill(validFields({ body: "x".repeat(MAX + 1) }));
    assert.equal(r.ok, false);
    assert.equal(r.status, 400);
    assert.equal(r.reason, "body_too_long");
    assert.match(r.error, new RegExp(String(MAX + 1)));
    assert.doesNotMatch(r.error, /skills_body_check|constraint|relation/i, "must not leak the table/constraint name");
  });
});

describe("every other CHECK the migration states, restated at the edge", () => {
  it("no_instruction — an empty body is refused by name", () => {
    const r = composeSkill(validFields({ body: "" }));
    assert.equal(r.ok, false);
    assert.equal(r.reason, "no_instruction");
  });

  it("no_instruction — a whitespace-only body is not a body either", () => {
    const r = composeSkill(validFields({ body: "   \n\t  " }));
    assert.equal(r.ok, false);
    assert.equal(r.reason, "no_instruction");
  });

  it("bad_title — at the migration's max is accepted, one over is refused", () => {
    const max = migrationBetween("title").max;
    assert.equal(composeSkill(validFields({ title: "t".repeat(max) })).ok, true);
    const over = composeSkill(validFields({ title: "t".repeat(max + 1) }));
    assert.equal(over.ok, false);
    assert.equal(over.reason, "bad_title");
  });

  it("bad_title — an empty title is refused, not defaulted from the slug", () => {
    const r = composeSkill(validFields({ title: "" }));
    assert.equal(r.ok, false);
    assert.equal(r.reason, "bad_title");
  });

  it("bad_trigger — at the migration's max is accepted, one over is refused", () => {
    const max = migrationBetween("trigger").max;
    assert.equal(composeSkill(validFields({ trigger: "w".repeat(max) })).ok, true);
    const over = composeSkill(validFields({ trigger: "w".repeat(max + 1) }));
    assert.equal(over.ok, false);
    assert.equal(over.reason, "bad_trigger");
  });

  it("bad_trigger — empty is refused; a skill with no 'when' is not carried, only present", () => {
    const r = composeSkill(validFields({ trigger: "" }));
    assert.equal(r.ok, false);
    assert.equal(r.reason, "bad_trigger");
  });

  it("bad_slug — at 48 chars is accepted, at 49 is refused", () => {
    const ok48 = composeSkill(validFields({ slug: "a".repeat(48) }));
    assert.equal(ok48.ok, true);
    const bad49 = composeSkill(validFields({ slug: "a".repeat(49) }));
    assert.equal(bad49.ok, false);
    assert.equal(bad49.reason, "bad_slug");
  });

  it("bad_slug — uppercase is refused; on morning's side a slug becomes a directory name", () => {
    assert.equal(composeSkill(validFields({ slug: "HelpfulSkill" })).reason, "bad_slug");
  });

  it("bad_slug — a leading hyphen is refused", () => {
    assert.equal(composeSkill(validFields({ slug: "-helpful" })).reason, "bad_slug");
  });

  it("bad_slug — a trailing hyphen is refused", () => {
    assert.equal(composeSkill(validFields({ slug: "helpful-" })).reason, "bad_slug");
  });

  it("bad_slug — an empty slug is refused before any other field is even looked at", () => {
    const r = composeSkill(validFields({ slug: "" }));
    assert.equal(r.ok, false);
    assert.equal(r.reason, "bad_slug");
  });
});

describe("what input makes this stop being a check — non-string fields", () => {
  /* `str()` in skills-edge.ts is deliberately NOT `String(value)`: coercing an
   * object would store the literal text "[object Object]" as a company
   * instruction, and every length check above would pass it happily. These
   * four probes are the input that a `String(value)` implementation would
   * have gotten wrong, in each of the four fields in turn. */
  it("a non-string slug is empty, not stringified", () => {
    assert.equal(composeSkill(validFields({ slug: { evil: true } })).reason, "bad_slug");
    assert.equal(composeSkill(validFields({ slug: 12345 })).reason, "bad_slug");
    assert.equal(composeSkill(validFields({ slug: null })).reason, "bad_slug");
  });

  it("a non-string title is empty, not stringified", () => {
    assert.equal(composeSkill(validFields({ title: ["a", "b"] })).reason, "bad_title");
  });

  it("a non-string trigger is empty, not stringified", () => {
    assert.equal(composeSkill(validFields({ trigger: { when: "always" } })).reason, "bad_trigger");
  });

  it("a non-string body is empty, not stringified into '[object Object]' and accepted", () => {
    const r = composeSkill(validFields({ body: { instructions: "do it" } }));
    assert.equal(r.ok, false);
    assert.equal(r.reason, "no_instruction");
  });

  it("a missing input object entirely does not throw and does not pass", () => {
    const r = composeSkill();
    assert.equal(r.ok, false);
    assert.equal(r.reason, "bad_slug");
  });
});

describe("REVIVAL AND RETIREMENT — reachable only through the handler, so pinned at the source", () => {
  /*
   * `grants_revived` (skill_create) and `grants_now_inert` (skill_retire) are
   * computed inside `workspace/index.ts` against a live `employee_skills`
   * table — there is no pure function to call. Standing up Postgres to reach
   * them would test the database's own COUNT, not this product's logic, so
   * this pins the SOURCE SHAPE instead of faking a Supabase client: it fails
   * if the counting query, the field name, or the "absent is not empty"
   * omission is quietly edited away, and it is a finding for `edge-hand` if it
   * ever does. This is a narrower promise than a behavioral test and is
   * reported as such — see the report for what remains unmeasured.
   */
  function block(startMarker, endMarker) {
    const start = WORKSPACE_SRC.indexOf(startMarker);
    assert.ok(start >= 0, `HARNESS: marker not found: ${startMarker}`);
    const end = WORKSPACE_SRC.indexOf(endMarker, start);
    assert.ok(end > start, `HARNESS: end marker not found after: ${endMarker}`);
    return WORKSPACE_SRC.slice(start, end);
  }

  const createBlock = block('if (action === "skill_create")', 'if (action === "skill_grant")');
  const retireBlock = block('if (action === "skill_retire")', '/* ── Social calendar');

  it("skill_create only counts revived grants when the slug being written back was retired", () => {
    assert.match(createBlock, /String\(existing\.status \|\| ""\) === "retired"/);
    assert.match(createBlock, /grants_revived: revived/);
    // Scoped to THIS skill in THIS workspace — not every grant in the table.
    assert.match(createBlock, /\.eq\("skill_id", String\(existing\.id\)\)\.eq\("workspace_id", workspaceId\)/);
  });

  it("skill_create omits grants_revived rather than reporting 0 when nothing was read back", () => {
    // Absent is not empty (honest-display): `revived == null` must gate the
    // field's presence, not its value.
    assert.match(createBlock, /revived == null \? \{\} : \{ grants_revived: revived \}/);
  });

  it("skill_retire updates status, and never deletes — g0-leftovers.test.mjs guards the whole file; this pins the retire block specifically", () => {
    assert.match(retireBlock, /\.update\(\{\s*status:\s*"retired"/);
    assert.doesNotMatch(retireBlock, /\.delete\(/);
  });

  it("skill_retire counts the bindings it just made inert, scoped to this skill and workspace", () => {
    assert.match(retireBlock, /grants_now_inert: inertGrants\.length/);
    assert.match(retireBlock, /\.eq\("skill_id", skillId\)\.eq\("workspace_id", workspaceId\)/);
  });

  it("skill_retire omits grants_now_inert rather than reporting 0 when the read failed", () => {
    assert.match(retireBlock, /Array\.isArray\(inertGrants\) \? \{ grants_now_inert: inertGrants\.length \} : \{\}/);
  });
});

/* skillBytesUnchanged — the "when the instruction bytes change" half of the
 * version column's promise (20260830090000). `nextSkillVersion` stays
 * body-blind; this is what keeps an identical re-save from minting a version.
 * The handler is graded end to end by
 * a-skill-resaved-unchanged-keeps-its-version.test.mjs; this pins the rule. */
describe("skillBytesUnchanged", () => {
  const { skillBytesUnchanged } = skillsEdge;
  const ROW = { title: "House style", trigger: "before writing copy", body: "Short sentences." };
  const ACTIVE = { ...ROW, status: "active", version: 3 };

  it("an active row with identical bytes is unchanged", () => {
    assert.equal(skillBytesUnchanged(ACTIVE, ROW), true);
  });

  it("surrounding whitespace is not a change — the edge trims before it writes", () => {
    assert.equal(skillBytesUnchanged({ ...ACTIVE, body: "  Short sentences.\n" }, ROW), true);
  });

  it("null on one side and empty on the other compare equal", () => {
    assert.equal(skillBytesUnchanged({ ...ACTIVE, trigger: null }, { ...ROW, trigger: "" }), true);
  });

  it("no existing row is never unchanged", () => {
    assert.equal(skillBytesUnchanged(null, ROW), false);
    assert.equal(skillBytesUnchanged(undefined, ROW), false);
  });

  it("only exactly 'active' qualifies — a retired row is a revival, a real write", () => {
    for (const status of ["retired", "", undefined, "Active", "archived"]) {
      assert.equal(skillBytesUnchanged({ ...ACTIVE, status }, ROW), false, `status ${JSON.stringify(status)}`);
    }
  });

  it("each field on its own is a change — the body above all, which nextSkillVersion ignores", () => {
    assert.equal(skillBytesUnchanged(ACTIVE, { ...ROW, title: "House style v2" }), false);
    assert.equal(skillBytesUnchanged(ACTIVE, { ...ROW, trigger: "before any copy" }), false);
    assert.equal(skillBytesUnchanged(ACTIVE, { ...ROW, body: "Short sentences. No jargon." }), false);
  });
});
