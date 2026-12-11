// A granted skill is written beside the repository's own skills, never over them.
//
// Found 2026-09-28 by audit (F37). `knowledge-pack.js` promises a revoked
// skill is removed "without ever deleting a directory the founder or a pack
// put there. Only names we recorded ourselves are eligible for removal." The
// WRITE path did not keep that promise: a company skill whose slug the repo
// already used (`.claude/skills/code-review/` with its own
// `scripts/lint-diff.sh`) was `rmSync`'d whole, replaced by one SKILL.md and
// recorded in the manifest, so retiring it later removed the rest. Untracked
// files were gone for good, and a mission that commits commits the deletion.
//
// Now a directory this machine did not record is refused as `name_taken` —
// named in the run log, kept local (not one of the five wire words, so
// `skillCarriageEntries` holds it in `unreportable`), and never deleted.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { materializeSkills, skillsLine } from "../lib/knowledge-pack.js";
import { skillCarriageEntries } from "../lib/skill-carriage.js";

const repos = [];
const repo = () => { const d = mkdtempSync(join(tmpdir(), "own-skill-")); repos.push(d); return d; };
process.on("exit", () => { for (const d of repos) rmSync(d, { recursive: true, force: true }); });

const OURS = "---\nname: code-review\ndescription: ours\n---\nthe team's own\n";
const GRANT = [{ slug: "code-review", title: "Code review", trigger: "t", body: "Company instruction." }];

function repoWithItsOwnSkill() {
  const r = repo();
  const own = join(r, ".claude", "skills", "code-review");
  mkdirSync(join(own, "scripts"), { recursive: true });
  writeFileSync(join(own, "SKILL.md"), OURS);
  writeFileSync(join(own, "scripts", "lint-diff.sh"), "#!/bin/sh\necho team tooling\n");
  return { r, own };
}

test("a skill granted under a name the repository already uses leaves the repository's files alone", () => {
  const { own, r } = repoWithItsOwnSkill();
  const applied = materializeSkills(GRANT, r);
  assert.equal(existsSync(join(own, "scripts", "lint-diff.sh")), true,
    "granting deleted the repository's own scripts/lint-diff.sh");
  assert.equal(readFileSync(join(own, "SKILL.md"), "utf8"), OURS, "granting overwrote the repository's own SKILL.md");
  materializeSkills([], r); // the company retires it next claim
  assert.equal(existsSync(join(own, "SKILL.md")), true,
    "revoking deleted the repository's own .claude/skills/code-review/");
  assert.deepEqual(applied.written, [], "a skill that was not written must not be reported as written");
});

test("the refusal is named, local, and never sent as one of the five wire words", () => {
  const { r } = repoWithItsOwnSkill();
  const applied = materializeSkills(GRANT, r);
  assert.deepEqual(applied.refused.map((x) => [x.slug, x.reason]), [["code-review", "name_taken"]]);
  assert.match(skillsLine(applied) || "", /code-review/, "the run log must say which skill did not land");
  const { skills, unreportable } = skillCarriageEntries(GRANT, applied);
  assert.deepEqual(skills, []);
  assert.deepEqual(unreportable, [{ slug: "code-review", reason: "name_taken" }]);
});

test("a skill this machine wrote itself is still replaced, and still revoked", () => {
  const r = repo();
  materializeSkills(GRANT, r);
  const again = materializeSkills([{ ...GRANT[0], body: "Revised instruction." }], r);
  assert.equal(again.written.length, 1, `re-grant refused: ${JSON.stringify(again.refused)}`);
  assert.match(readFileSync(join(r, ".claude", "skills", "code-review", "SKILL.md"), "utf8"), /Revised instruction/);
  const revoked = materializeSkills([], r);
  assert.deepEqual(revoked.removed, ["code-review"]);
});
