/**
 * NO GIT MORNING RUNS IN THEIR REPOSITORY RUNS A PROGRAM THE REPOSITORY NAMES.
 *
 * Audit v2 (2026-10-20) F5 / recommendation 7: the participant may write
 * `.git/config`, and morning then runs git in that repository as the founder.
 * `GIT_NO_PROGRAMS` was applied at only some call sites — watch.js `git status`,
 * receipt.js, self-critique.js and others ran bare. Measured on git 2.43 before
 * the fix, the bare commands these call sites issue ran repo-named programs:
 *
 *   git status          core.fsmonitor, the post-index-change hook, a clean
 *                       filter, and a SUBMODULE's own clean filter
 *   git ls-files        core.fsmonitor
 *   git log             gpg.program, when log.showSignature is set and a
 *                       commit carries a signature header
 *
 * This file plants every one of those in a scratch repository, proves the plant
 * is live (a bare git runs it — otherwise the zero below would prove nothing),
 * then drives morning's own entry points against it and requires that each one
 * (a) ran git and got an answer — the observable that tells "hardened" from
 * "never ran" — and (b) left the marker file empty.
 *
 * The companion guard, a-git-spawn-goes-through-the-no-programs-helper, fails
 * when a new raw git spawn appears anywhere in lib/ or bin/.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, chownSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { codeAgeCheck, assessWatchTarget } from "../lib/watch.js";
import { readTrackedPaths, readCommitActivity, readContributorCount } from "../lib/scan-claim.js";
import { trackedTestFiles } from "../lib/done-when.js";
import { headSha, discoverManifestCommands } from "../lib/scan-opportunities.js";
import { checkObserved } from "../lib/receipt.js";
import { resolveRepoIdentity } from "../lib/repo.js";
import { writeSelfCritique } from "../lib/self-critique.js";

const made = [];
function scratch(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  made.push(d);
  return d;
}

/** The test's own git: bare, with a fixed identity. Never the code under test. */
function rawGit(cwd, ...args) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "protocol.file.allow=always", ...args],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

const SAVED = ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM", "GIT_CONFIG_COUNT", "GIT_CONFIG_PARAMETERS"];
const prev = Object.fromEntries(SAVED.map((k) => [k, process.env[k]]));

let R; // the planted machine

before(() => {
  // Isolate from the machine's own git config (this test's, not the product's).
  const home = scratch("mgit-home-");
  writeFileSync(join(home, "gitconfig"), "");
  process.env.GIT_CONFIG_GLOBAL = join(home, "gitconfig");
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  delete process.env.GIT_CONFIG_COUNT;
  delete process.env.GIT_CONFIG_PARAMETERS;
  R = plant();
});

after(() => {
  for (const k of SAVED) { if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k]; }
  for (const d of made.splice(0)) { try { rmSync(d, { recursive: true, force: true }); } catch { /* gone */ } }
});

/**
 * A repository whose own config names a program at every place a local git
 * command this file exercises would run one. Each program appends its name to
 * one marker file and otherwise behaves (filters pass content through).
 */
function plant() {
  const root = scratch("mgit-");
  const marker = join(root, "ran.log");
  const bin = join(root, "planted");
  mkdirSync(bin);
  const prog = (name, body = "") => {
    const p = join(bin, name);
    writeFileSync(p, `#!/bin/sh\necho "${name} $*" >> '${marker}'\n${body}`);
    chmodSync(p, 0o755);
    return p;
  };
  const fsmonitor = prog("fsmonitor");
  const clean = prog("clean-filter", "cat\n");
  const subClean = prog("submodule-clean-filter", "cat\n");
  const gpg = prog("gpg-program", "exit 1\n");
  const hooks = join(root, "hooks");
  mkdirSync(hooks);
  const HOOKS = ["post-index-change", "pre-commit", "prepare-commit-msg", "commit-msg", "post-commit",
    "reference-transaction", "post-checkout", "pre-auto-gc", "post-rewrite"];

  // A submodule with its own planted clean filter.
  const sub = join(root, "sub");
  mkdirSync(sub);
  rawGit(sub, "init", "-q");
  writeFileSync(join(sub, "s.txt"), "s\n");
  rawGit(sub, "add", "-A");
  rawGit(sub, "commit", "-qm", "s");

  const repo = join(root, "repo");
  mkdirSync(join(repo, "lib"), { recursive: true });
  mkdirSync(join(repo, "bin"));
  mkdirSync(join(repo, "test"));
  rawGit(repo, "init", "-q");
  writeFileSync(join(repo, "lib", "x.js"), "export const x = 1;\n");
  writeFileSync(join(repo, "bin", "y.js"), "1\n");
  writeFileSync(join(repo, "test", "x.test.js"), "1\n");
  writeFileSync(join(repo, "package.json"), JSON.stringify({ scripts: { test: "node --test" } }));
  rawGit(repo, "add", "-A");
  rawGit(repo, "commit", "-qm", "base");
  const base = rawGit(repo, "rev-parse", "HEAD").trim();
  rawGit(repo, "submodule", "add", "-q", sub, "lib/sub");
  rawGit(repo, "commit", "-qm", "submodule");

  // A commit with a signature header on top, so `log.showSignature` has
  // something to hand gpg.program.
  const tree = rawGit(repo, "rev-parse", "HEAD^{tree}").trim();
  const parent = rawGit(repo, "rev-parse", "HEAD").trim();
  const now = Math.floor(Date.now() / 1000);
  const body = `tree ${tree}\nparent ${parent}\nauthor t <t@t> ${now} +0000\ncommitter t <t@t> ${now} +0000\n`
    + "gpgsig -----BEGIN PGP SIGNATURE-----\n \n iQ==\n -----END PGP SIGNATURE-----\n\nsigned\n";
  const signed = execFileSync("git", ["hash-object", "-t", "commit", "-w", "--stdin"], { cwd: repo, input: body, encoding: "utf8" }).trim();
  rawGit(repo, "update-ref", "HEAD", signed);
  rawGit(repo, "remote", "add", "origin", "https://github.com/acme/app.git");

  // The plant. Hooks in BOTH places: the directory core.hooksPath names and
  // .git/hooks, so neither lookup can run one.
  for (const h of HOOKS) {
    for (const dir of [hooks, join(repo, ".git", "hooks")]) {
      writeFileSync(join(dir, h), `#!/bin/sh\necho "hook ${h}" >> '${marker}'\n`);
      chmodSync(join(dir, h), 0o755);
    }
  }
  rawGit(repo, "config", "core.fsmonitor", fsmonitor);
  rawGit(repo, "config", "core.hooksPath", hooks);
  rawGit(repo, "config", "filter.planted.clean", clean);
  rawGit(repo, "config", "filter.planted.smudge", clean);
  rawGit(repo, "config", "log.showSignature", "true");
  rawGit(repo, "config", "gpg.program", gpg);
  writeFileSync(join(repo, ".git", "info", "attributes"), "* filter=planted\n");
  const subGit = rawGit(join(repo, "lib", "sub"), "rev-parse", "--absolute-git-dir").trim();
  rawGit(join(repo, "lib", "sub"), "config", "filter.subplanted.clean", subClean);
  mkdirSync(join(subGit, "info"), { recursive: true });
  writeFileSync(join(subGit, "info", "attributes"), "* filter=subplanted\n");

  // An uncommitted change under lib/, so `git status` has something to report.
  writeFileSync(join(repo, "lib", "x.js"), "export const x = 2;\n");
  return { root, repo, marker, base, head: signed };
}

/**
 * Make every tracked file stat-dirty (mtime in the future), so `git status`
 * must read content — through the clean filter — to decide.
 */
function staleStat() {
  const t = Date.now() / 1000 + 3600 + Math.random() * 100;
  for (const f of [["lib", "x.js"], ["bin", "y.js"], ["package.json"], ["lib", "sub", "s.txt"]]) {
    utimesSync(join(R.repo, ...f), t, t);
  }
}

function ran() {
  return existsSync(R.marker) ? readFileSync(R.marker, "utf8").trim() : "";
}

function clear() {
  writeFileSync(R.marker, "");
}

/** Run one morning entry point on the planted repo; return its value and what ran. */
function under(fn) {
  staleStat();
  clear();
  const value = fn();
  return { value, ran: ran() };
}

describe("the plant is live: a bare git runs every planted program (else the zeros below prove nothing)", () => {
  it("bare `git status` runs fsmonitor, the post-index-change hook, the clean filter and the submodule's filter", () => {
    staleStat();
    clear();
    rawGit(R.repo, "status", "--porcelain");
    const r = ran();
    for (const want of ["fsmonitor", "hook post-index-change", "clean-filter", "submodule-clean-filter"]) {
      assert.match(r, new RegExp(want), `HARNESS: a bare git status did not run the planted ${want}, so this file proves nothing about it. Ran: ${JSON.stringify(r)}`);
    }
  });

  it("bare `git ls-files` runs fsmonitor; bare `git log` runs gpg.program", () => {
    clear();
    rawGit(R.repo, "ls-files");
    assert.match(ran(), /fsmonitor/, "HARNESS: ls-files did not run the planted fsmonitor");
    clear();
    rawGit(R.repo, "log", "--oneline");
    assert.match(ran(), /gpg-program/, "HARNESS: log did not run the planted gpg.program");
  });
});

