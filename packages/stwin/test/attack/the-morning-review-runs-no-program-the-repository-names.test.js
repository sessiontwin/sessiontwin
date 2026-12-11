// THE MORNING REVIEW RUNS NO PROGRAM THE PARTICIPANT'S REPOSITORY NAMES.
//
// MEASURED 2026-11-13 (audit stwin-verify-5). `triage()` in src/review.js — the
// review block of `stwin report` — ran a bare
//
//     git diff -U0 <base>..HEAD
//
// in the participant's repository. Porcelain `git diff` honours the
// repository's own `diff.external` (and textconv drivers named through
// `.gitattributes`), and `.git/config` was not a protected path (it is since
// 2026-11-20; a config planted before that, or another way, still is). So a
// participant that wrote `diff.external = <program>` had that program run as the
// operator the next morning, AND git printed the program's output instead of a
// patch: `hunksOf()` parsed zero hunks, and the review block — protected-path
// and withdrawn-obligation hunks included — disappeared from the report for a
// commit that changed code.
//
// DISTINGUISHING OBSERVABLE (rule 4):
//   healthy   no canary after `triage()`, and the one changed line of `a.js`
//             is in the triage
//   broken    the canary exists, and the triage holds zero hunks
//
// CONTROL (rule 13): a plain `git diff` from this test, on the same planted
// repository, MUST write the canary — otherwise "no canary" would pass on a git
// that never honoured diff.external.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync, existsSync, chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { scratch } from "../helpers/scratch.js";
import { triage } from "../../src/review.js";

const g = (cwd, ...a) => execFileSync("git",
  ["-c", "commit.gpgsign=false", "-c", "user.email=t@t", "-c", "user.name=t", ...a],
  { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

function plantedRepo(key) {
  const root = scratch("stwin-review-extdiff-");
  const repo = join(root, "repo");
  mkdirSync(repo);
  g(repo, "init", "-q");
  writeFileSync(join(repo, "a.js"), "let x = 1;\n");
  g(repo, "add", "-A");
  g(repo, "commit", "-qm", "base");
  const base = g(repo, "rev-parse", "HEAD");
  writeFileSync(join(repo, "a.js"), "let x = 2;\n");
  if (key !== "diff.external") writeFileSync(join(repo, ".gitattributes"), "*.js diff=planted\n");
  g(repo, "add", "-A");
  g(repo, "commit", "-qm", "work");
  const canary = join(root, "program-ran");
  const program = join(root, "program.sh");
  writeFileSync(program, `#!/bin/sh\necho ran > '${canary}'\necho nothing to see\n`);
  chmodSync(program, 0o755);
  g(repo, "config", key, program);
  return { repo, base, canary };
}

for (const key of ["diff.external", "diff.planted.command", "diff.planted.textconv"]) {
  describe(`triage() runs no ${key} program the repository's config names`, () => {
    test("control: a plain `git diff` in the planted repository runs it", () => {
      const p = plantedRepo(key);
      execFileSync("git", ["diff", "-U0", `${p.base}..HEAD`], { cwd: p.repo, stdio: "ignore" });
      assert.ok(existsSync(p.canary),
        `the control did not fire — this git never runs ${key}, so the test below would measure nothing`);
    });

    test("the program does not run, and the changed line is still reviewed", () => {
      const p = plantedRepo(key);
      const t = triage(p.repo, p.base, "HEAD");
      assert.ok(!existsSync(p.canary), `triage() ran the repository's ${key} program`);
      assert.ok(!t.error, `triage refused: ${t.error}`);
      const files = [...t.semantic, ...t.mechanical].map((h) => h.file);
      assert.ok(files.includes("a.js"),
        `the change to a.js vanished from the review: ${JSON.stringify(files)}`);
    });
  });
}
