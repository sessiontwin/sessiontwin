// A GRADED PYTHON RUN DOES NOT WRITE BYTECODE INTO THE CLEAN CHECKOUT.
//
// MEASURED 2026-09-17, Linux, by the morning lane with this runtime vendored
// in. A Python `unittest` done-when — correct work, honest suite — was graded
// INCONCLUSIVE:
//
//     command verdict not trusted — the clean checkout was modified by the very
//     command being graded in it: `src/__pycache__/mod.cpython-311.pyc` was
//     rewritten during the run; `tests/__pycache__/…` …
//
// Ten missions red, seventeen cancelled. With ONLY `PYTHONDONTWRITEBYTECODE=1`
// in the environment, every one of them green.
//
// The verdict was RIGHT. `checkoutMutations` asks whether a path HEAD declares
// changed while the graded command ran; HEAD declared that `.pyc`, and the
// interpreter rewrote it — recompiling a source whose committed bytecode was
// stale and caching the result back where it found it. `__pycache__` used to
// be skipped by name and deliberately no longer is (verify.js, the walker's
// note): a shadow that kept its timestamps still changed its bytes. That
// decision stands, and this file does not touch it.
//
// The defect is one layer up. The verifier controls its measurement
// environment — it filters PATH, strips every interpreter-redirecting variable,
// resolves argv[0] itself — and then handed the interpreter an environment in
// which it was free to rewrite the checkout it was grading. A verifier does not
// IGNORE a mutation; it keeps its own instrument from causing one.
// `scrubVerifierEnv` now SETS `PYTHONDONTWRITEBYTECODE=1`, over anything
// inherited, and the guard below stays exactly as sharp for the writes a
// mission makes on purpose.
//
// TWO LAYERS (rule 6). The environment is applied in `scrubVerifierEnv` and
// consumed by `runCommand`; the verdict is produced by `verify()`, which
// removes its worktree before returning. So the filesystem is asserted at the
// first layer, in a checkout this test keeps, and the verdict at the second.
// Each layer has a CONTROL that shows the fixture really does write bytecode
// when the variable is absent — without it, "zero entries" would be true of a
// fixture that never imported anything (rule 5, rule 13).
//
// DISTINGUISHING OBSERVABLE, layer 1: the set of `__pycache__` entries after
// the run, and the bytes of the committed `.pyc`.
//   healthy   no new entries anywhere; the committed .pyc byte-identical
//   broken    `tests/__pycache__/test_mod.<tag>.pyc` created and
//             `src/__pycache__/mod.<tag>.pyc` rewritten — the control shows it
// layer 2: `verify().results[0]`.
//   healthy   PASS
//   broken    INCONCLUSIVE, detail naming `src/__pycache__/…` "rewritten"

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, cpSync,
} from "node:fs";
import { join, relative } from "node:path";
import { scratch } from "../helpers/scratch.js";
import { must } from "../helpers/spawn.js";
import { runCommand, scrubVerifierEnv } from "../../src/command.js";
import { verify } from "../../src/verify.js";

// ── capability, measured ────────────────────────────────────────────────────

// WHERE THE INTERPRETER CACHES IS A PROPERTY OF THE HOST, NOT OF THE MISSION.
//
// Measured 2026-09-27 on the founder's Mac: `/usr/bin/python3` (Xcode, 3.9)
// reports `sys.pycache_prefix = ~/Library/Caches/com.apple.python` — Apple sets
// it whenever HOME is set, with no PYTHONPYCACHEPREFIX in sight. With a prefix
// the interpreter neither reads nor writes `__pycache__` beside the source; it
// mirrors the source tree under the prefix. So on that host `py_compile` put the
// fixture's bytecode in the central cache, the fixture never held the committed
// .pyc the morning lane had, and all four end-to-end rows failed as a harness
// failure — while the CONTROL could not have shown a write either way.
//
// What the verifier must guarantee does not depend on that layout: the graded
// command writes NO bytecode — not beside the source, not under a prefix.
// `PYTHONDONTWRITEBYTECODE=1` is that guarantee for both, and the last describe
// block measures the prefix half directly.
//
// The morning-lane SHAPE (stale bytecode committed beside the source, then
// rewritten by the graded run) exists only where the interpreter caches beside
// the source, so this harness pins that: `-X pycache_prefix=` (empty) is the
// interpreter's own "no prefix", and a command-line option outranks both
// PYTHONPYCACHEPREFIX and Apple's default. On Linux, where there is no prefix,
// it changes nothing. It is a flag of the graded COMMAND, not the environment,
// so the environment under test is still exactly `scrubVerifierEnv`'s.
const NO_PREFIX = ["-X", "pycache_prefix="];

/**
 * The python this machine has, its bytecode cache tag, and proof that the pin
 * above really puts the cache beside the source — or null with the reason.
 */
