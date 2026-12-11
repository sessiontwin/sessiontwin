/**
 * THE CLOUD RECORDS ONLY THE SKILLS THAT REACH THE EMPLOYEE'S DISK.
 *
 * THE DEFECT (audit F35, measured 2026-09-29). A department hire grants
 * `<role>-standard` plus four task skills. The claim sends all five — they fit
 * `MAX_CLAIM_SKILLS` / `MAX_CLAIM_SKILL_CHARS` — and the cloud recorded all five
 * as carried: in the `SkillsGranted` step, in `verdicts.skills_granted` ("what
 * the worker was holding") and as five `skill_carries` rows. morning's
 * `materializeSkills` then writes the standard and only as many task skills as
 * fit its task-skill budget (`MAX_TASK_SKILLS` = 4, `TASK_SKILLS_BYTE_CEILING`
 * = 6,000 B, `morning/lib/knowledge-pack.js`, docs/PLAN-EMPLOYEES.md §1).
 * Measured over all 18 shipped templates: 89 granted, 40 on disk. The verdict
 * evidence overclaimed by up to three skills on 16 of 18 departments, and the
 * hire told the founder "Carrying 5 skills" for an employee that carried two.
 *
 * CTO DECISION: the cloud records only the skills actually carried to disk, and
 * the hire lands every granted skill or says which did not land.
 *
 * `workerDiskSkills` (`_shared/employee-claim.ts`) is the worker's budget,
 * asked in the cloud. The cross-package block runs morning's REAL
 * `materializeSkills` against all 18 templates and fails the moment the two
 * disagree; it SKIPS when morning is not a sibling checkout, which is a
 * legitimate standalone state (the same rule
 * `test/the-next-session-is-smarter-than-the-last.test.js` states).
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { packageDir } from "../../bin/packages.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = join(ROOT, "..");
const MORNING_KP = join(packageDir("morning", REPO), "lib", "knowledge-pack.js");

const WS = "11111111-1111-4111-8111-111111111111";
const MISSION = "22222222-2222-4222-8222-222222222222";

/** The stub `readEmployeeGrant` reads through — the same shape as
 * `the-employee-who-was-never-handed-over.test.mjs`'s. */
function stubClient({ agent, skillRows }) {
  function builder(table) {
    const b = {
      select() { return b; },
      eq() { return b; },
      async maybeSingle() {
        if (table === "agents") return { data: agent, error: null };
        if (table === "repositories") return { data: null, error: null };
        throw new Error(`stub: unexpected maybeSingle() on "${table}"`);
      },
      then(resolve, reject) {
        if (table !== "employee_skills") {
          return Promise.reject(new Error(`stub: unexpected bare await on "${table}"`)).catch(reject);
        }
        return Promise.resolve({ data: skillRows, error: null }).then(resolve, reject);
      },
    };
    return b;
  }
  return { from: builder };
}

const agent = { id: "agent-1", workspace_id: WS, display_name: "Maya", role_title: "Engineer", department_id: "eng" };

/** One `employee_skills → skills` embed row per skill, in grant order. */
function grantRows(skills) {
  return skills.map((s, i) => ({
    skills: {
      id: `33333333-3333-4333-8333-${String(i + 1).padStart(12, "0")}`,
      slug: s.slug, title: s.title, trigger: s.trigger, body: s.body, status: "active", version: 1,
    },
  }));
}

/** A template's bundle in the order `composeEmployeeTemplate` grants it. */
function bundleOf(t) {
  return [{ slug: `${t.role}-standard`, ...t.standard }, ...t.skills]
    .map((s) => ({ slug: s.slug, title: s.title, trigger: s.trigger, body: s.body }));
}

