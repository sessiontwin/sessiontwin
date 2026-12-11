// Hiring must reach the machine, or it is a row in a table.
//
// Found 2026-08-22 by audit, in this package. The cloud claim returned
// `agent_id`; `watch.js` persisted it into local bookkeeping and nothing ever
// read it. Grepping this package and `stwin/src` for `role_title`,
// `autonomy_level`, `persona` or `system_prompt` returned zero hits, so an
// employee's role, department and standing context could not influence a single
// execution. An unhired workspace ran exactly like a hired one.
//
// The cloud side now returns the employee on the claim. This end places them
// where the agent already looks — `<repo>/.claude/skills/employee/SKILL.md`,
// the same convention a knowledge pack uses — rather than rewriting the mission
// goal, which is recorded on the ledger and read by the comprehension gate.
// Identity belongs beside the work, not inside the statement of what the work is.

import { test } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, existsSync, mkdirSync, writeFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { materializeEmployee, employeeLine } from "../lib/knowledge-pack.js";

const repos = [];
const repo = () => { const d = mkdtempSync(join(tmpdir(), "employee-ctx-")); repos.push(d); return d; };
process.on("exit", () => { for (const d of repos) rmSync(d, { recursive: true, force: true }); });

const EMP = {
  id: "ag_1", display_name: "Ada", role_title: "Senior Engineer",
  department_id: "engineering",
  code_context: "Node 22 monorepo. Tests run with node --test.",
};

describe("the employee reaches the agent", () => {
  test("every field hiring wrote arrives where the agent reads", () => {
    const r = repo();
    const out = materializeEmployee(EMP, r);
    assert.equal(out.ok, true, `employee context refused: ${out.error || out.reason}`);
    assert.equal(out.path, join(r, ".claude", "skills", "employee", "SKILL.md"),
      "the context must land where Claude Code already looks, not in a new place");

    const stamp = join(r, ".stwin", "repo-understanding.json");
    assert.ok(existsSync(stamp), "the brief reads this file — writing only SKILL.md leaves compileBrief blind");
    const stampBody = JSON.parse(readFileSync(stamp, "utf8"));
    assert.ok(stampBody.lines.some((l) => String(l).includes("Node 22 monorepo")));

    const body = readFileSync(out.path, "utf8");
    for (const [label, value] of [
      ["role", EMP.role_title], ["name", EMP.display_name],
      ["department", EMP.department_id],
    ]) {
      assert.ok(body.includes(value),
        `the ${label} hiring wrote never reaches the agent — this is the defect, one layer along`);
    }
    // Measured 2026-08-30 (docs/PLAN-EMPLOYEES.md §1): an autonomy field has a
    // producer (HirePanel.jsx) and no `agents` column — dead weight, deleted
    // at this end. A claim carrying it must not make it into the skill body.
    assert.ok(!body.includes("Autonomy"),
      "an autonomy field with no backing column reached the agent — the ghost is back");
    // `code_context` reaches the agent through the brief (asserted above via
    // `.stwin/repo-understanding.json`), NOT through this file too. It used to
    // be written in both places, byte-for-byte — up to 2,000 B of pure
    // duplication (docs/PLAN-EMPLOYEES.md §1). The brief is the guaranteed
    // read; this file deliberately does not repeat it.
    assert.ok(!body.includes("Node 22 monorepo"),
      "code_context was duplicated back into SKILL.md — the brief copy is the only one now");
  });

  test("no code_context does not invent a repository stamp the brief would cite", () => {
    const r = repo();
    const out = materializeEmployee({
      id: "ag_2", display_name: "Ada", role_title: "Senior Engineer",
    }, r);
    assert.equal(out.ok, true);
    assert.equal(
      existsSync(join(r, ".stwin", "repo-understanding.json")),
      false,
      "an empty REPOSITORY section is how the brief starts inventing a stack",
    );
  });

  test("no employee changes nothing — the hand-off is additive or it is a regression", () => {
    const r = repo();
    for (const nothing of [null, undefined, {}, { display_name: "", role_title: "" }]) {
      const out = materializeEmployee(nothing, r);
      assert.equal(out.ok, false, `an empty employee produced a skill: ${JSON.stringify(out)}`);
      assert.equal(employeeLine(out), null, "a mission with no employee must print nothing");
    }
    assert.equal(existsSync(join(r, ".claude", "skills", "employee")), false,
      "an unhired mission had a skill directory created for it");
  });

  test("it writes nowhere but the repo's skills root", () => {
    // The hostile repo path walks two levels up from the repo. It used to be
    // `join(repo(), "..", "..", "etc")` — which, one level under tmpdir(), is
    // the real `/etc`, written into on every run as root (audit A5, CLAUDE.md
    // rule 8). The walk now starts two levels inside this test's own temp
    // root, so wherever it lands is a directory the exit hook deletes.
    // test/the-employee-test-stays-in-its-own-tree.test.js holds that.
    const own = repo();
    const r = join(own, "a", "b");
    mkdirSync(r, { recursive: true });
    const hostile = join(r, "..", "..", "etc");
    assert.equal(hostile, join(own, "etc"), "harness failure: the `..` walk left this test's own temp root");
    // The guard a pack has, because this writes into a repository an agent is
    // about to run in with tools.
    const escaped = materializeEmployee(EMP, hostile);
    if (escaped.ok) {
      assert.ok(escaped.path.includes(join(".claude", "skills", "employee")),
        "the employee skill escaped the skills root");
    }
    const out = materializeEmployee(EMP, r);
    assert.ok(out.path.startsWith(join(r, ".claude", "skills")),
      `wrote outside the skills root: ${out.path}`);
  });

  test("the worker hands the claim's employee to the run", () => {
    const watch = readFileSync(new URL("../lib/watch.js", import.meta.url), "utf8");
    assert.match(watch, /employee:\s*claimed\.employee\s*\|\|\s*null/,
      "watch.js claims a mission and drops the employee the cloud returned");
    const run = readFileSync(new URL("../lib/run.js", import.meta.url), "utf8");
    assert.match(run, /materializeEmployee\(employee, repo\)/,
      "runMission accepts an employee and never places their where the agent reads");
  });
});