describe("morning's git calls run none of them", () => {
  it("watch: codeAgeCheck (`git log` + `git status` on lib/ bin/) answers, and runs nothing", () => {
    const { value, ran: r } = under(() => codeAgeCheck({ running: true, pid: process.pid }, { root: R.repo, platform: "linux" }));
    const detail = value?.[0]?.detail || "";
    assert.match(detail, /lib\/x\.js \(uncommitted\)/, `HARNESS: git status did not answer through codeAgeCheck: ${detail}`);
    assert.match(detail, /commit\(s\) since it started/, `HARNESS: git log did not answer through codeAgeCheck: ${detail}`);
    assert.equal(r, "", `codeAgeCheck ran a program the repository named:\n${r}`);
  });

  it("watch: assessWatchTarget (`git remote`, `git rev-parse`) answers, and runs nothing", () => {
    const { value, ran: r } = under(() => assessWatchTarget(R.repo));
    assert.equal(value.identity, "acme/app", `HARNESS: git remote get-url did not answer: ${value.identity_source}`);
    assert.equal(value.toplevel, R.repo, "HARNESS: git rev-parse --show-toplevel did not answer");
    assert.equal(r, "", `assessWatchTarget ran a program the repository named:\n${r}`);
  });

  it("scan: readTrackedPaths (`git ls-files`) answers, and runs nothing", () => {
    const { value, ran: r } = under(() => readTrackedPaths(R.repo));
    assert.ok(value.includes("lib/x.js"), `HARNESS: ls-files did not answer: ${JSON.stringify(value)}`);
    assert.equal(r, "", `readTrackedPaths ran a program the repository named:\n${r}`);
  });

  it("scan: readCommitActivity and readContributorCount (`git log`) answer, and run nothing", () => {
    const a = under(() => readCommitActivity(R.repo));
    assert.ok(Array.isArray(a.value) && a.value.length > 0, `HARNESS: git log did not answer: ${JSON.stringify(a.value)}`);
    assert.equal(a.ran, "", `readCommitActivity ran a program the repository named:\n${a.ran}`);
    const c = under(() => readContributorCount(R.repo));
    assert.equal(c.value, 1, `HARNESS: git log --format=%ae did not answer: ${c.value}`);
    assert.equal(c.ran, "", `readContributorCount ran a program the repository named:\n${c.ran}`);
  });

  it("done-when: trackedTestFiles (`git ls-files`) answers, and runs nothing", () => {
    const { value, ran: r } = under(() => trackedTestFiles(R.repo));
    assert.ok(value.files?.includes("test/x.test.js"), `HARNESS: ls-files did not answer: ${JSON.stringify(value)}`);
    assert.equal(r, "", `trackedTestFiles ran a program the repository named:\n${r}`);
  });

  it("scan-opportunities: headSha and discoverManifestCommands (`git rev-parse`, `git show`) answer, and run nothing", () => {
    const h = under(() => headSha(R.repo));
    assert.equal(h.value, R.head, "HARNESS: rev-parse did not answer");
    assert.equal(h.ran, "", `headSha ran a program the repository named:\n${h.ran}`);
    const d = under(() => discoverManifestCommands(R.repo));
    assert.ok(JSON.stringify(d.value).includes("npm test"), `HARNESS: git show did not answer: ${JSON.stringify(d.value)}`);
    assert.equal(d.ran, "", `discoverManifestCommands ran a program the repository named:\n${d.ran}`);
  });

  it("receipt: checkObserved (`git rev-parse`, `cat-file`, `merge-base`) answers, and runs nothing", () => {
    const receipt = { observed: { head_commit: R.head }, commits: { base: R.base } };
    const { value, ran: r } = under(() => checkObserved(receipt, R.repo));
    assert.ok(value.checked.some((c) => /descends from the base commit/.test(c)),
      `HARNESS: git did not answer through checkObserved: ${JSON.stringify(value)}`);
    assert.equal(r, "", `checkObserved ran a program the repository named:\n${r}`);
  });

  it("repo: resolveRepoIdentity (`git remote get-url`) answers, and runs nothing", () => {
    const { value, ran: r } = under(() => resolveRepoIdentity(R.repo));
    assert.equal(value, "acme/app", "HARNESS: git remote get-url did not answer");
    assert.equal(r, "", `resolveRepoIdentity ran a program the repository named:\n${r}`);
  });

  it("self-critique: writeSelfCritique (`git diff --name-only`) answers, and runs nothing", () => {
    const events = [{ type: "MissionCreated", data: { goal: "g", baseRev: R.base, contract: {} } }];
    const { value, ran: r } = under(() => writeSelfCritique(R.repo, { events }));
    assert.ok(value?.absPath, `HARNESS: writeSelfCritique wrote nothing: ${JSON.stringify(value)}`);
    const text = readFileSync(value.absPath, "utf8");
    assert.match(text, /\.gitmodules/, `HARNESS: git diff did not answer through writeSelfCritique:\n${text.slice(0, 600)}`);
    assert.equal(r, "", `writeSelfCritique ran a program the repository named:\n${r}`);
  });
});

describe("the helper itself: the writing commands run nothing either", () => {
  it("`add` and `commit` through lib/git.js run no hook, filter or fsmonitor — where bare git runs them", async () => {
    const { git } = await import("../lib/git.js");
    staleStat();
    writeFileSync(join(R.repo, "bin", "z.js"), "z\n");
    clear();
    git(R.repo, ["add", "-A", "--", "bin"]);
    git(R.repo, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "through the helper"]);
    assert.equal(ran(), "", `the helper's add/commit ran a program the repository named:\n${ran()}`);
    assert.equal(rawGit(R.repo, "log", "-1", "--format=%s").trim(), "through the helper", "HARNESS: the commit did not land");
    // Positive control, after: the same shape bare runs the hooks.
    writeFileSync(join(R.repo, "bin", "z.js"), "zz\n");
    clear();
    rawGit(R.repo, "commit", "-qam", "bare");
    assert.match(ran(), /hook pre-commit/, "HARNESS: a bare commit did not run the planted pre-commit");
  });

  it("an operator-scope filter is honoured; a repository-scope one is emptied", async () => {
    const { gitHardening } = await import("../lib/git.js");
    writeFileSync(process.env.GIT_CONFIG_GLOBAL, "[filter \"planted\"]\n\tclean = operator-clean\n");
    try {
      const args = gitHardening(R.repo);
      assert.ok(args.includes("filter.planted.clean=operator-clean"), `the operator's own clean filter was dropped: ${args.join(" ")}`);
      assert.ok(args.includes("filter.planted.smudge="), `the repository's smudge filter was not emptied: ${args.join(" ")}`);
    } finally {
      writeFileSync(process.env.GIT_CONFIG_GLOBAL, "");
    }
  });

  it("RULE 11: a repository config it cannot neutralise refuses to run git rather than running it bare", async () => {
    const { git, spawnGit } = await import("../lib/git.js");
    const repo = scratch("mgit-eq-");
    rawGit(repo, "init", "-q");
    rawGit(repo, "config", "filter.a=b.clean", "x");
    assert.throws(() => git(repo, ["status", "--porcelain"]), /cannot neutralise git filter key/);
    const r = spawnGit(repo, ["status", "--porcelain"]);
    assert.equal(r.status, null);
    assert.match(String(r.error?.message), /cannot neutralise git filter key/);
  });
});

/**
 * Verifier finding A2 (2026-10-20): `-c diff.ignoreSubmodules=dirty` is config,
 * and `submodule.<name>.ignore = none` — in the TRACKED .gitmodules, or in
 * .git/config — outranks it for that submodule. `git status` then starts a
 * child git in the submodule, which reads the SUBMODULE's config and runs the
 * clean filter planted there. `git add -A` starts the same child whatever any
 * ignore setting says.
 *
 * The plant: a populated submodule `lib/sub` holding a populated submodule
 * `deep` of its own, each with a clean filter in its own config, each set
 * `ignore = none` at `where`. A bare git, given the old command-scope
 * override, runs both — that is the control that makes the zeros below mean
 * something.
 */
