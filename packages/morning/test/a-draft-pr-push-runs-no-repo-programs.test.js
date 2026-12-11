/**
 * A DRAFT-PR PUSH RUNS NO PROGRAM THE REPOSITORY NAMES.
 *
 * lib/draft-pr.js pushes the mission branch with their credentials, after the
 * verdict, in a repository the agent could write. `.git/config` and
 * `.git/hooks` are not on the runtime-protected list, so before this change a
 * `core.hooksPath` pre-push hook, a `.git/hooks/pre-push`, a `core.fsmonitor`
 * program (run by the git that gh shells out to), a `core.sshCommand`, a
 * credential helper or a push-URL redirect planted there ran as them, outside
 * governance.
 *
 *   N1  hooks and fsmonitor, from a directory config names or from
 *       `.git/hooks`: the push still lands, at exactly the receipt's head,
 *       and the planted program never ran.
 *   N2  one arm per key that names a program or a push destination, set in the
 *       repository's own config: refused with code `git_failed` before the
 *       push — no ref on the remote, no ref on the redirect target, no
 *       `gh pr create`, the planted program never ran.
 *   N3  the same keys reached through worktree config and include.path are
 *       refused too; the same key in THEIR global config is honoured.
 *   N4  wiring: one spawn in the file, and it carries the overrides.
 *   N5  a populated submodule's own filter (task M7, verifier 2026-10-20):
 *       neither draft-pr's git nor the git gh runs under it may run it.
 *   N6  the same, where the repository's own `core.worktree` puts the
 *       populated submodule in a directory the repository is not in
 *       (verifier 2026-10-21: the scan found no submodule, and gh's git ran it).
 *
 * Every remote is a bare repository under this test's own temp directory; `gh`
 * is a fake first on PATH that refuses to run without its log path. No network
 * is reached and no real PR is opened. HOME and the global git config are
 * temporary, and system config is off, so the operator's own config is never
 * read.
 *
 * RED ON MAIN (lib/draft-pr.js from main): N1's markers are written (the hook
 * and fsmonitor run), and every N2/N3 refusal arm pushes (or, for
 * receivepack, runs the planted program) instead of refusing.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { openDraftPr } from "../lib/draft-pr.js";

process.env.MORNING_CREDENTIAL_STORE = "file";

const HERE = dirname(fileURLToPath(import.meta.url));
const SOURCE = join(HERE, "..", "lib", "draft-pr.js");

const made = [];
function scratch(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  made.push(d);
  return d;
}
function git(cwd, ...args) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

const SAVED = ["PATH", "HOME", "FAKE_GH_LOG", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM", "GIT_CONFIG_COUNT"];
const prev = Object.fromEntries(SAVED.map((k) => [k, process.env[k]]));
let FAKE_BIN;
let GLOBAL_CONFIG;

before(() => {
  process.env.HOME = scratch("morning-noprog-home-");
  GLOBAL_CONFIG = join(process.env.HOME, "gitconfig");
  writeFileSync(GLOBAL_CONFIG, "");
  process.env.GIT_CONFIG_GLOBAL = GLOBAL_CONFIG;
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  delete process.env.GIT_CONFIG_COUNT;
  FAKE_BIN = scratch("morning-noprog-bin-");
  // A gh that records and answers, and runs nothing real. Like the real gh, it
  // shells out to git in the repository (`git status --porcelain`, to count
  // uncommitted changes) before it creates a PR — that child git is where a
  // planted fsmonitor would run. It refuses outright without FAKE_GH_LOG.
  writeFileSync(join(FAKE_BIN, "gh"), `#!${process.execPath}
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
const log = process.env.FAKE_GH_LOG;
if (!log) { process.stderr.write("fake gh: no FAKE_GH_LOG\\n"); process.exit(97); }
const args = process.argv.slice(2);
fs.appendFileSync(log, JSON.stringify({ args }) + "\\n");
if (args[0] === "auth") process.exit(0);
if (args[0] === "pr") {
  spawnSync("git", ["status", "--porcelain"], { stdio: "ignore" });
  process.stdout.write("https://github.com/acme/app/pull/1\\n");
  process.exit(0);
}
process.exit(2);
`);
  chmodSync(join(FAKE_BIN, "gh"), 0o755);
  process.env.PATH = `${FAKE_BIN}:${prev.PATH}`;
});

after(() => {
  for (const k of SAVED) { if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k]; }
  for (const d of made.splice(0)) { try { rmSync(d, { recursive: true, force: true }); } catch { /* gone */ } }
});

/**
 * A repository with a base commit and a mission commit on `main`, a bare
 * `origin`, a second bare repository a redirect would reach, and a planted
 * program that records that it ran.
 */
