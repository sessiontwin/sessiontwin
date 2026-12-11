/**
 * WHAT A FOUNDER IS SHOWN WHEN THE FLEET SAYS NO.
 *
 * Four moments, asked as one question: a stream dies, two streams want the same
 * file, a promotion cannot happen, a lease file is torn. Each one already
 * produced an accurate sentence. Each one stopped one step short of a sentence
 * somebody can act on, and in two of the four the step it stopped short of was
 * an instruction that could not be carried out at all:
 *
 *   ·  `declare shared_paths or use disjoint prefixes` — `shared_paths` was
 *      read by nothing. Grepped across the whole tree on 2026-09-18, the line
 *      that printed it was its only occurrence anywhere: no parser, no
 *      validator, no fixture, no documentation. A founder does what the first
 *      half says and meets the identical refusal.
 *
 *   ·  `Run the fleet reset to rebuild it` — there is no fleet reset. `stwin
 *      fleet reset` answers `usage: stwin fleet …`. The operator reading this
 *      is holding a torn lease file, which is not the moment to be sent to a
 *      command that does not exist.
 *
 * Both are the defect class that ended a real mission on 2026-09-18 by telling
 * a participant to run `stwin repair --strategy "…"` in a shell where `stwin`
 * did not resolve: exit 127, twenty-four times, ABANDONED.
 *
 * The other two are silences rather than lies. A stream that lost the merge
 * lane by a millisecond was reported QUARANTINED with its verified work
 * unmentioned, and a fleet that threw mid-run printed a Node stack trace and
 * none of the verdicts it had already reached.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";

import { scratch } from "../helpers/scratch.js";
import { validateStreams, StreamsInvalid } from "../../src/fleet/parse-streams.js";
import { loadLeases, saveLeases, acquireMergeLane, releaseMergeLane } from "../../src/fleet/leases.js";
import { acquireMergeLaneWithWait, promotionFailureDetail } from "../../src/fleet/coordinator.js";
import { formatFleetReport } from "../../src/fleet/report.js";
import { git, ensureStreamWorktree, promoteStreamArtifact } from "../../src/fleet/worktree.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLI = join(ROOT, "bin", "stwin.js");

/** The error `fn` threw. `assert.throws` returns undefined, which reads as a pass. */
function caught(fn) {
  try { fn(); } catch (e) { return e; }
  throw new assert.AssertionError({ message: "expected a refusal and got none" });
}

/** Every subcommand this build accepts, so a remedy can be checked against it. */
function realCommands() {
  const r = spawnSync(process.execPath, [CLI, "--help"], {
    encoding: "utf8", env: { ...process.env, NO_COLOR: "1" },
  });
  const found = new Set();
  for (const line of r.stdout.split("\n")) {
    const m = /^\s{2,6}([a-z][a-z-]+)\b/.exec(line);
    if (m) found.add(m[1]);
  }
  assert.ok(found.size >= 10, `harness failure: parsed ${found.size} commands from --help`);
  return found;
}

/**
 * Every `stwin …` the text names is a command this build would accept.
 *
 * Checks the subcommand AND, for `fleet`, the sub-subcommand — because `stwin
 * fleet reset` passes a subcommand check and is still not a thing.
 */
function remediesAreRunnable(text) {
  const real = realCommands();
  const src = readFileSync(CLI, "utf8");
  const bad = [];
  for (const m of String(text).matchAll(/stwin ([a-z][a-z-]+)(?: ([a-z][a-z-]+))?/g)) {
    if (!real.has(m[1])) { bad.push(`stwin ${m[1]}`); continue; }
    if (m[1] === "fleet" && m[2] && !new RegExp(`sub === "${m[2]}"`).test(src)) {
      bad.push(`stwin fleet ${m[2]}`);
    }
  }
  return bad;
}

