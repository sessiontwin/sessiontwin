// Mission one must not bleed into mission two on the same repository.
//
// Found 2026-09-28 by audit (F36). Mission 1 on repo R was claimed for Alice
// (Legal Counsel) and morning wrote `R/.claude/skills/employee/SKILL.md` naming
// them. Mission 2 on R arrived with no employee — an unbound mission, a
// `morning run`, or the cloud's agent read failing — or with an employee that
// had neither a name nor a role. `materializeEmployee` returned before touching
// disk, so Alice's file stayed. `materializeSkills([])` removed Alice's skills
// and `unboundRunLine` printed "no role and no skills reached the agent", while
// the agent was told "You are ... Alice, Legal Counsel". The pack digest on the
// verdict hashed the stale identity too.
//
// The same holds for `.stwin/repo-understanding.json`: the claim writes it from
// the employee's `code_context`, and a claim without one left the previous
// mission's text for the brief to read.
//
// And the other half, from the review that rejected the first fix: the unbound
// path runs on EVERY local `morning run`, so clearing must never delete a
// `.claude/skills/employee/` the repository keeps for itself. Only the file
// morning wrote is morning's to remove.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { materializeEmployee, materializeSkills, unboundRunLine } from "../lib/knowledge-pack.js";

const repos = [];
const repo = () => { const d = mkdtempSync(join(tmpdir(), "stale-employee-")); repos.push(d); return d; };
process.on("exit", () => { for (const d of repos) rmSync(d, { recursive: true, force: true }); });

const ALICE = {
  id: "a1", display_name: "Alice", role_title: "Legal Counsel",
  code_context: "Contracts live under legal/.",
  skills: [{ slug: "contract-review", title: "Contract review", trigger: "t", body: "Review every clause." }],
};

test("a claim with no employee after a bound one carries no identity from the bound one", () => {
  const r = repo();
  assert.equal(materializeEmployee(ALICE, r).ok, true, "precondition");
  materializeSkills(ALICE.skills, r);
  const idDir = join(r, ".claude", "skills", "employee");
  const idFile = join(idDir, "SKILL.md");
  const understanding = join(r, ".stwin", "repo-understanding.json");
  assert.ok(existsSync(idFile) && existsSync(understanding), "precondition");

  const applied = materializeEmployee(null, r);
  const skills = materializeSkills(undefined, r);
  assert.match(unboundRunLine(applied, { provenance: "claim" }), /no role and no skills reached the agent/);
  assert.deepEqual(skills.removed, ["contract-review"], "the skills are cleaned");
  assert.equal(existsSync(idFile), false,
    `the run says no role reached the agent, and the agent reads:\n${existsSync(idFile) ? readFileSync(idFile, "utf8") : ""}`);
  assert.equal(existsSync(idDir), false, "an empty employee/ directory is left for Claude Code to find");
  assert.equal(existsSync(understanding), false, "the previous claim's code_context is still what the brief reads");
});

test("a claim for a nameless employee does not inherit the previous employee's name", () => {
  const r = repo();
  materializeEmployee(ALICE, r);
  const applied = materializeEmployee({ id: "b2", display_name: "", role_title: "" }, r);
  assert.equal(applied.reason, "nothing_to_carry", "precondition");
  const idFile = join(r, ".claude", "skills", "employee", "SKILL.md");
  const txt = existsSync(idFile) ? readFileSync(idFile, "utf8") : "";
  assert.doesNotMatch(txt, /Alice/, "employee b2's mission is briefed as Alice");
});

test("a bound claim without code_context drops the previous claim's understanding", () => {
  const r = repo();
  materializeEmployee(ALICE, r);
  const out = materializeEmployee({ id: "b2", display_name: "Bo", role_title: "Engineer" }, r);
  assert.equal(out.ok, true, "precondition");
  assert.equal(existsSync(join(r, ".stwin", "repo-understanding.json")), false,
    "Alice's code_context is briefed to Bo's mission");
});

test("an understanding the claim did not write is left alone", () => {
  const r = repo();
  mkdirSync(join(r, ".stwin"), { recursive: true });
  const own = join(r, ".stwin", "repo-understanding.json");
  writeFileSync(own, `${JSON.stringify({ lines: ["hand-written"], source: "founder" })}\n`);
  materializeEmployee(null, r);
  assert.ok(existsSync(own), "a file this machine did not write is not this machine's to delete");
});

// The reviewer's probe. A repository that keeps its own `employee` skill —
// a SKILL.md and a script beside it — runs `morning run` with no employee.
for (const [label, employee] of [["no employee", null], ["a nameless employee", { id: "b2" }]]) {
  test(`a repository's own .claude/skills/employee/ survives ${label}`, () => {
    const r = repo();
    const dir = join(r, ".claude", "skills", "employee");
    mkdirSync(join(dir, "scripts"), { recursive: true });
    const skill = "---\nname: employee\ndescription: How this team onboards a new hire.\n---\n\n# Onboarding\n";
    writeFileSync(join(dir, "SKILL.md"), skill);
    writeFileSync(join(dir, "scripts", "onboard.sh"), "#!/bin/sh\necho hi\n");

    materializeEmployee(employee, r);

    assert.ok(existsSync(join(dir, "scripts", "onboard.sh")), "the repository's own script was deleted");
    assert.equal(existsSync(join(dir, "SKILL.md")) && readFileSync(join(dir, "SKILL.md"), "utf8"), skill,
      "the repository's own SKILL.md was deleted or rewritten");
  });
}

test("clearing removes only the file morning wrote, not what the repository added beside it", () => {
  const r = repo();
  materializeEmployee(ALICE, r);
  const dir = join(r, ".claude", "skills", "employee");
  writeFileSync(join(dir, "NOTES.md"), "kept by the founder\n");

  materializeEmployee(null, r);

  assert.equal(existsSync(join(dir, "SKILL.md")), false, "Alice's identity survived");
  assert.equal(readFileSync(join(dir, "NOTES.md"), "utf8"), "kept by the founder\n",
    "a file morning never wrote was deleted with the identity");
});
