/**
 * A PYTHON STRANGER'S CORRECT FIRST MISSION WAS GRADED "YOUR WORK IS WRONG".
 *
 * The ordinary Python done-when is `python3 -m pytest`. In a clean checkout of
 * HEAD nothing is installed, so the interpreter cannot find the runner — and it
 * does not say `ModuleNotFoundError`. The `-m` form says
 *
 *     /usr/bin/python3: No module named pytest
 *
 * and exits 1. The python signature in DEPENDENCY_SIGNATURES required
 * `ModuleNotFoundError|ImportError`, so this line matched nothing, the run
 * read as a real test failure, and the verdict was FAIL — the one misgrade the
 * 2026-08-21 note says must never happen: "the verifier never had the
 * dependencies" reported as "the work is wrong".
 *
 * The `when` now also matches the interpreter's own `-m` line, anchored to a
 * whole line that begins with the interpreter's name. The name pattern and the
 * path refusal are unchanged, so a relative import still keeps its honest FAIL.
 *
 * The verify() arm runs a real verifier against a real repository. Its
 * `python3` is a shim in a temporary directory OUTSIDE the repository, put on
 * PATH by this test — the verifier keeps PATH entries outside the mission's own
 * roots, so the shim is what `python3` resolves to, exactly as a system python
 * without pytest would be.
 *
 * INIT'S TICK HAS TO PREDICT THAT VERDICT. `tryCommand` probed the done-when
 * under the operator's own environment, so a project `.venv/bin` on their PATH —
 * the usual way a Python developer has pytest — made `python3 -m pytest` exit 0
 * at init, a green tick, and then the verifier (which drops every PATH entry
 * inside the repository) graded the same command against a python with no
 * pytest. The probe now runs under `scrubVerifierEnv(process.env, { denyRoots:
 * [repo] })`, the verifier's own environment.
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync, chmodSync, rmSync, realpathSync, readdirSync, lstatSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { matchDependency, verify } from "../../src/verify.js";
import { tryCommand } from "../../src/init.js";

describe("the interpreter's -m line is a missing dependency, not a failed check", () => {
  for (const [line, name] of [
    ["/usr/bin/python3: No module named pytest", "pytest"],
    ["python3: No module named pytest", "pytest"],
    ["/opt/homebrew/bin/python3.12: No module named unittest_xml", "unittest_xml"],
    ["python: No module named nose2", "nose2"],
  ]) {
    test(`${line}`, () => {
      const hit = matchDependency(line);
      assert.ok(hit, `"${line}" read as a real test failure — graded FAIL`);
      assert.equal(hit.ecosystem, "python");
      assert.equal(hit.name, name);
      assert.ok(hit.installed.includes(".venv"), "the -m form asks Python's install question, not Node's");
    });
  }

  test("multiline: the -m line among other output is still found", () => {
    const hit = matchDependency("collecting...\n/usr/bin/python3: No module named pytest\n");
    assert.equal(hit?.name, "pytest");
    assert.equal(hit?.ecosystem, "python");
  });

  test("the widening did not make a path a dependency", () => {
    assert.equal(matchDependency("/usr/bin/python3: No module named ./x"), null);
    assert.equal(matchDependency("/usr/bin/python3: No module named /abs/x"), null);
  });

  test("the widening did not make ordinary python output a dependency", () => {
    assert.equal(matchDependency("python3: can't open file '/x/t.py': [Errno 2] No such file or directory"), null);
    assert.equal(matchDependency("AssertionError: assert 1 == 2"), null);
  });
});

describe("verify(): python3 -m pytest with no pytest installed is INCONCLUSIVE, never FAIL", () => {
  const savedPath = process.env.PATH;
  const savedTmp = process.env.TMPDIR;
  let root = null;

  const forceRemove = (p) => {
    const open = (dir) => {
      let st;
      try { st = lstatSync(dir); } catch { return; }
      if (!st.isDirectory()) return;
      try { chmodSync(dir, (st.mode & 0o7777) | 0o700); } catch { /* best effort */ }
      let names = [];
      try { names = readdirSync(dir); } catch { return; }
      for (const n of names) open(join(dir, n));
    };
    open(p);
    rmSync(p, { recursive: true, force: true });
  };

  before(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "stwin-python-m-")));
    const tmp = join(root, "tmp");
    mkdirSync(tmp);
    process.env.TMPDIR = tmp;
    const bin = join(root, "bin");
    mkdirSync(bin);
    const shim = join(bin, "python3");
    writeFileSync(shim, [
      "#!/bin/sh",
      'if [ "$1" = "-m" ]; then echo "/usr/bin/python3: No module named $2" >&2; exit 1; fi',
      'echo "shim: unexpected argv $*" >&2',
      "exit 2",
      "",
    ].join("\n"));
    chmodSync(shim, 0o755);
    process.env.PATH = `${bin}:${savedPath}`;
  });

  after(() => {
    process.env.PATH = savedPath;
    if (savedTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = savedTmp;
    if (root) forceRemove(root);
  });

  test("the verdict is not FAIL, and it names the dependency it could not resolve", () => {
    const repo = join(root, "repo");
    mkdirSync(repo);
    const git = (...a) => execFileSync("git", a, { cwd: repo, stdio: "pipe" });
    git("init", "-q");
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "t");
    mkdirSync(join(repo, "tests"));
    writeFileSync(join(repo, "tests", "test_ok.py"), "def test_ok():\n    assert 1 + 1 == 2\n");
    git("add", "-A");
    git("commit", "-q", "-m", "work");

    const r = verify({ outcomes: [{ id: "t", run: "python3 -m pytest" }] }, repo, { executor: "a", verifier: "b" });
    const t = r.results.find((x) => x.id === "t");
    assert.notEqual(r.verdict, "FAIL",
      `correct work with no pytest in the clean checkout was graded FAIL: ${t?.detail}`);
    assert.notEqual(t?.status, "FAIL", `the predicate was graded FAIL: ${t?.detail}`);
    assert.equal(t?.status, "INCONCLUSIVE", `expected INCONCLUSIVE, got ${t?.status}: ${t?.detail}`);
    assert.match(String(t?.detail), /could not resolve 'pytest'/,
      "the founder is told WHICH dependency the verifier never had");
  });

  test("init's probe sees the python the verifier sees, not the repository's .venv", () => {
    const repo = join(root, "repo-venv");
    mkdirSync(join(repo, ".venv", "bin"), { recursive: true });
    const venvPy = join(repo, ".venv", "bin", "python3");
    writeFileSync(venvPy, "#!/bin/sh\necho '1 passed'\nexit 0\n");
    chmodSync(venvPy, 0o755);
    const before = process.env.PATH;
    process.env.PATH = `${join(repo, ".venv", "bin")}:${before}`;
    let probe;
    try { probe = tryCommand(repo, "python3 -m pytest"); } finally { process.env.PATH = before; }
    assert.notEqual(probe.ok, true,
      "init ticked `python3 -m pytest` green through the repository's own .venv — a python the verifier will never run");
    assert.match(String(probe.detail), /No module named pytest/,
      `the probe ran the python OUTSIDE the repository, as the verifier does; got: ${probe.detail}`);
  });
});
