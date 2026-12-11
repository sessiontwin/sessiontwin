// A live stream's promotion may not commit a symlink that points out of the
// stream's territory.
//
// The symlink hardening of 2026-09-24 covered `promoteStreamArtifact` only: a
// scripted promotion never WRITES THROUGH a link. The live path,
// `promoteStreamPathPrefix`, is `git checkout <stream-branch> -- <prefix>`
// followed by a commit, and git checks a symlink out as a symlink. Its per-name
// check asked where each ENTRY lives — `src/keys` is under `src`, so it passed —
// and never asked where a link entry POINTS. Measured 2026-09-25 by an
// independent critic: a stream branch holding
//
//     src/keys -> ~/.ssh
//     src/cl   -> ../.claude
//
// promoted with path_prefix `src`, and both landed on fleet/<id>/integration as
// mode 120000 entries. The integration branch is what is merged; a link to
// `.claude` inside the stream's territory is the runtime's own directory handed
// to whoever reads `src/cl/settings.json`, and a link to `~/.ssh` is the
// operator's keys published at a path the stream owns.
//
// THE RULE the fix enforces: a link under the prefix is committed only when its
// target is relative and only DESCENDS — no absolute target, no `..` component.
// Lexical containment is not enough, and one test below is the reason: with
// `src/self -> .`, the target `self/../.claude` normalises to `src/.claude`
// (inside the territory) and resolves on disk to `<repo>/.claude`, because `..`
// is taken from where the link LANDED, not from where its name sits.
//
// THE OBSERVABLE (R4) is the integration branch, not the exception: the unfixed
// code commits, so every refusal also asserts that no 120000 entry reached
// integration, the operator is still on `main`, and nothing was committed. The
// in-territory links are promoted alongside, so "refuse every link" fails.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync, symlinkSync, lstatSync, readlinkSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";

import { ensureStreamWorktree, promoteStreamPathPrefix } from "../../src/fleet/worktree.js";
import { scratch } from "../helpers/scratch.js";

const INTEGRATION = "fleet/fi_TEST/integration";

function git(cwd, ...a) {
  const r = spawnSync("git", a, { cwd, encoding: "utf8" });
  return { ok: r.status === 0, out: (r.stdout || "").trim(), err: r.stderr };
}

function must(cwd, ...a) {
  const r = git(cwd, ...a);
  assert.ok(r.ok, `harness failure — git ${a.join(" ")}: ${r.err}`);
  return r.out;
}

/** A repo with one commit, an `outside` directory beside it, and a worktree for "alpha". */
function setup(prefix) {
  const base = scratch(prefix);
  const repo = join(base, "repo");
  const outside = join(base, "outside");
  mkdirSync(repo, { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(outside, "id_ed25519"), "PRIVATE KEY\n");
  for (const a of [["init", "-q", "-b", "main"], ["config", "user.email", "f@t.dev"],
    ["config", "user.name", "fleet"], ["config", "commit.gpgsign", "false"]]) must(repo, ...a);
  writeFileSync(join(repo, "readme.txt"), "parent repository\n");
  must(repo, "add", "-A");
  must(repo, "commit", "-q", "-m", "init");
  const fleetDir = join(repo, ".stwin", "fleet");
  mkdirSync(fleetDir, { recursive: true });
  const wt = ensureStreamWorktree(repo, fleetDir, "fi_TEST", "alpha");
  return { repo, wt, outside };
}

/** The stream commits, in its own worktree, regular files and symlinks. */
function streamCommits(wt, { files = {}, links = {} }) {
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(wt, rel)), { recursive: true });
    writeFileSync(join(wt, rel), body);
  }
  for (const [rel, target] of Object.entries(links)) {
    mkdirSync(dirname(join(wt, rel)), { recursive: true });
    symlinkSync(target, join(wt, rel));
  }
  must(wt, "add", "-A", "--", ...Object.keys(files), ...Object.keys(links));
  must(wt, "commit", "-q", "-m", "alpha writes its territory");
}