describe("the claim records what the worker will write, not what it was sent", () => {
  it("a standard plus four 2,500-character task skills is recorded as the standard plus two", async () => {
    const { readEmployeeGrant } = await import(pathToFileURL(join(ROOT, "functions/_shared/employee-grant.ts")).href);
    const skills = [
      { slug: "engineer-standard", title: "Standard", trigger: "Always", body: "S".repeat(5_000) },
      ...[1, 2, 3, 4].map((n) => ({ slug: `task-${n}`, title: `Task ${n}`, trigger: "When it applies", body: "t".repeat(2_500) })),
    ];
    const out = await readEmployeeGrant(stubClient({ agent, skillRows: grantRows(skills) }), {
      workspaceId: WS, missionId: MISSION, agentId: "agent-1", repo: null,
    });
    assert.equal(out.employee.skills.length, 5, "the wire still carries every granted skill");
    assert.deepEqual(
      out.granted.map((g) => g.slug),
      ["engineer-standard", "task-1", "task-2"],
      "verdicts.skills_granted must cite only what the worker's task-skill budget lets it write",
    );
    assert.equal(out.carries.length, 3, "a skill that never reaches disk gets no skill_carries row");
  });
});

describe("the cloud's copy of the worker budget agrees with morning's", () => {
  it("over every shipped department template, the recorded grant equals what morning writes", async (t) => {
    if (!existsSync(MORNING_KP)) {
      t.skip("morning is not a sibling checkout — the cross-package check cannot run here");
      return;
    }
    const { readEmployeeGrant } = await import(pathToFileURL(join(ROOT, "functions/_shared/employee-grant.ts")).href);
    const { DEPARTMENT_TEMPLATES } = await import(pathToFileURL(join(REPO, "src/lib/department-templates.js")).href);
    const { materializeSkills } = await import(pathToFileURL(MORNING_KP).href);
    const mismatches = [];
    for (const tpl of Object.values(DEPARTMENT_TEMPLATES)) {
      const bundle = bundleOf(tpl);
      const out = await readEmployeeGrant(stubClient({ agent, skillRows: grantRows(bundle) }), {
        workspaceId: WS, missionId: MISSION, agentId: "agent-1", repo: null,
      });
      const repo = mkdtempSync(join(tmpdir(), "carried-"));
      try {
        const written = materializeSkills(out.employee.skills, repo).written.map((w) => w.slug);
        const recorded = out.granted.map((g) => g.slug);
        if (JSON.stringify(recorded) !== JSON.stringify(written)) {
          mismatches.push(`${tpl.role}: cloud records [${recorded.join(", ")}], disk has [${written.join(", ")}]`);
        }
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    }
    assert.deepEqual(mismatches, []);
  });
});

describe("a hire says which granted skills will not reach the employee's disk", () => {
  /* EXECUTED through the real handler: test/harness/supabase-plane/hire-skills-carried-probe.mjs
   * hires with the shipped engineering template through `hire_agent` and
   * `employee_create`. */
  let probe = null;
  let denoMissing = false;
  async function runProbe() {
    if (probe || denoMissing) return;
    const { execFileSync } = await import("node:child_process");
    try {
      const raw = execFileSync("deno", ["run", "-A", join(REPO, "test/harness/supabase-plane/hire-skills-carried-probe.mjs")], {
        cwd: REPO, encoding: "utf8", timeout: 180_000, stdio: ["ignore", "pipe", "pipe"],
      });
      probe = JSON.parse(raw.trim().split("\n").pop());
    } catch (err) {
      if (/ENOENT|not found/i.test(String(err?.message))) denoMissing = true;
      else throw err; // a throw inside the probe is a HARNESS defect, not a measurement
    }
  }

  it("hire_agent counts only what lands as carried, and names the rest", async (t) => {
    await runProbe();
    if (denoMissing) { t.skip("deno is not installed — NOT_MEASURED"); return; }
    const { hire_agent: h, bundle } = probe;
    assert.equal(h.status, 200);
    assert.equal(h.skills_granted, 2, "Formation renders this as 'Carrying N skills' — two reach the disk, not five");
    assert.deepEqual(
      h.skills_failed.map((f) => f.split(":")[0]),
      bundle.slice(2),
      "every granted skill that will not reach disk is named",
    );
    for (const f of h.skills_failed) assert.match(f, /will not reach its disk/);
  });

  it("employee_create names the granted skills that will not land", async (t) => {
    await runProbe();
    if (denoMissing) { t.skip("deno is not installed — NOT_MEASURED"); return; }
    const { employee_create: e, bundle } = probe;
    assert.equal(e.status, 200, e.error || "");
    assert.equal(e.bundle.skills, 5);
    assert.deepEqual(e.bundle.not_carried, bundle.slice(2));
  });
});