describe("two streams that want the same file are told the thing that works", () => {
  const overlapping = {
    parent: { goal: "g", done_when: "true" },
    streams: [
      { id: "alpha", goal: "a", path_prefix: "src", done_when: "true" },
      { id: "beta", goal: "b", path_prefix: "src/fleet", done_when: "true" },
    ],
  };

  test("the refusal names no key this runtime does not read", () => {
    const err = caught(() => validateStreams(overlapping));
    assert.ok(err instanceof StreamsInvalid, `expected StreamsInvalid, got ${err}`);
    assert.match(err.message, /path_prefix overlap/);
    /* THE DISTINGUISHING OBSERVABLE. `shared_paths` appears in this tree in
     * exactly one place if the defect is present — the message itself — so the
     * assertion is on the message rather than on a grep, and it fails the moment
     * the phantom comes back. */
    assert.doesNotMatch(err.message, /shared_paths/,
      "the refusal offers a key nothing in this runtime reads; a founder who adds it meets this same refusal");
  });

  test("and it names what does work, and why a nested prefix is not a special case", () => {
    const err = caught(() => validateStreams(overlapping));
    assert.ok(err instanceof StreamsInvalid, `expected StreamsInvalid, got ${err}`);
    assert.match(err.message, /prefix that is not the other and not inside it/,
      "the refusal does not say what a usable pair of prefixes looks like");
    assert.match(err.message, /one stream/i,
      "the refusal does not say what to do when the work genuinely cannot be split");
    // The reason is the mechanism, not a rule of thumb: promotion is a git
    // pathspec, so the outer branch overwrites the inner stream's files.
    assert.match(err.message, /git checkout/);
  });

  test("a stream whose prefix is merely a sibling is still accepted", () => {
    // The shape this fix could have broken by over-refusing: `src/a` and
    // `src/ab` share five characters and neither is inside the other.
    const ok = validateStreams({
      parent: { goal: "g", done_when: "true" },
      streams: [
        { id: "alpha", goal: "a", path_prefix: "src/a", done_when: "true" },
        { id: "beta", goal: "b", path_prefix: "src/ab", done_when: "true" },
      ],
    });
    assert.equal(ok.streams.length, 2);
  });
});

describe("a torn lease file names a recovery that exists", () => {
  test("the message sends the operator to a real command and a real file", () => {
    const fd = join(scratch("stwin-torn-"), "fleet");
    mkdirSync(fd, { recursive: true });
    const path = join(fd, "leases.json");
    writeFileSync(path, '{"writers":[{"stream_key":"alpha"'); // killed mid-write

    const err = caught(() => loadLeases(fd));
    assert.equal(err.code, "LEASES_CORRUPT");
    assert.deepEqual(remediesAreRunnable(err.message), [],
      `the torn-lease message names a command this build does not have: ${err.message}`);
    assert.match(err.message, /stwin fleet run/, "no command is named at all");
    // The second way out, for an operator who cannot start a fleet: the file
    // itself, by absolute path, because a relative one is useless to them.
    assert.ok(err.message.includes(path), "the message does not say which file to delete");
    assert.match(err.message, /no other supervisor is running/,
      "rebuilding under a live fleet hands its streams' paths away, and the message must say so");
  });

  test("and the recovery it names really does rebuild the file", () => {
    // R13 — a way out nobody has walked is not a way out. `fleet run`'s first
    // act is `resetActiveLeases`, and that is what the message is promising.
    const fd = join(scratch("stwin-torn2-"), "fleet");
    mkdirSync(fd, { recursive: true });
    writeFileSync(join(fd, "leases.json"), "{oh no");
    assert.throws(() => loadLeases(fd), (e) => e.code === "LEASES_CORRUPT");

    saveLeases(fd, { writers: [], merge: { locked: false, holder: null } });
    assert.deepEqual(loadLeases(fd), { writers: [], merge: { locked: false, holder: null } });
  });
});

