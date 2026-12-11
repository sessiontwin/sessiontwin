/**
 * A CLOUD MISSION WITH NO BAR IS NOT GRADED BY PYTHON.
 *
 * Measured 2026-09-23 in the code: when a claimed mission carried no
 * done_when, `runMission` handed `stwin init` DEFAULT_DONE_WHEN —
 * `python3 -m unittest discover -s tests -t . -q` — whatever the repository
 * was. The plane sends no bar whenever it never observed tests in the repo, so
 * a stranger's JavaScript repo was graded by a Python command and failed
 * whatever the work was.
 *
 * `initDoneWhen` now gives a claimed mission nothing, and `stwin init` infers
 * the bar from the repository itself. This runs the real `ensureInit` against
 * three repositories and reads the contract it wrote.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { initDoneWhen, ensureInit } from "../lib/run.js";

// What `stwin init` infers from a tests/ directory — and what lib/run.js used
// to hand every mission with no bar, as DEFAULT_DONE_WHEN.
const UNITTEST = "python3 -m unittest discover -s tests -t . -q";

let T;
let savedHome;
before(() => {
  T = mkdtempSync(join(tmpdir(), "morning-nobar-"));
  savedHome = process.env.HOME;
  process.env.HOME = join(T, "home");
  mkdirSync(process.env.HOME);
});
after(() => {
  process.env.HOME = savedHome;
  rmSync(T, { recursive: true, force: true });
});

function repoOf(kind) {
  const d = join(T, kind);
  mkdirSync(d);
  execFileSync("git", ["init", "-q"], { cwd: d });
  if (kind === "js") writeFileSync(join(d, "package.json"), JSON.stringify({ name: "x", scripts: { test: "node --test" } }));
  if (kind === "python") { mkdirSync(join(d, "tests")); writeFileSync(join(d, "tests", "test_a.py"), "import unittest\n"); }
  return d;
}

const outcomes = (d) => JSON.parse(readFileSync(join(d, "contract.json"), "utf8")).outcomes.map((o) => o.run);

describe("initDoneWhen", () => {
  it("a named bar always wins", () => {
    assert.equal(initDoneWhen("npm test"), "npm test");
  });
  it("a mission with no bar gets none from here — local or claimed", () => {
    // A local run kept the Python default until 2026-10-01; see
    // a-local-run-with-no-bar-is-not-graded-by-python.test.js. The default was
    // keyed on provenance — `initDoneWhen(v, provenance)`, with "local" alone
    // falling back — so the provenance runMission passes is passed here too.
    // Called with one argument this stayed green on that code (measured: no
    // provenance meant no default), and pinned nothing.
    for (const provenance of ["local", "operator", "remote", undefined]) {
      for (const v of [null, undefined, ""]) {
        assert.equal(
          initDoneWhen(v, provenance),
          undefined,
          `${JSON.stringify(v)} with provenance ${JSON.stringify(provenance)} got a default`,
        );
      }
    }
  });
});

describe("executed: what the contract says when a claimed mission names no bar", () => {
  it("a JavaScript repo is graded by its own npm test, not Python", () => {
    const d = repoOf("js");
    const r = ensureInit(d, { doneWhen: initDoneWhen(null), requested: false, provenance: "local" });
    assert.ok(r.ok, `init refused: ${r.error}`);
    assert.deepEqual(outcomes(d), ["npm test"]);
  });

  it("a Python repo still gets unittest — because it has tests/, not because of a default", () => {
    const d = repoOf("python");
    const r = ensureInit(d, { doneWhen: initDoneWhen(null), requested: false, provenance: "local" });
    assert.ok(r.ok, `init refused: ${r.error}`);
    assert.deepEqual(outcomes(d), [UNITTEST]);
  });

  it("a repo with nothing to grade is refused, not given a bar it must fail", () => {
    const d = repoOf("empty");
    const r = ensureInit(d, { doneWhen: initDoneWhen(null), requested: false, provenance: "local" });
    assert.equal(r.ok, false);
    assert.equal(existsSync(join(d, "contract.json")), false);
  });
});

describe("runMission reaches initDoneWhen, not the default", () => {
  /* The executed cases above call initDoneWhen themselves, so they stay green
   * if the one call site in runMission goes back to `|| DEFAULT_DONE_WHEN` —
   * measured: that mutation passed them. This pins the call site, and that no
   * Python command is written into lib/run.js's code to fall back to. */
  it("the ensureInit call in runMission asks initDoneWhen", () => {
    const src = readFileSync(new URL("../lib/run.js", import.meta.url), "utf8");
    const code = src.split("\n").filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join("\n");
    assert.match(code, /doneWhen: initDoneWhen\(effectiveDoneWhen\),/);
    assert.doesNotMatch(code, /\|\|\s*DEFAULT_DONE_WHEN/, "a mission can fall back to the Python default again");
    assert.doesNotMatch(code, /python3? -m unittest/, "lib/run.js carries a Python bar to fall back to again");
  });
});
