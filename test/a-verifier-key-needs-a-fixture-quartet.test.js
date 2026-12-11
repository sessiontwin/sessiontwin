/**
 * T22 — THE VERIFIER VOCABULARY IS PROVABLE, SO IT CAN BE WIDENED SAFELY.
 *
 * `done-when-drift.test.js` proves the 14 `DONE_WHEN_VERIFIERS` keys agree,
 * key for key, across `morning/lib/done-when.js`, `base44/shared/
 * done-when-vocabulary.js` and the Edge copy. Agreement is not the same claim
 * as correctness: three tables can agree on a verifier that is wrong in
 * exactly the same way three times. `base44/shared/done-when-vocabulary.js`'s
 * own header records the measured finding that outranks the wiring — against
 * `sessiontwin` today, every accepted verifier fails the false-before/
 * true-after test, for two different, real reasons (suite hermeticity from a
 * fleet worktree, and `proof-note` grepping a token that lives only in an
 * uncommitted working copy).
 *
 * This file does not re-run that finding against the live repository — the
 * fixtures below are small, disposable directories, not `sessiontwin` itself,
 * which is exactly what makes them provable regardless of which worktree this
 * suite runs from. For each vocabulary key with a fixture quartet under
 * `verifier-fixtures/<key>/`, it spawns the verifier's REAL command — the
 * exact string in `DONE_WHEN_VERIFIERS`, not a paraphrase of it — with that
 * fixture directory as `cwd`, exactly the way `morning/lib/done-when.js`'s own
 * header says the machine runs it (`spawnSync(s, {shell: true})`):
 *
 *   pass/         a repo shape where the verifier MUST return PASS (exit 0)
 *   fail/         a repo shape where the verifier MUST return FAIL (exit != 0)
 *   adversarial/  an input that makes the verifier STOP BEING A CHECK — passes
 *                 without having checked anything (rule 11's `[].every` shape)
 *   false-pass/   a repo engineered to satisfy the check while the mission is
 *                 NOT done. The suite asserts this fixture does NOT pass. When
 *                 a verifier passes it anyway, that is recorded as a KNOWN
 *                 HOLE below — named, visible, in this file — never silently
 *                 allowed to read as a clean assertion.
 *
 * SCOPE, DELIBERATELY SMALL. Fourteen keys exist; six have fixture quartets
 * today — `proof-note` (the one verifier that grades an artifact rather than
 * running a suite, and therefore the closest prior art for every future
 * non-code verifier), `node-test` (the cheapest suite-runner to fixture: a
 * single subprocess, no package manager, no lockfile, no network), three more
 * added 2026-08-30 — `make-test`, `unittest`, `npm-test` — chosen from the
 * twelve then-`EXPECTED_MISSING` keys by measuring, not assuming, which
 * runners this machine actually has with no install and no network:
 * `python3 -m pytest --version` reports "No module named pytest" (pytest
 * itself was never installed — `pytest` stays a NAMED gap, not a fixtured
 * key, because fixturing an absent tool would pass or fail on facts about
 * this machine rather than the check, which is exactly the class of defect
 * `every-import-resolves.test.js`'s header already scarred this repo over:
 * a result that means something different on a different machine); `cargo`,
 * `go`, `dotnet`, `mvn`, `gradle`, `yarn`, `pnpm` are all absent from `PATH`
 * (`command -v` returns nothing) and stay NAMED gaps for the same reason.
 * `make` (GNU Make 3.81) and `python3`'s stdlib `unittest` are present with
 * no install; `npm` is present via the repo's own toolchain. `npm-build` was
 * left a NAMED gap on 2026-08-30 for cost only (~1.45s/4 spawns, the highest
 * of the four then-available candidates) — not for lack of a reason to cover
 * it, and it is the sixth, added 2026-08-31: npm is on PATH the same way it
 * is for `npm-test`, so absence-of-toolchain was never the reason, and the
 * cost that excluded it is still paid below, deliberately. The remaining
 * seven are enumerated as NAMED, listed gaps below — never a silent skip.
 * `EXPECTED_MISSING` is compared against reality every run: if the vocabulary
 * widens with a 15th key, or a key gains fixtures without this file being
 * told, the coverage test goes red rather than quietly drifting. That is the
 * fourth binding this file adds to the three `done-when-drift.test.js` already
 * holds: after this, a new `DONE_WHEN_VERIFIERS` key cannot land with a green
 * suite unless it is either fixtured here or named here as not yet fixtured.
 *
 * COST. Every fixture here is a single subprocess with no filesystem writes
 * beyond what git already tracks, no network, no package manager. Measured on
 * this machine, quiet, one run (2026-08-30, `node --test
 * test/a-verifier-key-needs-a-fixture-quartet.test.js` alone): the
 * `proof-note` describe block (four `grep -q` subprocesses via a shell) ran in
 * ~24ms combined; the `node-test` describe block (four `node --test`
 * subprocess spawns) ran in ~255ms combined. The three added 2026-08-30, each
 * measured as four bare shell spawns outside this harness before being wired
 * in (`time` around a four-iteration loop, quiet, one run): `make-test`
 * (`make test`) ~108ms combined, the cheapest of all five covered keys;
 * `unittest` (`python3 -m unittest discover -s tests -t . -q`) ~453ms
 * combined — a Python interpreter start costs more than Node's; `npm-test`
 * (`npm test`) ~844ms combined — npm's own script-resolution overhead on top
 * of a Node start. `npm-build` (`npm run build`), added 2026-08-31, measured
 * ~463ms combined for its own four spawns (bare shell loop, quiet, one run,
 * 2026-08-31) — cheaper in practice than the ~1.45s figure that excluded it
 * on 2026-08-30 (that number came from a four-*candidate* comparison pass,
 * not this fixture set's own later, narrower measurement; the discrepancy is
 * recorded here rather than quietly overwritten). Still a single subprocess
 * per fixture, no install, no network, and the cost this file previously
 * chose to defer is paid here rather than deferred again. A fixture that ever
 * needs `npm install` or a network fetch does not belong here — it will be
 * the first thing disabled under load, and a disabled fixture is a silent gap
 * wearing this file's name.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync, readFileSync, statSync, rmSync,
  mkdtempSync, mkdirSync, copyFileSync, readdirSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

import { DONE_WHEN_VERIFIERS } from "../base44/shared/done-when-vocabulary.js";

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURES_ROOT = join(here, "verifier-fixtures");
const QUARTET = ["pass", "fail", "adversarial", "false-pass"];

/** True only when all four fixture directories exist for this key. */
function quartetPresent(key) {
  const dir = join(FIXTURES_ROOT, key);
  if (!existsSync(dir)) return false;
  return QUARTET.every((q) => {
    const p = join(dir, q);
    return existsSync(p) && statSync(p).isDirectory();
  });
}