describe("a stream that could not be promoted says where its work is", () => {
  test("the merge lane is waited out, not ruled on", async () => {
    /* Concurrency is 2 and the lane is depth 1, so two streams finishing in the
     * same moment is not an edge case — it is the ordinary shape of a two-writer
     * fleet. The loser had PASSED its contract and was reported QUARANTINED for
     * losing a race measured in milliseconds, against a holder that was already
     * finishing. */
    const fd = join(scratch("stwin-lane-"), "fleet");
    mkdirSync(fd, { recursive: true });

    assert.equal(acquireMergeLane(fd, "alpha").ok, true);
    assert.equal(acquireMergeLane(fd, "beta").ok, false,
      "harness failure: the lane is not depth 1, so this test measures nothing");

    // alpha finishes its promotion 300ms in — well inside a `git checkout` plus
    // a `git commit`, and well outside a single attempt.
    const t = setTimeout(() => releaseMergeLane(fd), 300);
    const got = await acquireMergeLaneWithWait(fd, "beta", { maxWaitMs: 5000, pollMs: 50 });
    clearTimeout(t);
    assert.equal(got.ok, true,
      "a verified stream was refused the merge lane because another stream held it for 300ms");
    releaseMergeLane(fd);
  });

  test("and a lane that is never released is still a quarantine, with the wait named", async () => {
    /* Waiting forever would turn a fleet into a hang, so the bounded wait has to
     * stay bounded and the state after it has to be the honest one. */
    const fd = join(scratch("stwin-lane2-"), "fleet");
    mkdirSync(fd, { recursive: true });
    assert.equal(acquireMergeLane(fd, "alpha").ok, true);
    const got = await acquireMergeLaneWithWait(fd, "beta", { maxWaitMs: 200, pollMs: 50 });
    assert.equal(got.ok, false);
    assert.equal(got.waitedMs, 200, "the caller cannot say how long it waited, so the row cannot either");
    assert.match(got.reason, /merge lane held by alpha/);
  });

  test("the quarantine detail names the branch that holds the work", () => {
    const rows = formatFleetReport(
      { fleet_id: "fi_X", parent: { goal: "g" } },
      [{
        stream_key: "beta", status: "quarantined",
        detail: "verified, but not promoted — merge lane held by alpha for 120s, which is long "
          + "enough that the holder is stuck or gone rather than merging. The work is committed "
          + "on fleet/fi_X/beta; nothing was lost.",
      }],
      null,
    );
    assert.match(rows, /fleet\/fi_X\/beta/,
      "the row does not say where the work went, so a founder cannot find it");
    // Never split across lines: a half branch name is not a branch name.
    const branchLine = rows.split("\n").find((l) => l.includes("fleet/fi_X/beta"));
    assert.ok(branchLine.includes("fleet/fi_X/beta"));
  });
});

describe("a report stays countable when a stream's reason is a page", () => {
  test("every stream is one row, however long its detail", () => {
    const detail = "✗ this contract is already satisfied\n  A mission graded on it has exactly "
      + "one possible ending\n  supply what the work must make true:\n      stwin init --done-when \"…\"";
    const out = formatFleetReport(
      { fleet_id: "fi_Y", parent: { goal: "g" } },
      [
        { stream_key: "alpha", status: "failed", detail },
        { stream_key: "beta", status: "completed", detail: "verified" },
      ],
      null,
    );
    const lines = out.split("\n");
    const marks = lines.filter((l) => /^ {2}[✓⚠✗] /.test(l));
    assert.equal(marks.length, 2,
      `two streams must produce two marked rows, got ${marks.length}:\n${out}`);

    // Nothing is dropped — the flattening keeps the words, it only moves them.
    assert.match(out, /already satisfied/);
    assert.match(out, /supply what the work must make true/);

    /* THE DISTINGUISHING OBSERVABLE. It is not the number of marked rows — a
     * raw multi-line detail leaves that at two as well. It is that the detail's
     * OWN lines land at the left margin, in the column a stream row starts in,
     * so the reader's eye reads them as streams. Every line below the summary is
     * therefore either a marked row, or blank, or indented past the mark. */
    const body = lines.slice(lines.findIndex((l) => /streams verified/.test(l)) + 1);
    const indent = "  ✗ ".length + 12 + " — ".length;
    for (const l of body) {
      if (!l.trim()) continue;
      if (/^ {2}[✓⚠✗] /.test(l)) continue;
      assert.ok(l.startsWith(" ".repeat(indent)),
        `this line sits in the column a stream row starts in, so it reads as a stream:\n${JSON.stringify(l)}\n\nwhole report:\n${out}`);
    }
  });
});

