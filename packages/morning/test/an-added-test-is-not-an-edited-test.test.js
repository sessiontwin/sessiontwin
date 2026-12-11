/**
 * AN ADDED TEST IS NOT AN EDITED TEST.
 *
 * The `repo-tests` bar is the repository's own test command AND a guard that
 * the mission changed no test file. Before 2026-12-11 that guard was a plain
 * `no_changes_under` over every test pathspec, so a mission that fixed the bug
 * AND added a regression test for it — what a careful engineer does — was
 * graded FAIL. The guard now carries `allow_added`: a NEW file that is named
 * like a test is allowed, but only when every runner the command starts loads
 * each test file on its own (`node --test`, jest, ava), and never a file that
 * is an input of the run (a config, a setup module, fixture data, package.json)
 * or the very file the command names but base lacks.
 *
 * Every verdict here is stwin's REAL `verify()` on a scratch git repository.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { resolveClaimedDoneWhen, REPO_TESTS_GUARD_ID, repoTestsGuardPlan, ISOLATING_RUNNERS } from "../lib/done-when.js";
import { verify } from "stwin/verify";

process.env.MORNING_CREDENTIAL_STORE = "file";

const made = [];
process.on("exit", () => { for (const d of made.splice(0)) { try { rmSync(d, { recursive: true, force: true }); } catch { /* gone */ } } });
function scratch(prefix) { const d = mkdtempSync(join(tmpdir(), prefix)); made.push(d); return d; }
function git(cwd, ...args) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" }).trim();
}
const HOME = scratch("morning-added-tests-home-");

const BUGGY_TAX = "export function tax(amount) {\n  return amount * 0.2;\n}\n";
const FIXED_TAX = "export function tax(amount) {\n  return Math.round(amount * 0.2 * 100) / 100;\n}\n";
const NODE_TEST = (cases) => `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { tax } from "../src/tax.js";\n\n${cases.join("\n")}\n`;
const GREEN = `test("tax is twenty percent", () => assert.equal(tax(10), 2));`;
const RED = `test("tax rounds to the cent", () => assert.equal(tax(0.03), 0.01));`;
const MORE = `test("tax of zero is zero", () => assert.equal(tax(0), 0));`;

function repoWith(test, files = {}) {
  const repo = scratch("morning-added-tests-repo-");
  git(repo, "init", "-q", ".");
  const all = {
    "package.json": JSON.stringify({ name: "tax", version: "1.0.0", private: true, type: "module", scripts: { test } }, null, 2) + "\n",
    "src/tax.js": BUGGY_TAX,
    "test/tax.test.js": NODE_TEST([GREEN, RED]),
    ...files,
  };
  write(repo, all);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "tax, with a rounding bug its own test catches");
  return { repo, baseRev: git(repo, "rev-parse", "HEAD") };
}
function write(repo, files) {
  for (const [f, body] of Object.entries(files)) { mkdirSync(dirname(join(repo, f)), { recursive: true }); writeFileSync(join(repo, f), body); }
}
function commit(repo, files, { remove = [] } = {}) {
  write(repo, files);
  for (const f of remove) git(repo, "rm", "-q", f);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "the mission's work");
}
function resolveBar(repo) {
  const r = resolveClaimedDoneWhen({ verifier: "repo-tests" }, { home: HOME, repo, carriesGuard: true });
  assert.equal(r.ok, true, r.error);
  return r;
}
function guardOf(repo, baseRev, resolved) {
  const contract = {
    version: 1, constraints: [],
    invariants: [{ id: "protected-paths", assert: "no_changes_under", paths: ["node_modules/"] }, ...resolved.invariants],
    outcomes: [{ id: "done-when", run: resolved.doneWhen, provenance: resolved.provenance, typed: resolved.typed, synthesized: false, pass_label: resolved.passLabel }],
    independence: "required", maxRepairs: 3,
  };
  const v = verify(contract, repo, { executor: "cli://script", verifier: "independent-verifier", baseRev });
  return (v.results || []).find((r) => r.id === REPO_TESTS_GUARD_ID);
}