/** Every key the vocabulary carries TODAY — read live, not hand-copied, so a
 * widened vocabulary is picked up here automatically rather than silently. */
const ALL_KEYS = Object.keys(DONE_WHEN_VERIFIERS);
const COVERED = ALL_KEYS.filter(quartetPresent);
const MISSING = ALL_KEYS.filter((k) => !quartetPresent(k));

/**
 * The gap this file has NOT yet closed, named explicitly. A key appearing
 * here with no comment attached is not an option — every entry says why it is
 * still open, so the list reads as a to-do, not a shrug.
 */
const EXPECTED_MISSING = new Set([
  // yarn / pnpm: no binary on PATH (`command -v yarn` / `command -v pnpm`
  // return nothing on this machine, checked 2026-08-30) — fixturing an
  // absent tool would test this machine, not the check.
  "yarn-test", "pnpm-test",
  // pytest: python3 is present but the pytest package is not
  // (`python3 -m pytest --version` → "No module named pytest").
  "pytest",
  // cargo / go / dotnet / mvn / gradle: no binary on PATH, checked 2026-08-30.
  "cargo-test", "go-test", "dotnet-test", "mvn-test", "gradle-test",
  // dept-*: each runs one generated department grader. Their evidence is the generator round trip
  // (test/a-department-generated-into-a-repo-it-cannot-bind-is-refused.test.js: red with no artifact,
  // still red on the negative control, green on a compliant delivery, for every role), not a quartet here.
  "dept-marketing", "dept-content", "dept-sales", "dept-product", "dept-research", "dept-design", "dept-growth", "dept-analytics", "dept-finance", "dept-cs", "dept-legal", "dept-operations", "dept-people", "dept-founder-brand", "dept-ceo",
]);
const EXPECTED_COVERED = new Set(["proof-note", "node-test", "make-test", "unittest", "npm-test", "npm-build"]);

/**
 * Known, named holes: a verifier whose `false-pass/` fixture PASSES the check
 * anyway. Recording a key here is not permission to stop looking at it — it is
 * the opposite of the `ACCEPTED` map in `no-fabricated-metrics.test.js` (which
 * exempts files from a rule). This map exempts nothing: `pass/`, `fail/` and
 * `adversarial/` are still fully enforced below for every covered key. It only
 * states, out loud, a fact this suite could not otherwise assert without
 * lying — "the false-pass fixture did not pass" would be false.
 */