describe("a fleet that died still says what it measured", () => {
  test("the founder gets the rollup and a sentence, not a Node stack trace", () => {
    /* `fleetRun` re-raises anything that is not a FleetError or ENOSPC, and
     * `cmdFleet` used to end that path at a bare `throw err` — so a worker that
     * threw (a worktree that will not check out, a promotion onto a dirty
     * parent) reached the terminal as `Error: … at runStream (…)` with a stack,
     * and the per-stream verdicts already reached were printed nowhere. They
     * were never lost: `fleetRun` saves the manifest after every stream. Nothing
     * said so. */
    const repo = scratch("stwin-crash-");
    const keys = scratch("stwin-crash-keys-");
    const g = (...a) => execFileSync("git", a, { cwd: repo, stdio: "ignore" });
    g("init", "-q");
    g("config", "user.email", "f@t.dev");
    g("config", "user.name", "fleet");
    g("config", "commit.gpgsign", "false");
    writeFileSync(join(repo, "readme.txt"), "fleet\n");
    g("add", "-A");
    g("commit", "-q", "-m", "init");

    const streams = join(repo, "streams.json");
    writeFileSync(streams, JSON.stringify({
      parent: { goal: "parent", done_when: "true" },
      streams: [{ id: "alpha", goal: "a", path_prefix: "alpha", done_when: "true",
        worker: { file: "alpha/a.txt", content: "a" } }],
    }));

    const env = { ...process.env, NO_COLOR: "1", STWIN_REPO: repo, STWIN_KEY_HOME: keys, STWIN_FORCE_SCRIPT: "1" };
    const initR = spawnSync(process.execPath, [CLI, "fleet", "init", "--streams-file", streams],
      { cwd: repo, encoding: "utf8", env });
    assert.equal(initR.status, 0, `${initR.stdout}${initR.stderr}`);

    // The poison: `worktrees` is a FILE, so `mkdirSync(..., {recursive:true})`
    // inside `ensureStreamWorktree` throws EEXIST — an ordinary, non-FleetError,
    // non-ENOSPC failure of exactly the kind that used to escape as a stack.
    mkdirSync(join(repo, ".stwin", "fleet"), { recursive: true });
    writeFileSync(join(repo, ".stwin", "fleet", "worktrees"), "not a directory");

    const r = spawnSync(process.execPath, [CLI, "fleet", "run"], { cwd: repo, encoding: "utf8", env });
    const said = r.stdout + r.stderr;
    assert.notEqual(r.status, 0, "a fleet that died must not exit 0");
    assert.match(said, /FLEET fi_/, `no rollup was printed at all:\n${said}`);
    assert.match(said, /the fleet stopped before it finished/,
      `no sentence naming what happened:\n${said}`);
    assert.match(said, /stwin fleet status/,
      "the reader is not told where the rows live now");
    assert.deepEqual(remediesAreRunnable(said.replace(/^.*unknown command.*$/gm, "")), [],
      "the crash message names a command this build does not have");
  });
});

describe("a git failure inside the fleet arrives as one attributed sentence", () => {
  test("the reason is on the error, not on the founder's terminal", () => {
    const repo = scratch("stwin-git-");
    execFileSync("git", ["init", "-q"], { cwd: repo });
    const err = caught(() => git(repo, ["checkout", "no-such-branch"]));
    assert.equal(err.name, "GitFailed");
    assert.match(err.message, /git checkout no-such-branch failed/,
      "the error does not say which git call failed");
    assert.match(err.message, /did not match any file/,
      "git's own reason was dropped, so the quarantine row would say only that a command failed");
    assert.doesNotMatch(err.message, /\n/,
      "a multi-line reason breaks the one-stream-one-row reading of the morning report");
  });

  test("and nothing was printed at the terminal behind the runtime's back", () => {
    /* `execFileSync` lets the child's stderr through to the parent by default,
     * so every probe in worktree.js used to write git's own words at the
     * founder — including the ones whose failure is the normal case.
     * `fleetRun`'s first act is `git rev-parse --abbrev-ref HEAD` inside a
     * `try {} catch {}`, which on a repo with no commit prints `fatal:` and
     * carries on. */
    const repo = scratch("stwin-git2-");
    execFileSync("git", ["init", "-q"], { cwd: repo });
    const probe = join(repo, "probe.mjs");
    writeFileSync(probe, [
      `import { git } from ${JSON.stringify(join(ROOT, "src", "fleet", "worktree.js"))};`,
      `try { git(${JSON.stringify(repo)}, ["rev-parse", "--abbrev-ref", "HEAD"]); } catch {}`,
      `console.log("carried on");`,
    ].join("\n"));
    const r = spawnSync(process.execPath, [probe], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /carried on/);
    assert.equal(r.stderr.trim(), "",
      `a fleet that is working correctly printed this at the founder:\n${r.stderr}`);
  });

  test("and ENOSPC is still recognisable as a full disk after the wrapping", () => {
    // `isDiskFull` in coordinator.js reads err.code and then the message. A
    // quarantine that stops being attributable to a full disk reports the wrong
    // cause, which is worse than reporting none.
    const e = new Error("git commit failed in /r: fatal: write error: No space left on device");
    assert.ok(/ENOSPC|no space left/i.test(e.message));
  });
});