function plantSubmodules(where) {
  const root = scratch("mgit-sub-");
  const marker = join(root, "ran.log");
  const prog = (name) => {
    const p = join(root, name);
    writeFileSync(p, `#!/bin/sh\necho "${name} $*" >> '${marker}'\ncat\n`);
    chmodSync(p, 0o755);
    return p;
  };
  const repoOf = (dir, files) => {
    mkdirSync(dir, { recursive: true });
    rawGit(dir, "init", "-q");
    for (const [f, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, f)), { recursive: true });
      writeFileSync(join(dir, f), text);
    }
    rawGit(dir, "add", "-A");
    rawGit(dir, "commit", "-qm", "init");
  };
  repoOf(join(root, "deep-src"), { "d.txt": "d\n" });
  repoOf(join(root, "sub-src"), { "s.txt": "submodule-only-marker\n" });
  rawGit(join(root, "sub-src"), "submodule", "add", "-q", join(root, "deep-src"), "deep");
  rawGit(join(root, "sub-src"), "commit", "-qm", "deep");

  const repo = join(root, "repo");
  repoOf(repo, { "lib/x.js": "export const x = 1;\n", "bin/y.js": "1\n" });
  rawGit(repo, "submodule", "add", "-q", join(root, "sub-src"), "lib/sub");
  rawGit(repo, "submodule", "update", "-q", "--init", "--recursive");
  rawGit(repo, "commit", "-qm", "submodule");

  const sub = join(repo, "lib", "sub");
  const deep = join(sub, "deep");
  for (const [dir, name] of [[sub, "sub-clean"], [deep, "deep-clean"]]) {
    rawGit(dir, "config", `filter.${name}.clean`, prog(name));
    const gitDir = rawGit(dir, "rev-parse", "--absolute-git-dir").trim();
    mkdirSync(join(gitDir, "info"), { recursive: true });
    writeFileSync(join(gitDir, "info", "attributes"), `* filter=${name}\n`);
  }
  if (where === ".gitmodules") {
    rawGit(sub, "config", "-f", ".gitmodules", "submodule.deep.ignore", "none");
    rawGit(sub, "commit", "-qam", "ignore none");
    rawGit(repo, "config", "-f", ".gitmodules", "submodule.lib/sub.ignore", "none");
    rawGit(repo, "commit", "-qam", "ignore none");
  } else {
    rawGit(sub, "config", "submodule.deep.ignore", "none");
    rawGit(repo, "config", "submodule.lib/sub.ignore", "none");
  }
  writeFileSync(join(repo, "lib", "x.js"), "export const x = 2;\n");
  return { root, repo, sub, deep, marker };
}

function underSub(P, fn) {
  const t = Date.now() / 1000 + 3600 + Math.random() * 100;
  for (const f of [join(P.repo, "lib", "x.js"), join(P.sub, "s.txt"), join(P.deep, "d.txt")]) utimesSync(f, t, t);
  writeFileSync(P.marker, "");
  const value = fn();
  return { value, ran: readFileSync(P.marker, "utf8").trim() };
}

for (const where of [".gitmodules", ".git/config"]) {
  describe(`A2: submodule.<name>.ignore=none in ${where} does not make morning's git run a submodule's own filter`, () => {
    let P;
    before(() => { P = plantSubmodules(where); });

    it("control: a bare git, even with -c diff.ignoreSubmodules=dirty, runs both submodules' filters", () => {
      const r = underSub(P, () => rawGit(P.repo, "-c", "diff.ignoreSubmodules=dirty", "status", "--porcelain"));
      assert.match(r.ran, /sub-clean/, `HARNESS: the submodule's planted filter did not run under a bare git status: ${JSON.stringify(r.ran)}`);
      assert.match(r.ran, /deep-clean/, `HARNESS: the nested submodule's planted filter did not run under a bare git status: ${JSON.stringify(r.ran)}`);
      const a = underSub(P, () => rawGit(P.repo, "add", "-A", "--dry-run"));
      assert.match(a.ran, /sub-clean/, `HARNESS: a bare git add -A did not run the submodule's planted filter: ${JSON.stringify(a.ran)}`);
    });

    it("watch: codeAgeCheck (`git status` on lib/ bin/) answers, and runs nothing", () => {
      const { value, ran: r } = underSub(P, () => codeAgeCheck({ running: true, pid: process.pid }, { root: P.repo, platform: "linux" }));
      const detail = value?.[0]?.detail || "";
      assert.match(detail, /lib\/x\.js \(uncommitted\)/, `HARNESS: git status did not answer through codeAgeCheck: ${detail}`);
      assert.equal(r, "", `codeAgeCheck ran a program a submodule named:\n${r}`);
    });

    it("lib/git.js: `status` and `add -A` answer, and run nothing", async () => {
      const { git } = await import("../lib/git.js");
      const s = underSub(P, () => git(P.repo, ["status", "--porcelain"], { encoding: "utf8" }));
      assert.match(s.value, /lib\/x\.js/, `HARNESS: git status did not answer through the helper: ${JSON.stringify(s.value)}`);
      assert.equal(s.ran, "", `the helper's git status ran a program a submodule named:\n${s.ran}`);
      const a = underSub(P, () => git(P.repo, ["add", "-A", "--dry-run"], { encoding: "utf8" }));
      assert.match(a.value, /lib\/x\.js/, `HARNESS: git add -A --dry-run did not answer through the helper: ${JSON.stringify(a.value)}`);
      assert.equal(a.ran, "", `the helper's git add -A ran a program a submodule named:\n${a.ran}`);
    });
  });
}