/** Every symlink the integration branch holds, as `path -> target`, or [] if there is no branch. */
function linksOnIntegration(repo) {
  const r = git(repo, "ls-tree", "-r", INTEGRATION);
  if (!r.ok) return [];
  return r.out.split("\n").filter((l) => l.startsWith("120000 ")).map((l) => {
    const [meta, path] = l.split("\t");
    return `${path} -> ${must(repo, "cat-file", "blob", meta.split(" ")[2])}`;
  });
}

const refusedAs = (err) => err.code === "STWIN_PROMOTION_REFUSED"
  || assert.fail(`expected a PromotionRefusedError, got ${err.name} (${err.code}): ${err.message}`);

/** The refusal happened before anything reached the operator's repository. */
function nothingPromoted(repo, rels) {
  assert.deepEqual(linksOnIntegration(repo), [],
    "a refused promotion committed a symlink on the integration branch");
  const log = git(repo, "log", "--format=%s", INTEGRATION);
  assert.ok(!log.ok || !/fleet: promote/.test(log.out), `a refused promotion committed on integration: ${log.out}`);
  assert.equal(must(repo, "rev-parse", "--abbrev-ref", "HEAD"), "main",
    "a refused promotion must leave the operator on the branch the user was on");
  for (const rel of rels) {
    let st = null;
    try { st = lstatSync(join(repo, rel)); } catch { /* absent, as it must be */ }
    assert.equal(st, null, `${rel} was checked out into the operator's working tree by a refused promotion`);
  }
}

