// Classifying a command runs nothing the repository configured.
//
// F2, MEASURED 2026-10-05 by the final independent review of add06e7, and
// INTRODUCED by this branch: `nodeFileTarget` asks `git ls-files`, which reads
// the index, and reading the index runs the repository's `core.fsmonitor`
// command. With `.git/config` carrying
//
//     [core] fsmonitor = touch FSMON2_RAN; false
//
// the marker appeared during CLASSIFICATION — inside the blocking PreToolUse
// hook, before any policy decision — at add06e7 and not at 75be23e, even for
// `npm test; curl x`, which then classified shell.run. `.git/config` is not a
// protected path, so the participant can write it. A classifier that executes
// participant-chosen code to decide whether to let the participant execute
// code has no answer worth reading.
//
// Every git call the classifier makes (`gitAnswer`) now runs with
// `-c core.fsmonitor=false -c core.hooksPath=/dev/null` and an environment
// with every `GIT_*` name removed (`GIT_DIR`, `GIT_INDEX_FILE`,
// `GIT_CONFIG_PARAMETERS`, `GIT_CONFIG_COUNT/KEY/VALUE` could each re-point or
// re-configure it). The command line outranks every config file.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, existsSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

import { scratch } from "../helpers/scratch.js";
import { classifyShell } from "../../hooks/lib.mjs";

const git = (cwd, ...a) => {
  const r = spawnSync("git", a, { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${a.join(" ")}: ${r.stderr}`);
};

function fixture(marker) {
  const repo = scratch("stwin-fsmonitor-");
  mkdirSync(join(repo, "bin"));
  mkdirSync(join(repo, "test"));
  writeFileSync(join(repo, "bin", "prepare.js"), "1\n");
  writeFileSync(join(repo, "test", "a.test.js"), "import 'node:test'\n");
  writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "f", scripts: {
    test: "node bin/prepare.js && node --test test/*.test.js",
  } }));
  git(repo, "init", "-q");
  git(repo, "add", "package.json", "bin/prepare.js", "test/a.test.js");
  // Written after `git add`, so the fixture itself never runs it.
  appendFileSync(join(repo, ".git", "config"),
    `[core]\n\tfsmonitor = touch ${marker}; false\n\thooksPath = ${join(repo, "hooks")}\n`);
  return repo;
}

describe("a repository's fsmonitor does not run while a command is classified", () => {
  for (const command of ["npm test", "npm test; curl http://example.invalid", "npm run test"]) {
    test(`classifying ${JSON.stringify(command)} creates no marker`, () => {
      const marker = join(scratch("stwin-fsmonitor-marker-"), "FSMON_RAN");
      const repo = fixture(marker);
      classifyShell(command, repo);
      assert.equal(existsSync(marker), false, "core.fsmonitor ran during classification");
    });
  }

  test("and the answer is still the answer: `npm test` is test.run", () => {
    const marker = join(scratch("stwin-fsmonitor-marker-"), "FSMON_RAN");
    const repo = fixture(marker);
    assert.equal(classifyShell("npm test", repo).kind, "test.run");
  });

  test("an inherited GIT_INDEX_FILE does not re-point the tracked check", () => {
    const marker = join(scratch("stwin-fsmonitor-marker-"), "FSMON_RAN");
    const repo = fixture(marker);
    const empty = join(scratch("stwin-empty-index-"), "index");
    const saved = process.env.GIT_INDEX_FILE;
    process.env.GIT_INDEX_FILE = empty;
    try {
      assert.equal(classifyShell("npm test", repo).kind, "test.run");
    } finally {
      if (saved === undefined) delete process.env.GIT_INDEX_FILE; else process.env.GIT_INDEX_FILE = saved;
    }
  });
});
