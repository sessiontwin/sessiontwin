/**
 * AN UNREAD GRANT KEEPS ONLY ITS OWN EMPLOYEE'S SKILLS.
 *
 * Audit F38 (2026-09-29). When the cloud's `employee_skills` read failed, the
 * claim still handed this machine `employee.skills: []`, and `runMission`
 * called `materializeSkills([])` — which removes every skill directory it
 * wrote last run and prints "skills revoked". The mission ran without its
 * skills and the log said the company had withdrawn them. The cloud says
 * `skills_unknown: true` on that claim (sessiontwin
 * `_shared/employee-grant.ts`, the companion "audit F38" commit).
 *
 * The first fix kept the whole managed set on that flag — and the managed set
 * is recorded per REPOSITORY, not per employee. Reviewer's scenario: Alice's
 * claim wrote `contract-review`; Bob's claim arrives with his grant unread;
 * Alice's skill stayed on disk and briefed Bob's mission — the carry-over the
 * revocation rule exists to prevent. So the set is kept only when the
 * manifest names THIS employee as the one it was written for. Any other case
 * (a different employee, no recorded owner, no id on the claim) fails closed:
 * the set is removed as before, and the line says UNKNOWN, never "revoked".
 *
 * A real revocation — an empty grant the cloud DID read — still revokes.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync, readFileSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { applyEmployeeSkills, materializeSkills } from "../lib/knowledge-pack.js";

const REVIEW = {
  slug: "contract-review",
  title: "Contract review",
  trigger: "A contract arrives",
  body: "Read it twice before summarising.",
};
const STANDARD = {
  slug: "counsel-standard",
  title: "Counsel standard",
  trigger: "Any legal work",
  body: "Cite the clause, never paraphrase it.",
};

const alice = (skills) => ({ id: "a1", display_name: "Alice", role_title: "Counsel", skills });
const unread = (id, name) => ({ id, display_name: name, role_title: "Counsel", skills: [], skills_unknown: true });

function withRepo(fn) {
  const repo = mkdtempSync(join(tmpdir(), "morning-unread-grant-"));
  mkdirSync(join(repo, ".stwin"), { recursive: true });
  try { return fn(repo); } finally { rmSync(repo, { recursive: true, force: true }); }
}

const skillFile = (repo, slug) => join(repo, ".claude", "skills", slug, "SKILL.md");
const seam = (repo) => join(repo, ".stwin", "standard.md");
const manifest = (repo) => readFileSync(join(repo, ".claude", "skills", ".sessiontwin-skills.json"), "utf8");

function aliceWasHere(repo) {
  applyEmployeeSkills(alice([STANDARD, REVIEW]), repo);
  assert.ok(existsSync(skillFile(repo, "contract-review")), "the fixture did not write Alice's skill — broken fixture");
  assert.ok(existsSync(seam(repo)), "the fixture did not write Alice's standard seam — broken fixture");
}

test("the claim path has one step that applies an employee's skills, and it knows skills_unknown", () => {
  assert.equal(typeof applyEmployeeSkills, "function");
  const run = readFileSync(new URL("../lib/run.js", import.meta.url), "utf8");
  assert.match(run, /applyEmployeeSkills\(employee, repo\)/,
    "run.js must apply employee.skills through the step that reads skills_unknown, not call materializeSkills inline");
});

test("SAME employee, grant unread: their skills and their standard stay, and the line says UNKNOWN, never 'revoked'", () => withRepo((repo) => {
  aliceWasHere(repo);
  const before = manifest(repo);

  const out = applyEmployeeSkills(unread("a1", "Alice"), repo);
  assert.ok(existsSync(skillFile(repo, "contract-review")), "an unread grant removed the skill written for this same employee");
  assert.ok(existsSync(seam(repo)), "an unread grant removed this same employee's standard from the brief");
  assert.equal(manifest(repo), before, "nothing was materialized, so the manifest must not move");
  assert.equal(out.applied, null, "nothing was materialized, so there is nothing to report as carried");
  assert.match(out.line, /UNKNOWN/);
  assert.doesNotMatch(out.line, /revoked/);
}));

test("REVIEWER'S SCENARIO — a DIFFERENT employee, grant unread: Alice's skills and standard do not brief Bob", () => withRepo((repo) => {
  aliceWasHere(repo);

  const out = applyEmployeeSkills(unread("b2", "Bob"), repo);
  assert.ok(!existsSync(skillFile(repo, "contract-review")),
    "Bob's mission would be briefed with Alice's contract-review — the managed set is per repository, not per employee");
  assert.ok(!existsSync(skillFile(repo, "counsel-standard")));
  assert.ok(!existsSync(seam(repo)), "Alice's standard would reach Bob's brief");
  assert.match(out.line, /UNKNOWN/);
  assert.doesNotMatch(out.line, /revoked/, "nobody revoked anything — the company's answer for Bob is unknown");
}));

test("NO RECORDED OWNER, grant unread: a set written without an employee id is not assumed to be theirs", () => withRepo((repo) => {
  // What a manifest from before this fix, or from a caller that names no
  // employee (sessiontwin's local-plane materializer), looks like.
  materializeSkills([REVIEW], repo);
  const out = applyEmployeeSkills(unread("a1", "Alice"), repo);
  assert.ok(!existsSync(skillFile(repo, "contract-review")), "an unowned set survived an unread grant");
  assert.match(out.line, /UNKNOWN/);
  assert.doesNotMatch(out.line, /revoked/);
}));

test("NO ID ON THE CLAIM, grant unread: fails closed, never matched against a null owner", () => withRepo((repo) => {
  applyEmployeeSkills({ id: null, display_name: "Alice", skills: [REVIEW] }, repo);
  assert.ok(existsSync(skillFile(repo, "contract-review")), "broken fixture");
  const out = applyEmployeeSkills({ id: null, display_name: "Bob", skills: [], skills_unknown: true }, repo);
  assert.ok(!existsSync(skillFile(repo, "contract-review")), "two id-less employees were treated as the same one");
  assert.match(out.line, /UNKNOWN/);
}));

test("CONTROL — an empty grant the cloud read is a real revocation, and still revokes", () => withRepo((repo) => {
  aliceWasHere(repo);
  const out = applyEmployeeSkills(alice([]), repo);
  assert.ok(!existsSync(skillFile(repo, "contract-review")));
  assert.deepEqual(out.applied.removed.sort(), ["contract-review", "counsel-standard"]);
  assert.match(out.line, /skills revoked → /);
}));

test("CONTROL — a read grant is written as before and the manifest names who it was written for", () => withRepo((repo) => {
  const out = applyEmployeeSkills(alice([REVIEW]), repo);
  assert.deepEqual(out.applied.written.map((w) => w.slug), ["contract-review"]);
  assert.match(out.line, /skills → contract-review/);
  assert.deepEqual(JSON.parse(manifest(repo)), { managed: ["contract-review"], employee: "a1" });
}));