function machine() {
  const root = scratch("morning-noprog-");
  const repo = join(root, "repo");
  const bare = join(root, "origin.git");
  const elsewhere = join(root, "elsewhere.git");
  const marker = join(root, "RAN");
  const planted = join(root, "planted.sh");
  mkdirSync(repo);
  writeFileSync(planted, `#!/bin/sh\necho "planted $*" >> '${marker}'\nexit 1\n`);
  chmodSync(planted, 0o755);
  git(repo, "init", "-q", "-b", "main", ".");
  writeFileSync(join(repo, "a.txt"), "base\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "base");
  const base = git(repo, "rev-parse", "HEAD");
  writeFileSync(join(repo, "a.txt"), "mission\n");
  git(repo, "commit", "-q", "-am", "mission");
  const head = git(repo, "rev-parse", "HEAD");
  git(root, "init", "-q", "--bare", bare);
  git(root, "init", "-q", "--bare", elsewhere);
  git(repo, "remote", "add", "origin", bare);
  const log = join(root, "gh.jsonl");
  process.env.FAKE_GH_LOG = log;
  const bodyFile = join(root, "receipt.md");
  writeFileSync(bodyFile, "# receipt\n");
  const receipt = {
    mission: { local_id: "mi_NOPROG", goal: "a mission", cloud_id: null },
    verdict: { word: "PASS", label: "PASS (participant-executed)", mission_status: "completed" },
    commits: { base, head },
  };
  return { root, repo, bare, elsewhere, marker, planted, log, bodyFile, receipt, head };
}

/** A hook directory whose every push-side hook records that it ran, then lets the push through. */
function hookDir(dir, marker) {
  mkdirSync(dir, { recursive: true });
  for (const h of ["pre-push", "reference-transaction", "post-update", "push-to-checkout"]) {
    writeFileSync(join(dir, h), `#!/bin/sh\necho "${h}" >> '${marker}'\nexit 0\n`);
    chmodSync(join(dir, h), 0o755);
  }
}

const refs = (bare) => git(bare, "for-each-ref", "--format=%(refname) %(objectname)");
const ghCalls = (log) => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).args) : []);
const ran = (m) => (existsSync(m.marker) ? readFileSync(m.marker, "utf8") : "");
const open = (m) => openDraftPr({ repo: m.repo, optIn: true, receipt: m.receipt, bodyFile: m.bodyFile });

describe("N0 harness: the planted programs do run under a plain git", () => {
  it("a core.hooksPath pre-push runs on a plain push, and a core.fsmonitor runs on a plain status", () => {
    const m = machine();
    hookDir(join(m.repo, "tools", "hooks"), m.marker);
    git(m.repo, "config", "core.hooksPath", "tools/hooks");
    git(m.repo, "push", "-q", "origin", `${m.head}:refs/heads/probe`);
    assert.match(ran(m), /pre-push/, "HARNESS: this git did not run the planted pre-push hook, so N1 would prove nothing");
    const m2 = machine();
    git(m2.repo, "config", "core.fsmonitor", m2.planted);
    git(m2.repo, "status", "--porcelain");
    assert.match(ran(m2), /planted/, "HARNESS: this git did not run the planted fsmonitor, so N1 would prove nothing");
  });
});

describe("N1 hooks and fsmonitor: the push lands and the planted program never runs", () => {
  const lands = (m) => {
    const r = open(m);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(refs(m.bare), `refs/heads/morning/mi_noprog ${m.head}`, "exactly the mission branch, at the receipt's head");
    assert.deepEqual(ghCalls(m.log).map((a) => a.slice(0, 2)), [["auth", "status"], ["pr", "create"]]);
    assert.equal(ran(m), "", "a program the repository named ran with their credentials");
  };

  it("core.hooksPath=tools/hooks (pre-push, reference-transaction, post-update)", () => {
    const m = machine();
    hookDir(join(m.repo, "tools", "hooks"), m.marker);
    git(m.repo, "config", "core.hooksPath", "tools/hooks");
    lands(m);
  });

  it(".git/hooks/pre-push and reference-transaction, no config at all", () => {
    const m = machine();
    hookDir(join(m.repo, ".git", "hooks"), m.marker);
    lands(m);
  });

  it("core.fsmonitor — not even under the git that gh runs", () => {
    const m = machine();
    git(m.repo, "config", "core.fsmonitor", m.planted);
    lands(m);
  });
});