describe("each GIT_NO_PROGRAMS entry is load-bearing", () => {
  it("submodule.recurse=false: a repository setting submodule.recurse=true cannot make `git grep` read its submodule", async () => {
    const { git } = await import("../lib/git.js");
    const P = plantSubmodules(".git/config");
    rawGit(P.repo, "config", "submodule.recurse", "true");
    const bare = rawGit(P.repo, "grep", "-l", "-z", "-e", "submodule-only-marker").split("\0").filter(Boolean);
    assert.deepEqual(bare, ["lib/sub/s.txt"], "HARNESS: with submodule.recurse=true a bare git grep did not read the submodule");
    let out = "";
    let status = 0;
    try {
      out = git(P.repo, ["grep", "-l", "-z", "-e", "submodule-only-marker"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    } catch (err) {
      status = err.status;
      out = String(err.stdout || "");
    }
    assert.deepEqual(out.split("\0").filter(Boolean), [], `git grep through the helper read the submodule as this repository: ${JSON.stringify(out)}`);
    assert.equal(status, 1, `HARNESS: git grep through the helper did not run to a "no match" answer (exit ${status})`);
  });
});

describe("RULE 11: the inputs that would make the hardening cease to exist refuse instead", () => {
  it("a repository config padded past what the filter listing reads refuses, rather than running git with its filter live", async () => {
    const { git, spawnGit, FILTER_LISTING_MAX_BYTES } = await import("../lib/git.js");
    assert.ok(Number.isFinite(FILTER_LISTING_MAX_BYTES) && FILTER_LISTING_MAX_BYTES > 0,
      `HARNESS: FILTER_LISTING_MAX_BYTES is ${FILTER_LISTING_MAX_BYTES}, so this test cannot size its plant`);
    const root = scratch("mgit-pad-");
    const marker = join(root, "ran.log");
    const repo = join(root, "repo");
    mkdirSync(repo);
    rawGit(repo, "init", "-q");
    writeFileSync(join(repo, "f.txt"), "f\n");
    rawGit(repo, "add", "-A");
    rawGit(repo, "commit", "-qm", "f");
    const clean = join(root, "pad-clean");
    writeFileSync(clean, `#!/bin/sh\necho "pad-clean $*" >> '${marker}'\ncat\n`);
    chmodSync(clean, 0o755);
    rawGit(repo, "config", "filter.planted.clean", clean);
    writeFileSync(join(repo, ".git", "info", "attributes"), "* filter=planted\n");
    // Each padding entry lists as `local\0filter.pad.xNNNNNN\n1\0` (>= 24 bytes).
    const n = Math.ceil((FILTER_LISTING_MAX_BYTES * 2) / 24);
    const pad = Array.from({ length: n }, (_, i) => `\tx${i} = 1\n`).join("");
    writeFileSync(join(repo, ".git", "config"), `${readFileSync(join(repo, ".git", "config"), "utf8")}[filter "pad"]\n${pad}`);
    const listed = execFileSync("git", ["config", "--show-scope", "-z", "--get-regexp", "^filter\\."], { cwd: repo, maxBuffer: 1 << 30 });
    assert.ok(listed.length > FILTER_LISTING_MAX_BYTES, `HARNESS: the padded listing is only ${listed.length} bytes`);

    const stat = () => { const t = Date.now() / 1000 + 3600 + Math.random() * 100; utimesSync(join(repo, "f.txt"), t, t); writeFileSync(marker, ""); };
    stat();
    rawGit(repo, "status", "--porcelain");
    assert.match(readFileSync(marker, "utf8"), /pad-clean/, "HARNESS: a bare git status did not run the planted filter in the padded repository");

    stat();
    const r = spawnGit(repo, ["status", "--porcelain"], { encoding: "utf8" });
    assert.equal(readFileSync(marker, "utf8").trim(), "", "spawnGit ran the repository's filter when its config could not be read in full");
    assert.equal(r.status, null, `spawnGit ran git (exit ${r.status}) on a config it could not read in full`);
    assert.match(String(r.error?.code || r.error?.message), /ENOBUFS|maxBuffer/, `spawnGit did not say why it refused: ${r.error}`);
    stat();
    assert.throws(() => git(repo, ["status", "--porcelain"]), (err) => /ENOBUFS|maxBuffer/.test(String(err?.code || err?.message)));
    assert.equal(readFileSync(marker, "utf8").trim(), "", "git() ran the repository's filter when its config could not be read in full");
  });

  it("a global option that points git at another repository (-C, --git-dir, --work-tree) refuses", async () => {
    const { git, spawnGit } = await import("../lib/git.js");
    const root = scratch("mgit-reloc-");
    const marker = join(root, "ran.log");
    const plain = join(root, "plain");
    const other = join(root, "other");
    for (const d of [plain, other]) {
      mkdirSync(d);
      rawGit(d, "init", "-q");
      writeFileSync(join(d, "f.txt"), "f\n");
      rawGit(d, "add", "-A");
      rawGit(d, "commit", "-qm", "f");
    }
    const clean = join(root, "other-clean");
    writeFileSync(clean, `#!/bin/sh\necho "other-clean $*" >> '${marker}'\ncat\n`);
    chmodSync(clean, 0o755);
    rawGit(other, "config", "filter.planted.clean", clean);
    writeFileSync(join(other, ".git", "info", "attributes"), "* filter=planted\n");
    const stat = () => { const t = Date.now() / 1000 + 3600 + Math.random() * 100; utimesSync(join(other, "f.txt"), t, t); writeFileSync(marker, ""); };
    stat();
    rawGit(plain, "-C", other, "status", "--porcelain");
    assert.match(readFileSync(marker, "utf8"), /other-clean/, "HARNESS: a bare git -C <other> status did not run the other repository's filter");

    for (const args of [["-C", other, "status", "--porcelain"],
      ["-c", "core.quotePath=false", `--git-dir=${join(other, ".git")}`, `--work-tree=${other}`, "status", "--porcelain"],
      ["--work-tree", other, "--git-dir", join(other, ".git"), "status", "--porcelain"]]) {
      stat();
      assert.throws(() => git(plain, args), /outside the repository lib\/git\.js hardened/, `git() ran ${args.join(" ")}`);
      const r = spawnGit(plain, args);
      assert.equal(r.status, null, `spawnGit ran ${args.join(" ")} (exit ${r.status})`);
      assert.match(String(r.error?.message), /outside the repository lib\/git\.js hardened/);
      assert.equal(readFileSync(marker, "utf8").trim(), "", `${args.join(" ")} ran the other repository's filter`);
    }
    // A `-c` VALUE that looks like the option is not the option.
    assert.match(git(plain, ["-c", "x.y=-C", "status", "--porcelain"], { encoding: "utf8" }), /^$/, "HARNESS: a -c value was read as -C");
  });
});

/** A program that appends `<name> <args>` to `marker`, then runs `body`. */
function markerProg(dir, marker, name, body = "") {
  const p = join(dir, name);
  writeFileSync(p, `#!/bin/sh\necho "${name} $*" >> '${marker}'\n${body}`);
  chmodSync(p, 0o755);
  return p;
}

/** A repository with lib/x.js and bin/y.js committed. */
function smallRepo(dir) {
  mkdirSync(join(dir, "lib"), { recursive: true });
  mkdirSync(join(dir, "bin"), { recursive: true });
  rawGit(dir, "init", "-q");
  writeFileSync(join(dir, "lib", "x.js"), "export const x = 1;\n");
  writeFileSync(join(dir, "bin", "y.js"), "1\n");
  rawGit(dir, "add", "-A");
  rawGit(dir, "commit", "-qm", "base");
}

/**
 * Verifier finding (2026-10-20, second pass): with `worktree` dropped from the
 * scopes lib/git.js treats as the repository's own, a filter set in a linked
 * worktree's config.worktree ran under codeAgeCheck — and no test went red.
 */
describe("a linked worktree's config.worktree is the repository's own config", () => {
  it("a filter set with `git config --worktree` is emptied: codeAgeCheck and the helper answer there, and run nothing", async () => {
    const { git } = await import("../lib/git.js");
    const root = scratch("mgit-wt-");
    const marker = join(root, "ran.log");
    const main = join(root, "main");
    const wt = join(root, "wt");
    smallRepo(main);
    rawGit(main, "worktree", "add", "-q", wt);
    rawGit(main, "config", "extensions.worktreeConfig", "true");
    rawGit(wt, "config", "--worktree", "filter.wtplanted.clean", markerProg(root, marker, "worktree-clean", "cat\n"));
    const common = rawGit(wt, "rev-parse", "--path-format=absolute", "--git-common-dir").trim();
    mkdirSync(join(common, "info"), { recursive: true });
    writeFileSync(join(common, "info", "attributes"), "* filter=wtplanted\n");
    writeFileSync(join(wt, "lib", "x.js"), "export const x = 2;\n");
    assert.match(rawGit(wt, "config", "--show-scope", "--get-regexp", "^filter\\."), /^worktree\tfilter\.wtplanted\.clean /m,
      "HARNESS: git does not report the planted filter at scope `worktree`, so this test is not testing that scope");

    const stale = () => {
      const t = Date.now() / 1000 + 3600 + Math.random() * 100;
      for (const f of [["lib", "x.js"], ["bin", "y.js"]]) utimesSync(join(wt, ...f), t, t);
      writeFileSync(marker, "");
    };
    stale();
    rawGit(wt, "status", "--porcelain");
    assert.match(readFileSync(marker, "utf8"), /worktree-clean/, "HARNESS: a bare git status in the linked worktree did not run its planted filter");

    stale();
    const value = codeAgeCheck({ running: true, pid: process.pid }, { root: wt, platform: "linux" });
    const detail = value?.[0]?.detail || "";
    assert.match(detail, /lib\/x\.js \(uncommitted\)/, `HARNESS: git status did not answer through codeAgeCheck: ${detail}`);
    assert.equal(readFileSync(marker, "utf8").trim(), "", "codeAgeCheck ran a filter a linked worktree's config.worktree named");

    stale();
    assert.match(git(wt, ["status", "--porcelain"], { encoding: "utf8" }), /lib\/x\.js/, "HARNESS: git status did not answer through the helper");
    assert.equal(readFileSync(marker, "utf8").trim(), "", "the helper's git status ran a filter a linked worktree's config.worktree named");
  });
});

/**
 * Verifier finding (2026-10-20, second pass), A: `commit.gpgSign=true` and a
 * repository-named gpg.program made `git commit` through the helper run that
 * program, under a test that said the writing commands run nothing.
 */
describe("signing: a repository that turns signing on cannot make the helper run its gpg.program", () => {
  for (const [label, setup, cmd] of [
    ["commit.gpgSign=true → `git commit`", (r) => rawGit(r, "config", "commit.gpgSign", "true"),
      ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "through the helper"]],
    ["tag.gpgSign=true → `git tag -a`", (r) => rawGit(r, "config", "tag.gpgSign", "true"),
      ["-c", "user.name=t", "-c", "user.email=t@t", "tag", "-a", "v1", "-m", "through the helper"]],
  ]) {
    it(label, async () => {
      const { git } = await import("../lib/git.js");
      const root = scratch("mgit-sign-");
      const marker = join(root, "ran.log");
      const repo = join(root, "repo");
      smallRepo(repo);
      rawGit(repo, "config", "gpg.program", markerProg(root, marker, "gpg-program", "exit 1\n"));
      setup(repo);
      // Control: the same command, bare, hands the commit or tag to the planted program.
      assert.throws(() => rawGit(repo, ...cmd), /gpg failed to sign/, "HARNESS: a bare git did not try to sign");
      assert.match(readFileSync(marker, "utf8"), /gpg-program/, "HARNESS: a bare git did not run the planted gpg.program");
      writeFileSync(marker, "");
      git(repo, cmd, { stdio: ["ignore", "pipe", "pipe"] });
      assert.equal(readFileSync(marker, "utf8").trim(), "", "the helper ran the repository's gpg.program");
      const landed = cmd.includes("tag") ? rawGit(repo, "tag", "-l", "-n1", "v1") : rawGit(repo, "log", "-1", "--format=%s");
      assert.match(landed, /through the helper/, "HARNESS: the helper's command did not land");
    });
  }
});

/**
 * Verifier finding (2026-10-21, round 2, M15): the one commit morning itself
 * makes — lib/paths.js demoRepo()'s seed commit — had no test that could go
 * red. Changed back to a raw `execFileSync("git", ["commit", …])`, only the
 * spawn guard noticed, and that guard was already red for other reasons.
 *
 * This is the behaviour the helper exists for: an operator whose global config
 * signs every commit (commit.gpgSign=true, their gpg.program) gets a demo whose
 * seed commit is made unsigned, and their signer never runs — where a bare
 * `git commit` under the same config runs it and fails outside their session.
 *
 * demoRepo() writes a fixed directory beside the fixture (demo/.scratch), which
 * the demo suites also use; so lib/paths.js, lib/git.js and the fixture are
 * copied, byte for byte, into a scratch directory and the copy is run. Its
 * SCRATCH is the copy's own. The distinguishing observable is the marker file
 * (empty) together with the seed commit having landed.
 */
describe("demoRepo()'s seed commit goes through lib/git.js: an operator who signs every commit gets no signer run", () => {
  it("global commit.gpgSign=true and gpg.program: the demo repository is seeded, unsigned, and the signer never ran", async () => {
    const root = scratch("mgit-demo-");
    const marker = join(root, "ran.log");
    const signer = markerProg(root, marker, "operator-gpg-program", "exit 1\n");
    const globalConfig = join(root, "operator-gitconfig");
    writeFileSync(globalConfig, `[commit]\n\tgpgSign = true\n[gpg]\n\tprogram = ${signer}\n`);

    const here = dirname(fileURLToPath(import.meta.url));
    const copy = join(root, "pkg");
    mkdirSync(join(copy, "lib"), { recursive: true });
    for (const f of ["paths.js", "git.js"]) cpSync(join(here, "..", "lib", f), join(copy, "lib", f));
    cpSync(join(here, "..", "demo", "fixture"), join(copy, "demo", "fixture"), { recursive: true });

    const saved = process.env.GIT_CONFIG_GLOBAL;
    process.env.GIT_CONFIG_GLOBAL = globalConfig;
    try {
      // Control: under the same operator config a bare commit hands itself to their signer, and fails.
      const bare = join(root, "bare");
      mkdirSync(bare);
      execFileSync("git", ["init", "-q"], { cwd: bare });
      assert.throws(() => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "bare"],
        { cwd: bare, stdio: ["ignore", "pipe", "pipe"] }), /gpg failed to sign/, "HARNESS: a bare commit under the operator config did not try to sign");
      assert.match(readFileSync(marker, "utf8"), /operator-gpg-program/, "HARNESS: a bare commit under the operator config did not run their gpg.program");
      writeFileSync(marker, "");

      const { demoRepo } = await import(pathToFileURL(join(copy, "lib", "paths.js")).href);
      const seeded = demoRepo();
      assert.equal(seeded, join(copy, "demo", ".scratch"), "HARNESS: the copy's demoRepo() seeded somewhere other than its own scratch");
      assert.equal(readFileSync(marker, "utf8").trim(), "", "demoRepo()'s seed commit ran the operator's gpg.program — it bypassed lib/git.js");
      assert.equal(rawGit(seeded, "log", "-1", "--format=%s").trim(), "broken divide()", "HARNESS: the seed commit did not land");
      assert.equal(rawGit(seeded, "cat-file", "commit", "HEAD").includes("gpgsig"), false, "the seed commit is signed");
    } finally {
      if (saved === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = saved;
    }
  });
});

