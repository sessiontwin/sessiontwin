/**
 * A skill that reaches the worker and never reaches the disk is not a skill.
 *
 * REGRESSION SOURCE — 2026-08-27. The claim response gained an `employee`
 * field carrying the skills an employee is bound to, and `materializeEmployee`
 * read every other field on that object and ignored `skills` entirely. The
 * payload arrived and was dropped one function short of the repository.
 *
 * These tests fail if a delivered skill is not written, if a slug is allowed
 * to become a path, if a skill can take over the employee's own file, or if a
 * refusal is rendered as silence.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { materializeSkills, skillsLine } from "../lib/knowledge-pack.js";

function repoDir() {
  return mkdtempSync(join(tmpdir(), "morning-skills-"));
}

const graphify = {
  slug: "graphify-first",
  title: "Read the graph before reading the files",
  trigger: "Any question about where code lives",
  body: "Run `graphify query` before broad reads.",
};

test("a delivered skill is written where Claude Code looks for it", () => {
  const repo = repoDir();
  try {
    const out = materializeSkills([graphify], repo);
    assert.equal(out.ok, true);
    const dest = join(repo, ".claude", "skills", "graphify-first", "SKILL.md");
    assert.ok(existsSync(dest), "SKILL.md must exist");
    const text = readFileSync(dest, "utf8");
    assert.match(text, /^---\nname: graphify-first\n/);
    assert.match(text, /description: Any question about where code lives/);
    assert.match(text, /Run `graphify query` before broad reads\./);
    assert.deepEqual(out.written.map((s) => s.slug), ["graphify-first"]);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("no skills delivered writes nothing and says nothing", () => {
  const repo = repoDir();
  try {
    const out = materializeSkills(undefined, repo);
    assert.equal(out.ok, true);
    assert.deepEqual(out.written, []);
    assert.equal(skillsLine(out), null);
    assert.ok(!existsSync(join(repo, ".claude", "skills")));
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a slug is a name, never a path", () => {
  const repo = repoDir();
  try {
    const out = materializeSkills([
      { ...graphify, slug: "../../escape" },
      { ...graphify, slug: "nested/deep" },
      { ...graphify, slug: "" },
    ], repo);
    assert.equal(out.ok, false);
    assert.deepEqual(out.refused.map((r) => r.reason), ["bad_slug", "bad_slug", "bad_slug"]);
    assert.equal(out.written.length, 0);
    assert.ok(!existsSync(join(repo, "..", "escape")), "must not write outside the repo");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a skill cannot take over who the employee is", () => {
  const repo = repoDir();
  const identity = join(repo, ".claude", "skills", "employee");
  mkdirSync(identity, { recursive: true });
  writeFileSync(join(identity, "SKILL.md"), "# Demo Engineer\n");
  try {
    const out = materializeSkills([{ ...graphify, slug: "employee" }], repo);
    assert.equal(out.ok, false);
    assert.equal(out.refused[0].reason, "reserved_slug");
    assert.match(readFileSync(join(identity, "SKILL.md"), "utf8"), /Demo Engineer/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a skill with a name and no instruction is refused, not written empty", () => {
  const repo = repoDir();
  try {
    const out = materializeSkills([{ ...graphify, body: "   " }], repo);
    assert.equal(out.refused[0].reason, "no_instruction");
    assert.ok(!existsSync(join(repo, ".claude", "skills", "graphify-first")));
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a retired skill does not keep instructing from last run's copy", () => {
  const repo = repoDir();
  try {
    materializeSkills([{ ...graphify, body: "OLD INSTRUCTION" }], repo);
    materializeSkills([{ ...graphify, body: "NEW INSTRUCTION" }], repo);
    const text = readFileSync(
      join(repo, ".claude", "skills", "graphify-first", "SKILL.md"),
      "utf8",
    );
    assert.match(text, /NEW INSTRUCTION/);
    assert.doesNotMatch(text, /OLD INSTRUCTION/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a skill the company took away stops instructing", () => {
  const repo = repoDir();
  try {
    materializeSkills([graphify], repo);
    const dir = join(repo, ".claude", "skills", "graphify-first");
    assert.ok(existsSync(dir), "precondition: the skill was written");

    // The next claim grants nothing. The employee must not keep carrying it
    // precisely because nobody sent it.
    const out = materializeSkills([], repo);
    assert.deepEqual(out.removed, ["graphify-first"]);
    assert.ok(!existsSync(dir), "a revoked skill must be removed");
    assert.match(skillsLine(out), /skills revoked → graphify-first/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("revocation never touches a directory we did not write", () => {
  const repo = repoDir();
  const foreign = join(repo, ".claude", "skills", "founder-authored");
  mkdirSync(foreign, { recursive: true });
  writeFileSync(join(foreign, "SKILL.md"), "# Hand written\n");
  try {
    materializeSkills([graphify], repo);
    const out = materializeSkills([], repo);
    assert.deepEqual(out.removed, ["graphify-first"]);
    assert.ok(existsSync(join(foreign, "SKILL.md")), "a foreign skill must survive");
    assert.match(readFileSync(join(foreign, "SKILL.md"), "utf8"), /Hand written/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("the employee's own file is never revoked as if it were a skill", () => {
  const repo = repoDir();
  const identity = join(repo, ".claude", "skills", "employee");
  mkdirSync(identity, { recursive: true });
  writeFileSync(join(identity, "SKILL.md"), "# Demo Engineer\n");
  try {
    materializeSkills([graphify], repo);
    materializeSkills([], repo);
    assert.ok(existsSync(join(identity, "SKILL.md")), "identity is not a granted skill");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("the operator is told what was refused and what never arrived", () => {
  const repo = repoDir();
  try {
    const out = materializeSkills([graphify, { ...graphify, slug: "bad/slug" }], repo);
    const line = skillsLine(out, 2);
    assert.match(line, /skills → graphify-first/);
    assert.match(line, /skill refused — bad\/slug: bad_slug/);
    assert.match(line, /2 more skills did not fit the claim and were not sent/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