const KNOWN_HOLES = new Map([
  ["proof-note",
    "`grep -q` matches on substring presence alone. A fabricated line — the "
    + "token typed by hand, no ledger id, no timestamp cross-referenced "
    + "against a real supabase run, nothing — satisfies it exactly as well as "
    + "a genuine D1/LIVE proof. The check can tell absent from present; it "
    + "cannot tell forged from real."],
  ["node-test",
    "`assert.ok(true)` is a legal, passing test. `node --test` counts it the "
    + "same as an assertion that actually exercises the mission's deliverable, "
    + "because the worker being graded is also the worker who writes the gate."],
  ["make-test",
    "A `test` target whose recipe is `@true` (or any command that always "
    + "exits 0) runs cleanly and reports the same PASS as a target that "
    + "actually checked something. `make` has no concept of an assertion — "
    + "it only has a process exit code — so the same hole named for "
    + "`node-test` generalises here without needing a special case."],
  ["unittest",
    "`self.assertTrue(True)` is a legal, passing test, exactly as "
    + "`assert.ok(true)` is for `node-test`. `python3 -m unittest discover` "
    + "counts it the same as an assertion that actually exercises the "
    + "mission's deliverable — the same structural hole, a second runtime."],
  ["npm-test",
    "`\"test\": \"echo tests passed\"` is a legal npm script that always "
    + "exits 0 and never touches the deliverable. `npm test` only checks the "
    + "child process's exit code, same as `make-test`, same structural hole "
    + "as `node-test`, a third runtime."],
  ["npm-build",
    "A build script that checks whether its output artifact already exists "
    + "and, if so, reports success without regenerating it — a 'cached build "
    + "that never ran'. `build-out/output.txt` is committed stale, from a state "
    + "the current (regressed) deliverable no longer produces; `npm run "
    + "build` never re-examines the deliverable at all. This is a DIFFERENT "
    + "hole than the other four verifiers' opaque-delegated-string shape "
    + "(`echo`, `@true`, `\"\"`) — it is specific to build tools, whose whole "
    + "job is to be skippable when nothing changed, and `npm run build`'s "
    + "only signal (the child process's exit code) cannot distinguish "
    + "'skipped because current' from 'skipped because the check never "
    + "looked'."],
]);

/**
 * Actually run the verifier's command — the live string, not a copy of it.
 *
 * This file itself runs under `node --test`, which marks its own child
 * processes with `NODE_TEST_CONTEXT` so a test file that re-invokes itself
 * cannot recurse forever. `spawnSync` inherits the parent's env by default, so
 * a `node --test` fixture spawned from in here would inherit that marker and
 * silently skip its own run — exit 0, zero output, having checked nothing.
 * That is exactly rule 11's shape, but it would be an artifact of THIS
 * harness nesting inside itself, not of the real machine: `morning`'s own
 * `spawnSync(s, {shell: true})` is never nested inside a `node --test`
 * process. So the marker is stripped here, deliberately, to make the fixture
 * run exactly as it would on the machine that actually executes it.
 *
 * `PYTHONDONTWRITEBYTECODE=1` is SET (not merely inherited) for the same
 * reason `stwin/src/command.js`'s `scrubVerifierEnv` sets it for every
 * `done_when` verifier stwin actually spawns: `unittest`'s fixture quartet
 * (`verifier-fixtures/unittest/{pass,fail,adversarial,false-pass}/`) lives
 * inside this TRACKED tree, not a scratch copy — `sessiontwin/test/` has no
 * `test/helpers/scratch.js` equivalent to run it from instead. Every fresh
 * `git checkout` stamps `tests/*.py` with the checkout's own mtime, which is
 * newer than the mtime CPython embedded in the *committed* `__pycache__/
 * *.pyc` the last time someone ran this file, so `python3 -m unittest
 * discover` recompiles and overwrites those seven committed files on THE
 * FIRST RUN AFTER EVERY CHECKOUT — measured 2026-09-18, `git status --short`
 * dirty on seven `.pyc` paths after nothing but `npm test`. A suite that
 * rewrites its own committed evidence on every run is a `git status` nobody
 * can trust, which is worse than the ~450ms this file already pays per
 * `unittest` invocation to start a Python interpreter. Setting the flag here
 * costs nothing (it does not change import behaviour, exit codes or output —
 * only whether `.pyc` files get written) and is proven not to change any
 * assertion's outcome by every existing `it()` in the `unittest` describe
 * block below, all still green with it set. See "the unittest fixtures do not
 * dirty their own tracked bytecode cache" for the mutation-proof guard.
 *
 * `hostPin` exists for that guard alone: it lets a probe pin WHERE this host's
 * interpreter would put bytecode (see `PYTHONPYCACHEPREFIX` below) so the
 * measurement means the same thing on every machine. It is spread BEFORE the
 * fix, so no pin can switch `PYTHONDONTWRITEBYTECODE` back off.
 */
function runVerifier(command, cwd, hostPin = {}) {
  const env = { ...process.env, ...hostPin, PYTHONDONTWRITEBYTECODE: "1" };
  delete env.NODE_TEST_CONTEXT;
  const res = spawnSync(command, {
    cwd,
    shell: true,
    encoding: "utf8",
    timeout: 15_000,
    env,
  });
  return {
    status: res.status,
    stdout: res.stdout || "",
    stderr: res.stderr || "",
    signal: res.signal,
    error: res.error,
  };
}

function dump(r) {
  return `status=${r.status} signal=${r.signal ?? "none"}\n--- stdout ---\n${r.stdout}\n--- stderr ---\n${r.stderr}`;
}

/**
 * The false-pass assertion, shared by every covered key. Default posture: the
 * verifier must NOT pass a fixture engineered to look done while it is not. A
 * pass is only acceptable when this file says so, by name, in KNOWN_HOLES —
 * and the reverse direction is checked too, so a hole that gets closed cannot
 * sit here forever mislabelled as still open.
 */
