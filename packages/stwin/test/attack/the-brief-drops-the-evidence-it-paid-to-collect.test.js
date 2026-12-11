// A participant was told WHICH check failed and never WHY.
//
// The chain was already complete and paid for:
//
//     verify.js      captures the last 12 lines of stdout+stderr on every
//                    non-PASS  →  result.output
//     verdictEvent   persists the whole result object into the ledger
//     state.js       folds it, unread, into s.verdicts
//     brief.js       printed `detail` and DROPPED `output`
//
// So the brief said `not ok 3 - parser handles empty input` and stopped. Not
// the assertion, not the expected value, not the stack. The participant's only
// route back to them was to re-run the suite — a `shell.run` the policy may
// refuse — and it had twelve launches to spend guessing.
//
// Discarded at the last step of a chain that had already collected it, which is
// the same defect as `queue_waiting` on the cloud plane: the evidence was never
// missing, nothing asked for it.
//
// THE DISTINGUISHING OBSERVABLE (rule 4):
//
//     broken    the brief names the failing outcome and no output
//     healthy   the brief carries the tail the command actually printed
//
// Second defect, same six lines: INCONCLUSIVE printed as four spaces, which is
// the mark for "not attempted yet". "I could not grade this" and "I have not
// got to this" demand different actions and read identically. A third: the
// CONTRACT tells the participant "commit, or it did not happen" and the
// SUPERVISED brief carried no HEAD, so the one instruction that decides whether
// its work counts was unanswerable on the unattended path.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { compileBrief, outputBlock } from "../../src/brief.js";
import { Supervisor, repoUnderstandingOf } from "../../src/supervise.js";

const STACK = [
  "  parser.test.js:41",
  "  AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:",
  "  + actual - expected",
  "  + []",
  "  - [ 'a' ]",
].join("\n");

/** A ledger with one graded outcome, verdict supplied by the caller. */
const ledger = (verdict) => [
  { seq: 1, type: "MissionCreated", ts: new Date(0).toISOString(), payload: {
    id: "mi_E", goal: "make the parser handle empty input",
    contract: { outcomes: [{ id: "tests", run: "npm test" }], invariants: [], maxRepairs: 3 },
    policy: { defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [] },
    constraints: [],
  } },
  { seq: 2, type: "VerificationVerdict", ts: new Date(1).toISOString(), payload: {
    verdict: verdict.status, verifier: "independent-verifier", results: [verdict],
  } },
];

