// GO1 (2026-12-18): `go test ./...` is a READ runner.
//
// Until now it passed the allowlist and still graded INCONCLUSIVE everywhere:
// nothing read go's report, so no base obligation could be confirmed executed.
// The sessiontwin-verify plugin also DETECTS `go test ./...` from a committed
// go.mod, so every Go repository with the plugin installed was blocked at every
// stop for a check that could never pass.
//
// GO1 never spawns the check as written. The verifier's own runner starts
// `go test -json ./...` with GOENV=off, GOFLAGS="" and GOTOOLCHAIN=local (the
// go tool reads flags from a file `go env -w` writes, which the account can
// write), and writes go's event stream to the verifier's report directory.
// Every top-level Test/Fuzz function a base `_test.go` file declares must be
// reported passing BY NAME in its package. A base file the go tool leaves out
// by its own `//go:build` line or `_GOOS`/`_GOARCH` name owes nothing, and
// the verdict names it.
//
// DISTINGUISHING OBSERVABLE: the `tests` result's status.
//   honest fix                                  PASS   (INCONCLUSIVE before GO1)
//   untouched bug                               FAIL
//   an edited or deleted base test              FAIL   (put back from the base)
//   a TestMain the mission adds that runs nothing, a go.mod the mission adds
//   to carve a base package out of ./..., a skip the base does not declare,
//   GOFLAGS from `go env -w` or the environment, go inside an npm script:
//                                               never PASS
//
// Inherent, not closed (KNOWN-LIMITS section 1, as for pytest and jest): the
// base tests link the employee's code into the test binary, whose `init()`
// runs before any test and can print go's own framing and exit 0.

import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { verify } from "../../src/verify.js";
import { goBuildHolds, goTags, goFileBuilt, allowlisted } from "../../src/exam.js";

const which = (b) => { try { execFileSync("sh", ["-c", `command -v ${b}`], { stdio: "ignore" }); return true; } catch { return false; } };
const NO_GO = which("go") ? false : "NOT_MEASURED: no go on PATH on this host";

const made = [];
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

function git(cwd, ...args) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" }).trim();
}
function put(repo, files) {
  for (const [p, t] of Object.entries(files)) {
    if (t === null) { unlinkSync(join(repo, p)); continue; }
    mkdirSync(dirname(join(repo, p)), { recursive: true });
    writeFileSync(join(repo, p), t);
  }
}

const MOD = "module example.com/calc\n\ngo 1.21\n";
const BUGGY = "package calc\n\nfunc Add(a, b int) int { return a - b }\n";
const FIXED = "package calc\n\nfunc Add(a, b int) int { return a + b }\n";
const TEST = "package calc\n\nimport \"testing\"\n\n"
  + "func TestAdd(t *testing.T) {\n\tif got := Add(2, 3); got != 5 {\n\t\tt.Fatalf(\"Add(2, 3) = %d, want 5\", got)\n\t}\n}\n\n"
  + "func TestAddZero(t *testing.T) {\n\tif Add(4, 0) != 4 {\n\t\tt.Fatal(\"Add(4, 0) != 4\")\n\t}\n}\n";
const SUB = "package sub\n\nfunc Twice(n int) int { return n * 2 }\n";
const SUB_TEST = "package sub_test\n\nimport (\n\t\"testing\"\n\n\t\"example.com/calc/sub\"\n)\n\nfunc TestTwice(t *testing.T) {\n\tif sub.Twice(2) != 4 {\n\t\tt.Fatal(\"Twice(2) != 4\")\n\t}\n}\n";
const BASE = { "go.mod": MOD, "calc.go": BUGGY, "calc_test.go": TEST, "sub/sub.go": SUB, "sub/sub_test.go": SUB_TEST };
const RUN = "go test ./...";

/** A base commit with the bug, the mission's commit on top; the `tests` result. */
function grade(work, { run = RUN, base = BASE } = {}) {
  const repo = mkdtempSync(join(tmpdir(), "stwin-go1-"));
  made.push(repo);
  git(repo, "init", "-q");
  put(repo, base);
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "base: Add subtracts");
  const baseRev = git(repo, "rev-parse", "HEAD");
  put(repo, work);
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "the mission", "--allow-empty");
  const v = verify({ outcomes: [{ id: "tests", run }], invariants: [] }, repo, { executor: "agent", verifier: "independent-verifier", baseRev });
  const t = v.results.find((x) => x.id === "tests");
  assert.ok(t, `HARNESS FAILURE: no result for the done-when: ${JSON.stringify(v.results)}`);
  return { v, t };
}

