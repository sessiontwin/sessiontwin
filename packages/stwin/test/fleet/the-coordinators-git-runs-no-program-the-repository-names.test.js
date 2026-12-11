/**
 * THE FLEET COORDINATOR'S GIT RUNS NO PROGRAM THE REPOSITORY NAMES.
 *
 * `git()` in src/fleet/worktree.js is every git call the coordinator makes in
 * the operator's repository: `checkout`, `commit`, `diff --cached`, `worktree
 * add` and the rest. It passed no `-c`. So a `.git/config` that names a program
 * — `core.hooksPath` (a `post-checkout`, `pre-commit` … in any directory) or
 * `core.fsmonitor` (run on every index read), a repository-scope filter driver
 * (`git add` pipes the file through `clean`) — ran that program with the
 * operator's privileges inside the fleet run. The participant-side guard
 * (`.git/config` on RUNTIME_PROTECTED_PATHS, 2026-11-20) stops a NEW write
 * through the hook; a config planted before it, or through a path it does not
 * see (a worktree's common dir), still fired here. Named as open in the
 * 2026-11-13 hook-bypass recommendation ("What this does NOT close").
 *
 * `verify.js` already closes the same window for the verifier with
 * `-c core.hooksPath=/dev/null -c core.fsmonitor=false`; this holds the
 * coordinator to the same rule.
 *
 * The distinguishing observable: a sentinel file each planted program writes.
 * Healthy: `git()` leaves no sentinel. Broken: the sentinel exists. Rule 5: the
 * same plants run through a plain `git` must write their sentinels, or the
 * harness — not the product — is what failed.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { writeFileSync, mkdirSync, existsSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

import { scratch } from "../helpers/scratch.js";
import { git } from "../../src/fleet/worktree.js";

const raw = (repo, args) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

function planted(prefix) {
  const repo = scratch(prefix);
  raw(repo, ["init", "-q", "-b", "main"]);
  raw(repo, ["config", "user.email", "t@example.invalid"]);
  raw(repo, ["config", "user.name", "t"]);
  writeFileSync(join(repo, "a.txt"), "a\n");
  raw(repo, ["add", "a.txt"]);
  raw(repo, ["commit", "-q", "-m", "base"]);
  const sentinels = scratch(`${prefix}sentinels-`);
  const hooks = join(repo, "tools");
  mkdirSync(hooks);
  for (const h of ["post-checkout", "pre-commit"]) {
    writeFileSync(join(hooks, h), `#!/bin/sh\ntouch ${JSON.stringify(join(sentinels, h))}\n`);
    chmodSync(join(hooks, h), 0o755);
  }
  const fsmon = join(repo, "fsmon.sh");
  writeFileSync(fsmon, `#!/bin/sh\ntouch ${JSON.stringify(join(sentinels, "fsmonitor"))}\nexit 1\n`);
  chmodSync(fsmon, 0o755);
  raw(repo, ["config", "core.hooksPath", hooks]);
  raw(repo, ["config", "core.fsmonitor", fsmon]);
  // A repository-scope filter driver: the attribute is committed, the program
  // is in config, and `git add` pipes the file through `clean`.
  const clean = join(repo, "clean.sh");
  writeFileSync(clean, `#!/bin/sh\ntouch ${JSON.stringify(join(sentinels, "filter"))}\ncat\n`);
  chmodSync(clean, 0o755);
  raw(repo, ["config", "filter.x.clean", clean]);
  writeFileSync(join(repo, ".gitattributes"), "b.txt filter=x\n");
  raw(repo, ["-c", "filter.x.clean=cat", "-c", "core.fsmonitor=false", "add", ".gitattributes"]);
  raw(repo, ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "commit", "-q", "-m", "attributes"]);
  const fired = () => ["post-checkout", "pre-commit", "fsmonitor", "filter"].filter((s) => existsSync(join(sentinels, s)));
  return { repo, fired };
}

/** The coordinator's own sequence: a branch, a checkout, a staged diff, a commit. */
function coordinatorMoves(run, repo) {
  run(repo, ["checkout", "-q", "-b", "fleet/x/integration"]);
  writeFileSync(join(repo, "b.txt"), "b\n");
  run(repo, ["add", "b.txt"]);
  run(repo, ["diff", "--cached", "--name-only"]);
  run(repo, ["commit", "-q", "-m", "fleet: promote s (b.txt)"]);
  run(repo, ["checkout", "-q", "main"]);
}

describe("the coordinator's git runs no program the repository names", () => {
  it("harness sanity: the planted programs DO run under a plain git", () => {
    const { repo, fired } = planted("stwin-fleet-git-ctl-");
    coordinatorMoves(raw, repo);
    assert.deepEqual(fired().sort(), ["filter", "fsmonitor", "post-checkout", "pre-commit"],
      "harness failure: the plants did not fire under plain git — nothing below would be measuring the coordinator");
  });

  it("git() — checkout, add, diff --cached, commit — runs none of them", () => {
    const { repo, fired } = planted("stwin-fleet-git-");
    coordinatorMoves(git, repo);
    assert.deepEqual(fired(), [],
      "the coordinator ran a program the repository's .git/config names, with the operator's privileges");
    assert.match(raw(repo, ["log", "-1", "--format=%s", "fleet/x/integration"]), /fleet: promote s/,
      "harness failure: the coordinator's commit did not land — an empty sentinel list would mean nothing");
  });
});