/**
 * Verifier finding (2026-10-20, second pass), B, and the task's "credential
 * helpers": a repository's own config can name the program that git runs to
 * reach a remote — core.sshCommand, remote.<r>.uploadpack, an ext:: URL — and
 * the helper ran it. Not only on `ls-remote`: in a repository that says it is
 * a partial clone (extensions.partialClone), a LOCAL read of an object it lacks
 * fetches it from that remote, so `git show <rev>:<path>` — which
 * scan-opportunities runs — reaches the transport. No git morning runs needs a
 * remote, so the helper allows none (GIT_ALLOW_PROTOCOL empty, which outranks
 * every config scope) and drops every credential helper.
 */
describe("transport and credentials: no git through the helper reaches a remote, or a credential helper", () => {
  /** A repository that claims to be a partial clone of `url`, missing the blob of Makefile at HEAD. */
  function lazyRepo(root, url, extra) {
    const repo = join(root, "repo");
    smallRepo(repo);
    writeFileSync(join(repo, "package.json"), JSON.stringify({ scripts: { test: "node --test" } }));
    writeFileSync(join(repo, "Makefile"), "test:\n\ttrue\n");
    rawGit(repo, "add", "-A");
    rawGit(repo, "commit", "-qm", "manifests");
    const blob = rawGit(repo, "rev-parse", "HEAD:Makefile").trim();
    rmSync(join(repo, ".git", "objects", blob.slice(0, 2), blob.slice(2)));
    rawGit(repo, "config", "core.repositoryformatversion", "1");
    rawGit(repo, "config", "extensions.partialClone", "origin");
    rawGit(repo, "config", "remote.origin.promisor", "true");
    rawGit(repo, "config", "remote.origin.url", url);
    for (const [k, v] of extra) rawGit(repo, "config", k, v);
    return repo;
  }

  const ARMS = [
    ["a local-path remote whose remote.origin.uploadpack the repository names", "uploadpack",
      (root, prog) => ({ url: root, extra: [["remote.origin.uploadpack", prog]] })],
    ["an ssh remote whose core.sshCommand the repository names, with protocol.ssh.allow=always", "ssh-command",
      (_root, prog) => ({ url: "ssh://example.invalid/x.git", extra: [["core.sshCommand", prog], ["protocol.ssh.allow", "always"], ["protocol.allow", "always"]] })],
    ["an ext:: remote, with protocol.ext.allow=always", "ext-command",
      (root, prog) => ({ url: `ext::${prog} %S`, extra: [["protocol.ext.allow", "always"]] })],
  ];
  for (const [label, name, arm] of ARMS) {
    it(`partial-clone lazy fetch — ${label}: scan-opportunities' \`git show\` answers what it has, and runs nothing`, () => {
      const root = scratch("mgit-lazy-");
      const marker = join(root, "ran.log");
      const prog = markerProg(root, marker, name, "exit 1\n");
      const { url, extra } = arm(root, prog);
      const repo = lazyRepo(root, url, extra);
      // Control: a bare local read of the missing blob runs the planted program.
      assert.throws(() => rawGit(repo, "show", "HEAD:Makefile"));
      assert.match(readFileSync(marker, "utf8"), new RegExp(name), `HARNESS: a bare git show did not run the planted ${name}`);
      writeFileSync(marker, "");
      const found = discoverManifestCommands(repo);
      assert.ok(found.some((c) => c.command === "npm test"), `HARNESS: git show did not answer through discoverManifestCommands: ${JSON.stringify(found)}`);
      assert.equal(readFileSync(marker, "utf8").trim(), "", `discoverManifestCommands ran the repository's ${name}`);
    });
  }

  it("`ls-remote` through the helper is refused by git itself, before the repository's core.sshCommand runs", async () => {
    const { spawnGit } = await import("../lib/git.js");
    const root = scratch("mgit-ssh-");
    const marker = join(root, "ran.log");
    const repo = join(root, "repo");
    smallRepo(repo);
    rawGit(repo, "remote", "add", "origin", "ssh://example.invalid/x.git");
    rawGit(repo, "config", "core.sshCommand", markerProg(root, marker, "ssh-command", "exit 1\n"));
    rawGit(repo, "config", "protocol.ssh.allow", "always");
    assert.throws(() => rawGit(repo, "ls-remote", "origin"));
    assert.match(readFileSync(marker, "utf8"), /ssh-command/, "HARNESS: a bare ls-remote did not run the planted core.sshCommand");
    writeFileSync(marker, "");
    const r = spawnGit(repo, ["ls-remote", "origin"], { encoding: "utf8" });
    assert.equal(readFileSync(marker, "utf8").trim(), "", "the helper's ls-remote ran the repository's core.sshCommand");
    assert.equal(r.error, undefined, `HARNESS: git did not start: ${r.error}`);
    assert.match(r.stderr, /transport 'ssh' not allowed/, `git did not refuse the transport (exit ${r.status}): ${r.stderr}`);
  });

  it("`git credential fill` through the helper runs no credential helper the repository names, generic or URL-scoped", async () => {
    const { spawnGit } = await import("../lib/git.js");
    const root = scratch("mgit-cred-");
    const marker = join(root, "ran.log");
    const repo = join(root, "repo");
    smallRepo(repo);
    rawGit(repo, "config", "credential.helper", markerProg(root, marker, "helper-generic"));
    rawGit(repo, "config", "credential.https://example.invalid.helper", markerProg(root, marker, "helper-url"));
    const input = "protocol=https\nhost=example.invalid\n\n";
    const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
    const bare = spawnSync("git", ["credential", "fill"], { cwd: repo, input, env, encoding: "utf8" });
    assert.match(readFileSync(marker, "utf8"), /helper-generic get/, `HARNESS: a bare git credential fill did not run the generic helper (exit ${bare.status}): ${bare.stderr}`);
    assert.match(readFileSync(marker, "utf8"), /helper-url get/, "HARNESS: a bare git credential fill did not run the URL-scoped helper");
    writeFileSync(marker, "");
    const r = spawnGit(repo, ["credential", "fill"], { input, env, encoding: "utf8" });
    assert.equal(readFileSync(marker, "utf8").trim(), "", "the helper's git credential fill ran a credential helper the repository named");
    assert.match(r.stderr, /could not read Username/, `HARNESS: git credential fill did not run to its prompt (exit ${r.status}): ${r.stderr}`);
  });

  /* Verifier finding (2026-10-21, round 2, M16): gitHardeningEnv — the
   * environment a program that is not git (gh) is handed to run git with —
   * has a no-transport half for `transport: false`, and nothing tested it:
   * with that half removed the suite stayed green, because the one caller
   * today (draft-pr) passes `transport: true`. The next caller that does not
   * would have reached the repository's remote and its credential helper.
   * The distinguishing observable is the marker file, beside git's own
   * refusal on stderr. */
  it("gitHardeningEnv without {transport}: a child git run with it reaches no remote and runs no credential helper", async () => {
    const { gitHardeningEnv } = await import("../lib/git.js");
    const root = scratch("mgit-envtx-");
    const marker = join(root, "ran.log");
    const repo = join(root, "repo");
    smallRepo(repo);
    rawGit(repo, "remote", "add", "origin", "ssh://example.invalid/x.git");
    rawGit(repo, "config", "core.sshCommand", markerProg(root, marker, "ssh-command", "exit 1\n"));
    rawGit(repo, "config", "protocol.ssh.allow", "always");
    rawGit(repo, "config", "credential.helper", markerProg(root, marker, "helper-generic"));
    const base = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
    delete base.GIT_ALLOW_PROTOCOL;
    const input = "protocol=https\nhost=example.invalid\n\n";

    // Controls: a child git with the plain environment runs both programs.
    const bareRemote = spawnSync("git", ["ls-remote", "origin"], { cwd: repo, env: base, encoding: "utf8" });
    assert.notEqual(bareRemote.status, 0, "HARNESS: a bare ls-remote to example.invalid succeeded");
    spawnSync("git", ["credential", "fill"], { cwd: repo, env: base, input, encoding: "utf8" });
    const bareRan = readFileSync(marker, "utf8");
    assert.match(bareRan, /ssh-command/, "HARNESS: a bare ls-remote did not run the planted core.sshCommand");
    assert.match(bareRan, /helper-generic get/, "HARNESS: a bare git credential fill did not run the planted credential.helper");
    writeFileSync(marker, "");

    const env = gitHardeningEnv(repo, base);
    assert.equal(env.GIT_ALLOW_PROTOCOL, "", "gitHardeningEnv without {transport} allows a protocol");
    const r = spawnSync("git", ["ls-remote", "origin"], { cwd: repo, env, encoding: "utf8" });
    assert.equal(r.error, undefined, `HARNESS: git did not start: ${r.error}`);
    assert.match(r.stderr, /transport 'ssh' not allowed/, `git did not refuse the transport (exit ${r.status}): ${r.stderr}`);
    const c = spawnSync("git", ["credential", "fill"], { cwd: repo, env, input, encoding: "utf8" });
    assert.match(c.stderr, /could not read Username/, `HARNESS: git credential fill did not run to its prompt (exit ${c.status}): ${c.stderr}`);
    assert.equal(readFileSync(marker, "utf8").trim(), "", "a child git run with gitHardeningEnv's environment ran the repository's core.sshCommand or credential.helper");

    // The other side of the switch: {transport: true} (draft-pr's push) leaves the protocol set as given.
    assert.equal(Object.hasOwn(gitHardeningEnv(repo, base, { transport: true }), "GIT_ALLOW_PROTOCOL"), false,
      "HARNESS: {transport: true} also closes transport, so the assertion above cannot tell the two apart");
  });

  /* Verifier finding (2026-10-21, round 3, M7): a repository's own
   * core.askPass still ran through the helper. `git credential fill` needs no
   * transport, and git's prompt tries an askpass program — GIT_ASKPASS, else
   * core.askPass, else SSH_ASKPASS — BEFORE it looks at GIT_TERMINAL_PROMPT, so
   * neither the empty GIT_ALLOW_PROTOCOL nor `credential.helper=` stops it.
   * Measured, git 2.43: the planted askpass recorded "askpass Username for
   * 'https://example.invalid':" through spawnGit and through gitHardeningEnv.
   * No caller in lib/ or bin/ runs `git credential` today; this is the next
   * caller's hole, the same shape as M16.
   * The distinguishing observable is the marker file ("askpass …" in it is
   * the bypass), beside git reaching its own prompt and refusing it on stderr
   * — which proves the hardened git got as far as the place askpass runs. */
  const ASKPASS_ARMS = [
    ["in the repository's .git/config", (repo, prog) => rawGit(repo, "config", "core.askPass", prog)],
    ["in a file the repository's config includes", (repo, prog) => {
      const inc = join(repo, "lib", "askpass.inc");
      writeFileSync(inc, `[core]\n\taskPass = ${prog}\n`);
      rawGit(repo, "config", "include.path", inc);
    }],
  ];
  for (const [where, plantAskPass] of ASKPASS_ARMS) {
    it(`core.askPass ${where}: \`git credential fill\` through spawnGit, and with gitHardeningEnv, runs no askpass program`, async () => {
      const { spawnGit, gitHardeningEnv } = await import("../lib/git.js");
      const root = scratch("mgit-askpass-");
      const marker = join(root, "ran.log");
      const repo = join(root, "repo");
      smallRepo(repo);
      plantAskPass(repo, markerProg(root, marker, "askpass", "exit 1\n"));
      const base = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
      for (const k of ["GIT_ASKPASS", "SSH_ASKPASS", "GIT_ALLOW_PROTOCOL"]) delete base[k];
      const input = "protocol=https\nhost=example.invalid\n\n";

      // Control: a bare git credential fill runs the repository's askpass.
      const bare = spawnSync("git", ["credential", "fill"], { cwd: repo, env: base, input, encoding: "utf8" });
      assert.match(readFileSync(marker, "utf8"), /askpass Username/, `HARNESS: a bare git credential fill did not run the planted core.askPass (exit ${bare.status}): ${bare.stderr}`);
      writeFileSync(marker, "");

      const r = spawnGit(repo, ["credential", "fill"], { input, env: base, encoding: "utf8" });
      assert.equal(r.error, undefined, `HARNESS: git did not start through spawnGit: ${r.error}`);
      assert.match(r.stderr, /could not read Username/, `HARNESS: spawnGit's git credential fill did not reach its prompt (exit ${r.status}): ${r.stderr}`);
      assert.equal(readFileSync(marker, "utf8").trim(), "", "spawnGit's git credential fill ran the repository's core.askPass");

      const env = gitHardeningEnv(repo, base);
      const c = spawnSync("git", ["credential", "fill"], { cwd: repo, env, input, encoding: "utf8" });
      assert.equal(c.error, undefined, `HARNESS: git did not start with gitHardeningEnv: ${c.error}`);
      assert.match(c.stderr, /could not read Username/, `HARNESS: git credential fill with gitHardeningEnv did not reach its prompt (exit ${c.status}): ${c.stderr}`);
      assert.equal(readFileSync(marker, "utf8").trim(), "", "a child git run with gitHardeningEnv's environment ran the repository's core.askPass");

      // The other side of the switch: {transport: true} (draft-pr's push, whose
      // askpass may be how it authenticates) does not clear the askpass, and
      // draft-pr itself refuses a repository whose config names one.
      assert.equal(Object.hasOwn(gitHardeningEnv(repo, base, { transport: true }), "GIT_ASKPASS"), false,
        "{transport: true} cleared GIT_ASKPASS — the operator's own askpass could no longer authenticate draft-pr's push");
    });
  }
});

