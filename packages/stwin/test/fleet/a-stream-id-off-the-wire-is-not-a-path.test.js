// A stream id arrives off the wire and is spent as a path and as a git ref.
//
// A fleet claim from the control plane carries
// `streams:[{id, goal, path_prefix, done_when}]`. `validateStreams` policed
// `path_prefix` and `done_when` and took `id` on trust, and `ensureStreamWorktree`
// joined it straight into `.stwin/fleet/worktrees/` and interpolated it into
// `fleet/<fleet_id>/<id>`.
//
// REPRODUCED END TO END with `id: "../../.."`: after `stwin fleet init` and
// `fleet run`, the MAIN repository's contract.json carried the stream's
// outcomes, `.claude/settings.json` was installed in the main repo, the live
// agent ran in the operator's real checkout on the current branch, and
// `.stwin/fleet/worktrees/` was empty. The "already exists and `git rev-parse
// --is-inside-work-tree` succeeds ⇒ return it" shortcut ran BEFORE the branch
// was created, so the parent repository answered that question for the stream.
//
// TWO GUARDS, TESTED SEPARATELY, because they are two different guards at two
// different layers (R6) and each has to be able to fail on its own:
//
//   validateStreams       refuses an id that is not a plain identifier.
//                         The wire's front door. Bypassed by any caller that
//                         builds a manifest without it.
//   ensureStreamWorktree  refuses a resolved path that is not contained in
//                         `.stwin/fleet/worktrees/`. At the layer the escape
//                         happens; cannot be bypassed by anyone making a
//                         worktree, and catches a symlink, which no check on the
//                         name can see.
//
// Every describe below carries a POSITIVE case. A guard that refuses everything
// passes every negative test in this file and is not a guard, it is an outage.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync, writeFileSync, existsSync, readdirSync, readFileSync, symlinkSync,
  mkdtempSync, rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { join, dirname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { validateStreams, StreamsInvalid } from "../../src/fleet/parse-streams.js";
import {
  ensureStreamWorktree, promoteStreamArtifact, WorktreeEscapeError,
} from "../../src/fleet/worktree.js";
import { scratch } from "../helpers/scratch.js";
import { ran, refused } from "../helpers/spawn.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "stwin.js");

const stream = (id) => ({ id, goal: "g", path_prefix: "src/a", done_when: "true" });

/**
 * A git repository with one commit, and nothing else.
 *
 * Nested one level inside the scratch directory on purpose: the promote cases
 * below need a real file OUTSIDE the repository to try to steal, and `..` from
 * here is the scratch root, which `test/helpers/scratch.js` removes on exit. A
 * test that reaches past its own scratch directory is R8's line.
 */
function repoWithCommit(prefix) {
  const repo = join(scratch(prefix), "repo");
  mkdirSync(repo, { recursive: true });
  const g = (...a) => {
    const r = spawnSync("git", a, { cwd: repo, encoding: "utf8" });
    assert.equal(r.status, 0, `harness failure — git ${a[0]} failed: ${r.stderr}`);
  };
  g("init", "-q", "-b", "main");
  g("config", "user.email", "f@t.dev");
  g("config", "user.name", "fleet");
  g("config", "commit.gpgsign", "false");
  writeFileSync(join(repo, "readme.txt"), "parent repository\n");
  g("add", "-A");
  g("commit", "-q", "-m", "init");
  return repo;
}

describe("validateStreams refuses a stream id that is not a plain identifier", () => {
  // The measured escape, the two the regex alone lets through, and the three
  // other ways a name becomes syntax.
  const REFUSED = [
    ["../../..", "the id the audit actually escaped with"],
    ["..", "one level is enough; the regex admits it"],
    [".", "resolves to the worktrees root itself, which is inside a work tree"],
    ["a/b", "a separator makes one name into two"],
    ["/etc/stwin", "an absolute path discards the root it was joined to"],
    ["alpha\n--force", "a newline: JS `$` ends at end-of-input, and this must stay true"],
    ["-x", "git reads a leading hyphen as an option, not as a name"],
  ];

  for (const [id, why] of REFUSED) {
    test(`${JSON.stringify(id)} — ${why}`, () => {
      assert.throws(
        () => validateStreams({ streams: [stream(id)] }),
        (err) => {
          assert.ok(err instanceof StreamsInvalid,
            `expected this file's own StreamsInvalid, got ${err.name}: ${err.message}`);
          // R4: the refusal must name the offending id, or an operator with
          // twelve streams cannot act on it.
          assert.ok(err.message.includes(JSON.stringify(id)),
            `the refusal must name the id it refused: ${err.message}`);
          return true;
        },
      );
    });
  }

  test("an ordinary id is still accepted — the guard is not 'refuse every stream'", () => {
    const v = validateStreams({ streams: [stream("alpha_1.2-beta")] });
    assert.equal(v.streams.length, 1);
    assert.equal(v.streams[0].stream_key, "alpha_1.2-beta");
    assert.equal(v.streams[0].path_prefix, "src/a");
  });

  test("the id is checked wherever it comes from, including `stream_key`", () => {
    // `s.id || s.stream_key` — a manifest written by an older version uses the
    // second spelling, and a guard that only saw `id` would be a guard with a
    // documented way round it.
    assert.throws(
      () => validateStreams({ streams: [{ stream_key: "../../..", goal: "g", path_prefix: "src/a", done_when: "true" }] }),
      StreamsInvalid,
    );
  });
});

describe("ensureStreamWorktree refuses a path that leaves the worktrees root", () => {
  const fleetDirOf = (repo) => join(repo, ".stwin", "fleet");

  test("`../../..` does not become the parent repository", () => {
    const repo = repoWithCommit("fleet-escape-");
    const fleetDir = fleetDirOf(repo);
    mkdirSync(fleetDir, { recursive: true });

    assert.throws(
      () => ensureStreamWorktree(repo, fleetDir, "fi_TEST", "../../.."),
      (err) => {
        assert.equal(err.name, "WorktreeEscapeError",
          `expected a named refusal, got ${err.name}: ${err.message}`);
        assert.equal(err.code, "STWIN_WORKTREE_ESCAPE");
        return true;
      },
    );

    // The observables from the reproduction, asserted directly rather than via
    // the exception: the defect's signature was that the PARENT repo acquired
    // the stream's files and a branch, not that any particular error was absent.
    assert.equal(existsSync(join(repo, "contract.json")), false,
      "the parent repository must not have been given the stream's contract");
    const branches = spawnSync("git", ["branch", "--list", "fleet/*"], { cwd: repo, encoding: "utf8" });
    assert.equal(branches.stdout.trim(), "", `no fleet branch may have been created: ${branches.stdout}`);
  });

  for (const id of ["..", "."]) {
    test(`${JSON.stringify(id)} is refused at this layer too, not only at the wire`, () => {
      const repo = repoWithCommit("fleet-escape-");
      const fleetDir = fleetDirOf(repo);
      mkdirSync(fleetDir, { recursive: true });
      assert.throws(() => ensureStreamWorktree(repo, fleetDir, "fi_TEST", id), WorktreeEscapeError);
    });
  }

  test("a symlink out of the worktrees root is refused, which no check on the name can do", () => {
    // The reason this guard resolves the path instead of inspecting the string.
    // `alpha` is a perfectly plain identifier and passes `validateStreams`; the
    // directory it names is the parent repository.
    const repo = repoWithCommit("fleet-symlink-");
    const fleetDir = fleetDirOf(repo);
    mkdirSync(join(fleetDir, "worktrees"), { recursive: true });
    symlinkSync(repo, join(fleetDir, "worktrees", "alpha"));

    assert.throws(
      () => ensureStreamWorktree(repo, fleetDir, "fi_TEST", "alpha"),
      WorktreeEscapeError,
    );
  });

  test("an ordinary id still gets a real worktree inside the worktrees root", () => {
    // THE POSITIVE CASE. Without it every assertion above is satisfied by
    // `throw new WorktreeEscapeError()` on line one.
    const repo = repoWithCommit("fleet-ok-");
    const fleetDir = fleetDirOf(repo);
    mkdirSync(fleetDir, { recursive: true });

    const wt = ensureStreamWorktree(repo, fleetDir, "fi_TEST", "alpha");

    assert.equal(existsSync(wt), true, "the worktree directory must exist");
    assert.deepEqual(readdirSync(join(fleetDir, "worktrees")), ["alpha"]);
    assert.equal(existsSync(join(wt, "readme.txt")), true, "it must be a checkout of the repo");
    const branch = spawnSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: wt, encoding: "utf8" });
    assert.equal(branch.stdout.trim(), "fleet/fi_TEST/alpha",
      "the worktree must be on its own stream branch, not the operator's");

    // Idempotent: the second call takes the "already exists and is inside a work
    // tree" shortcut, which is the branch the containment guard now precedes.
    assert.equal(ensureStreamWorktree(repo, fleetDir, "fi_TEST", "alpha"), wt);
  });
});