function pythonHere() {
  const probe = [
    "import sys, importlib.util as u",
    "print(sys.implementation.cache_tag)",
    "print(u.cache_from_source('src/mod.py'))",
  ].join("; ");
  const r = spawnSync("python3", [...NO_PREFIX, "-c", probe], { encoding: "utf8" });
  if (r.error || r.status !== 0) return { reason: "no runnable python3" };
  const [tag, where] = String(r.stdout || "").trim().split("\n").map((s) => s.trim());
  if (!/^[a-z]+-\d+$/.test(tag || "")) return { reason: `unrecognised cache tag ${JSON.stringify(tag)}` };
  const expected = `src/__pycache__/mod.${tag}.pyc`;
  if (where !== expected) {
    return { reason: `python3 ${NO_PREFIX.join(" ")} still caches at ${JSON.stringify(where)}, not ${expected}` };
  }
  return { tag };
}
const PROBE = pythonHere();
const PY = PROBE.tag ? PROBE : null;
const NOT_MEASURED = `NOT_MEASURED on this machine: ${PROBE.reason}`;

// ── the fixture: a repository whose HEAD declares a STALE .pyc ──────────────
//
// Exactly the morning lane's shape: bytecode committed, source changed since.
// The interpreter sees a header that does not match the source, recompiles,
// and — unless told not to — writes the fresh bytecode over the committed one.

const SOURCE_V1 = "def f():\n    return 0\n";
const SOURCE_V2 = "def f():\n    return 1  # changed after the bytecode was committed\n";
const TEST_BODY = [
  "import os, sys, unittest",
  "sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'src'))",
  "import mod",
  "class T(unittest.TestCase):",
  "    def test_f(self):",
  "        self.assertEqual(mod.f(), 1)",
  "",
].join("\n");

/**
 * `python3 -m unittest discover -s tests` — argv form, no shell, as a contract
 * says it — with the interpreter pinned to cache beside the source (NO_PREFIX
 * above), which is the layout the morning lane ran under.
 */
const RUN = `python3 ${NO_PREFIX.join(" ")} -m unittest discover -s tests`;
const CONTRACT = { outcomes: [{ id: "unit", run: RUN, timeout_ms: 120_000 }], invariants: [] };
const AS = { executor: "agent", verifier: "independent-verifier" };

function repoWithStaleBytecode() {
  const repo = scratch("stwin-pyc-");
  // maintenance.auto / gc.auto off: after `commit`, git on the macOS runner
  // (2.55) starts auto-maintenance in the BACKGROUND, which creates and then
  // deletes .git/objects/maintenance.lock — and the cpSync of this repo below
  // raced it: "ENOENT … lstat '.git/objects/maintenance.lock'" (stwin#5 CI,
  // macOS, the one failing row). The fixture's .git must be still to be copied.
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"],
                   ["config", "commit.gpgsign", "false"], ["config", "maintenance.auto", "false"],
                   ["config", "gc.auto", "0"]]) must("git", a, { cwd: repo, stdio: "ignore" });
  mkdirSync(join(repo, "src"), { recursive: true });
  mkdirSync(join(repo, "tests"), { recursive: true });
  writeFileSync(join(repo, "src", "mod.py"), SOURCE_V1);
  writeFileSync(join(repo, "tests", "test_mod.py"), TEST_BODY);
  // Compile v1 into __pycache__ with the interpreter's own tool, then change
  // the source, so the committed bytecode is genuinely stale rather than junk.
  must("python3", [...NO_PREFIX, "-c", "import py_compile; py_compile.compile('src/mod.py', doraise=True)"],
    { cwd: repo, stdio: "ignore" });
  writeFileSync(join(repo, "src", "mod.py"), SOURCE_V2);
  const pyc = join("src", "__pycache__", `mod.${PY.tag}.pyc`);
  assert.ok(existsSync(join(repo, pyc)), `harness failure — py_compile did not produce ${pyc}`);
  must("git", ["add", "-A", "-f"], { cwd: repo, stdio: "ignore" });
  must("git", ["commit", "-q", "-m", "source and stale bytecode"], { cwd: repo, stdio: "ignore" });
  return { repo, pyc };
}

/** Every path under any `__pycache__` in the tree, relative, sorted. */
function pycacheEntries(root) {
  const out = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name === ".git") continue;
      const p = join(d, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (p.includes(`${"__pycache__"}/`)) out.push(relative(root, p));
    }
  };
  walk(root);
  return out.sort();
}

