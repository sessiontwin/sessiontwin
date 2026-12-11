// "There is no HEAD to grade" is a sentence, not a git command line.
//
// FROM THE ARCHIVED RESCUE BRANCH, 4ad27aa (third adversarial pass,
// 2026-08-19), ported 2026-10-01. `init` and `start` both accept a directory
// that is not a git repository, or one with no commit yet, and `verify` then
// threw a raw `Command failed: git worktree add …` with a Buffer byte dump.
//
// main had already closed the SAFETY half on its own: the verifier registry
// (src/verifiers/code-contract.js) turns any throw into INCONCLUSIVE, so this
// never reads as a PASS. Measured on main 1b6c3a1 before porting, the other
// half was still live in two ways:
//
//   the refusal said   "the verifier could not run: Command failed: git -c
//                       core.hooksPath=/dev/null -c core.fsmonitor=false -c
//                       submodule.recurse=false worktree add --detach
//                       /var/folders/…/stwin-verify-YblAHg HEAD"
//   and it LEAKED       that `stwin-verify-*` directory, created by mkdtemp one
//                       line before the `git worktree add` that failed.
//
// A founder reading the first cannot tell "you are not in a repository" from
// "you have not committed yet" from "git is broken" — and those want three
// different responses. Rule 7: refuse in words a human can act on.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";
import { scratch } from "../helpers/scratch.js";

const INDEX = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "verifiers", "index.js");

/** Ask the registry, in a child whose TMPDIR is ours, so a leak is countable. */
function decideIn(repo) {
  const tmp = scratch("stwin-nohead-tmp-");
  const script = `
    const { decideSync } = await import(${JSON.stringify(INDEX)});
    const d = decideSync("code.contract.v1", { contract: { version: 1, outcomes: [{ id: "t", run: "true" }] },
      repo: ${JSON.stringify(repo)}, verifier: "v", baseRev: null });
    console.log(JSON.stringify({ verdict: d.verdict, detail: d.result?.results?.[0]?.detail ?? d.reason }));`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script],
    { encoding: "utf8", env: { ...process.env, TMPDIR: tmp } });
  assert.equal(r.status, 0, `harness failure — the probe did not run: ${r.stderr}`);
  return { ...JSON.parse(r.stdout.trim().split("\n").pop()), leaked: readdirSync(tmp).filter((f) => f.startsWith("stwin-verify-")) };
}

describe("no HEAD to grade says so", () => {
  test("not a git repository: INCONCLUSIVE, in words, and nothing left behind", () => {
    const d = decideIn(scratch("stwin-nohead-nogit-"));
    assert.equal(d.verdict, "INCONCLUSIVE");
    assert.match(d.detail, /not a git repository/);
    assert.doesNotMatch(d.detail, /Command failed|core\.hooksPath/, "a git command line is not a reason a founder can act on");
    assert.deepEqual(d.leaked, [], "the checkout directory made for a checkout that never happened was left behind");
  });

  test("a repository with no commit yet: INCONCLUSIVE, and it says so", () => {
    const repo = scratch("stwin-nohead-nocommit-");
    execFileSync("git", ["init", "-q"], { cwd: repo });
    const d = decideIn(repo);
    assert.equal(d.verdict, "INCONCLUSIVE");
    assert.match(d.detail, /no commit to grade yet/);
    assert.deepEqual(d.leaked, []);
  });
});