describe("promoteStreamArtifact refuses a worker.file that leaves the tree", () => {
  // `stream.worker.file` reaches `promoteStreamArtifact` straight off the wire:
  // `validateStreams` carries `worker` through verbatim and
  // src/fleet/coordinator.js reads `stream.worker?.file`. Same shape as the
  // stream key, and this one ends in a copyFileSync into the real repository.
  const setup = () => {
    const repo = repoWithCommit("fleet-promote-");
    const fleetDir = join(repo, ".stwin", "fleet");
    mkdirSync(fleetDir, { recursive: true });
    const wt = ensureStreamWorktree(repo, fleetDir, "fi_TEST", "alpha");
    return { repo, wt };
  };

  test("a `../` artifact path is refused, and nothing is copied out of the repository", () => {
    const { repo, wt } = setup();
    const name = `stolen-${process.pid}.txt`;

    // One `..` is enough to escape BOTH roots at once, and that asymmetry is why
    // the two containment assertions are separate.
    //   read side:  `..` from .stwin/fleet/worktrees/alpha is worktrees/ — inside
    //               the repository, outside this stream's tree. Another stream's
    //               work, or anything an earlier run left there.
    //   write side: `..` from the repository root is the directory ABOVE it, so
    //               the copy lands outside the repository being promoted into.
    writeFileSync(join(wt, "..", name), "not this stream's work\n");
    const outside = join(repo, "..", name);
    assert.equal(existsSync(outside), false, "harness failure — the target already exists");

    assert.throws(
      () => promoteStreamArtifact(repo, "fi_TEST", "alpha", wt, `../${name}`),
      (err) => {
        assert.equal(err.name, "WorktreeEscapeError", `${err.name}: ${err.message}`);
        assert.equal(err.code, "STWIN_WORKTREE_ESCAPE");
        return true;
      },
    );
    // The observable that matters is the file, not the exception: the unfixed
    // code copies and commits, and it is the copy that leaves the repository.
    assert.equal(existsSync(outside), false,
      `a refused promote must not have copied anything out of the repository: ${outside}`);
  });

  test("an ordinary artifact path is still promoted", () => {
    // The positive case again, and it also proves the guard runs before the
    // checkout rather than instead of the function.
    const { repo, wt } = setup();
    mkdirSync(join(wt, "src", "a"), { recursive: true });
    writeFileSync(join(wt, "src", "a", "out.txt"), "made by alpha\n");
    const g = (...a) => spawnSync("git", a, { cwd: wt, encoding: "utf8" });
    g("add", "-A");
    g("commit", "-q", "-m", "alpha writes");

    promoteStreamArtifact(repo, "fi_TEST", "alpha", wt, "src/a/out.txt", "src/a");

    assert.equal(readFileSync(join(repo, "src", "a", "out.txt"), "utf8"), "made by alpha\n");
  });
});

