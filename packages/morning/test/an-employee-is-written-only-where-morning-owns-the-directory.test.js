// materializeEmployee writes `.claude/skills/employee/SKILL.md` only where that
// directory is morning's to write.
//
// Found by audit (morning-run-2). materializeEmployee checked containment
// lexically, then ran `rmSync(<repo>/.claude/skills/employee, {recursive:true})`
// before writing. Two consequences, both as the founder's uid:
//
//   · a `.claude` or `.claude/skills` symlinked out of the repository (a cloned
//     repository can commit one, a participant can plant one) made morning
//     delete `<symlink target>/employee/` wholesale and write SKILL.md there;
//   · with no symlink at all, it deleted a repository's OWN
//     `.claude/skills/employee/` tree, untracked files included — the thing
//     clearEmployee, forty lines above, already refused to do.
//
// Now: a symlinked `.claude`, `.claude/skills` or `employee/` is refused
// `escapes_repo`; an `employee/` holding anything but morning's own SKILL.md is
// refused `name_taken`; nothing is deleted in either case. Morning's own file
// is still replaced, claim after claim.
//
// Hand-port of morning 1cb59a5 (2026-11-20), the ownership half only. The
// symlink half is superseded on this tree by lib/fs-trust.js (SEC-09:
// assertNoLinkBetween / mkdirWithin / writeFileNoFollowWithin), which refuses
// by throwing, so those arms assert what matters — nothing outside the
// repository is touched and no write is reported — and not upstream's
// `escapes_repo` word. A symlinked employee/ itself is below what fs-trust
// checks (it checks up to .claude/skills) and is refused escapes_repo here.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { materializeEmployee } from "../lib/knowledge-pack.js";

const made = [];
const scratch = () => { const d = mkdtempSync(join(tmpdir(), "employee-owned-")); made.push(d); return d; };
process.on("exit", () => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

const ADA = { id: "e1", display_name: "Ada", role_title: "Engineer" };
const BO = { id: "e2", display_name: "Bo", role_title: "Counsel" };

/** A directory outside the repository holding `employee/thesis.docx`. */
function outsideWithEmployee(root) {
  const outside = join(root, "founder-home-docs");
  mkdirSync(join(outside, "employee"), { recursive: true });
  writeFileSync(join(outside, "employee", "thesis.docx"), "years of work");
  return outside;
}

test(".claude/skills symlinked out of the repository: refused, the outside directory untouched", () => {
  const root = scratch();
  const outside = outsideWithEmployee(root);
  const repo = join(root, "repo");
  mkdirSync(join(repo, ".claude"), { recursive: true });
  symlinkSync(outside, join(repo, ".claude", "skills"));

  const out = materializeEmployee(ADA, repo);
  assert.equal(out.ok, false, `wrote through the symlink: ${JSON.stringify(out)}`);
  assert.deepEqual(readdirSync(join(outside, "employee")), ["thesis.docx"],
    "a directory outside the repository was emptied and written into");
  assert.equal(readFileSync(join(outside, "employee", "thesis.docx"), "utf8"), "years of work");
});

test(".claude symlinked out of the repository: refused, the outside directory untouched", () => {
  const root = scratch();
  const claudeOutside = join(root, "elsewhere");
  mkdirSync(claudeOutside);
  const skillsOutside = outsideWithEmployee(root);
  symlinkSync(skillsOutside, join(claudeOutside, "skills"));
  const repo = join(root, "repo");
  mkdirSync(repo);
  symlinkSync(claudeOutside, join(repo, ".claude"));

  const out = materializeEmployee(ADA, repo);
  assert.equal(out.ok, false, JSON.stringify(out));
  assert.deepEqual(readdirSync(join(skillsOutside, "employee")), ["thesis.docx"]);
});

test("employee/ itself a symlink: refused, its target untouched", () => {
  const root = scratch();
  const outside = outsideWithEmployee(root);
  const repo = join(root, "repo");
  mkdirSync(join(repo, ".claude", "skills"), { recursive: true });
  symlinkSync(join(outside, "employee"), join(repo, ".claude", "skills", "employee"));

  const out = materializeEmployee(ADA, repo);
  assert.equal(out.ok, false, JSON.stringify(out));
  assert.equal(out.reason, "escapes_repo");
  assert.deepEqual(readdirSync(join(outside, "employee")), ["thesis.docx"]);
});

test("the repository's own employee/ with files beside SKILL.md: refused name_taken, nothing deleted", () => {
  const repo = scratch();
  const dir = join(repo, ".claude", "skills", "employee");
  mkdirSync(join(dir, "scripts"), { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), "---\nname: employee\ndescription: the team's own onboarding skill\n---\n");
  writeFileSync(join(dir, "scripts", "onboard.sh"), "echo hi\n");

  const out = materializeEmployee(ADA, repo);
  assert.equal(out.ok, false, `replaced the repository's own skill: ${JSON.stringify(out)}`);
  assert.equal(out.reason, "name_taken");
  assert.deepEqual(readdirSync(dir).sort(), ["SKILL.md", "scripts"]);
  assert.match(readFileSync(join(dir, "SKILL.md"), "utf8"), /the team's own onboarding skill/);
  assert.equal(existsSync(join(dir, "scripts", "onboard.sh")), true);
});

test("the repository's own employee/SKILL.md alone, not morning's head: refused name_taken, untouched", () => {
  const repo = scratch();
  const dir = join(repo, ".claude", "skills", "employee");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), "# our employee handbook\n");

  const out = materializeEmployee(ADA, repo);
  assert.equal(out.reason, "name_taken", JSON.stringify(out));
  assert.equal(readFileSync(join(dir, "SKILL.md"), "utf8"), "# our employee handbook\n");
});

test("morning's own file is still replaced claim after claim, and an empty employee/ is written into", () => {
  const repo = scratch();
  const file = join(repo, ".claude", "skills", "employee", "SKILL.md");
  assert.equal(materializeEmployee(ADA, repo).ok, true);
  assert.match(readFileSync(file, "utf8"), /Ada/);
  const again = materializeEmployee(BO, repo);
  assert.equal(again.ok, true, JSON.stringify(again));
  const txt = readFileSync(file, "utf8");
  assert.match(txt, /Bo/);
  assert.doesNotMatch(txt, /Ada/);

  const repo2 = scratch();
  mkdirSync(join(repo2, ".claude", "skills", "employee"), { recursive: true });
  assert.equal(materializeEmployee(ADA, repo2).ok, true);
});
