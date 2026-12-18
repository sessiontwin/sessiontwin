import { execFileSync } from "node:child_process";
// TWO CORRECT COMMITS WERE GRADED **FAILED** BECAUSE THE DISK WAS FULL.
//
// MEASURED 2026-09-03, carried as F10 in an internal production-readiness
// review (2026-09-17, §3.1, outside this repository). The
// predicate spawned, the runner hit ENOSPC, it exited non-zero having asserted
// nothing at all, and `runPredicate` read "non-zero ⇒ FAIL" and told the founder
// their correct work was wrong. CLAUDE.md records the same machine condition from
// the other side: `npm test` at 498 MB free "exited 7 with `# fail 0` and no
// named test", and the identical tree ran green minutes later at 4.6 GB.
//
// INCONCLUSIVE is already in the vocabulary and already means exactly this, so
// nothing here is a new word — it is a classification that was being made
// wrongly, one layer below the 2026-08-21 dependency-less-checkout misgrade that
// src/verify.js already documents beside it.
//
// ── THE DISCRIMINATOR, TESTED BOTH WAYS, WHICH IS THE POINT OF THIS FILE ────
//
// A predicate that genuinely fails must keep its FAIL. stdout belongs to the
// participant, so "the output mentions ENOSPC" cannot on its own be allowed to
// buy a way out of a red verdict. Two conditions must hold together:
//
//   1. an OS resource errno appears on a line that is NOT a TAP result or
//      subtest title — because `failureLine` was already caught quoting the
//      words inside test TITLES, and the titles in THIS VERY FILE contain the
//      string ENOSPC; and
//   2. the run named no failing check.
//
// Four of the seven tests below are the refusing direction (rule 13: a gate you
// have not watched refuse is not a gate), including the one that matters most —
// a genuinely failing suite that also prints an ENOSPC line still grades FAIL.
//
// THE DISTINGUISHING OBSERVABLE (rule 4): `results[0].status`, which is
// "INCONCLUSIVE" when the machine could not run the check and "FAIL" when the
// check ran and did not hold. The exit code is non-zero in every case here, so
// the exit code cannot tell them apart and only the classification can.
//
// ── AND THE SECOND DEFECT IN THE SAME FUNCTION ──────────────────────────────
//
// `grep_count` counted over `walk(join(checkout, pred.path))` with no guard.
// A `path` absent from the clean checkout threw ENOENT out of `runPredicate`,
// out of `verify()`, and was caught by src/verifiers/code-contract.js as "the
// clean checkout could not be graded" — taking the WHOLE contract to
// INCONCLUSIVE and discarding the result of every predicate that had already
// been decided. One misspelled invariant erased the verdict on the work. And a
// file it could not read was skipped by a bare `catch { continue; }`, so it
// contributed zero hits, and zero hits under `max: 0` is what compliance looks
// like. Both are now INCONCLUSIVE on that predicate alone; neither can produce
// a PASS and neither can produce a FAIL.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync, chmodSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { must } from "./helpers/spawn.js";
import { scratch } from "./helpers/scratch.js";
import { measuredAsUnprivileged } from "./helpers/unprivileged.js";

import { verify, matchResourceExhaustion, namesAFailingCheck } from "../src/verify.js";

/** A repo whose committed `probe.mjs` prints whatever the test needs and exits
 *  with whatever code the test needs — a real runner, through the real spawn
 *  path, on a real clean worktree of HEAD. */