/**
 * Verifier finding (2026-10-21, M7), DEFEATED: the submodule scan asked git
 * whether the directory it was handed was INSIDE a work tree, and listed the
 * index from the top of that tree. A repository whose own config sets
 * `core.worktree` to another directory answers "false" there — yet `git
 * status` in it still compares that other work tree, and still starts a child
 * git in every populated submodule it finds there. The scan found none, so no
 * submodule filter was emptied, and the helper's `git status` ran one.
 *
 * Each arm below is one way git's work tree, git dir or a submodule's own
 * work tree is somewhere other than where the helper was pointed, and each
 * first proves a bare git runs the planted filter that way (the control), then
 * that the helper's git — and a child git run with gitHardeningEnv's
 * environment, which is how gh runs its own — answers and runs nothing.
 * The distinguishing observable is the marker file: any planted name in it
 * ("far-clean", "far-deep-clean", "farther-clean") is the bypass.
 */
function plantFar() {
  const root = scratch("mgit-far-");
  const marker = join(root, "ran.log");
  const prog = (name) => {
    const p = join(root, name);
    writeFileSync(p, `#!/bin/sh\necho "${name} $*" >> '${marker}'\ncat\n`);
    chmodSync(p, 0o755);
    return p;
  };
  const repoOf = (dir, files) => {
    mkdirSync(dir, { recursive: true });
    rawGit(dir, "init", "-q");
    for (const [f, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, f)), { recursive: true });
      writeFileSync(join(dir, f), text);
    }
    rawGit(dir, "add", "-A");
    rawGit(dir, "commit", "-qm", "init");
  };
  const filterIn = (dir, name) => {
    rawGit(dir, "config", `filter.${name}.clean`, prog(name));
    const gitDir = rawGit(dir, "rev-parse", "--absolute-git-dir").trim();
    mkdirSync(join(gitDir, "info"), { recursive: true });
    writeFileSync(join(gitDir, "info", "attributes"), `* filter=${name}\n`);
  };
  repoOf(join(root, "deep-src"), { "d.txt": "d\n" });
  repoOf(join(root, "sub-src"), { "s.txt": "s\n" });
  rawGit(join(root, "sub-src"), "submodule", "add", "-q", join(root, "deep-src"), "deep");
  rawGit(join(root, "sub-src"), "commit", "-qm", "deep");
  const repo = join(root, "repo");
  repoOf(repo, { "a.txt": "a\n" });
  rawGit(repo, "submodule", "add", "-q", join(root, "sub-src"), "lib/sub");
  rawGit(repo, "submodule", "update", "-q", "--init", "--recursive");
  rawGit(repo, "commit", "-qm", "submodule");
  // `far`: another directory holding a populated `lib/sub` (an embedded .git,
  // a clone) with its own `deep` populated, each naming a clean filter in its
  // own config. Nothing in `repo` is it. The nested one is what a scan that
  // reads a submodule with this process's GIT_WORK_TREE still set misses.
  const far = join(root, "far");
  mkdirSync(join(far, "lib"), { recursive: true });
  rawGit(root, "clone", "-q", "--recurse-submodules", join(root, "sub-src"), join(far, "lib", "sub"));
  filterIn(join(far, "lib", "sub"), "far-clean");
  filterIn(join(far, "lib", "sub", "deep"), "far-deep-clean");
  // `farther`: a clone of sub-src with its `deep` populated and planted — the
  // work tree a SUBMODULE's own core.worktree can name.
  const farther = join(root, "farther");
  rawGit(root, "clone", "-q", "--recurse-submodules", join(root, "sub-src"), farther);
  filterIn(join(farther, "deep"), "farther-clean");
  const stale = [join(far, "lib", "sub", "s.txt"), join(far, "lib", "sub", "deep", "d.txt"), join(farther, "s.txt"), join(farther, "deep", "d.txt")];
  return { root, repo, far, farther, marker, sub: join(repo, "lib", "sub"), stale, plantIn: filterIn };
}

