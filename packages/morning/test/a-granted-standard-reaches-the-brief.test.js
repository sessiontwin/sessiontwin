/**
 * A hired employee's role standard reaches the brief — not only a SKILL.md
 * Claude Code may or may not decide to open.
 *
 * The runtime's brief carries a `# STANDARD` section read from exactly one
 * place: `.stwin/standard.md` (`standardOf`, stwin/src/supervise.js), "written
 * by morning on claim". Until this file, nothing morning wrote on a claim
 * produced it, so every granted standard reached the brief as nothing.
 *
 * The runtime's OWN reader is the judge here, not a re-implementation of it.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { standardOf } from "stwin/supervise";
import { compileBrief } from "stwin/brief";
import { materializeEmployee, materializeSkills } from "../lib/knowledge-pack.js";

const STANDARD = {
  slug: "software-engineer-standard",
  title: "Engineering standard",
  trigger: "Every change",
  body: "Reproduce before you repair. Never loosen the check.",
};
const TASK = { slug: "graphify-first", title: "Graph first", trigger: "Where code lives", body: "Run graphify query first." };

function repoDir() {
  return mkdtempSync(join(tmpdir(), "morning-standard-"));
}

test("a granted <role>-standard is readable by the runtime's own standardOf, and the brief renders it", () => {
  const repo = repoDir();
  try {
    materializeEmployee({ display_name: "Dana", role_title: "Software Engineer" }, repo);
    materializeSkills([TASK, STANDARD], repo);
    const standard = standardOf(repo);
    assert.ok(standard, "standardOf(repo) is undefined: nothing morning writes on a claim produces .stwin/standard.md");
    assert.match(standard.text, /Reproduce before you repair/);
    assert.doesNotMatch(standard.text, /Graph first|graphify/, "only the standard travels in the STANDARD seam, never a task skill");
    assert.match(compileBrief([], { standard }), /# STANDARD/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a claim that carries no standard removes the previous employee's", () => {
  const repo = repoDir();
  try {
    materializeSkills([STANDARD], repo);
    assert.ok(standardOf(repo), "precondition: the first claim's standard landed");
    materializeSkills([TASK], repo);
    assert.equal(standardOf(repo), undefined, "a standard the new claim does not grant must not stay in the brief");
    materializeSkills([], repo);
    assert.equal(existsSync(join(repo, ".stwin", "standard.md")), false);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a planted .stwin/standard.md symlink is replaced, never followed", () => {
  const repo = repoDir();
  const outside = mkdtempSync(join(tmpdir(), "morning-standard-outside-"));
  try {
    const victim = join(outside, "victim.txt");
    writeFileSync(victim, "untouched\n");
    mkdirSync(join(repo, ".stwin"), { recursive: true });
    symlinkSync(victim, join(repo, ".stwin", "standard.md"));
    materializeSkills([STANDARD], repo);
    assert.equal(readFileSync(victim, "utf8"), "untouched\n", "the write followed a planted symlink out of the repository");
    assert.match(standardOf(repo)?.text || "", /Reproduce before you repair/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});