describe("the CLI refuses the claim before a fleet exists", () => {
  test("`stwin fleet init` with an escaping stream id refuses and writes no manifest", () => {
    // The third layer, and the one the operator actually meets. A unit refusal
    // in validateStreams proves nothing about `fleet init` if `fleet init` never
    // routes through it — the exact gap CLAUDE.md's "correct and not connected"
    // paragraph is about.
    const repo = repoWithCommit("fleet-cli-");
    const keys = scratch("fleet-cli-keys-");
    const streamsFile = join(repo, "streams.json");
    writeFileSync(streamsFile, JSON.stringify({
      parent: { goal: "parent goal", done_when: "true" },
      streams: [{ id: "../../..", goal: "escape", path_prefix: "src/a", done_when: "true" }],
    }, null, 2));

    const r = ran("node", [CLI, "fleet", "init", "--streams-file", streamsFile], {
      cwd: repo,
      encoding: "utf8",
      env: { ...process.env, STWIN_REPO: repo, STWIN_KEY_HOME: keys, STWIN_FORCE_SCRIPT: "1" },
    }, "stwin fleet init");

    refused(r, /is not a plain identifier/, "stwin fleet init");
    assert.equal(existsSync(join(repo, ".stwin", "fleet", "manifest.json")), false,
      "a refused fleet init must not leave a manifest behind");
  });

  test("…and the same command with an ordinary id still initialises a fleet", () => {
    const repo = repoWithCommit("fleet-cli-ok-");
    const keys = scratch("fleet-cli-ok-keys-");
    const streamsFile = join(repo, "streams.json");
    writeFileSync(streamsFile, JSON.stringify({
      parent: { goal: "parent goal", done_when: "true" },
      streams: [{ id: "alpha", goal: "work", path_prefix: "src/a", done_when: "true" }],
    }, null, 2));

    const r = spawnSync("node", [CLI, "fleet", "init", "--streams-file", streamsFile], {
      cwd: repo,
      encoding: "utf8",
      env: { ...process.env, STWIN_REPO: repo, STWIN_KEY_HOME: keys, STWIN_FORCE_SCRIPT: "1" },
    });
    assert.equal(r.status, 0, `an ordinary fleet must still initialise:\n${r.stdout}${r.stderr}`);
    assert.equal(existsSync(join(repo, ".stwin", "fleet", "manifest.json")), true);
  });
});