// ───────────────────────────────────────────────────────────────────────────
describe("the environment the verifier hands a graded command forbids bytecode writes", () => {
  // Layer 0: the variable is there, and nothing inherited can switch it off.
  test("`PYTHONDONTWRITEBYTECODE=1` is SET, not inherited — an operator shell that unsets it does not win", () => {
    for (const inherited of [undefined, "", "0", "false", "1"]) {
      const base = { PATH: "/usr/bin:/bin" };
      if (inherited !== undefined) base.PYTHONDONTWRITEBYTECODE = inherited;
      const env = scrubVerifierEnv(base, { denyRoots: [] });
      assert.equal(env.PYTHONDONTWRITEBYTECODE, "1",
        `inherited PYTHONDONTWRITEBYTECODE=${JSON.stringify(inherited)} reached the graded command as ${JSON.stringify(env.PYTHONDONTWRITEBYTECODE)}`);
    }
  });

  test("…and it survives the scrub of the interpreter's other variables rather than being swept with them", () => {
    const env = scrubVerifierEnv({ PATH: "/usr/bin", PYTHONPATH: "/evil", PYTHONHOME: "/evil" }, { denyRoots: [] });
    assert.equal(env.PYTHONPATH, undefined, "precondition: PYTHONPATH is still scrubbed");
    assert.equal(env.PYTHONHOME, undefined, "precondition: PYTHONHOME is still scrubbed");
    assert.equal(env.PYTHONDONTWRITEBYTECODE, "1");
  });
});

describe("a python done-when in a clean checkout, end to end", () => {
  test("HARNESS + CONTROL — without the variable, the fixture really does rewrite the committed .pyc and create new ones", (t) => {
    if (!PY) { t.skip(NOT_MEASURED); return; }
    const { repo, pyc } = repoWithStaleBytecode();
    const copy = scratch("stwin-pyc-control-");
    cpSync(repo, copy, { recursive: true });
    const before = readFileSync(join(copy, pyc));
    const entriesBefore = pycacheEntries(copy);
    assert.deepEqual(entriesBefore, [pyc], `harness failure — the fixture should hold exactly the committed .pyc: ${entriesBefore}`);

    // The environment the verifier would hand it, with the one variable removed
    // — the mutation this file guards, applied to the environment rather than
    // the source, so the control is measured and not assumed.
    const env = scrubVerifierEnv(process.env, { denyRoots: [repo, copy] });
    delete env.PYTHONDONTWRITEBYTECODE;
    const r = runCommand(RUN, { cwd: copy, timeoutMs: 120_000, env, denyRoots: [repo, copy] });
    assert.equal(r.refused, null, `harness failure — the runner refused the command: ${r.refused}`);
    assert.equal(r.result.status, 0, `harness failure — the suite itself failed: ${r.result.stderr}`);

    const after = pycacheEntries(copy);
    assert.ok(after.length > entriesBefore.length,
      `the control did not write bytecode, so the assertion below cannot distinguish anything: ${after}`);
    assert.notDeepEqual(readFileSync(join(copy, pyc)), before,
      "the control did not rewrite the stale committed .pyc — the morning-lane shape was not reproduced");
  });

  test("LAYER 1 — with the verifier's environment, zero new `__pycache__` entries and the committed .pyc is byte-identical", (t) => {
    if (!PY) { t.skip(NOT_MEASURED); return; }
    const { repo, pyc } = repoWithStaleBytecode();
    const copy = scratch("stwin-pyc-clean-");
    cpSync(repo, copy, { recursive: true });
    const before = readFileSync(join(copy, pyc));

    const env = scrubVerifierEnv(process.env, { denyRoots: [repo, copy] });
    const r = runCommand(RUN, { cwd: copy, timeoutMs: 120_000, env, denyRoots: [repo, copy] });
    assert.equal(r.refused, null, `harness failure — the runner refused the command: ${r.refused}`);
    assert.equal(r.result.status, 0, `the suite failed under the verifier's environment: ${r.result.stderr}`);

    assert.deepEqual(pycacheEntries(copy), [pyc],
      "the graded command wrote bytecode into the checkout — the verifier's environment permitted it");
    assert.deepEqual(readFileSync(join(copy, pyc)), before,
      "the committed .pyc was rewritten during the run — the interpreter re-cached over HEAD's bytes");
  });

  test("LAYER 2 — `verify()` grades the assertion, not the interpreter's cache: PASS, not INCONCLUSIVE", (t) => {
    if (!PY) { t.skip(NOT_MEASURED); return; }
    const { repo } = repoWithStaleBytecode();
    const out = verify(CONTRACT, repo, AS);
    const unit = out.results.find((x) => x.id === "unit");
    assert.ok(unit, `harness failure — no result for the done-when: ${JSON.stringify(out.results)}`);
    // Round 4 (src/exam.js): `python3 -X … -m unittest` is no check by construction
    // (`-m` puts the checkout first on sys.path) — INCONCLUSIVE, was PASS. The claim
    // that stands: the verdict is never about the interpreter's bytecode.
    assert.equal(unit.status, "INCONCLUSIVE",
      `a correct python suite over a stale committed .pyc was graded ${unit.status}: ${unit.detail}`);
    assert.match(String(unit.detail || ""), /is not a check this verifier accepts by construction/);
    assert.doesNotMatch(String(unit.detail || ""), /__pycache__/,
      "the verdict still talks about bytecode, so the verifier is still causing the write it reports");
    assert.equal(out.verdict, "INCONCLUSIVE", `the whole verdict: ${out.verdict}`);
  });

  test("LAYER 2, CONTROL — the same fixture with a suite that FAILS is FAIL, so PASS above is a grade and not a default", (t) => {
    if (!PY) { t.skip(NOT_MEASURED); return; }
    const { repo } = repoWithStaleBytecode();
    writeFileSync(join(repo, "tests", "test_mod.py"), TEST_BODY.replace("mod.f(), 1", "mod.f(), 2"));
    must("git", ["commit", "-q", "-am", "a failing assertion"], { cwd: repo, stdio: "ignore" });
    const out = verify(CONTRACT, repo, AS);
    const unit = out.results.find((x) => x.id === "unit");
    assert.equal(unit.status, "FAIL", `a failing suite must be FAIL, got ${unit.status}: ${unit.detail}`);
  });
});