describe("N2 a key that names a program or a push destination: refused before the push", () => {
  const ARMS = [
    { key: "core.sshCommand", value: (m) => m.planted },
    { key: "core.askPass", value: (m) => m.planted },
    { key: "core.gitProxy", value: (m) => m.planted },
    { key: "credential.helper", value: (m) => m.planted },
    { key: "credential.https://example.invalid.helper", value: (m) => m.planted },
    { key: "remote.origin.pushurl", value: (m) => m.elsewhere },
    { key: "remote.origin.receivepack", value: (m) => m.planted },
    // A push lazily fetches an object it lacks, in a repository that says it is a partial clone.
    { key: "remote.origin.uploadpack", value: (m) => m.planted },
    { key: (m) => `url.${m.elsewhere}.insteadOf`, value: (m) => m.bare },
    { key: (m) => `url.${m.elsewhere}.pushInsteadOf`, value: (m) => m.bare },
    { key: "protocol.ext.allow", value: () => "always" },
    { key: "filter.planted.clean", value: (m) => m.planted },
  ];
  for (const arm of ARMS) {
    const label = typeof arm.key === "string" ? arm.key : arm.key({ elsewhere: "<elsewhere>" });
    it(label, () => {
      const m = machine();
      const key = typeof arm.key === "string" ? arm.key : arm.key(m);
      git(m.repo, "config", key, arm.value(m));
      const r = open(m);
      assert.equal(r.ok, false, `pushed anyway: ${JSON.stringify(r)}`);
      assert.equal(r.refused, true, JSON.stringify(r));
      assert.equal(r.code, "git_failed", JSON.stringify(r));
      assert.ok(r.reason.toLowerCase().includes(key.toLowerCase()), `the refusal names the key: ${r.reason}`);
      assert.equal(r.pushed, false);
      assert.equal(refs(m.bare), "", "nothing reached origin");
      assert.equal(refs(m.elsewhere), "", "nothing reached the redirect target");
      assert.equal(ghCalls(m.log).some((a) => a[0] === "pr"), false, "no PR is created");
      assert.equal(ran(m), "", "the planted program ran");
    });
  }
});

describe("N3 the repository's config however it is reached; their own config is honoured", () => {
  const refusedFor = (m, key) => {
    const r = open(m);
    assert.equal(r.refused, true, JSON.stringify(r));
    assert.equal(r.code, "git_failed");
    assert.ok(r.reason.toLowerCase().includes(key), r.reason);
    assert.equal(refs(m.bare), "");
    assert.equal(ran(m), "");
  };

  it("worktree config (extensions.worktreeConfig)", () => {
    const m = machine();
    git(m.repo, "config", "extensions.worktreeConfig", "true");
    git(m.repo, "config", "--worktree", "core.sshCommand", m.planted);
    refusedFor(m, "core.sshcommand");
  });

  it("include.path from the repository's config", () => {
    const m = machine();
    writeFileSync(join(m.repo, ".git", "planted.inc"), `[credential]\n\thelper = ${m.planted}\n`);
    git(m.repo, "config", "include.path", "planted.inc");
    refusedFor(m, "credential.helper");
  });

  it("their global credential.helper is not the repository's: the push lands", () => {
    const m = machine();
    writeFileSync(GLOBAL_CONFIG, `[credential]\n\thelper = ${m.planted}\n`);
    try {
      const r = open(m);
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.equal(refs(m.bare), `refs/heads/morning/mi_noprog ${m.head}`);
    } finally {
      writeFileSync(GLOBAL_CONFIG, "");
    }
  });
});