describe("the brief carries what the command printed", () => {
  test("a FAIL reaches the participant with the failure output, not just its name", () => {
    const brief = compileBrief(ledger({
      id: "tests", status: "FAIL", judged: "deterministic",
      detail: "not ok 3 - parser handles empty input",
      output: STACK,
    }));

    assert.match(brief, /\[FAIL\] tests: npm test/);
    assert.match(brief, /not ok 3 - parser handles empty input/, "the diagnosis stays");
    // The half that was missing: the assertion, the actual and the expected.
    assert.match(brief, /AssertionError/);
    assert.match(brief, /\+ actual - expected/);
    assert.match(brief, /- \[ 'a' \]/);
    assert.match(brief, /WHAT IT PRINTED/);
  });

  test("a PASS does not spend the brief on output nobody needs", () => {
    const brief = compileBrief(ledger({
      id: "tests", status: "PASS", judged: "deterministic",
      detail: "npm test", output: "# pass 1091",
    }));
    assert.match(brief, /\[PASS\] tests: npm test/);
    assert.doesNotMatch(brief, /WHAT IT PRINTED/);
    assert.doesNotMatch(brief, /# pass 1091/);
  });

  test("'could not grade' and 'not attempted yet' are not the same mark", () => {
    const inconclusive = compileBrief(ledger({
      id: "tests", status: "INCONCLUSIVE", judged: "deterministic",
      detail: "cannot grade — npm test could not resolve 'left-pad', and the clean checkout has no installed dependencies",
      output: "Error: Cannot find module 'left-pad'",
    }));
    // Ungraded: the same contract with no verdict at all.
    const ungraded = compileBrief([ledger({ id: "x", status: "PASS" })[0]]);

    assert.match(inconclusive, /\[\?\?\?\?\] tests/, "an ungradeable check must be visibly ungradeable");
    assert.match(inconclusive, /could not resolve 'left-pad'/, "the reason is the actionable part");
    assert.match(inconclusive, /Cannot find module/);
    assert.match(ungraded, /\[ {4}\] tests/, "an unattempted check keeps the blank mark");
    assert.doesNotMatch(ungraded, /\?\?\?\?/);
  });

  test("output is bounded, and says so instead of trailing off", () => {
    const many = Array.from({ length: 40 }, (_, i) => `line ${i}`).join("\n");
    const lines = outputBlock({ status: "FAIL", output: many });
    assert.ok(lines.length <= 14, `brief must not absorb 40 lines, got ${lines.length}`);
    assert.ok(lines.some((l) => /…28 earlier line\(s\) not shown/.test(l)), "truncation is stated");
    assert.ok(lines.some((l) => l.includes("line 39")), "the tail is what is kept");
    assert.ok(!lines.some((l) => l.includes("line 0")), "the head is what is dropped");

    const wide = outputBlock({ status: "FAIL", output: "x".repeat(500) });
    assert.ok(wide.every((l) => l.length < 200), "one runaway line cannot flood the brief");
  });

  test("nothing measured prints nothing — an empty block is not an empty section", () => {
    assert.deepEqual(outputBlock(null), []);
    assert.deepEqual(outputBlock({ status: "FAIL" }), []);
    assert.deepEqual(outputBlock({ status: "FAIL", output: "  \n \n" }), []);
  });
});

describe("the supervised brief answers 'commit, or it did not happen'", () => {
  const repos = [];
  const scratch = (init = true) => {
    const dir = mkdtempSync(join(tmpdir(), "stwin-brief-git-"));
    repos.push(dir);
    if (init) {
      const git = (...a) => execFileSync("git", a, { cwd: dir, stdio: "ignore" });
      git("init", "-q");
      git("config", "user.email", "t@t");
      git("config", "user.name", "t");
      writeFileSync(join(dir, "a.txt"), "one\n");
      git("add", ".");
      git("commit", "-qm", "first");
    }
    return dir;
  };
  // gitLine() reads the repo and nothing else; the log stub only has to satisfy
  // the constructor's fencing-token wrapper.
  const sup = (repo) => new Supervisor({ log: { read: () => [], append: () => {} }, repo });

  test.after(() => repos.forEach((d) => rmSync(d, { recursive: true, force: true })));

  test("a clean tree says so", () => {
    const line = sup(scratch()).gitLine();
    assert.match(line, /^HEAD [0-9a-f]{7,} — working tree clean$/);
  });

  test("uncommitted work is named as invisible to the verifier", () => {
    const dir = scratch();
    writeFileSync(join(dir, "b.txt"), "two\n");
    const line = sup(dir).gitLine();
    assert.match(line, /1 uncommitted change\(s\)/);
    assert.match(line, /the verifier will not see them/);
  });

  test("it reaches the compiled brief, not just the accessor", () => {
    const dir = scratch();
    writeFileSync(join(dir, "c.txt"), "three\n");
    const s = sup(dir);
    const brief = compileBrief(ledger({ id: "tests", status: "FAIL", detail: "d" }), { git: s.gitLine() });
    assert.match(brief, /uncommitted change\(s\)/);
  });

  test("no git, no HEAD, no crash — a brief never fails for want of a git line", () => {
    assert.equal(sup(scratch(false)).gitLine(), null);
    assert.doesNotThrow(() => compileBrief(ledger({ id: "tests", status: "FAIL", detail: "d" }), { git: undefined }));
  });

  // The ledger says what was DECIDED. Nothing said what was WRITTEN, so a
  // successor could not tell its own prior work from the repo it inherited.
  describe("and says what the launches before it wrote", () => {
    const git = (dir, ...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });

    test("ranks committed churn since the base revision, and totals it", () => {
      const dir = scratch();
      const base = git(dir, "rev-parse", "HEAD").trim();
      writeFileSync(join(dir, "big.js"), Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n") + "\n");
      writeFileSync(join(dir, "small.js"), "one\n");
      git(dir, "add", ".");
      git(dir, "commit", "-qm", "work");

      const c = sup(dir).changedSinceBase(base);
      assert.equal(c.total.files, 2);
      assert.equal(c.total.added, 31);
      assert.equal(c.files[0].path, "big.js", "the biggest change is listed first");
      assert.equal(c.files[0].added, 30);
      assert.equal(c.files[1].path, "small.js");
      assert.equal(c.truncated, 0);
      assert.equal(c.baseRev, base.slice(0, 7));
    });

    test("uncommitted work is absent — the verifier cannot see it either", () => {
      const dir = scratch();
      const base = git(dir, "rev-parse", "HEAD").trim();
      writeFileSync(join(dir, "ghost.js"), "not committed\n");
      assert.equal(sup(dir).changedSinceBase(base), null, "nothing committed, nothing to report");
    });

    test("a long mission is bounded and says how much it cut", () => {
      const dir = scratch();
      const base = git(dir, "rev-parse", "HEAD").trim();
      for (let i = 0; i < 14; i++) writeFileSync(join(dir, `f${i}.js`), `${i}\n`);
      git(dir, "add", ".");
      git(dir, "commit", "-qm", "many");

      const c = sup(dir).changedSinceBase(base, 10);
      assert.equal(c.total.files, 14);
      assert.equal(c.files.length, 10);
      assert.equal(c.truncated, 4);
    });

    test("no base revision and a bad revision both cost the brief nothing", () => {
      const dir = scratch();
      assert.equal(sup(dir).changedSinceBase(null), null);
      assert.equal(sup(dir).changedSinceBase("not-a-real-rev"), null);
    });

    test("it reaches the compiled brief", () => {
      const brief = compileBrief(ledger({ id: "tests", status: "FAIL", detail: "d" }), {
        changed: {
          baseRev: "abc1234",
          files: [{ path: "src/parser.js", added: 90, removed: 4 }],
          truncated: 2,
          total: { files: 3, added: 92, removed: 4 },
        },
      });
      assert.match(brief, /since this mission began \(abc1234\.\.HEAD\): 3 file\(s\), \+92 −4/);
      assert.match(brief, /src\/parser\.js {2}\+90 −4/);
      assert.match(brief, /\(\+2 more file\(s\)\)/);
    });

    test("a mission that has written nothing does not get an empty section", () => {
      const brief = compileBrief(ledger({ id: "tests", status: "FAIL", detail: "d" }), { changed: undefined });
      assert.doesNotMatch(brief, /since this mission began/);
    });
  });

  describe("repository observation reaches the brief or stays absent", () => {
    test("observed lines appear under REPOSITORY", () => {
      const brief = compileBrief(ledger({ id: "tests", status: "FAIL", detail: "d" }), {
        understanding: { lines: ["- Repository — acme/app", "- Language — JavaScript"], source: "claim" },
      });
      assert.match(brief, /## REPOSITORY/);
      assert.match(brief, /acme\/app/);
      assert.match(brief, /JavaScript/);
    });

    test("an unread observation does not invent a repository section", () => {
      const brief = compileBrief(ledger({ id: "tests", status: "FAIL", detail: "d" }));
      assert.doesNotMatch(brief, /## REPOSITORY/);
      assert.equal(repoUnderstandingOf("/no/such/repo"), undefined);
    });

    test("writeBrief reads the stamp on disk — compileBrief alone is not the wire", () => {
      const dir = scratch();
      mkdirSync(join(dir, ".stwin"), { recursive: true });
      writeFileSync(join(dir, ".stwin", "repo-understanding.json"), `${JSON.stringify({
        lines: ["- Language — JavaScript"],
        source: "claim",
      })}\n`);
      const s = new Supervisor({
        log: { read: () => ledger({ id: "tests", status: "FAIL", detail: "d" }), append: () => {} },
        repo: dir,
      });
      const { text } = s.writeBrief();
      assert.match(text, /## REPOSITORY/);
      assert.match(text, /JavaScript/);
    });
  });
});
