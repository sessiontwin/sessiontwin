/**
 * Every department template composes, or it is refused here instead of at hire.
 *
 * `src/lib/department-templates.js` is data that must satisfy a validator
 * living in another language on another runtime: `composeEmployeeTemplate` in
 * `supabase/functions/_shared/employee-template.ts`, which runs on Deno inside
 * the edge function and refuses on the FIRST thing that is wrong. A template
 * that violates a slug shape or a character bound does not fail visibly — it
 * fails at the moment a founder clicks Hire, with a 400 and a `bad_template`.
 *
 * So this drives the REAL composer over every authored template. Not a copy of
 * its rules, not a restatement of the bounds: the same function the server
 * calls, imported directly (node 22 strips the types). If the server's rules
 * change, these go red here rather than in production.
 *
 * WHAT THIS PROVES: every template in the catalogue would be accepted by the
 * server, and the bundle it produces fits inside what actually reaches a
 * worker.
 * WHAT IT DOES NOT PROVE: that the instructions are any good. No mechanical
 * check grades whether a standard of work is worth carrying — that is
 * UNVERIFIED by construction, and saying so is the point of §38.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DEPARTMENT_TEMPLATES, templateForDepartment } from "../src/lib/department-templates.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const { composeEmployeeTemplate, standardSlugForRole } = await import(
  pathToFileURL(join(ROOT, "supabase/functions/_shared/employee-template.ts")).href
);
const { MAX_CLAIM_SKILLS, MAX_CLAIM_SKILL_CHARS } = await import(
  pathToFileURL(join(ROOT, "supabase/functions/_shared/employee-claim.ts")).href
);

function walkJs(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walkJs(p, out);
    else if (/\.jsx?$/.test(name)) out.push(p);
  }
  return out;
}

const ids = Object.keys(DEPARTMENT_TEMPLATES);

describe("every department template composes", () => {
  it("the catalogue is not empty", () => {
    /* Rule 11: with no entries every loop below passes by iterating nothing,
     * and a deleted catalogue would read as a clean suite. */
    assert.ok(ids.length > 0, "DEPARTMENT_TEMPLATES is empty — this suite would grade nothing");
  });

  for (const id of ids) {
    describe(id, () => {
      const t = DEPARTMENT_TEMPLATES[id];

      it("the real server composer accepts it", () => {
        const r = composeEmployeeTemplate(t, { display_name: "A Person", department_id: id });
        assert.ok(r.ok, `${id}: ${r.ok ? "" : `${r.reason} at ${r.at || "(envelope)"} — ${r.error}`}`);
      });

      it("its standard is the derived slug, never one it named itself", () => {
        const r = composeEmployeeTemplate(t, { display_name: "A Person", department_id: id });
        assert.ok(r.ok);
        assert.equal(r.plan.skills[0].slug, standardSlugForRole(t.role),
          "the standard must be first and must carry the slug derived from the role");
      });

      it("the bundle fits inside what actually reaches a worker", () => {
        const r = composeEmployeeTemplate(t, { display_name: "A Person", department_id: id });
        assert.ok(r.ok);
        assert.ok(r.plan.skills.length <= MAX_CLAIM_SKILLS,
          `${r.plan.skills.length} skills; only ${MAX_CLAIM_SKILLS} reach the worker, so the rest would be authored and silently dropped`);
        assert.ok(r.plan.bundle_chars <= MAX_CLAIM_SKILL_CHARS,
          `${r.plan.bundle_chars} chars; the claim carries ${MAX_CLAIM_SKILL_CHARS}, so the tail would be dropped on the wire`);
      });

      it("it carries a standard of work with real content, not a placeholder", () => {
        /* The template's whole reason for existing. A one-line standard
         * composes fine and teaches nothing, so this is the one place the
         * suite judges substance — crudely, by length, which is the most a
         * mechanical check can honestly claim. */
        assert.ok(t.standard && String(t.standard.body || "").length >= 400,
          `${id}'s standard of work is under 400 characters. An employee with task skills and no real standard is told what to do and never told what done means.`);
      });

      it("no body cites this workspace — these land in a customer's repo", () => {
        /* A skill is written to <customer repo>/.claude/skills/<slug>/ by
         * morning/lib/knowledge-pack.js. A body naming our paths or our tools
         * arrives on a machine where none of it resolves. */
        const bodies = [t.standard.body, ...(t.skills || []).map((s) => s.body)].join("\n");
        for (const leak of ["sessiontwin/", "stwin/", "morning/", "base44/", "docs/PLAN-", ".claude/agents"]) {
          assert.ok(!bodies.includes(leak),
            `${id} cites "${leak}" — that path does not exist on the customer machine this skill is written to`);
        }
        /* A subtler leak than a path, and the one that got through. The content
         * template taught a customer's writer about OUR grader — "the numbers
         * rule", "the dated ban" — which are branches of this repository's
         * `writer-standard.js` and grade OUR department artifacts. A stranger's
         * Claude Code has no such grader, so the instruction is about a machine
         * that does not exist where it lands. Found by a verifier, not by the
         * path check above, because nothing in it was a path. */
        for (const internal of ["numbers rule", "dated ban", "writer-standard", "department-standard"]) {
          assert.ok(!bodies.toLowerCase().includes(internal),
            `${id} teaches "${internal}" — that is a rule of THIS repository's grader, not of the customer's ` +
            "codebase. Say what makes the work good in terms that survive the trip, not what our checker does.");
        }
      });
    });
  }

  it("the catalogue is not pulled into the main bundle by a static import", () => {
    /* MEASURED 2026-09-05: 18 departments, 89 skills, 304,518 characters of
     * body — a 341 KB module. The shipped JS bundle is about 1.03 MB raw and
     * 304 KB gzipped, so importing this at the top of a page or component adds
     * roughly a third again to what every visitor downloads, to carry text that
     * is needed at exactly one moment: when a founder clicks Hire.
     *
     * Nothing imports it today, which is why this guard exists NOW rather than
     * after someone wires it the obvious way. Whoever connects it must use a
     * dynamic `await import(...)` at the hire call site — that is one line, and
     * it keeps the catalogue in its own chunk.
     *
     * A test file importing it statically is fine and expected; this suite does
     * exactly that, and test files are not bundled. */
    const shipped = [...walkJs(join(ROOT, "src/pages")), ...walkJs(join(ROOT, "src/components"))];
    assert.ok(shipped.length > 10, `only ${shipped.length} shipped modules walked — this check would prove nothing`);
    const offenders = [];
    for (const f of shipped) {
      const src = readFileSync(f, "utf8");
      /* A static import only. `await import(...)` and `import(...)` are the
       * intended shape and must not trip this. */
      if (/^\s*import\s[^\n]*department-templates/m.test(src)) offenders.push(f.slice(ROOT.length));
    }
    assert.deepEqual(offenders, [],
      "a shipped module imports the department catalogue statically. It is ~341 KB of instruction text " +
      "needed only when a founder clicks Hire — use `await import(\"../lib/department-templates.js\")` " +
      "at that call site instead, so it lands in its own chunk.");
  });

  it("no two departments claim the same skill slug", () => {
    /* THE HAZARD, and it is silent. `employee_create` reuses a skill by slug and
     * never overwrites it: "A template is meant to be run twice, and the second
     * Engineer must not rewrite the instruction the first one is carrying. The
     * employee gets the COMPANY'S current version of this skill, which may
     * differ from the template's text."
     *
     * That is right for two hires of the SAME role. Across two different
     * departments it means the second one's employee silently carries the
     * first one's instruction — a marketing skill on a content writer's disk,
     * with nothing anywhere saying so. Slugs are per workspace, so the
     * collision is between departments, and it can only be prevented here.
     *
     * Measured 2026-09-04: 89 distinct slugs, 0 collisions. That was luck at
     * the time of writing, not a property of how they were authored. */
    const owners = new Map();
    for (const [dept, t] of Object.entries(DEPARTMENT_TEMPLATES)) {
      for (const slug of [standardSlugForRole(t.role), ...(t.skills || []).map((s) => s.slug)]) {
        if (!owners.has(slug)) owners.set(slug, []);
        owners.get(slug).push(dept);
      }
    }
    const clashes = [...owners].filter(([, d]) => d.length > 1);
    assert.deepEqual(clashes, [],
      "two departments declare the same skill slug. Whichever is hired first wins, and the second employee " +
      "carries the first's instruction with nothing reporting it.");
    assert.ok(owners.size >= Object.keys(DEPARTMENT_TEMPLATES).length,
      "fewer distinct slugs than departments — the map above collapsed, so the check above proved nothing");
  });

  it("templateForDepartment resolves what the catalogue holds, and nothing else", () => {
    for (const id of ids) assert.equal(templateForDepartment(id), DEPARTMENT_TEMPLATES[id], id);
    assert.equal(templateForDepartment("no-such-department"), null);
    assert.equal(templateForDepartment(""), null);
    assert.equal(templateForDepartment(null), null);
  });
});