/**
 * AND THE GUARD MUST NOT REFUSE THE ORDINARY CASE THROUGH A SYMLINK.
 *
 * `assertContained` realpath'd the root but only `resolve()`d a candidate that
 * did not exist yet — which is every new stream worktree on its first run. With
 * any symlinked component the two sides were then written differently and
 * NOTHING was contained: reproduced 2026-09-18, a repo reached through
 * `via -> actual` refused `alpha` outright. On macOS `/tmp` is a symlink to
 * `/private/tmp`, so this refused every fleet run on the founder's machine
 * while passing here, where `/tmp` is a real directory.
 *
 * Both halves in one test, because either alone is satisfiable by a mistake:
 * the ordinary id must be ACCEPTED through the symlink, and the escape must
 * still be REFUSED through it.
 */
test("a worktree reached through a symlinked path is contained, not refused", (t) => {
  const base = mkdtempSync(join(tmpdir(), "wt-symlink-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const actual = join(base, "actual");
  const via = join(base, "via");
  mkdirSync(actual, { recursive: true });
  symlinkSync(actual, via);

  execFileSync("git", ["init", "-q", actual]);
  execFileSync("git", ["-c", "user.email=a@b", "-c", "user.name=a", "commit", "-qm", "i", "--allow-empty"], { cwd: actual });

  const fleetDir = join(via, ".stwin", "fleet");
  mkdirSync(join(fleetDir, "worktrees"), { recursive: true });

  const p = ensureStreamWorktree(via, fleetDir, "fi_SYM", "alpha");
  assert.ok(existsSync(p), `an ordinary stream id was refused through a symlink: ${p}`);

  assert.throws(
    () => ensureStreamWorktree(via, fleetDir, "fi_SYM", "../../.."),
    /resolves outside|not a plain identifier/,
    "the escape must still be refused when the path is reached through a symlink",
  );
});

/**
 * AND THE REFUSAL MUST NAME THE PATH IT ACTUALLY JUDGED.
 *
 * Resolving a not-yet-existing candidate climbs to the deepest existing
 * ancestor. The first version took each segment with
 * `head.slice(parent.length + 1)`, which is right for every parent except the
 * one that has no parent: when `parent` is "/" it drops a character, so `/nope`
 * became `/ope`. Two costs, and the second is the serious one — every refusal
 * whose walk reached the root NAMED A PATH THAT DOES NOT EXIST, and a root of
 * `/rand` against a candidate of `/brand/x` compared as CONTAINED. Measured by
 * review 2026-09-18, inside the fix written to make containment correct.
 */
test("a refusal names the path it judged, even when the walk reaches the root", (t) => {
  const base = mkdtempSync(join(tmpdir(), "wt-names-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q", base]);
  const fleetDir = join(base, ".stwin", "fleet");
  mkdirSync(join(fleetDir, "worktrees"), { recursive: true });

  /* THE DEPTH IS MEASURED, NOT ASSUMED. The first version hard-coded eight
   * `..`, which reaches `/` from a Linux `/tmp` and stops at `/var` from a
   * macOS `/var/folders/xx/yyyy/T` — where `/var` exists, the walk never
   * climbed to the root, and restoring the `slice` defect left this test green
   * on the founder's own machine (review 2026-09-24, mutation M3: pass 20,
   * fail 0). `resolve()` collapses `..` lexically on the path as joined, so the
   * count comes from that path, with two to spare; surplus `..` at `/` stay at
   * `/`. */
  const worktrees = resolve(fleetDir, "worktrees");
  const depth = worktrees.split(sep).filter(Boolean).length;
  const id = "../".repeat(depth + 2) + "nope";
  assert.equal(resolve(worktrees, id), `${sep}nope`, "the id does not climb to the root, so this test grades nothing");

  let caught = null;
  try {
    ensureStreamWorktree(base, fleetDir, "fi_N", id);
  } catch (e) {
    caught = e;
  }
  /* UNCONDITIONAL. The first version wrapped these two in
   * `if (caught.name === "WorktreeEscapeError")`, so any later change that
   * refused earlier or under a different name would have left this test green
   * while checking nothing — this repository's rule 11, in the test written to
   * pin a rule-11 defect. The error's identity is asserted instead of assumed. */
  assert.ok(caught, "an escape to the root was not refused at all");
  assert.equal(
    caught.name,
    "WorktreeEscapeError",
    `refused, but not by the containment guard this test grades: ${caught.name}: ${caught.message}`,
  );
  assert.ok(
    !/\/ope(\/|$)/.test(caught.resolved || ""),
    `the refusal named a corrupted path: ${caught.resolved}`,
  );
  /* EXACT. `endsWith("nope")` held for `/private/var/nope`, a walk that never
   * reached the root. Only `/nope` proves the walk got there and kept every
   * character of the segment it judged. */
  assert.equal(
    caught.resolved,
    `${sep}nope`,
    `the refusal did not name the root-level path it judged: ${caught.resolved}`,
  );
});