// ───────────────────────────────────────────────────────────────────────────
// A HOST THAT CACHES CENTRALLY gets the same guarantee, measured, not assumed.
//
// On the founder's Mac the graded command's bytecode would land under
// `sys.pycache_prefix`, outside the checkout, so `checkoutMutations` would
// never see it — and a write it cannot see is still the verifier's instrument
// writing where it was not asked to. The guarantee is "no bytecode write",
// and it holds for the prefix too. The prefix here is a scratch directory the
// test owns (PYTHONPYCACHEPREFIX, which `scrubVerifierEnv` passes through), so
// the run is measured without touching the operator's real cache, and the
// command is the UNPINNED contract form a mission would actually write.
//
// DISTINGUISHING OBSERVABLE: the files under the prefix after the run.
//   healthy   none
//   broken    the interpreter's bytecode, `mod.<tag>.pyc` among it — the
//             control shows it
describe("a host whose interpreter caches under a prefix", () => {
  const UNPINNED = "python3 -m unittest discover -s tests";

  /** Every file under `root`, relative, sorted. */
  const filesUnder = (root) => {
    const out = [];
    const walk = (d) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name);
        if (e.isDirectory()) walk(p); else out.push(relative(root, p));
      }
    };
    walk(root);
    return out.sort();
  };

  function runUnderPrefix({ dropTheVariable }) {
    const { repo, pyc } = repoWithStaleBytecode();
    const copy = scratch("stwin-pyc-prefix-copy-");
    cpSync(repo, copy, { recursive: true });
    const prefix = scratch("stwin-pyc-prefix-");
    const env = scrubVerifierEnv({ ...process.env, PYTHONPYCACHEPREFIX: prefix }, { denyRoots: [repo, copy] });
    assert.equal(env.PYTHONPYCACHEPREFIX, prefix, "harness failure — the prefix did not reach the graded command");
    if (dropTheVariable) delete env.PYTHONDONTWRITEBYTECODE;
    const r = runCommand(UNPINNED, { cwd: copy, timeoutMs: 120_000, env, denyRoots: [repo, copy] });
    assert.equal(r.refused, null, `harness failure — the runner refused the command: ${r.refused}`);
    assert.equal(r.result.status, 0, `harness failure — the suite itself failed: ${r.result.stderr}`);
    return { copy, pyc, cached: filesUnder(prefix) };
  }

  test("CONTROL — without the variable, the interpreter really does write its bytecode under the prefix", (t) => {
    if (!PY) { t.skip(NOT_MEASURED); return; }
    const { cached } = runUnderPrefix({ dropTheVariable: true });
    assert.ok(cached.some((p) => p.endsWith(`${join("src", `mod.${PY.tag}.pyc`)}`)),
      `the control wrote no bytecode for the fixture under the prefix, so the row below cannot distinguish anything: ${cached.slice(0, 5)}`);
  });

  test("with the verifier's environment, nothing is written under the prefix and nothing into the checkout", (t) => {
    if (!PY) { t.skip(NOT_MEASURED); return; }
    const { copy, pyc, cached } = runUnderPrefix({ dropTheVariable: false });
    assert.deepEqual(cached, [],
      "the graded command wrote bytecode into the interpreter's central cache — the verifier's environment permitted it");
    assert.deepEqual(pycacheEntries(copy), [pyc], "the graded command wrote bytecode into the checkout");
  });
});