function repoPrinting(lines, exitCode, extra = {}, links = {}) {
  const repo = scratch("stwin-starve-");
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"], ["config", "commit.gpgsign", "false"]])
    must("git", a, { cwd: repo, stdio: "ignore" });
  writeFileSync(join(repo, "probe.mjs"),
    `process.stderr.write(${JSON.stringify(lines.join("\n") + "\n")});\nprocess.exit(${exitCode});\n`);
  for (const [name, body] of Object.entries(extra)) {
    mkdirSync(join(repo, name.includes("/") ? name.replace(/\/[^/]*$/, "") : "."), { recursive: true });
    writeFileSync(join(repo, name), body);
  }
  // Committed symlinks, `name` → absolute `target`. git records the link, not
  // what it points at, so the clean checkout gets the same link.
  for (const [name, target] of Object.entries(links)) symlinkSync(target, join(repo, name));
  must("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
  must("git", ["commit", "-q", "-m", "seed"], { cwd: repo, stdio: "ignore" });
  return repo;
}

// Round 4 (src/exam.js): no base revision means no exam to lock; the scratch repo's
// HEAD, which already holds the check, is the base. The claims below are unchanged.
const headOf = (repo) => execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
const graded = (repo, preds) =>
  verify({ outcomes: preds, invariants: [] }, repo, { executor: "participant", verifier: "independent", baseRev: headOf(repo) });

// The exact shape CLAUDE.md records: exit 7, `# fail 0`, no named test, and the
// kernel's own sentence on stderr.
const ENOSPC_RUN = [
  "# tests 481",
  "# pass 481",
  "# fail 0",
  "node:internal/fs/utils:351",
  "Error: ENOSPC: no space left on device, write",
];

describe("a check the machine could not run is not a check that failed", () => {
  test("a runner killed by a full disk is INCONCLUSIVE, and the verdict says ENOSPC", () => {
    const repo = repoPrinting(ENOSPC_RUN, 7);
    const r = graded(repo, [{ id: "tests", run: "node probe.mjs" }]);

    assert.equal(r.results[0].status, "INCONCLUSIVE",
      `a predicate that could not RUN must not be graded as work that is wrong — got ${r.results[0].status}: ${r.results[0].detail}`);
    assert.equal(r.verdict, "INCONCLUSIVE");
    assert.match(r.results[0].detail, /ENOSPC/, "the founder has to be told which obstacle it was");
    assert.match(r.results[0].detail, /could not RUN the check/);
    // Never promoted, and the exit code is still on the evidence unchanged.
    assert.notEqual(r.verdict, "PASS");
    assert.equal(r.evidence[0].exitCode, 7);
  });

  test("a suite that NAMED a failing test still FAILS, full disk or not", () => {
    // THE DISCRIMINATOR, RUNNING THE OTHER WAY. This is the one that must never
    // regress: a participant whose suite really is red cannot escape by writing
    // the word ENOSPC, because a run that named a failing check measured
    // something and said what it was.
    const repo = repoPrinting([
      "not ok 3 - the rate limiter refuses the eleventh request",
      "# fail 1",
      "Error: ENOSPC: no space left on device, write",
    ], 1);
    const r = graded(repo, [{ id: "tests", run: "node probe.mjs" }]);

    assert.equal(r.results[0].status, "FAIL",
      "a run that named a failing check is a verdict on the work, whatever else the machine was doing");
    assert.equal(r.verdict, "FAIL");
    assert.match(r.results[0].detail, /rate limiter/, "and the verdict must quote the failing test, not the disk");
  });

  test("the word ENOSPC inside a PASSING test title buys nothing", () => {
    // The `failureLine` trap, one function over: this repository's own suite
    // contains the string ENOSPC in test titles, so a red run here would carry
    // `ok N - … ENOSPC …` lines. If a TAP title could be read as a machine
    // condition, this repository could never grade itself FAIL again.
    const repo = repoPrinting([
      "ok 1 - a runner killed by a full disk is INCONCLUSIVE, and the verdict says ENOSPC",
      "not ok 2 - the thing that is actually broken",
      "# fail 1",
    ], 1);
    const r = graded(repo, [{ id: "tests", run: "node probe.mjs" }]);
    assert.equal(r.results[0].status, "FAIL",
      "a test NAME is prose the mission wrote; it is not a measurement of the machine");
  });

  test("an ordinary failing command still FAILS", () => {
    // Rule 13: the gate, watched refusing on the plainest possible input.
    const repo = repoPrinting(["AssertionError: expected 3 to equal 4"], 1);
    const r = graded(repo, [{ id: "tests", run: "node probe.mjs" }]);
    assert.equal(r.results[0].status, "FAIL");
    assert.equal(r.verdict, "FAIL");
  });

  test("the two halves of the discriminator, at their own layer", () => {
    // Rule 6: the classifier is unit-tested where it lives, as well as through
    // `verify()`, because the two layers can break independently.
    assert.equal(matchResourceExhaustion("Error: ENOSPC: no space left on device, write")?.code, "ENOSPC");
    assert.equal(matchResourceExhaustion("write EDQUOT: disk quota exceeded")?.code, "EDQUOT");
    assert.equal(matchResourceExhaustion("fork: Cannot allocate memory")?.code, "ENOMEM");

    assert.equal(matchResourceExhaustion("ok 4 - ENOSPC is classified honestly"), null,
      "a TAP title is not a kernel message");
    assert.equal(matchResourceExhaustion("not ok 4 - x\nENOSPC: no space left on device"), null,
      "a named failing check outranks the machine");
    assert.equal(matchResourceExhaustion("AssertionError: expected 3 to equal 4"), null);
    assert.equal(matchResourceExhaustion(""), null, "an empty run is not a full disk");

    // Deliberately NOT reached, and said out loud so nobody assumes otherwise:
    // a leaked file descriptor is the work's own defect, and V8's heap ceiling
    // is reachable by writing a loop. Both keep their honest FAIL.
    assert.equal(matchResourceExhaustion("Error: EMFILE: too many open files"), null);
    assert.equal(matchResourceExhaustion("FATAL ERROR: JavaScript heap out of memory"), null);

    assert.match(namesAFailingCheck("not ok 12 - a thing"), /not ok 12/);
    assert.match(namesAFailingCheck("FAILED tests/test_x.py::test_y"), /FAILED/);
    assert.match(namesAFailingCheck("    --- FAIL: TestThing (0.00s)"), /--- FAIL/);
    assert.equal(namesAFailingCheck("# fail 0"), null, "zero failures is not a named failure");
    assert.match(namesAFailingCheck("# fail 3"), /fail 3/);
    assert.equal(namesAFailingCheck("everything was fine"), null);
  });

  // ── grep_count: the second defect in the same function ──────────────────────

  test("a grep_count over a path that is not in the checkout does not erase the whole verdict", () => {
    // Before: `walk` threw ENOENT, `verify()` threw, and the caller recorded
    // "the clean checkout could not be graded" — so `tests`, which had already
    // been decided, vanished along with it. The observable is `results.length`.
    const repo = repoPrinting(["fine"], 0);
    const r = verify({
      outcomes: [{ id: "tests", run: "node probe.mjs" }],
      invariants: [{ id: "no-marker", assert: "grep_count", path: "vendor", pattern: "BROKEN", max: 0 }],
    }, repo, { executor: "participant", verifier: "independent", baseRev: headOf(repo) });

    assert.equal(r.results.length, 2, "both predicates must still be reported, not thrown away together");
    const inv = r.results.find((x) => x.id === "no-marker");
    assert.equal(inv.status, "INCONCLUSIVE",
      "an unwalked tree has zero matches, and zero matches is what compliance looks like — so it must not be graded at all");
    assert.match(inv.detail, /could not be read/);
    assert.equal(r.results.find((x) => x.id === "tests").status, "PASS",
      "the predicate that WAS decided keeps its verdict");
    assert.equal(r.verdict, "INCONCLUSIVE");
  });

  test("a grep_count over a path that IS there still counts", () => {
    // Rule 13 again: the same predicate, watched producing a real PASS and a
    // real FAIL, so the INCONCLUSIVE above is a classification and not a mute.
    const repo = repoPrinting(["fine"], 0, { "vendor/keep.txt": "clean\n" });
    const clean = verify({ outcomes: [], invariants: [{ id: "no-marker", assert: "grep_count", path: "vendor", pattern: "BROKEN", max: 0 }] },
      repo, { executor: "participant", verifier: "independent" });
    assert.equal(clean.results[0].status, "PASS");

    const dirty = repoPrinting(["fine"], 0, { "vendor/keep.txt": "BROKEN\n" });
    const r = verify({ outcomes: [], invariants: [{ id: "no-marker", assert: "grep_count", path: "vendor", pattern: "BROKEN", max: 0 }] },
      dirty, { executor: "participant", verifier: "independent" });
    assert.equal(r.results[0].status, "FAIL");
    assert.equal(r.verdict, "FAIL");
  });

  test("a file grep_count could not read is not a file that is clean", (t) => {
    // As root the premise (an unreadable file) cannot exist in this process, so
    // the test runs as an unprivileged uid (test/helpers/unprivileged.js)
    // instead of NOT_MEASURED. The stand-down below stays for any other uid that reads a 0000 file.
    if (measuredAsUnprivileged("a file grep_count could not read is not a file that is clean", import.meta.url)) return;
    // The `catch { continue; }` half. A file that cannot be read contributes no
    // matches, and no matches under `max: 0` is indistinguishable from
    // compliance — the check does not fail, it ceases to exist over exactly the
    // bytes nobody could look at.
    //
    // HOW THE UNREADABLE FILE GETS INTO THE GRADED CHECKOUT, AND HOW IT USED TO.
    // `verify()` never reads the working tree: it grades a fresh
    // `git worktree add --detach <tmp> HEAD` (src/verify.js `cleanCheckout`),
    // and git writes that checkout's files 0644 from the index, which records
    // no read bits at all — so a `chmod 000` in `repo` never reaches the file
    // counted (measured 2026-09-27, uid 501: the premise was never built and
    // the verdict was a FAIL). The 2026-09-27 repair reached into the checkout
    // through the repository's own `.git/hooks/post-checkout`. That hook was
    // the verifier running a program the repository named, and it is closed
    // (test/attack/the-verifier-runs-no-program-the-repository-names.test.js):
    // `cleanCheckout` runs git with `core.hooksPath=/dev/null`, the hook never
    // fires, and this test would have gone NOT_MEASURED forever.
    //
    // The honest hand is committed content. The predicate's own `path`,
    // `vendor`, is COMMITTED as a symlink to an absolute directory outside the
    // repository. `walk()` refuses to follow links BENEATH the root it is
    // given, but the root itself is opened by the OS, which follows it — so
    // `grep_count` counts `outside/locked.txt` through the graded checkout's
    // own `vendor` entry, and that one inode is the file this test locks. The
    // first assertion MEASURES that reach rather than assuming it: if
    // root-following ever goes, the readable-and-marked file stops producing a
    // FAIL and this test goes red at its precondition, never green for another
    // reason.
    //
    // SKIPPED UNDER uid 0, WITH THE REASON NAMED RATHER THAN PASSING QUIETLY.
    // A mode-000 file is the only portable way to make `readFileSync` throw on
    // a regular file, and root reads it anyway — so on a root CI box this
    // test's premise does not exist. Asserting anyway would make it pass
    // hardest when it was measuring nothing, which is rule 4's own example. The
    // branch is therefore UNVERIFIED on uid 0 and verified everywhere else; it
    // can only ever produce INCONCLUSIVE, never a PASS and never a FAIL.
    const outside = scratch("stwin-outside-vendor-");
    const locked = join(outside, "locked.txt");
    writeFileSync(locked, "BROKEN\n");
    const repo = repoPrinting(["fine"], 0, {}, { vendor: outside });
    const inv = { id: "no-marker", assert: "grep_count", path: "vendor", pattern: "BROKEN", max: 0 };

    // The premise, measured first: while the file IS readable the marker is
    // found through the committed link and this is a real FAIL. Without this
    // the test below could go green because the verifier never reached the
    // file at all.
    assert.equal(verify({ outcomes: [], invariants: [inv] }, repo, { executor: "p", verifier: "v" }).results[0].status,
      "FAIL", "precondition: the marked file, reached through the committed `vendor` link, must FAIL while readable");

    chmodSync(locked, 0o000);
    t.after(() => chmodSync(locked, 0o644));
    let observed = "unreadable";
    try { readFileSync(locked, "utf8"); observed = "still readable after chmod 000"; } catch { /* the premise holds */ }
    if (observed !== "unreadable") {
      t.skip(`NOT_MEASURED — the locked file was ${observed} (uid ${typeof process.getuid === "function" ? process.getuid() : "?"}), so the unreadable branch has no premise on this machine`);
      return;
    }

    const r = verify({ outcomes: [], invariants: [inv] }, repo, { executor: "p", verifier: "v" });
    assert.equal(r.results[0].status, "INCONCLUSIVE",
      `a file nobody could look at must not be counted as a file with nothing in it — got ${r.results[0].status}: ${r.results[0].detail}`);
    assert.match(r.results[0].detail, /could not be read/);
    assert.match(r.results[0].detail, /locked\.txt/, "the founder has to be told WHICH file could not be read");
  });
});
