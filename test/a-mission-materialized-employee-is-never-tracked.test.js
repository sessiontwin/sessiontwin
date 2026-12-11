/**
 * A mission's employee identity is never part of this repository.
 *
 * THE DEFECT (found 2026-10-24, by the verifier of the public-tree build).
 * morning's `materializeEmployee` writes `.claude/skills/employee/SKILL.md`
 * into the repository a mission runs in, so the participant knows which
 * employee it is acting as. A mission run against this repository on
 * 2026-09-01 committed that file by accident (private commit e40644f,
 * "README: 3338 -> 3343, measured"): a hosted smoke-identity row, "Smoke
 * Hire", with its employee id. Nothing in the repository read it. But Claude
 * Code loads `.claude/skills/` as project skills, so every session opened in
 * a clone — the public one included — was told to act as that employee. The
 * leak scan could not see it: the file holds no name, path or secret.
 *
 * TWO GUARDS, at the two layers the defect lives at:
 *
 *   1. No tracked SKILL.md anywhere carries the head morning writes. The head
 *      is copied from morning's own ownership test (`OWN_EMPLOYEE_HEAD` in
 *      morning/lib/knowledge-pack.js), the one proof on disk that a file is
 *      materialized and not the repository's own.
 *   2. `.gitignore` keeps `.claude/skills/employee/` out, so the next mission
 *      that runs here cannot `git add -A` its identity into a commit.
 *
 * WHAT MAKES THIS STOP BEING A CHECK (rule 11). An empty file list reads as
 * "nothing tracked" — so the list is asserted non-empty and to contain a file
 * every checkout has. A detector that matches nothing reads as clean — so it
 * is watched refusing the real materialized text before its verdict counts.
 * Outside a git checkout (a `git archive` copy) the tracked list falls back to
 * the files on disk, which is stricter, never weaker; the ignore rule is then
 * read from `.gitignore` itself rather than skipped.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/* morning/lib/knowledge-pack.js, OWN_EMPLOYEE_HEAD (CRLF tolerated here). */
const MATERIALIZED_EMPLOYEE_HEAD = /^---\r?\nname: employee\r?\ndescription: Who you are on this mission\b/;

function isGitCheckout() {
  const r = spawnSync("git", ["rev-parse", "--is-inside-work-tree"], { cwd: ROOT, encoding: "utf8" });
  return r.status === 0 && r.stdout.trim() === "true";
}

function walk(dir, found = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".git") continue;
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) walk(abs, found);
    else if (entry.isFile()) found.push(relative(ROOT, abs));
  }
  return found;
}

function trackedFiles() {
  if (isGitCheckout()) {
    const out = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    return { mode: "git", files: out.split("\0").filter(Boolean) };
  }
  return { mode: "disk", files: walk(ROOT) };
}

function materializedEmployees(files) {
  return files.filter((f) => {
    if (f.split("/").pop() !== "SKILL.md") return false;
    const abs = join(ROOT, f);
    if (!existsSync(abs)) return false;
    return MATERIALIZED_EMPLOYEE_HEAD.test(readFileSync(abs, "utf8"));
  });
}

test("the detector refuses morning's real materialized text and passes a repository's own skill", () => {
  const materialized = [
    "---",
    "name: employee",
    "description: Who you are on this mission — Engineer. Read before acting.",
    "---",
    "",
    "# Smoke Hire",
    "",
  ].join("\n");
  assert.equal(MATERIALIZED_EMPLOYEE_HEAD.test(materialized), true, "the detector must see the head morning writes");
  assert.equal(MATERIALIZED_EMPLOYEE_HEAD.test(materialized.replace(/\n/g, "\r\n")), true, "CRLF must not blind it");
  const own = "---\nname: employee\ndescription: How this repository's employees are modelled.\n---\n";
  assert.equal(MATERIALIZED_EMPLOYEE_HEAD.test(own), false, "a repository's own skill named employee is not a mission's");
});

test("no tracked SKILL.md is a mission's materialized employee", () => {
  const { mode, files } = trackedFiles();
  assert.ok(files.length > 100, `harness failure: the ${mode} file list has ${files.length} entries`);
  assert.ok(files.includes("package.json"), `harness failure: the ${mode} file list does not contain package.json`);
  const hits = materializedEmployees(files);
  assert.deepEqual(hits, [], `a mission's identity is ${mode === "git" ? "tracked" : "on disk"}: ${hits.join(", ")}`);
  const underEmployee = files.filter((f) => f.startsWith(".claude/skills/employee/"));
  if (mode === "git") assert.deepEqual(underEmployee, [], `tracked under .claude/skills/employee/: ${underEmployee.join(", ")}`);
});

test(".gitignore keeps the materialized employee directory out of every commit", () => {
  if (isGitCheckout()) {
    const r = spawnSync("git", ["check-ignore", "--no-index", "-q", ".claude/skills/employee/SKILL.md"], { cwd: ROOT });
    assert.equal(r.error, undefined, `harness failure: git did not run (${r.error})`);
    assert.equal(r.status, 0, `git check-ignore exited ${r.status}: .claude/skills/employee/SKILL.md is not ignored`);
  }
  // Read in both modes, so an archive copy (no .git) still grades the rule.
  const lines = readFileSync(join(ROOT, ".gitignore"), "utf8").split(/\r?\n/).map((l) => l.trim());
  assert.ok(
    lines.includes(".claude/skills/employee/") || lines.includes("/.claude/skills/employee/"),
    ".gitignore must name .claude/skills/employee/",
  );
});
