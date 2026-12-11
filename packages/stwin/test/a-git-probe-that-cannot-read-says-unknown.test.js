// A git probe that cannot read the repository says UNKNOWN, not FAILED.
//
// `git_branch_exists` and `git_head_on` witness `vcs.branch` effects (create
// and switch). Until this test, both mapped EVERY git failure to FAILED with a
// cause they had not observed:
//
//   git_branch_exists   any non-zero exit  -> FAILED "no branch named X"
//   git_head_on         any non-zero exit  -> FAILED "HEAD is detached"
//
// That included exit 128 — dubious ownership, a corrupt HEAD, not a
// repository — and a git that could not be spawned at all. FAILED is settled:
// it wakes nobody, and its evidence names a cause git never reported. UNKNOWN
// quarantines, which is the honest outcome when the question could not be
// asked. `git_staged` already draws this line through `gitLine`'s `null`.
//
// THE DISTINGUISHING OBSERVABLE: the outcome of each probe against a real
// repository holding `main` and `feat`, with git told to treat the repository
// as owned by someone else (`GIT_TEST_ASSUME_DIFFERENT_OWNER=1`, git's own
// test hook for `safe.directory`). git then exits 128 with "detected dubious
// ownership" for every question, and the branch is still there.
//
//   healthy   UNKNOWN, evidence carries git's own first stderr line
//   broken    FAILED "no branch named feat" / "HEAD is detached" — invented
//   control   unhindered, the same probes answer COMMITTED, a really absent
//             branch answers FAILED, and a really detached HEAD answers FAILED
//             — so UNKNOWN is not being bought by giving up on the answers git
//             can give

import { test, describe, before } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { scratch } from "./helpers/scratch.js";
import { probe } from "../src/effects.js";

// A user-level `safe.directory = *` would make the ownership check pass and
// the test vacuous. Global and system config are taken out of the picture for
// this whole file (one process per test file under `node --test`).
const HOME_CFG = join(scratch("stwin-gitcfg-"), "gitconfig");
writeFileSync(HOME_CFG, "");
process.env.GIT_CONFIG_GLOBAL = HOME_CFG;
process.env.GIT_CONFIG_NOSYSTEM = "1";
delete process.env.GIT_TEST_ASSUME_DIFFERENT_OWNER;

const git = (cwd, ...a) => {
  const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, `harness failure — git ${a.join(" ")} exited ${r.status}: ${r.stderr}`);
  return r.stdout.trim();
};

/** Run `fn` with extra environment, restored afterwards whatever happens. */
function withEnv(extra, fn) {
  const saved = {};
  for (const k of Object.keys(extra)) saved[k] = process.env[k];
  Object.assign(process.env, extra);
  try { return fn(); } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
}

const branchEffect = (name) => ({ id: `ef_b_${name}`, kind: "vcs.branch", target: { name }, probe: { type: "git_branch_exists", name } });
const headEffect = (name) => ({ id: `ef_h_${name}`, kind: "vcs.branch", target: { name, op: "switch" }, probe: { type: "git_head_on", name } });

let repo;
before(() => {
  repo = join(scratch("stwin-gitprobe-"), "repo");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "a.txt"), "a\n");
  git(repo, "add", "a.txt");
  git(repo, "commit", "-q", "-m", "first");
  git(repo, "branch", "feat");
});

describe("control: git can read the repository", () => {
  test("an existing branch is COMMITTED, an absent one is FAILED", () => {
    assert.equal(probe(branchEffect("feat"), repo).outcome, "COMMITTED");
    assert.equal(probe(branchEffect("main"), repo).outcome, "COMMITTED");
    const absent = probe(branchEffect("no-such-branch"), repo);
    assert.equal(absent.outcome, "FAILED", `a branch that is really absent is a settled answer: ${absent.evidence}`);
    assert.match(absent.evidence, /no branch named no-such-branch/);
  });

  test("HEAD on main is COMMITTED for main, FAILED for feat, FAILED when really detached", () => {
    assert.equal(probe(headEffect("main"), repo).outcome, "COMMITTED");
    const other = probe(headEffect("feat"), repo);
    assert.equal(other.outcome, "FAILED");
    assert.match(other.evidence, /HEAD is on main, not feat/);
    git(repo, "checkout", "-q", "--detach");
    try {
      const det = probe(headEffect("main"), repo);
      assert.equal(det.outcome, "FAILED", `a really detached HEAD is a settled answer: ${det.evidence}`);
      assert.match(det.evidence, /detached/);
    } finally {
      git(repo, "checkout", "-q", "main");
    }
  });
});

describe("git exits 128 (dubious ownership): the probe could not look", () => {
  const owned = (fn) => withEnv({ GIT_TEST_ASSUME_DIFFERENT_OWNER: "1" }, fn);

  test("harness: git really does refuse this repository under the hook", () => {
    const r = owned(() => spawnSync("git", ["rev-parse", "--verify", "--quiet", "feat"], { cwd: repo, encoding: "utf8" }));
    assert.equal(r.status, 128, `the fixture did not make git refuse — status ${r.status}, stderr ${r.stderr}`);
    assert.match(r.stderr, /dubious ownership/);
  });

  test("git_branch_exists: an existing branch git cannot read is UNKNOWN, not 'no branch named feat'", () => {
    const r = owned(() => probe(branchEffect("feat"), repo));
    assert.equal(r.outcome, "UNKNOWN", `invented cause: ${r.evidence}`);
    assert.doesNotMatch(r.evidence, /no branch named/);
    assert.match(r.evidence, /dubious ownership/, "the evidence carries git's own reason");
  });

  test("git_branch_exists: main, likewise", () => {
    const r = owned(() => probe(branchEffect("main"), repo));
    assert.equal(r.outcome, "UNKNOWN", `invented cause: ${r.evidence}`);
  });

  test("git_head_on: HEAD git cannot read is UNKNOWN, not 'HEAD is detached'", () => {
    const r = owned(() => probe(headEffect("main"), repo));
    assert.equal(r.outcome, "UNKNOWN", `invented cause: ${r.evidence}`);
    assert.doesNotMatch(r.evidence, /detached/);
    assert.match(r.evidence, /dubious ownership/, "the evidence carries git's own reason");
  });
});

describe("git cannot answer at all", () => {
  test("not a repository: both probes are UNKNOWN", () => {
    const outside = scratch("stwin-notrepo-");
    withEnv({ GIT_CEILING_DIRECTORIES: outside }, () => {
      const b = probe(branchEffect("feat"), outside);
      assert.equal(b.outcome, "UNKNOWN", `invented cause: ${b.evidence}`);
      assert.match(b.evidence, /not a git repository/);
      const h = probe(headEffect("main"), outside);
      assert.equal(h.outcome, "UNKNOWN", `invented cause: ${h.evidence}`);
      assert.match(h.evidence, /not a git repository/);
    });
  });

  test("git cannot be spawned: both probes are UNKNOWN", () => {
    const empty = scratch("stwin-nopath-");
    withEnv({ PATH: empty }, () => {
      const b = probe(branchEffect("feat"), repo);
      assert.equal(b.outcome, "UNKNOWN", `invented cause: ${b.evidence}`);
      const h = probe(headEffect("main"), repo);
      assert.equal(h.outcome, "UNKNOWN", `invented cause: ${h.evidence}`);
    });
  });
});