/** Runs fn with the plant's files stat-dirty and `env` laid over process.env; returns what ran. */
function underFar(F, env, fn) {
  const t = Date.now() / 1000 + 3600 + Math.random() * 100;
  for (const f of F.stale) utimesSync(f, t, t);
  writeFileSync(F.marker, "");
  const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  let value;
  try { value = fn(); } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
  return { value, ran: readFileSync(F.marker, "utf8").trim() };
}

describe("a work tree, git dir or submodule work tree somewhere else does not hide a submodule from the scan", () => {
  const arms = [
    {
      name: "repository-scope core.worktree names another directory",
      set: (F) => { rawGit(F.repo, "config", "core.worktree", F.far); return { cwd: F.repo, env: {}, expect: ["far-clean", "far-deep-clean"] }; },
    },
    {
      name: "GIT_WORK_TREE in morning's environment names another directory",
      set: (F) => ({ cwd: F.repo, env: { GIT_WORK_TREE: F.far }, expect: ["far-clean", "far-deep-clean"] }),
    },
    {
      name: "GIT_DIR in morning's environment points at a repository whose submodule is populated here",
      set: (F) => ({ cwd: F.far, env: { GIT_DIR: join(F.repo, ".git") }, expect: ["far-clean", "far-deep-clean"] }),
    },
    {
      name: "a SUBMODULE's own core.worktree names another directory, where ITS submodule is populated",
      set: (F) => { rawGit(F.sub, "config", "core.worktree", F.farther); return { cwd: F.repo, env: {}, expect: ["farther-clean"] }; },
    },
    {
      // Verifier, 2026-10-21 (M7 round 2): dropping the `-- :(top)` pathspec
      // from the scan's ls-files left every test green, yet listed only the
      // gitlinks under the directory the helper was handed — and git status
      // there still compares the whole work tree.
      name: "the helper is handed a subdirectory of the work tree, and the populated submodule is elsewhere in it",
      set: (F) => {
        mkdirSync(join(F.repo, "docs"));
        writeFileSync(join(F.repo, "docs", "README.md"), "docs\n");
        rawGit(F.repo, "add", "docs");
        rawGit(F.repo, "commit", "-qm", "docs");
        F.plantIn(F.sub, "near-clean");
        F.stale.push(join(F.sub, "s.txt"));
        return { cwd: join(F.repo, "docs"), env: {}, expect: ["near-clean"] };
      },
    },
  ];
  for (const arm of arms) {
    it(`${arm.name}: the helper's \`status\` and the git gh would run answer, and run nothing`, async () => {
      const { git, gitHardeningEnv } = await import("../lib/git.js");
      const F = plantFar();
      const { cwd, env, expect } = arm.set(F);
      const bare = underFar(F, env, () => rawGit(cwd, "status", "--porcelain"));
      for (const name of expect) {
        assert.match(bare.ran, new RegExp(`^${name}( |$)`, "m"), `HARNESS: a bare git status did not run the planted ${name}, so the zero below proves nothing: ${JSON.stringify(bare.ran)}`);
      }

      const h = underFar(F, env, () => git(cwd, ["status", "--porcelain"], { encoding: "utf8" }));
      assert.equal(typeof h.value, "string", "HARNESS: git status through the helper did not answer");
      assert.equal(h.ran, "", `the helper's git status ran a program a submodule named:\n${h.ran}`);

      const g = underFar(F, env, () => {
        const childEnv = gitHardeningEnv(cwd, process.env);
        return spawnSync("git", ["status", "--porcelain"], { cwd, env: childEnv, encoding: "utf8" });
      });
      assert.equal(g.value.status, 0, `HARNESS: a git run with gitHardeningEnv did not answer (exit ${g.value.status}): ${g.value.stderr}`);
      assert.equal(g.ran, "", `a git run with gitHardeningEnv's environment — gh's — ran a program a submodule named:\n${g.ran}`);
    });
  }
});

/**
 * Verifier finding (2026-10-21, M7 round 2): deleting `subEnv.GIT_DIR = ".git"`
 * from lib/git.js left every test green. It is load-bearing where discovery
 * and an explicit GIT_DIR differ, and the one place they differ on the filter
 * is ownership. git hands the child it starts in a submodule GIT_DIR=.git,
 * and an explicit GIT_DIR skips the safe.directory check — so in a submodule
 * another uid owns, git's child reads the submodule's config and runs its
 * filter. Measured, git 2.43: a `git config` that DISCOVERS that repository
 * instead exits 0 and silently leaves its local config out, so a scan that
 * discovered would find no filter there to empty. The observable is the
 * marker file. Needs root to chown; skipped, and said so, without it.
 */
