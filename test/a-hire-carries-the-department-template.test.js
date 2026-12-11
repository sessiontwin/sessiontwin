/**
 * A hire carries the department's template, or the employee is a label on a row.
 *
 * THE DEFECT (measured 2026-09-04, closed 2026-09-05). The product hired
 * through `hire_agent`, which granted ZERO skills. `employee_create` — the
 * action built to hire WITH a role template and a skill bundle, transactional,
 * with a compensating rollback, covered by its own suite, and recorded MET as
 * criterion 7 against a real PostgreSQL cluster — had no caller anywhere in
 * `src/` or `base44/`.
 *
 * Everything downstream was already wired and never fed: grant rows reach the
 * claim payload, the payload reaches the worker, and `materializeSkills` writes
 * each skill into the customer's own `.claude/skills/<slug>/`, where their
 * Claude Code reads it before it works. So a Legal employee and an Engineer
 * were the same generic Claude Code run in a git repository, and 415 KB of
 * authored instruction was reachable by no user action at all.
 *
 * This grades the one hop that was missing: does a hire actually carry the
 * template. It drives the real `hireAgent` with a fake client that captures the
 * payload, because the defect was never in the catalogue or in the server — it
 * was the absence of a call between them.
 *
 * WHAT THIS PROVES: the shipped hire function sends the department's template,
 * from every call site, and does not send one it does not have.
 * WHAT IT DOES NOT PROVE: that the server grants the bundle. That is
 * `hire_agent`'s new block, it needs a live plane, and it is NOT MEASURED here.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { hireAgent } from "../src/lib/os-api.js";
import { DEPARTMENT_TEMPLATES } from "../src/lib/department-templates.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Captures what `invoke` would have posted, without a network. */
function capturingClient() {
  const sent = [];
  return {
    sent,
    functions: {
      /* web/api.js:24 — `client.functions.invoke(name, data)` passes the body
       * directly, not wrapped. A first version of this fake read `opts.body`
       * and every assertion about the payload failed on undefined. */
      invoke: async (name, body) => {
        sent.push({ name, body });
        return { data: { ok: true }, error: null };
      },
    },
  };
}

describe("a hire carries the department's template", () => {
  it("sends the template for a department the catalogue holds", async () => {
    const c = capturingClient();
    await hireAgent(c, "ws-1", { display_name: "A Person", department_id: "legal" });
    assert.equal(c.sent.length, 1, "the hire made no call at all");
    const body = c.sent[0].body;
    assert.equal(body.action, "hire_agent");
    assert.ok(body.template, "the hire carried NO template — the employee arrives with no skills, which is the defect");
    assert.equal(body.template.role, DEPARTMENT_TEMPLATES.legal.role,
      "the template sent is not the one the catalogue holds for this department");
    assert.ok(Array.isArray(body.template.skills) && body.template.skills.length > 0,
      "the template carries no skills, so nothing reaches the worker's disk");
  });

  it("sends nothing extra for a department the catalogue does not hold", async () => {
    /* Rule 11 — what makes this stop being a check. A function that attached
     * SOMETHING to every hire would satisfy the assertion above while sending
     * the wrong thing, so this pins the negative case too.
     *
     * It used to assert only that the hire did not throw, so a hire path that
     * fell back to `templateForDepartment("engineering")` for an unknown
     * department passed it (audit F126). The payload is what is graded now. */
    const c = capturingClient();
    await hireAgent(c, "ws-1", { display_name: "X", department_id: "no-such-dept" });
    assert.equal(c.sent.length, 1, "an unknown department made no call at all");
    assert.equal("template" in c.sent[0].body, false,
      `an unknown department was sent a template: ${c.sent[0].body.template?.role}`);
  });

  it("a caller's own template is not overwritten", async () => {
    const c = capturingClient();
    const mine = { role: "custom-role", standard: { title: "t", trigger: "x", body: "y" }, skills: [] };
    await hireAgent(c, "ws-1", { display_name: "X", department_id: "legal", template: mine });
    assert.equal(c.sent[0].body.template.role, "custom-role",
      "the catalogue overwrote a template the caller supplied deliberately");
  });

  it("every department in the catalogue resolves through the real hire path", async () => {
    /* The vacuity guard: with an empty catalogue the loop would run zero times
     * and this suite would be green over a product that hires nobody. */
    const ids = Object.keys(DEPARTMENT_TEMPLATES);
    assert.ok(ids.length >= 18, `only ${ids.length} departments in the catalogue`);
    for (const id of ids) {
      const c = capturingClient();
      await hireAgent(c, "ws-1", { display_name: "X", department_id: id });
      assert.ok(c.sent[0].body.template, `${id} hires with no template`);
      /* Truthy was the whole check until audit F126: a hire path that sent
       * Legal's template for EVERY department passed it. Each department is
       * graded on carrying its own. */
      assert.equal(c.sent[0].body.template.role, DEPARTMENT_TEMPLATES[id].role,
        `${id} was hired with another department's template (${c.sent[0].body.template.role})`);
    }
  });

  it("the catalogue is loaded dynamically, so it stays out of the main chunk", () => {
    /* ~415 KB of instruction text needed at one moment. A static import here
     * puts it in the bundle every visitor downloads to read a landing page. */
    const src = readFileSync(join(ROOT, "src/lib/os-api.js"), "utf8");
    assert.match(src, /await import\(\s*["']\.\/department-templates\.js["']\s*\)/,
      "os-api.js no longer loads the catalogue dynamically");
    assert.doesNotMatch(src, /^\s*import\s[^\n]*department-templates/m,
      "os-api.js imports the catalogue statically — 415 KB into the main chunk");
  });

  it("the server it posts to still knows what to do with a template", () => {
    /* If hire_agent stops composing the template, this client is sending a
     * field nothing reads — an unwired mechanism, pointing the other way. */
    const server = readFileSync(join(ROOT, "supabase/functions/workspace/index.ts"), "utf8");
    const open = server.indexOf('if (action === "hire_agent")');
    const close = server.indexOf('if (action === "', open + 40);
    assert.ok(open !== -1 && close > open, "the hire_agent block could not be located");
    const block = server.slice(open, close);
    assert.match(block, /composeEmployeeTemplate\(body\.template/,
      "hire_agent no longer composes body.template — the client is sending a field nothing reads");
    assert.match(block, /employee_skills/,
      "hire_agent no longer grants the bundle it composed");
    assert.match(block, /skillsFailed/,
      "hire_agent no longer reports which skills failed — a partial bundle must say so");
  });
});