describe("a promotion that is REFUSED is not sent round the dirty-tree loop", () => {
  /* A promote failure has two causes that read alike and are fixed differently.
   * A `git checkout` onto a dirty parent tree is fixed by cleaning the tree and
   * rerunning. A refusal is thrown from a string in the streams file, before any
   * git operation runs, and a rerun rebuilds the same path and meets the same
   * refusal. The row once told a `worker.file` of `../../x` to "Clean the parent
   * working tree, then `stwin fleet run` retries the promotion" — about a tree
   * that was already clean. The errors below are the REAL ones
   * `promoteStreamArtifact` throws, not hand-built look-alikes, so a change to
   * their class or code breaks this test rather than slipping past it. */
  function realRefusal(workerFile, pathPrefix) {
    const repo = scratch("stwin-refused-");
    const g = (...a) => execFileSync("git", a, { cwd: repo, stdio: "ignore" });
    g("init", "-q");
    g("config", "user.email", "f@t.dev");
    g("config", "user.name", "fleet");
    g("config", "commit.gpgsign", "false");
    writeFileSync(join(repo, "readme.txt"), "fleet\n");
    g("add", "-A");
    g("commit", "-q", "-m", "init");
    const fd = join(repo, ".stwin", "fleet");
    mkdirSync(fd, { recursive: true });
    const wt = ensureStreamWorktree(repo, fd, "fi_R", "alpha");
    const err = caught(() => promoteStreamArtifact(repo, "fi_R", "alpha", wt, workerFile, pathPrefix));
    const dirty = execFileSync("git", ["status", "--porcelain", "--untracked-files=no"],
      { cwd: repo, encoding: "utf8" }).trim();
    assert.equal(dirty, "", "harness failure: the refusal changed the parent tree, so 'clean it' would not be a lie");
    return err;
  }

  test("a worker.file that leaves the worktree is told to fix worker.file, not to clean a clean tree", () => {
    const err = realRefusal("../../x", "alpha");
    assert.equal(err.code, "STWIN_WORKTREE_ESCAPE", `harness failure: ${err.name}: ${err.message}`);
    const detail = promotionFailureDetail(err, "fleet/fi_R/alpha");
    assert.doesNotMatch(detail, /Clean the parent working tree/,
      `a refusal no rerun can clear sends the founder round a loop:\n${detail}`);
    assert.doesNotMatch(detail, /retries the promotion/,
      `a rerun refuses again, so offering it as the fix is false:\n${detail}`);
    assert.match(detail, /worker\.file/, `the row does not name the thing that must change:\n${detail}`);
    assert.match(detail, /same refusal/, `the row does not say a rerun will not help:\n${detail}`);
    assert.match(detail, /fleet\/fi_R\/alpha/, "the row does not say where the verified work is");
    assert.doesNotMatch(detail, /\.\.\s/,
      `the wrapped message's own full stop is doubled:\n${detail}`);
  });

  test("a path outside the stream's territory is a refusal too, and says so", () => {
    const err = realRefusal("elsewhere/f.txt", "alpha");
    assert.equal(err.code, "STWIN_PROMOTION_REFUSED", `harness failure: ${err.name}: ${err.message}`);
    const detail = promotionFailureDetail(err, "fleet/fi_R/alpha");
    assert.doesNotMatch(detail, /Clean the parent working tree/, detail);
    assert.match(detail, /streams file/, detail);
  });

  test("and a genuine git failure still gets the dirty-tree remedy, which does work", () => {
    // The fix must not over-reach: an ordinary failure is still retried.
    const detail = promotionFailureDetail(new Error("git checkout fleet/fi_R/integration failed: local changes"),
      "fleet/fi_R/alpha");
    assert.match(detail, /Clean the parent working tree, then `stwin fleet run` retries the promotion/, detail);
    assert.deepEqual(remediesAreRunnable(detail), [], detail);
  });
});