function assertFalsePass(key, result) {
  const holeReason = KNOWN_HOLES.get(key);
  if (result.status === 0) {
    assert.ok(
      holeReason,
      `${key}'s false-pass/ fixture PASSED (exit 0) and is not named in `
      + `KNOWN_HOLES — that is a silent hole, not a visible one.\n${dump(result)}`,
    );
  } else {
    assert.ok(
      !holeReason,
      `${key} is recorded in KNOWN_HOLES ("${holeReason}") as unable to catch `
      + `its false-pass fixture, but it just DID catch it (exit ${result.status}). `
      + "Remove the stale entry — this is good news, and hiding it as a "
      + `limitation would be a lie in the other direction.\n${dump(result)}`,
    );
  }
}

describe("the verifier vocabulary's coverage is provable, not assumed", () => {
  it("every vocabulary key is covered by fixtures or is a NAMED, listed gap — never silently absent", () => {
    console.log(`  covered:       ${COVERED.join(", ") || "(none)"}`);
    console.log(`  named-missing: ${MISSING.join(", ") || "(none)"}`);

    assert.ok(ALL_KEYS.length >= 14, `expected at least the 14 known keys, saw ${ALL_KEYS.length}`);
    assert.deepEqual(
      [...COVERED, ...MISSING].sort(),
      [...ALL_KEYS].sort(),
      "every DONE_WHEN_VERIFIERS key must land in exactly one of COVERED or MISSING",
    );
    assert.deepEqual(
      new Set(MISSING), EXPECTED_MISSING,
      "the missing-key set drifted from what this file expects. Either a key "
      + "gained a fixture quartet (move it from EXPECTED_MISSING to "
      + "EXPECTED_COVERED and add its own describe block below) or the "
      + "vocabulary widened with a key this file has never heard of — either "
      + "way, do not let it fall through silently.",
    );
    assert.deepEqual(
      new Set(COVERED), EXPECTED_COVERED,
      "the covered-key set drifted from what T22 actually built — see the "
      + "header for scope, and update both this assertion and the map above "
      + "deliberately if coverage changed.",
    );
  });

  it("a covered key's quartet is real on disk — pass, fail, adversarial and false-pass all exist", () => {
    for (const key of EXPECTED_COVERED) {
      for (const q of QUARTET) {
        const p = join(FIXTURES_ROOT, key, q);
        assert.ok(existsSync(p) && statSync(p).isDirectory(), `${key}/${q} is missing on disk`);
      }
    }
  });

  it("a named-missing key genuinely has no quartet — this file is not hiding coverage that exists", () => {
    for (const key of EXPECTED_MISSING) {
      assert.equal(
        quartetPresent(key), false,
        `${key} has a full fixture quartet on disk but is listed as missing — `
        + "move it to EXPECTED_COVERED and give it a describe block",
      );
    }
  });
});

describe("proof-note — the one verifier that grades an artifact, not a suite run", () => {
  const KEY = "proof-note";
  const CMD = DONE_WHEN_VERIFIERS[KEY];
  const DIR = join(FIXTURES_ROOT, KEY);

  before(() => {
    assert.ok(CMD, `${KEY} is no longer in DONE_WHEN_VERIFIERS`);
  });

  it("names the exact command under test, so a silent rewrite of the vocabulary cannot hide behind this file", () => {
    assert.equal(CMD, "grep -q supabase-participant-ok docs/LIVE-PROOF-NOTE.md");
  });

  it("pass/ — the real token, as the D1/LIVE flow writes it — PASS", () => {
    const r = runVerifier(CMD, join(DIR, "pass"));
    assert.equal(r.status, 0, dump(r));
  });

  it("fail/ — the note exists but the token is absent — FAIL", () => {
    const r = runVerifier(CMD, join(DIR, "fail"));
    assert.notEqual(r.status, 0, dump(r));
  });

  it("adversarial/ — the token sits inside a sentence that DENIES it — the check STOPS BEING A CHECK", () => {
    const content = readFileSync(join(DIR, "adversarial", "docs", "LIVE-PROOF-NOTE.md"), "utf8");
    assert.match(content, /not|never/i, "the fixture must actually negate the claim in prose, or it proves nothing");
    const r = runVerifier(CMD, join(DIR, "adversarial"));
    // `grep -q` is a bare substring match, not a claim parser. A sentence that
    // explicitly says the work has NOT happened still contains the substring,
    // and the check reports PASS anyway. If this assertion ever goes red
    // because the command now exits non-zero here, the verifier stopped being
    // a bare substring match — a real improvement, and this fixture (and its
    // comment) is the thing that is now stale, not the assertion.
    assert.equal(r.status, 0, `expected the substring-match hole to still be open\n${dump(r)}`);
  });

  it("false-pass/ — the bare token, fabricated in one hand-typed line, zero corroborating evidence", () => {
    const r = runVerifier(CMD, join(DIR, "false-pass"));
    assertFalsePass(KEY, r);
  });
});

