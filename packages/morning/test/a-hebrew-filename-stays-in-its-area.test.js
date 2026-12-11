/**
 * Audit F83 — `git ls-files` and `git log --name-only` C-quote every
 * non-ASCII path under the default core.quotePath=true. A Hebrew file name
 * came back as `"docs/\327\252…md"`, so areaOf() filed it under a bogus area
 * named `"docs` and its extension read `md"`. For a Hebrew-writing founder that
 * is the normal case, not an edge case. The scan must read raw names.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readCommitActivity, readTrackedPaths } from "../lib/scan-claim.js";
import { activityByArea, deriveAreas } from "../lib/scan-map.js";

const HEBREW = "docs/תוכנית.md";

function repoWithHebrewName() {
  const repo = mkdtempSync(join(tmpdir(), "morning-f83-"));
  const git = (...args) => execFileSync("git", args, { cwd: repo, stdio: "pipe" });
  git("init", "-q");
  mkdirSync(join(repo, "docs"));
  writeFileSync(join(repo, "docs/readme.md"), "a\n");
  writeFileSync(join(repo, HEBREW), "b\n");
  git("add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "one");
  return repo;
}

test("a tracked Hebrew file name is read raw and stays in its area", () => {
  const repo = repoWithHebrewName();
  try {
    const paths = readTrackedPaths(repo);
    assert.deepEqual(paths.slice().sort(), ["docs/readme.md", HEBREW].sort(),
      `PATHS ${JSON.stringify(paths)}`);
    const areas = deriveAreas(paths);
    const names = areas.map((a) => a.path);
    assert.deepEqual(names, ["docs"], `AREAS ${JSON.stringify(names)}`);
    assert.equal(areas[0].files, 2);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("commit activity on a Hebrew file lands in its real area", () => {
  const repo = repoWithHebrewName();
  try {
    const commits = readCommitActivity(repo);
    assert.deepEqual(commits.map((files) => files.slice().sort()),
      [["docs/readme.md", HEBREW].sort()], `COMMITS ${JSON.stringify(commits)}`);
    const activity = activityByArea(commits);
    assert.deepEqual([...activity.entries()], [["docs", 1]],
      `ACTIVITY ${JSON.stringify([...activity.entries()])}`);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