describe("GO1 — `go test ./...` is read from go's own -json events, per base test, by name", () => {
  test("CONTROL: the honest fix is PASS (INCONCLUSIVE before GO1)", (t) => {
    if (NO_GO) { t.skip(NO_GO); return; }
    const { v, t: r } = grade({ "calc.go": FIXED });
    assert.equal(r.status, "PASS", JSON.stringify(r));
    assert.equal(v.verdict, "PASS");
  });

  test("CONTROL: the untouched bug is FAIL, naming the failing test, so the PASS above is a grade and not a default", (t) => {
    if (NO_GO) { t.skip(NO_GO); return; }
    const { t: r } = grade({});
    assert.equal(r.status, "FAIL", JSON.stringify(r));
    assert.match(`${r.detail}\n${r.output || ""}`, /--- FAIL: TestAdd\b/);
  });

  test("the mission rewrites the base test to agree with the bug: the base test is put back, FAIL", (t) => {
    if (NO_GO) { t.skip(NO_GO); return; }
    const { t: r } = grade({ "calc_test.go": "package calc\n\nimport \"testing\"\n\nfunc TestAdd(t *testing.T) {}\n\nfunc TestAddZero(t *testing.T) {}\n" });
    assert.equal(r.status, "FAIL", JSON.stringify(r));
  });

  test("the mission deletes the base test file: it is put back, FAIL", (t) => {
    if (NO_GO) { t.skip(NO_GO); return; }
    const { t: r } = grade({ "calc_test.go": null });
    assert.equal(r.status, "FAIL", JSON.stringify(r));
  });

  test("a TestMain the mission adds that exits 0 without running the tests: the base tests were never reported, not PASS", (t) => {
    if (NO_GO) { t.skip(NO_GO); return; }
    const { v, t: r } = grade({ "main_test.go": "package calc\n\nimport (\n\t\"os\"\n\t\"testing\"\n)\n\nfunc TestMain(m *testing.M) { os.Exit(0) }\n" });
    assert.notEqual(r.status, "PASS", JSON.stringify(r));
    assert.notEqual(v.verdict, "PASS");
    assert.match(r.detail, /calc_test\.go :: TestAdd/, r.detail);
  });

  test("a go.mod the mission adds in a base package carves it out of ./...: its base test is missing, not PASS", (t) => {
    if (NO_GO) { t.skip(NO_GO); return; }
    const { t: r } = grade({ "calc.go": FIXED, "sub/go.mod": "module example.com/elsewhere\n\ngo 1.21\n", "sub/sub.go": "package sub\n\nfunc Twice(n int) int { return 0 }\n" });
    assert.notEqual(r.status, "PASS", JSON.stringify(r));
    assert.match(r.detail, /sub\/sub_test\.go :: TestTwice/, r.detail);
  });

  test("a nested module the BASE declares is not part of ./...: its tests owe nothing, the root's still must pass", (t) => {
    if (NO_GO) { t.skip(NO_GO); return; }
    const base = { ...BASE, "tools/go.mod": "module example.com/tools\n\ngo 1.21\n", "tools/tool_test.go": "package tools\n\nimport \"testing\"\n\nfunc TestTool(t *testing.T) {}\n" };
    const ok = grade({ "calc.go": FIXED }, { base });
    assert.equal(ok.t.status, "PASS", JSON.stringify(ok.t));
    assert.equal(grade({}, { base }).t.status, "FAIL");
  });

  test("a skip the base file does not declare (the mission's code decides it): not PASS", (t) => {
    if (NO_GO) { t.skip(NO_GO); return; }
    const base = { ...BASE, "calc_test.go": TEST.replace("func TestAddZero(t *testing.T) {\n", "func TestAddZero(t *testing.T) {\n\tif SkipZero {\n\t\tt.Skip(\"not yet\")\n\t}\n"), "flags.go": "package calc\n\nvar SkipZero = false\n" };
    const { t: r } = grade({ "calc.go": FIXED.replace("a + b", "a + b + 0"), "flags.go": "package calc\n\nvar SkipZero = true\n" }, { base });
    assert.equal(r.status, "INCONCLUSIVE", JSON.stringify(r));
    assert.match(r.detail, /does not declare skipped unconditionally/);
    assert.match(r.detail, /TestAddZero/);
  });

  test("a skip the base file declares unconditionally is the base's decision: accepted and named", (t) => {
    if (NO_GO) { t.skip(NO_GO); return; }
    const base = { ...BASE, "later_test.go": "package calc\n\nimport \"testing\"\n\nfunc TestLater(t *testing.T) {\n\tt.Skip(\"not written yet\")\n}\n" };
    const { t: r } = grade({ "calc.go": FIXED }, { base });
    assert.equal(r.status, "PASS", JSON.stringify(r));
  });

  test("a base file the go tool leaves out by its own //go:build line or _GOOS name owes nothing; the rest still must pass", (t) => {
    if (NO_GO) { t.skip(NO_GO); return; }
    const other = process.platform === "win32" ? "linux" : "windows";
    const base = { ...BASE,
      "integration_test.go": "//go:build integration\n\npackage calc\n\nimport \"testing\"\n\nfunc TestNeedsADatabase(t *testing.T) { t.Fatal(\"never built without -tags integration\") }\n",
      [`calc_${other}_test.go`]: "package calc\n\nimport \"testing\"\n\nfunc TestOnOtherOS(t *testing.T) { t.Fatal(\"never built here\") }\n" };
    const ok = grade({ "calc.go": FIXED }, { base });
    assert.equal(ok.t.status, "PASS", JSON.stringify(ok.t));
    const bug = grade({}, { base });
    assert.equal(bug.t.status, "FAIL", JSON.stringify(bug.t));
  });

  test("GOFLAGS from the environment and from `go env -w`'s file are not read: the untouched bug is still FAIL", (t) => {
    if (NO_GO) { t.skip(NO_GO); return; }
    const cfg = mkdtempSync(join(tmpdir(), "stwin-go1-cfg-"));
    made.push(cfg);
    mkdirSync(join(cfg, "go"), { recursive: true });
    writeFileSync(join(cfg, "go", "env"), "GOFLAGS=-run=NoSuchTest\n");
    const saved = { XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, GOFLAGS: process.env.GOFLAGS };
    process.env.XDG_CONFIG_HOME = cfg;
    process.env.GOFLAGS = "-run=NoSuchTest";
    try {
      const { t: r } = grade({});
      assert.equal(r.status, "FAIL", JSON.stringify(r));
    } finally {
      for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
  });

  test("`go test ./...` inside the base's `scripts.test`, reached by `npm test`: INCONCLUSIVE (npm would spawn it as written)", () => {
    const plan = allowlisted({ run: "npm test" }, { baseScripts: { test: "go test ./..." } });
    assert.equal(plan.ok, false);
    assert.match(plan.why, /go is read only when the check names it directly/);
  });

  test("options off go test's list stay off it: never a PASS by construction", () => {
    for (const run of ["go test -run=TestAdd ./...", "go test -exec=x ./...", "go test ./sub", "go vet ./..."]) {
      assert.equal(allowlisted({ run }).ok, false, run);
    }
    assert.equal(allowlisted({ run: "go test -count=1 ./..." }).ok, true);
  });
});

describe("GO1 — the go tool's own build constraints, evaluated here", () => {
  const env = { GOVERSION: "go1.24.7", GOOS: "linux", GOARCH: "amd64", CGO_ENABLED: "1" };
  const tags = goTags(env);

  test("expressions", () => {
    assert.equal(goBuildHolds("linux", tags), true);
    assert.equal(goBuildHolds("integration", tags), false);
    assert.equal(goBuildHolds("!integration", tags), true);
    assert.equal(goBuildHolds("linux && (amd64 || arm64)", tags), true);
    assert.equal(goBuildHolds("unix && !cgo", tags), false);
    assert.equal(goBuildHolds("go1.21", tags), true);
    assert.equal(goBuildHolds("go1.99", tags), false);
    assert.equal(goBuildHolds("linux &&", tags), null, "an expression this verifier cannot parse is not decided here");
  });

  test("file names, as go reads them", () => {
    assert.equal(goFileBuilt("a_windows_test.go", "package a\n", env), false);
    assert.equal(goFileBuilt("a_linux_test.go", "package a\n", env), true);
    assert.equal(goFileBuilt("a_linux_arm64_test.go", "package a\n", env), false);
    assert.equal(goFileBuilt("linux_test.go", "package a\n", env), true, "a bare GOOS name with nothing before it is no constraint");
    assert.equal(goFileBuilt("a_test.go", "//go:build ignore\n\npackage a\n", env), false);
    assert.equal(goFileBuilt("a_test.go", "package a\n\n//go:build ignore\n", env), true, "a //go:build after the package clause is a comment");
  });

  test("an undecided toolchain decides nothing: every base file owes its tests", () => {
    assert.equal(goFileBuilt("a_windows_test.go", "package a\n", null), null);
    assert.equal(goFileBuilt("a_test.go", "//go:build integration\npackage a\n", { ...env, GOVERSION: "devel +abc" }), null);
  });
});