describe("node-test — the cheapest suite-runner to fixture (one subprocess, no package manager, no network)", () => {
  const KEY = "node-test";
  const CMD = DONE_WHEN_VERIFIERS[KEY];
  const DIR = join(FIXTURES_ROOT, KEY);

  before(() => {
    assert.ok(CMD, `${KEY} is no longer in DONE_WHEN_VERIFIERS`);
  });

  it("names the exact command under test, so a silent rewrite of the vocabulary cannot hide behind this file", () => {
    assert.equal(CMD, "node --test");
  });

  it("pass/ — a real, meaningful assertion that holds — PASS", () => {
    const r = runVerifier(CMD, join(DIR, "pass"));
    assert.equal(r.status, 0, dump(r));
    assert.match(r.stdout, /^# pass 1$/m, dump(r));
    assert.match(r.stdout, /^# fail 0$/m, dump(r));
  });

  it("fail/ — a real, meaningful assertion that does not hold — FAIL", () => {
    const r = runVerifier(CMD, join(DIR, "fail"));
    assert.notEqual(r.status, 0, dump(r));
    assert.match(r.stdout, /^# fail 1$/m, dump(r));
  });

  it("adversarial/ — zero test files discovered — the check STOPS BEING A CHECK, not FAILs (rule 11's `[].every` shape)", () => {
    const r = runVerifier(CMD, join(DIR, "adversarial"));
    // This is the finding, not a defect in the fixture: a directory with no
    // test files matching Node's discovery pattern reports SUCCESS. Used as a
    // done_when predicate, `node --test` cannot distinguish "nothing to
    // check" from "everything checked and held". If this assertion ever goes
    // red because Node now exits non-zero on zero discovered tests, that is a
    // real upstream change worth celebrating — update the finding above, not
    // this test.
    assert.equal(r.status, 0, `expected the vacuous-pass hole to still be open\n${dump(r)}`);
    assert.match(r.stdout, /^# tests 0$/m, `expected zero tests discovered — the whole point of this fixture\n${dump(r)}`);
  });

  it("false-pass/ — a tautological assertion that never touches the unimplemented deliverable", () => {
    const r = runVerifier(CMD, join(DIR, "false-pass"));
    assertFalsePass(KEY, r);
  });
});

describe("make-test — cheapest of the three added 2026-08-30 (~108ms/4 spawns, measured)", () => {
  const KEY = "make-test";
  const CMD = DONE_WHEN_VERIFIERS[KEY];
  const DIR = join(FIXTURES_ROOT, KEY);

  before(() => {
    assert.ok(CMD, `${KEY} is no longer in DONE_WHEN_VERIFIERS`);
  });

  it("names the exact command under test, so a silent rewrite of the vocabulary cannot hide behind this file", () => {
    assert.equal(CMD, "make test");
  });

  it("pass/ — a real, meaningful assertion that holds — PASS", () => {
    const r = runVerifier(CMD, join(DIR, "pass"));
    assert.equal(r.status, 0, dump(r));
  });

  it("fail/ — a real, meaningful assertion that does not hold — FAIL", () => {
    const r = runVerifier(CMD, join(DIR, "fail"));
    assert.notEqual(r.status, 0, dump(r));
  });

  it("adversarial/ — a declared target with an empty recipe — the check STOPS BEING A CHECK, not FAILs", () => {
    const r = runVerifier(CMD, join(DIR, "adversarial"));
    // GNU Make's response to a `test:` target with zero commands is not an
    // error — "Nothing to be done for 'test'." on stdout, exit 0. If this
    // assertion ever goes red because `make` now exits non-zero here, that is
    // a real upstream change worth celebrating — update the finding above,
    // not this test.
    //
    // The quotes are the version, not the message. GNU Make 3.81 — what macOS
    // ships — prints `test' (backtick, apostrophe); GNU Make 4.3 and later
    // print 'test'. The first draft matched only the 3.81 spelling and went
    // red on every Linux box for a reason that had nothing to do with the
    // hole under test. Both spellings are accepted; nothing else is — a
    // recipe that RAN prints neither, and that is the mutation this must
    // refuse.
    assert.equal(r.status, 0, `expected the vacuous-pass hole to still be open\n${dump(r)}`);
    assert.match(r.stdout, /Nothing to be done for [`']test'\./, `expected the empty-recipe message — the whole point of this fixture\n${dump(r)}`);
  });

  it("false-pass/ — a recipe (`@true`) that never touches the unimplemented deliverable", () => {
    const r = runVerifier(CMD, join(DIR, "false-pass"));
    assertFalsePass(KEY, r);
  });
});

describe("unittest — Python's stdlib runner, no install required (python3 -m pytest is NOT available on this machine — see SCOPE)", () => {
  const KEY = "unittest";
  const CMD = DONE_WHEN_VERIFIERS[KEY];
  const DIR = join(FIXTURES_ROOT, KEY);

  before(() => {
    assert.ok(CMD, `${KEY} is no longer in DONE_WHEN_VERIFIERS`);
  });

  it("names the exact command under test, so a silent rewrite of the vocabulary cannot hide behind this file", () => {
    assert.equal(CMD, "python3 -m unittest discover -s tests -t . -q");
  });

  it("pass/ — a real, meaningful assertion that holds — PASS", () => {
    const r = runVerifier(CMD, join(DIR, "pass"));
    assert.equal(r.status, 0, dump(r));
    assert.match(r.stderr, /Ran 1 test/, dump(r));
  });

  it("fail/ — a real, meaningful assertion that does not hold — FAIL", () => {
    const r = runVerifier(CMD, join(DIR, "fail"));
    assert.notEqual(r.status, 0, dump(r));
    assert.match(r.stderr, /FAILED \(failures=1\)/, dump(r));
  });

  it("adversarial/ — an importable tests/ package with zero test_*.py files — the check STOPS BEING A CHECK, not FAILs (rule 11's `[].every` shape)", () => {
    const r = runVerifier(CMD, join(DIR, "adversarial"));
    // This is the finding, not a defect in the fixture — ON PYTHON BELOW 3.12
    // (see "IT HAPPENED" below and the fixture's README): a `tests/` package
    // with no file matching unittest's discovery pattern reports SUCCESS —
    // "Ran 0 tests ... OK" on stderr, exit 0 — the same shape already proven
    // for `node-test`, now shown to hold for a second runtime. If this
    // assertion ever goes red because Python now exits non-zero on zero
    // discovered tests, that is a real upstream change worth celebrating —
    // update the finding above, not this test.
    //
    // IT HAPPENED (recorded 2026-10-24). CPython 3.12 made `unittest` exit 5
    // ("NO TESTS RAN") when discovery finds nothing; measured on Python
    // 3.13.16 here: status 5, stderr "Ran 0 tests … NO TESTS RAN". So the
    // hole is open on the interpreter this file was written against (Apple's
    // 3.9.6, see below) and closed upstream from 3.12. Both halves are
    // asserted exactly, on the interpreter this run really has — neither is
    // waved through, and an interpreter whose version cannot be read refuses.
    const v = spawnSync("python3", ["-c", "import sys; print(sys.version_info[0] * 100 + sys.version_info[1])"], { encoding: "utf8" });
    const pyver = Number(String(v.stdout).trim());
    assert.ok(v.status === 0 && Number.isInteger(pyver) && pyver >= 300, `harness failure: python3's version could not be read (status ${v.status})\n${v.stderr}`);
    assert.match(r.stderr, /Ran 0 tests/, `expected zero tests discovered — the whole point of this fixture\n${dump(r)}`);
    if (pyver >= 312) {
      assert.equal(r.status, 5, `Python ${Math.floor(pyver / 100)}.${pyver % 100} exits 5 on zero discovered tests — the hole is closed upstream here\n${dump(r)}`);
      assert.match(r.stderr, /NO TESTS RAN/, dump(r));
    } else {
      assert.equal(r.status, 0, `expected the vacuous-pass hole to still be open\n${dump(r)}`);
    }
  });

  it("false-pass/ — a tautological assertion that never touches the unimplemented deliverable", () => {
    const r = runVerifier(CMD, join(DIR, "false-pass"));
    assertFalsePass(KEY, r);
  });
});

/**
 * MEASURED 2026-09-18: before `runVerifier` set `PYTHONDONTWRITEBYTECODE=1`,
 * running this file after a fresh checkout left `git status --short` dirty on
 * exactly seven committed `.pyc` files under `verifier-fixtures/unittest/` —
 * CPython recompiling because the checkout stamped `tests/*.py` with a newer
 * mtime than the source mtime embedded in the committed `.pyc`.
 *
 * WHY THIS DOES NOT READ THE TRACKED FIXTURE DIRECTORIES DIRECTLY: a
 * before/after byte comparison against `verifier-fixtures/unittest/*` would
 * be a vacuous check on any run where the `unittest` describe block above
 * (same file, earlier in file order) had already recompiled those `.pyc`
 * files moments before this block's "before" snapshot — at that point the
 * source mtime has not changed again, so a second invocation with NO fix
 * applied would not rewrite them either, and the comparison would falsely
 * read "unchanged" (measured: this was tried first and passed even with the
 * fix reverted). So this copies the `pass/` fixture's two `.py` files — never
 * its `__pycache__/` — into a fresh, untracked scratch directory with no
 * pre-existing bytecode of any age, and asks the one question that cannot be
 * fooled by run order: does invoking the exact command with `runVerifier`'s
 * env ever create a `__pycache__/` there at all.
 *
 * WHY BOTH PROBES PIN `PYTHONPYCACHEPREFIX` (measured 2026-09-27 on the
 * founder's Mac): Apple's `/usr/bin/python3` (3.9.6) ships with
 * `sys.pycache_prefix` already set to `~/Library/Caches/com.apple.python`, with
 * no `PYTHON*` variable in the environment. Bytecode there never lands in
 * `tests/__pycache__/` — it lands in a mirror tree under that cache. So a
 * probe that only looks for `tests/__pycache__/` measured nothing on that
 * host: the counterfactual failed (no directory, because the bytes went
 * elsewhere), and — worse, and silent — the positive assertion stayed GREEN
 * with `PYTHONDONTWRITEBYTECODE` deleted from `runVerifier`, i.e. it had
 * ceased to be a check. Both probes now point `PYTHONPYCACHEPREFIX` (honoured
 * by CPython >= 3.8, overriding Apple's built-in default) at a directory
 * INSIDE the scratch copy, and look for ANY `.pyc` anywhere under the scratch
 * copy. On an interpreter that ignores the variable (< 3.8) bytecode goes to
 * `tests/__pycache__/`, which is also under the scratch copy. Either way the
 * place the bytes would land is one this probe owns and walks, on every host.
 */
describe("the unittest fixtures do not dirty their own tracked bytecode cache", () => {
  const KEY = "unittest";
  const CMD = DONE_WHEN_VERIFIERS[KEY];
  const SOURCE_DIR = join(FIXTURES_ROOT, KEY, "pass", "tests");

  function freshScratchCopy() {
    const scratch = mkdtempSync(join(tmpdir(), "unittest-fixture-bytecode-"));
    const testsDir = join(scratch, "tests");
    mkdirSync(testsDir, { recursive: true });
    copyFileSync(join(SOURCE_DIR, "__init__.py"), join(testsDir, "__init__.py"));
    copyFileSync(join(SOURCE_DIR, "test_real.py"), join(testsDir, "test_real.py"));
    // No __init__.py in here, so `unittest discover` never treats it as a package.
    const prefix = join(scratch, "pycache-prefix");
    mkdirSync(prefix);
    return { scratch, pin: { PYTHONPYCACHEPREFIX: prefix } };
  }

  /** Every `.pyc` anywhere under the scratch copy — in-tree `__pycache__/` and the pinned prefix alike. */
  function bytecodeUnder(root) {
    return readdirSync(root, { recursive: true }).map(String).filter((f) => f.endsWith(".pyc"));
  }

  it("the pass/ fixture's two .py source files exist to copy — otherwise this guard runs against nothing", () => {
    assert.ok(existsSync(join(SOURCE_DIR, "__init__.py")), `${SOURCE_DIR}/__init__.py missing`);
    assert.ok(existsSync(join(SOURCE_DIR, "test_real.py")), `${SOURCE_DIR}/test_real.py missing`);
  });

  it("runVerifier's env creates no __pycache__/ in a fresh copy with no prior bytecode of any age", () => {
    const { scratch, pin } = freshScratchCopy();
    try {
      const r = runVerifier(CMD, scratch, pin);
      assert.equal(r.status, 0, `the fixture itself must still pass under the scratch copy, or this proves nothing\n${dump(r)}`);
      const written = bytecodeUnder(scratch);
      assert.deepEqual(
        written,
        [],
        `runVerifier wrote ${written.length} .pyc file(s), e.g. ${JSON.stringify([...new Set(written.filter((f) => /test_real|tests\/__init__/.test(f)).concat(written))].slice(0, 3))}. ` +
        "PYTHONDONTWRITEBYTECODE=1 should have suppressed this — the same fix that keeps " +
        "test/verifier-fixtures/unittest/{pass,fail,adversarial,false-pass}/ from being dirtied " +
        "on every checkout.",
      );
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  it("guards the guard: WITHOUT the fix, the identical scratch copy DOES get a __pycache__/ — so the assertion above is not vacuous", () => {
    const { scratch, pin } = freshScratchCopy();
    try {
      const envWithoutFix = { ...process.env, ...pin };
      delete envWithoutFix.NODE_TEST_CONTEXT;
      delete envWithoutFix.PYTHONDONTWRITEBYTECODE;
      const r = spawnSync(CMD, { cwd: scratch, shell: true, encoding: "utf8", timeout: 15_000, env: envWithoutFix });
      assert.equal(r.status, 0, `the fixture itself must still pass, or this proves nothing\n${dump(r)}`);
      const written = bytecodeUnder(scratch);
      assert.ok(
        written.some((f) => /test_real\.[^/]*\.pyc$/.test(f)),
        `found ${written.length} .pyc file(s) but none for tests/test_real.py — expected the counterfactual (no PYTHONDONTWRITEBYTECODE) to write bytecode into a fresh ` +
        "directory — if it does not, either this machine's python3 never writes bytecode (in which " +
        "case the defect this file guards against cannot occur here and the fix is inert, not wrong) " +
        "or something about this probe stopped matching reality; update the finding above, not this test.",
      );
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});

describe("npm-test — the repo's own package manager, already on PATH (yarn-test and pnpm-test are NOT available — see SCOPE)", () => {
  const KEY = "npm-test";
  const CMD = DONE_WHEN_VERIFIERS[KEY];
  const DIR = join(FIXTURES_ROOT, KEY);

  before(() => {
    assert.ok(CMD, `${KEY} is no longer in DONE_WHEN_VERIFIERS`);
  });

  it("names the exact command under test, so a silent rewrite of the vocabulary cannot hide behind this file", () => {
    assert.equal(CMD, "npm test");
  });

  it("pass/ — a real, meaningful assertion that holds — PASS", () => {
    const r = runVerifier(CMD, join(DIR, "pass"));
    assert.equal(r.status, 0, dump(r));
    assert.match(r.stdout, /PASS/, dump(r));
  });

  it("fail/ — a real, meaningful assertion that does not hold — FAIL", () => {
    const r = runVerifier(CMD, join(DIR, "fail"));
    assert.notEqual(r.status, 0, dump(r));
  });

  it("adversarial/ — a declared but empty test script — the check STOPS BEING A CHECK, not FAILs", () => {
    const r = runVerifier(CMD, join(DIR, "adversarial"));
    // `"scripts": {"test": ""}` resolves to an empty shell command, which
    // no-ops and reports success: no output, exit 0. Distinct from the
    // "Missing script" case (this machine's npm 10.9.4 already refuses that
    // with a non-zero exit, checked 2026-08-30) — this is the script key
    // existing but resolving to nothing at all, the direct analogue of
    // `node-test`'s zero-discovered-files case.
    assert.equal(r.status, 0, `expected the vacuous-pass hole to still be open\n${dump(r)}`);
    assert.equal(r.stdout.trim(), "", `expected zero output from an empty script — the whole point of this fixture\n${dump(r)}`);
  });

  it("false-pass/ — a script (`echo tests passed`) that never touches the unimplemented deliverable", () => {
    const r = runVerifier(CMD, join(DIR, "false-pass"));
    assertFalsePass(KEY, r);
  });
});

describe("npm-build — the sixth key covered, added 2026-08-31 (previously excluded on cost grounds only, see SCOPE)", () => {
  const KEY = "npm-build";
  const CMD = DONE_WHEN_VERIFIERS[KEY];
  const DIR = join(FIXTURES_ROOT, KEY);

  before(() => {
    assert.ok(CMD, `${KEY} is no longer in DONE_WHEN_VERIFIERS`);
  });

  // pass/ and fail/ each write build-out/ as a genuine side effect of running
  // a real build — unlike every other covered key's fixtures, which never
  // touch disk. That is real and should stay real (a build that writes
  // nothing would not be testing a build), but this COST section's own claim
  // — "no filesystem writes beyond what git already tracks" — must still be
  // true once the suite finishes, or the fixture set is not what its own
  // header says it is. false-pass/build-out/output.txt is intentionally
  // committed and is never touched by its own build.js (which short-circuits
  // before the write branch) — only pass/ and fail/ generate anything to
  // clean up here.
  after(() => {
    rmSync(join(DIR, "pass", "build-out"), { recursive: true, force: true });
    rmSync(join(DIR, "fail", "build-out"), { recursive: true, force: true });
  });

  it("names the exact command under test, so a silent rewrite of the vocabulary cannot hide behind this file", () => {
    assert.equal(CMD, "npm run build");
  });

  it("pass/ — a real build that writes an artifact and checks it back — PASS", () => {
    const r = runVerifier(CMD, join(DIR, "pass"));
    assert.equal(r.status, 0, dump(r));
    assert.match(r.stdout, /BUILD OK/, dump(r));
    assert.equal(readFileSync(join(DIR, "pass", "build-out", "output.txt"), "utf8").trim(), "4", dump(r));
  });

  it("fail/ — the same self-check catches a regressed deliverable — FAIL", () => {
    const r = runVerifier(CMD, join(DIR, "fail"));
    assert.notEqual(r.status, 0, dump(r));
    assert.match(r.stderr, /FAIL: build-out\/output\.txt contains/, dump(r));
  });

  it("adversarial/ — a declared but empty build script — the check STOPS BEING A CHECK, not FAILs", () => {
    const r = runVerifier(CMD, join(DIR, "adversarial"));
    // `"scripts": {"build": ""}` resolves to an empty shell command, which
    // no-ops and reports success: no output, no build-out/ directory, exit 0.
    // Distinct from the "Missing script" case (this machine's npm 10.9.4
    // already refuses that with a non-zero exit, checked 2026-08-31) — this
    // is the script key existing but resolving to nothing at all, the direct
    // analogue of `node-test`'s zero-discovered-files case.
    assert.equal(r.status, 0, `expected the vacuous-pass hole to still be open\n${dump(r)}`);
    assert.equal(r.stdout.trim(), "", `expected zero output from an empty script — the whole point of this fixture\n${dump(r)}`);
    assert.ok(!existsSync(join(DIR, "adversarial", "build-out")), "an empty build script must not have produced build-out/");
  });

  it("false-pass/ — a stale committed build-out/output.txt short-circuits before the regressed deliverable is ever invoked", () => {
    // Prove the fixture's own claim first: the CURRENT deliverable in
    // false-pass/build.js does not compute 4 — if it did, this would not be
    // a false-pass fixture, it would just be pass/ with extra steps.
    const src = readFileSync(join(DIR, "false-pass", "build.js"), "utf8");
    assert.match(src, /function add\(a, b\) \{ return a; \}/, "the deliverable must actually be regressed, or this fixture proves nothing");
    assert.equal(readFileSync(join(DIR, "false-pass", "build-out", "output.txt"), "utf8").trim(), "4", "the committed artifact must look like a correct build's output for the staleness to be invisible");
    const r = runVerifier(CMD, join(DIR, "false-pass"));
    assert.match(r.stdout, /BUILD OK \(cached\)/, dump(r));
    assertFalsePass(KEY, r);
  });
});