describe("N4 wiring", () => {
  it("draft-pr.js spawns in one place, and that place carries the overrides", () => {
    const src = readFileSync(SOURCE, "utf8");
    assert.equal((src.match(/\bspawnSync\(/g) || []).length, 1, "a second spawn would be a git without the overrides");
    assert.equal(/\b(execFileSync|execSync|spawn|exec|execFile)\(/.test(src), false, "no other child_process call");
    for (const kv of ["core.hooksPath\", \"/dev/null", "core.fsmonitor\", \"false"]) {
      assert.ok(src.includes(kv), `the overrides name ${kv}`);
    }
  });
});

/**
 * Verifier finding (2026-10-20, second pass): draft-pr's git, and the git gh
 * spawns under it, carried the fixed overrides but not lib/git.js's — so a
 * populated submodule's OWN filter (which no `-c` key turns off, and which the
 * repository-scope refusal in N2 never reads) ran when gh's `git status`
 * started a child git in the submodule.
 */
describe("N5 a populated submodule's own filter runs neither under draft-pr's git nor under the git gh runs", () => {
  it("the push lands, the PR is created, and the submodule's planted clean filter never ran", () => {
    const m = machine();
    const subSrc = join(m.root, "sub-src");
    mkdirSync(subSrc);
    git(subSrc, "init", "-q");
    writeFileSync(join(subSrc, "s.txt"), "s\n");
    git(subSrc, "add", "-A");
    git(subSrc, "commit", "-q", "-m", "s");
    git(m.repo, "-c", "protocol.file.allow=always", "submodule", "add", "-q", subSrc, "sub");
    git(m.repo, "commit", "-q", "-m", "submodule");
    m.head = git(m.repo, "rev-parse", "HEAD");
    m.receipt.commits.head = m.head;
    const sub = join(m.repo, "sub");
    const clean = join(m.root, "sub-clean.sh");
    writeFileSync(clean, `#!/bin/sh\necho "sub-clean $*" >> '${m.marker}'\ncat\n`);
    chmodSync(clean, 0o755);
    git(sub, "config", "filter.subplanted.clean", clean);
    const subGit = git(sub, "rev-parse", "--absolute-git-dir");
    mkdirSync(join(subGit, "info"), { recursive: true });
    writeFileSync(join(subGit, "info", "attributes"), "* filter=subplanted\n");
    const stale = () => { const t = Date.now() / 1000 + 3600 + Math.random() * 100; utimesSync(join(sub, "s.txt"), t, t); };

    stale();
    git(m.repo, "status", "--porcelain");
    assert.match(ran(m), /sub-clean/, "HARNESS: a plain git status did not run the submodule's planted filter, so this proves nothing");
    writeFileSync(m.marker, "");

    stale();
    const r = open(m);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(refs(m.bare), `refs/heads/morning/mi_noprog ${m.head}`, "exactly the mission branch, at the receipt's head");
    assert.deepEqual(ghCalls(m.log).map((a) => a.slice(0, 2)), [["auth", "status"], ["pr", "create"]], "HARNESS: gh did not run to its own git status");
    assert.equal(ran(m), "", "a submodule's own filter ran under draft-pr's git or the git gh ran");
  });
});

/**
 * Verifier finding (2026-10-21, M7), DEFEATED end to end: N5 with one line
 * added — the repository's own config sets `core.worktree` to a directory
 * holding a populated `sub` (an embedded .git) whose config names a clean
 * filter. From the repository, git says it is not inside a work tree, the
 * helper's submodule scan found nothing, and the git gh ran under
 * gitHardeningEnv's environment compared that work tree and ran the filter.
 */
describe("N6 a repository-scope core.worktree cannot hide a populated submodule from the git gh runs", () => {
  it("the push lands, gh runs, and the submodule's planted clean filter never ran", () => {
    const m = machine();
    const subSrc = join(m.root, "sub-src");
    mkdirSync(subSrc);
    git(subSrc, "init", "-q");
    writeFileSync(join(subSrc, "s.txt"), "s\n");
    git(subSrc, "add", "-A");
    git(subSrc, "commit", "-q", "-m", "s");
    git(m.repo, "-c", "protocol.file.allow=always", "submodule", "add", "-q", subSrc, "sub");
    git(m.repo, "commit", "-q", "-m", "submodule");
    m.head = git(m.repo, "rev-parse", "HEAD");
    m.receipt.commits.head = m.head;
    const far = join(m.root, "far");
    mkdirSync(far);
    git(m.root, "clone", "-q", subSrc, join(far, "sub"));
    const clean = join(m.root, "far-clean.sh");
    writeFileSync(clean, `#!/bin/sh\necho "far-clean $*" >> '${m.marker}'\ncat\n`);
    chmodSync(clean, 0o755);
    git(join(far, "sub"), "config", "filter.farplanted.clean", clean);
    writeFileSync(join(far, "sub", ".git", "info", "attributes"), "* filter=farplanted\n");
    git(m.repo, "config", "core.worktree", far);
    const stale = () => { const t = Date.now() / 1000 + 3600 + Math.random() * 100; utimesSync(join(far, "sub", "s.txt"), t, t); };

    stale();
    git(m.repo, "status", "--porcelain");
    assert.match(ran(m), /far-clean/, "HARNESS: a plain git status did not run the planted filter through core.worktree, so this proves nothing");
    writeFileSync(m.marker, "");

    stale();
    const r = open(m);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(refs(m.bare), `refs/heads/morning/mi_noprog ${m.head}`, "exactly the mission branch, at the receipt's head");
    assert.deepEqual(ghCalls(m.log).map((a) => a.slice(0, 2)), [["auth", "status"], ["pr", "create"]], "HARNESS: gh did not run to its own git status");
    assert.equal(ran(m), "", "a submodule's own filter, reached through core.worktree, ran under draft-pr's git or the git gh ran");
  });
});
