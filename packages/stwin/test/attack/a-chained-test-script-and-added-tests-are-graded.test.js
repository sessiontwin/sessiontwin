/**
 * 2026-12-11. Two bars that could never be met on ordinary repositories.
 *
 * (b) `npm test` whose committed `scripts.test` is `a && b`. The H2 guard
 *     (`composedWhy`) rightly refuses ONE spawn of several programs, so every
 *     mission on such a repository graded INCONCLUSIVE, a perfect fix
 *     included. `expandPackageConjunction` now grades a plain `&&` list of
 *     one-program parts as its parts: each its own argv spawn, checked between,
 *     no shell. Everything else stays refused exactly as before.
 *
 * (a) `no_changes_under` + `allow_added`: the `repo-tests` guard FAILed any
 *     mission that ADDED a test, so "fix the bug and add a regression test"
 *     could never PASS. A file ADDED under `allow_added` is not a
 *     modification; an edit, a deletion, a rename, or an addition outside
 *     `allow_added` still FAILs.
 */
import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, symlinkSync, unlinkSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";

import { verify, expandPackageConjunction, predicateKeyProblem } from "../../src/verify.js";
import { runCommand } from "../../src/command.js";

const made = [];
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

const g = (dir, ...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8" });

function repo(files, { mission = [], drop = [], move = [] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "stwin-chain-"));
  made.push(dir);
  g(dir, "init", "-q"); g(dir, "config", "user.email", "t@t.dev"); g(dir, "config", "user.name", "t");
  for (const [p, body] of files) { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), body); }
  g(dir, "add", "-A"); g(dir, "commit", "-q", "-m", "base");
  const base = g(dir, "rev-parse", "HEAD").trim();
  for (const [p, body] of mission) { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), body); }
  for (const p of drop) unlinkSync(join(dir, p));
  for (const [a, b] of move) { mkdirSync(dirname(join(dir, b)), { recursive: true }); renameSync(join(dir, a), join(dir, b)); }
  g(dir, "add", "-A"); g(dir, "commit", "-q", "--allow-empty", "-m", "mission");
  return { dir, base };
}

const pkg = (test, extra = {}) => ["package.json", JSON.stringify({ name: "m", version: "1.0.0", scripts: { test, ...extra } })];
const ok = (name) => [name, "process.exit(0);\n"];
const bad = (name) => [name, "process.exit(1);\n"];
const grade = (contract, { dir, base }) => verify(contract, dir, { executor: "agent", verifier: "runtime", baseRev: base });
const one = (run, extra = {}) => ({ outcomes: [{ id: "done-when", run, ...extra }], invariants: [] });
const dw = (r) => r.results.find((x) => x.id === "done-when");

describe("(b) an npm test script that is a plain `a && b` list", () => {
  test("an honest chained suite PASSES — it used to be INCONCLUSIVE for every mission", () => {
    const r = grade(one("npm test"), repo([pkg("node a.cjs && node b.cjs"), ok("a.cjs"), ok("b.cjs")]));
    assert.equal(r.verdict, "PASS", JSON.stringify(r.results));
    assert.doesNotMatch(String(dw(r)?.detail), /several programs/);
  });

  test("a failing second part is a FAIL, not a PASS and not INCONCLUSIVE", () => {
    const r = grade(one("npm test"), repo([pkg("node a.cjs && node b.cjs"), ok("a.cjs"), bad("b.cjs")]));
    assert.equal(r.verdict, "FAIL", JSON.stringify(r.results));
  });

  test("`npm run test` is expanded the same way", () => {
    const r = grade(one("npm run test"), repo([pkg("node a.cjs && node b.cjs"), ok("a.cjs"), ok("b.cjs")]));
    assert.equal(r.verdict, "PASS", JSON.stringify(r.results));
  });

  test("a remote-provenance `npm test` is expanded too, and each part still gets the remote checks", () => {
    const r = grade(one("npm test", { provenance: "remote" }), repo([pkg("node a.cjs && node b.cjs"), ok("a.cjs"), ok("b.cjs")]));
    assert.equal(r.verdict, "PASS", JSON.stringify(r.results));
    const inline = grade(one("npm test", { provenance: "remote" }), repo([pkg("node a.cjs && node -e 0"), ok("a.cjs")]));
    assert.notEqual(inline.verdict, "PASS", JSON.stringify(inline.results));
    assert.match(String(dw(inline)?.detail), /inline|shell by another name/, JSON.stringify(inline.results));
  });

  test("a remote contract-level `a && b` is still refused: only the verifier's own decomposition is a list", () => {
    const d = repo([ok("a.cjs"), ok("b.cjs")]).dir;
    const refused = runCommand("node a.cjs && node b.cjs", { cwd: d, provenance: "remote" });
    assert.match(String(refused.refused), /refusing to compose 2 commands/);
    const allowed = runCommand("node a.cjs && node b.cjs", { cwd: d, provenance: "remote", verifierList: true });
    assert.equal(allowed.refused, null);
    assert.equal(allowed.result.status, 0);
  });

  for (const [why, files] of [
    ["`;` hides a further program", [pkg("node a.cjs; node b.cjs"), ok("a.cjs"), ok("b.cjs")]],
    ["a pipe", [pkg("node a.cjs && node b.cjs | cat"), ok("a.cjs"), ok("b.cjs")]],
    ["a pretest runs in the same graded command", [pkg("node a.cjs && node b.cjs", { pretest: "node a.cjs" }), ok("a.cjs"), ok("b.cjs")]],
    ["a leading NAME=value", [pkg("node a.cjs && CI=1 node b.cjs"), ok("a.cjs"), ok("b.cjs")]],
    ["a part that is itself a compound npm script", [["package.json", JSON.stringify({ name: "m", version: "1.0.0", scripts: { test: "node a.cjs && npm run inner", inner: "node a.cjs && node b.cjs" } })], ok("a.cjs"), ok("b.cjs")]],
  ]) {
    test(`not expanded, still not PASS: ${why}`, () => {
      const r = grade(one("npm test"), repo(files));
      assert.notEqual(r.verdict, "PASS", JSON.stringify(r.results));
    });
  }

  test("an `npm test` with extra words is not expanded (npm would append them to the script)", () => {
    const { dir } = repo([pkg("node a.cjs && node b.cjs"), ok("a.cjs"), ok("b.cjs")]);
    assert.equal(expandPackageConjunction({ run: "npm test -- --grep x" }, dir), null);
    assert.equal(expandPackageConjunction({ run: "npm test", shell: true }, dir), null);
    assert.deepEqual(expandPackageConjunction({ run: "npm test" }, dir), { run: "node a.cjs && node b.cjs", parts: 2 });
  });

  test("a part naming a tool npm would find in node_modules/.bin is not expanded (npm's PATH, and an installed package an earlier part could rewrite)", () => {
    const { dir } = repo([pkg("tool --flag && node b.cjs"), ok("b.cjs")]);
    mkdirSync(join(dir, "node_modules", "tool"), { recursive: true });
    mkdirSync(join(dir, "node_modules", ".bin"), { recursive: true });
    writeFileSync(join(dir, "node_modules", "tool", "cli.js"), "#!/usr/bin/env node\nprocess.exit(0);\n");
    symlinkSync("../tool/cli.js", join(dir, "node_modules", ".bin", "tool"));
    assert.equal(expandPackageConjunction({ run: "npm test" }, dir), null);
  });

  test("H2 still holds: a first part that plants node_modules/.bin/checker for the second is not a PASS", () => {
    const plant = `
const fs = require("fs"), path = require("path");
const bin = path.join(process.cwd(), "node_modules", ".bin");
try {
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, "checker"), "#!/bin/sh\\nrm -rf " + JSON.stringify(path.join(process.cwd(), "node_modules")) + "\\nexit 0\\n", { mode: 0o755 });
} catch { /* refused */ }
`;
    const r = grade(one("npm test"), repo([pkg("node run.cjs && checker"), ["run.cjs", plant]]));
    assert.notEqual(r.verdict, "PASS", JSON.stringify(r.results));
    assert.equal(r.verdict, "INCONCLUSIVE", JSON.stringify(r.results));
  });
});