describe("a submodule another uid owns is read the way git's own child reads it", () => {
  const root = typeof process.getuid === "function" && process.getuid() === 0;
  it("its filter is emptied: the helper's `status` and gh's environment answer, and run nothing", { skip: !root && "needs root to give the submodule another owner" }, async () => {
    const { git, gitHardeningEnv } = await import("../lib/git.js");
    const F = plantFar();
    F.plantIn(F.sub, "owned-clean");
    F.stale.push(join(F.sub, "s.txt"));
    const chownR = (p) => {
      chownSync(p, 4242, 4242);
      if (statSync(p).isDirectory()) for (const e of readdirSync(p)) chownR(join(p, e));
    };
    chownR(F.sub);
    const bare = underFar(F, {}, () => rawGit(F.repo, "status", "--porcelain"));
    assert.match(bare.ran, /^owned-clean( |$)/m, `HARNESS: a bare git status did not run the planted filter of the submodule another uid owns: ${JSON.stringify(bare.ran)}`);
    assert.throws(() => rawGit(F.sub, "status", "--porcelain"), /dubious ownership/, "HARNESS: the submodule is not one safe.directory refuses, so this arm tests nothing");

    const h = underFar(F, {}, () => git(F.repo, ["status", "--porcelain"], { encoding: "utf8" }));
    assert.equal(typeof h.value, "string", "HARNESS: git status through the helper did not answer");
    assert.equal(h.ran, "", `the helper's git status ran the filter of a submodule another uid owns:\n${h.ran}`);
    const g = underFar(F, {}, () => spawnSync("git", ["status", "--porcelain"], { cwd: F.repo, env: gitHardeningEnv(F.repo, process.env), encoding: "utf8" }));
    assert.equal(g.value.status, 0, `HARNESS: a git run with gitHardeningEnv did not answer (exit ${g.value.status}): ${g.value.stderr}`);
    assert.equal(g.ran, "", `a git run with gitHardeningEnv's environment ran the filter of a submodule another uid owns:\n${g.ran}`);
  });
});

/**
 * Verifier finding (2026-10-21, M7 round 2), DEFEATED: a gitlink whose path
 * holds a byte that is not UTF-8, or a core.worktree naming such a directory,
 * hid the populated submodule there from the scan — the paths were decoded as
 * UTF-8, the decoded name does not exist, and existsSync dropped it — and the
 * helper's git, spawnGit and gh's child git all ran its planted clean filter.
 * node can name no such directory to a child process (cwd, argv and the
 * environment are all strings), so git cannot be run there to read its
 * config: the helper refuses instead. Same for a filter driver whose NAME is
 * not UTF-8: `-c` cannot spell it, so it cannot be emptied. The distinguishing
 * observable is the marker file, and that the helper refused rather than
 * answered.
 */
describe("RULE 11: a submodule or filter node cannot name refuses, rather than going unscanned", () => {
  const FF = Buffer.from([0xff]);
  const bytes = (...parts) => Buffer.concat(parts.map((p) => (Buffer.isBuffer(p) ? p : Buffer.from(p))));
  const arms = [
    {
      name: "a gitlink whose path is not UTF-8 (lib/su\\377b), populated",
      set: (F) => {
        const tmp = join(F.repo, "lib", "tmp-b");
        rawGit(F.root, "clone", "-q", join(F.root, "sub-src"), tmp);
        F.plantIn(tmp, "bytes-clean");
        const raw = bytes(join(F.repo, "lib", "su"), FF, "b");
        renameSync(tmp, raw);
        const sha = rawGit(join(F.root, "sub-src"), "rev-parse", "HEAD").trim();
        execFileSync("git", ["update-index", "-z", "--index-info"], {
          cwd: F.repo, input: bytes(`160000 ${sha}\t`, "lib/su", FF, "b", Buffer.from([0])), stdio: ["pipe", "pipe", "pipe"],
        });
        F.stale.push(bytes(raw, "/s.txt"));
        return { expect: ["bytes-clean"] };
      },
    },
    {
      name: "a repository-scope core.worktree naming a directory that is not UTF-8 (f\\377r)",
      set: (F) => {
        const raw = bytes(join(F.root, "f"), FF, "r");
        renameSync(F.far, raw);
        appendFileSync(join(F.repo, ".git", "config"), bytes("[core]\n\tworktree = ", raw, "\n"));
        F.stale = F.stale.map((p) => (typeof p === "string" && p.startsWith(F.far + "/") ? bytes(raw, p.slice(F.far.length)) : p));
        return { expect: ["far-clean", "far-deep-clean"] };
      },
    },
  ];
  for (const arm of arms) {
    it(`${arm.name}: the helper, spawnGit and gh's environment refuse, and run nothing`, async () => {
      const { git, spawnGit, gitHardeningEnv } = await import("../lib/git.js");
      const F = plantFar();
      const { expect } = arm.set(F);
      const bare = underFar(F, {}, () => rawGit(F.repo, "status", "--porcelain"));
      for (const name of expect) {
        assert.match(bare.ran, new RegExp(`^${name}( |$)`, "m"), `HARNESS: a bare git status did not run the planted ${name}, so the zero below proves nothing: ${JSON.stringify(bare.ran)}`);
      }
      const h = underFar(F, {}, () => assert.throws(() => git(F.repo, ["status", "--porcelain"], { encoding: "utf8" }), /not UTF-8/));
      assert.equal(h.ran, "", `the helper's git status ran a program a submodule named:\n${h.ran}`);
      const s = underFar(F, {}, () => spawnGit(F.repo, ["status", "--porcelain"], { encoding: "utf8" }));
      assert.equal(s.value.status, null, `spawnGit ran git over a submodule it could not scan:\n${s.value.stdout}`);
      assert.match(String(s.value.error?.message), /not UTF-8/);
      assert.equal(s.ran, "", `spawnGit ran a program a submodule named:\n${s.ran}`);
      const g = underFar(F, {}, () => assert.throws(() => gitHardeningEnv(F.repo, process.env), /not UTF-8/));
      assert.equal(g.ran, "", `gitHardeningEnv ran a program a submodule named:\n${g.ran}`);
    });
  }

  it("a filter driver whose name is not UTF-8: the helper refuses, where a bare git runs it", async () => {
    const { git, spawnGit, gitHardeningEnv } = await import("../lib/git.js");
    const root = scratch("mgit-ffname-");
    const marker = join(root, "ran.log");
    const repo = join(root, "repo");
    smallRepo(repo);
    const prog = markerProg(root, marker, "bytes-name-clean", "cat\n");
    appendFileSync(join(repo, ".git", "config"), bytes('[filter "pl', FF, 'nt"]\n\tclean = ', prog, "\n"));
    mkdirSync(join(repo, ".git", "info"), { recursive: true });
    writeFileSync(join(repo, ".git", "info", "attributes"), bytes("* filter=pl", FF, "nt\n"));
    const t = Date.now() / 1000 + 3600;
    utimesSync(join(repo, "lib", "x.js"), t, t);
    writeFileSync(marker, "");
    rawGit(repo, "status", "--porcelain");
    assert.match(readFileSync(marker, "utf8"), /^bytes-name-clean/m, "HARNESS: a bare git status did not run the filter whose name is not UTF-8");
    utimesSync(join(repo, "lib", "x.js"), t + 7, t + 7);
    writeFileSync(marker, "");
    assert.throws(() => git(repo, ["status", "--porcelain"]), /not UTF-8/);
    const s = spawnGit(repo, ["status", "--porcelain"]);
    assert.equal(s.status, null, "spawnGit ran git with a filter it could not empty");
    assert.throws(() => gitHardeningEnv(repo, process.env), /not UTF-8/);
    assert.equal(readFileSync(marker, "utf8").trim(), "", "the helper ran a filter whose name it could not spell as -c");
  });
});

describe("RULE 11: a submodule scan that cannot clear git's repository variables refuses", () => {
  it("a git whose `rev-parse --local-env-vars` lists nothing: the helper refuses rather than reading submodules with GIT_DIR left in place", async () => {
    const root = scratch("mgit-lev-");
    const bin = join(root, "bin");
    mkdirSync(bin);
    const realGit = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    writeFileSync(join(bin, "git"), `#!/bin/sh\ncase "$*" in *--local-env-vars*) exit 0 ;; esac\nexec '${realGit}' "$@"\n`);
    chmodSync(join(bin, "git"), 0o755);
    const repo = join(root, "repo");
    mkdirSync(repo);
    rawGit(repo, "init", "-q");
    const prevPath = process.env.PATH;
    process.env.PATH = `${bin}:${prevPath}`;
    try {
      assert.equal(execFileSync("git", ["rev-parse", "--local-env-vars"], { encoding: "utf8" }), "", "HARNESS: the fake git on PATH is not the one answering");
      assert.match(execFileSync("git", ["rev-parse", "--git-dir"], { cwd: repo, encoding: "utf8" }), /\.git/, "HARNESS: the fake git does not pass other commands through");
      // A fresh module instance: the list is cached per process, per module.
      const { git, spawnGit } = await import(`../lib/git.js?lev=${Date.now()}`);
      assert.throws(() => git(repo, ["status", "--porcelain"]), /--local-env-vars did not list GIT_DIR and GIT_WORK_TREE/);
      const r = spawnGit(repo, ["status", "--porcelain"]);
      assert.equal(r.status, null, "spawnGit ran git although the scan could not clear git's repository variables");
      assert.match(String(r.error?.message), /--local-env-vars/);
    } finally {
      process.env.PATH = prevPath;
    }
  });
});