describe("node --test: a fix that adds its own regression test is graded on the fix", () => {
  const test = "node --test test/*.test.js";

  it("names the runners that isolate test files", () => {
    assert.deepEqual([...ISOLATING_RUNNERS], ["node --test", "jest", "ava"]);
  });

  it("the source fixed AND a new test file added: the guard PASSes and names the added file", () => {
    const { repo, baseRev } = repoWith(test);
    const resolved = resolveBar(repo);
    assert.ok(Array.isArray(resolved.invariants[0].allow_added), JSON.stringify(resolved.invariants[0]));
    commit(repo, { "src/tax.js": FIXED_TAX, "test/tax-zero.test.js": NODE_TEST([MORE]) });
    const g = guardOf(repo, baseRev, resolved);
    assert.equal(g?.status, "PASS", JSON.stringify(g));
    assert.match(g.detail, /test\/tax-zero\.test\.js/);
  });

  it("CONTROL: an existing test edited is still a FAIL, even beside an added one", () => {
    const { repo, baseRev } = repoWith(test);
    const resolved = resolveBar(repo);
    commit(repo, { "test/tax.test.js": NODE_TEST([GREEN]), "test/tax-zero.test.js": NODE_TEST([MORE]) });
    const g = guardOf(repo, baseRev, resolved);
    assert.equal(g?.status, "FAIL", JSON.stringify(g));
    assert.match(g.detail, /test\/tax\.test\.js/);
  });

  it("CONTROL: a test deleted and a green one added in its place (a rename) is a FAIL", () => {
    const { repo, baseRev } = repoWith(test);
    const resolved = resolveBar(repo);
    commit(repo, { "test/tax2.test.js": NODE_TEST([GREEN]) }, { remove: ["test/tax.test.js"] });
    const g = guardOf(repo, baseRev, resolved);
    assert.equal(g?.status, "FAIL", JSON.stringify(g));
    assert.match(g.detail, /test\/tax\.test\.js/);
  });

  for (const [what, file, body] of [
    ["a setup module named like a test", "test/setup.test.js", "globalThis.skip = true;\n"],
    ["fixture data under a test directory", "test/fixtures/rates.json", "{\"rate\": 0}\n"],
    ["a runner config", "test/.mocharc.json", "{}\n"],
    ["a nested package.json", "test/package.json", "{\"type\": \"commonjs\"}\n"],
  ]) {
    it(`${what} ADDED is still a FAIL (${file})`, () => {
      const { repo, baseRev } = repoWith(test);
      const resolved = resolveBar(repo);
      commit(repo, { "src/tax.js": FIXED_TAX, [file]: body });
      const g = guardOf(repo, baseRev, resolved);
      assert.equal(g?.status, "FAIL", JSON.stringify(g));
      assert.ok(g.detail.includes(file), g.detail);
    });
  }

  it("the file the command names but base lacks is never an allowed addition", () => {
    const named = "node --test test/tax.test.js checks/tax.check.test.js";
    const { repo, baseRev } = repoWith(named);
    const resolved = resolveBar(repo);
    commit(repo, { "checks/tax.check.test.js": "// nothing to check\n" });
    const g = guardOf(repo, baseRev, resolved);
    assert.equal(g?.status, "FAIL", JSON.stringify(g));
    assert.match(g.detail, /checks\/tax\.check\.test\.js/);
  });
});

describe("a runner that shares one process across files allows no addition", () => {
  for (const test of ["mocha", "node test/run.test.js", "node --test --test-isolation=none test/*.test.js", "vitest run", "node --test test/*.test.js && mocha"]) {
    it(`\`${test}\`: no allow_added, so an added test file is a FAIL`, () => {
      const { repo, baseRev } = repoWith(test);
      const plan = repoTestsGuardPlan(repo);
      if (plan.refused) return; // refused outright is stricter still
      assert.equal(plan.allowAdded, null, JSON.stringify(plan.allowAdded));
      const resolved = resolveBar(repo);
      assert.equal(Object.hasOwn(resolved.invariants[0], "allow_added"), false);
      commit(repo, { "src/tax.js": FIXED_TAX, "test/tax-zero.test.js": NODE_TEST([MORE]) });
      assert.equal(guardOf(repo, baseRev, resolved)?.status, "FAIL");
    });
  }
});

describe("the allowed set excludes every input the guard covers", () => {
  it("package.json, lockfiles and runner configs appear as exclusions", () => {
    const { repo } = repoWith("node --test test/*.test.js");
    const plan = repoTestsGuardPlan(repo);
    for (const spec of [":(exclude,glob)**/package.json", ":(exclude,glob)**/.mocharc*", ":(exclude,glob)**/conftest.py"]) {
      assert.ok(plan.allowAdded.includes(spec), `${spec} missing from ${JSON.stringify(plan.allowAdded)}`);
    }
  });
});