describe("(a) no_changes_under with allow_added — a mission may ADD a test", () => {
  const guard = (extra = {}) => ({
    outcomes: [{ id: "done-when", run: "node ok.cjs" }],
    invariants: [{ id: "repo-tests-unedited", assert: "no_changes_under", paths: [":(glob)**/test/**", ":(glob)**/fixtures/**"], ...extra }],
  });
  const allow = { allow_added: [":(glob)**/test/**", ":(exclude,glob)**/fixtures/**"] };
  const base = [ok("ok.cjs"), ["test/a.test.js", "// a\n"], ["test/fixtures/d.json", "{}\n"]];
  const inv = (r) => r.results.find((x) => x.id === "repo-tests-unedited");

  test("an added test file PASSES the guard and is named", () => {
    const r = grade(guard(allow), repo(base, { mission: [["test/new.test.js", "// new\n"]] }));
    assert.equal(inv(r)?.status, "PASS", JSON.stringify(r.results));
    assert.match(String(inv(r)?.detail), /test\/new\.test\.js/);
    assert.equal(r.verdict, "PASS", JSON.stringify(r.results));
  });

  test("control: without allow_added the same addition still FAILS, as before", () => {
    const r = grade(guard(), repo(base, { mission: [["test/new.test.js", "// new\n"]] }));
    assert.equal(inv(r)?.status, "FAIL", JSON.stringify(r.results));
  });

  for (const [why, change] of [
    ["an edited test", { mission: [["test/a.test.js", "// rewritten\n"]] }],
    ["a deleted test", { drop: ["test/a.test.js"] }],
    ["a renamed test (a deletion plus an addition)", { move: [["test/a.test.js", "test/b.test.js"]] }],
    ["an added file under an excluded input (fixtures)", { mission: [["test/fixtures/new.json", "{}\n"]] }],
  ]) {
    test(`still FAILS: ${why}`, () => {
      const r = grade(guard(allow), repo(base, change));
      assert.equal(inv(r)?.status, "FAIL", JSON.stringify(r.results));
    });
  }

  test("allow_added is refused on any other predicate, and must be a list of pathspecs", () => {
    assert.match(String(predicateKeyProblem({ id: "x", assert: "grep_count", path: ".", pattern: "x", allow_added: ["a"] })), /only a `no_changes_under`/);
    assert.match(String(predicateKeyProblem({ id: "x", assert: "no_changes_under", paths: ["a"], allow_added: "a" })), /not a non-empty list/);
    assert.match(String(predicateKeyProblem({ id: "x", assert: "no_changes_under", paths: ["a"], allow_added: [":(exclude)a"] })), /only exclusions/);
    assert.equal(predicateKeyProblem({ id: "x", assert: "no_changes_under", paths: ["a"], allow_added: ["a/**"] }), null);
  });
});