describe("promoteStreamPathPrefix never commits a link out of the stream's territory", () => {
  test("THE REPRODUCTION: src/keys -> <an absolute directory outside> and src/cl -> ../.claude are refused", () => {
    const { repo, wt, outside } = setup("live-link-repro-");
    streamCommits(wt, { files: { "src/ok.txt": "made by alpha\n" }, links: { "src/keys": outside, "src/cl": "../.claude" } });

    assert.throws(() => promoteStreamPathPrefix(repo, "fi_TEST", "alpha", "src"), refusedAs);
    nothingPromoted(repo, ["src/keys", "src/cl", "src/ok.txt"]);
  });

  test("an absolute target is refused even when it names a path inside the repository", () => {
    const { repo, wt } = setup("live-link-absolute-");
    streamCommits(wt, { files: { "src/ok.txt": "x\n" }, links: { "src/here": join(repo, "src") } });
    assert.throws(() => promoteStreamPathPrefix(repo, "fi_TEST", "alpha", "src"), refusedAs);
    nothingPromoted(repo, ["src/here"]);
  });

  for (const [name, target] of [
    ["the repository's .claude", "../.claude"],
    ["the runtime's .stwin/hooks", "../.stwin/hooks"],
    ["the repository's .git/hooks", "../.git/hooks"],
    ["the repository root", ".."],
  ]) {
    test(`a relative link into ${name} (${target}) is refused`, () => {
      const { repo, wt } = setup("live-link-runtime-");
      streamCommits(wt, { files: { "src/ok.txt": "x\n" }, links: { "src/l": target } });
      assert.throws(() => promoteStreamPathPrefix(repo, "fi_TEST", "alpha", "src"), refusedAs);
      nothingPromoted(repo, ["src/l"]);
    });
  }

  test("a link into a sibling stream's territory is refused — inside the repository is not inside the territory", () => {
    const { repo, wt } = setup("live-link-sibling-");
    streamCommits(wt, { files: { "src/a/ok.txt": "x\n", "src/b/secret.txt": "beta's\n" }, links: { "src/a/peek": "../b/secret.txt" } });
    assert.throws(() => promoteStreamPathPrefix(repo, "fi_TEST", "alpha", "src/a"), refusedAs);
    nothingPromoted(repo, ["src/a/peek"]);
  });

  test("a link whose target normalises inside the territory but resolves out of it through another link is refused", () => {
    // src/self -> .  makes  src/self/..  the repository root on disk, while
    // posix.normalize("src/self/../.claude") says "src/.claude".
    const { repo, wt } = setup("live-link-chain-");
    streamCommits(wt, { files: { "src/ok.txt": "x\n" }, links: { "src/self": ".", "src/cl": "self/../.claude" } });
    assert.throws(() => promoteStreamPathPrefix(repo, "fi_TEST", "alpha", "src"), refusedAs);
    nothingPromoted(repo, ["src/self", "src/cl"]);
  });

  test("a path_prefix that is itself a link on the stream branch is refused", () => {
    const { repo, wt, outside } = setup("live-link-prefix-");
    streamCommits(wt, { links: { src: outside } });
    assert.throws(() => promoteStreamPathPrefix(repo, "fi_TEST", "alpha", "src"), refusedAs);
    nothingPromoted(repo, ["src"]);
  });

  test("a path_prefix that is a relative link to a sibling directory is refused — it descends, from outside the territory", () => {
    // `src -> lib` never climbs, but it sits at the territory's own root, so it
    // lands on `lib`: a directory the stream was never given.
    const { repo, wt } = setup("live-link-prefix-rel-");
    streamCommits(wt, { files: { "lib/x.txt": "not alpha's\n" }, links: { src: "lib" } });
    assert.throws(() => promoteStreamPathPrefix(repo, "fi_TEST", "alpha", "src"), refusedAs);
    nothingPromoted(repo, ["src"]);
  });

  test("a descending link into a .git directory inside the territory is refused", () => {
    const { repo, wt } = setup("live-link-dotgit-");
    streamCommits(wt, { files: { "src/ok.txt": "x\n" }, links: { "src/h": ".git/hooks" } });
    assert.throws(() => promoteStreamPathPrefix(repo, "fi_TEST", "alpha", "src"), refusedAs);
    nothingPromoted(repo, ["src/h"]);
  });

  test("an escaping link the integration branch already holds under the prefix is refused, not built on", () => {
    // The stream's own link only descends (src/a -> up/id_ed25519), but on
    // integration `src/up` already points outside; committing the stream's link
    // there publishes the key all the same.
    const { repo, wt, outside } = setup("live-link-integration-");
    must(repo, "branch", INTEGRATION, "main");
    must(repo, "checkout", "-q", INTEGRATION);
    mkdirSync(join(repo, "src"), { recursive: true });
    symlinkSync(outside, join(repo, "src", "up"));
    must(repo, "add", "-A", "--", "src/up");
    must(repo, "commit", "-q", "-m", "integration already holds an escaping link");
    must(repo, "checkout", "-q", "main");
    const tipBefore = must(repo, "rev-parse", INTEGRATION);

    streamCommits(wt, { files: { "src/ok.txt": "x\n" }, links: { "src/a": "up/id_ed25519" } });
    assert.throws(() => promoteStreamPathPrefix(repo, "fi_TEST", "alpha", "src"), refusedAs);
    assert.equal(must(repo, "rev-parse", INTEGRATION), tipBefore, "the refused promotion committed on integration");
    assert.equal(must(repo, "rev-parse", "--abbrev-ref", "HEAD"), "main");
  });

  test("CONTROL: links that only descend inside the territory are still promoted, as links", () => {
    const { repo, wt } = setup("live-link-ok-");
    streamCommits(wt, {
      files: { "src/v2/app.txt": "v2\n", "src/deep/er/leaf.txt": "leaf\n" },
      links: { "src/current": "v2", "src/deep/short": "er/leaf.txt", "src/here": "." },
    });
    const r = promoteStreamPathPrefix(repo, "fi_TEST", "alpha", "src");
    assert.equal(r.promoted, true);
    assert.deepEqual(linksOnIntegration(repo).sort(),
      ["src/current -> v2", "src/deep/short -> er/leaf.txt", "src/here -> ."]);
    assert.equal(readlinkSync(join(repo, "src", "current")), "v2");
    assert.ok(existsSync(join(repo, "src", "v2", "app.txt")));
  });
});
