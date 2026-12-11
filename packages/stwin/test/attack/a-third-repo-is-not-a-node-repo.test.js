/**
 * EVERY REPOSITORY THAT IS NOT NODE WAS GRADED "YOUR WORK IS WRONG".
 *
 * The comment above `inferInstall` promises it in as many words: for
 * yarn/pnpm/Python/"everything else" — "`missingDependency` below still keeps
 * the verdict honest (INCONCLUSIVE, never FAIL), it just cannot make it useful."
 *
 * It could not. It required `MODULE_NOT_FOUND`, which is Node's string and
 * nobody else's. So a Python, Go, Rust or Ruby repository whose dependencies
 * were simply never installed in the clean checkout was graded **FAIL** — for
 * precisely the reason the 2026-08-21 note says must never be reported that way:
 * "your work is wrong" when the truth is "the verifier never had the
 * dependencies".
 *
 * R0.1 wants THREE repositories. Every one that is not Node hit this.
 *
 * THE INSTALL-SUCCEEDED HALF WAS NODE-ONLY TOO. The rule is "if the install
 * succeeded and the dependency still will not resolve, that is a real defect and
 * it grades FAIL on its merits" — and it was keyed on `node_modules`, a
 * directory that never exists in a Python repo. So for everyone else that half
 * could never fire. Each ecosystem now names its own equivalent.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { matchDependency } from "../../src/verify.js";

const HERE = dirname(fileURLToPath(import.meta.url));

describe("a dependency nobody installed is recognised in every ecosystem R0.1 needs", () => {
  for (const [eco, name, output] of [
    ["node", "left-pad", "Error: Cannot find module 'left-pad'\nMODULE_NOT_FOUND"],
    ["node", "left-pad", "Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'left-pad'"],
    ["python", "requests", "ModuleNotFoundError: No module named 'requests'"],
    ["python", "yaml", "ImportError: No module named yaml"],
    ["go", "github.com/x/y", 'cannot find package "github.com/x/y" in any of:'],
    ["go", "example.com/z", "no required module provides package example.com/z"],
    ["rust", "serde", "error[E0463]: can't find crate for `serde`"],
    ["ruby", "rails", "LoadError: cannot load such file -- rails"],
  ]) {
    test(`${eco}: ${name}`, () => {
      const hit = matchDependency(output);
      assert.ok(hit, `${eco} dependency failure read as a real test failure — graded FAIL`);
      assert.equal(hit.ecosystem, eco);
      assert.equal(hit.name, name);
      assert.equal(matchDependency(output)?.name ?? null, name, "the old single-string API changed shape");
    });
  }
});

describe("and each one knows where its own install would have landed", () => {
  test("node looks for node_modules", () => {
    assert.deepEqual(matchDependency("MODULE_NOT_FOUND\nCannot find module 'x'").installed, ["node_modules"]);
  });

  test("python does NOT look for node_modules", () => {
    const inst = matchDependency("ModuleNotFoundError: No module named 'x'").installed;
    assert.ok(!inst.includes("node_modules"),
      "a Python repo would check a directory that can never exist, so the FAIL-on-merits half never fires");
    assert.ok(inst.includes(".venv"));
  });

  test("every signature names at least one directory", () => {
    for (const out of [
      "MODULE_NOT_FOUND\nCannot find module 'x'",
      "ModuleNotFoundError: No module named 'x'",
      'cannot find package "x"',
      "can't find crate for `x`",
      "cannot load such file -- x",
    ]) {
      const hit = matchDependency(out);
      assert.ok(hit.installed.length > 0, `${hit.ecosystem} has no installed-marker directory`);
    }
  });

  test("the caller asks about THAT directory, not a hardcoded one", () => {
    const src = readFileSync(join(HERE, "..", "..", "src", "verify.js"), "utf8");
    assert.match(src, /dep\.installed\.some\(\(d\) => existsSync\(join\(checkout, d\)\)\)/);
    assert.doesNotMatch(src, /missingDependency\(out\);\s*\n\s*if \(missing && !existsSync\(join\(checkout, "node_modules"\)\)\)/,
      "the install-succeeded check is hardcoded to node_modules again");
  });
});

describe("what must NOT be read as a missing dependency", () => {
  for (const [what, output] of [
    ["a real assertion failure", "AssertionError [ERR_ASSERTION]: expected 1 to equal 2"],
    ["a path that does not exist", "Error: Cannot find module './nope.js'\nMODULE_NOT_FOUND"],
    ["a relative python import", "ModuleNotFoundError: No module named './x'"],
    ["a node: builtin", "Error: Cannot find module 'node:zzz'\nMODULE_NOT_FOUND"],
    ["ordinary output", "3 passing, 0 failing"],
    ["nothing at all", ""],
  ]) {
    test(`${what} is not a dependency`, () => {
      assert.equal(matchDependency(output), null,
        `${what} would be graded INCONCLUSIVE instead of its honest FAIL`);
    });
  }
});

describe("the tarball ships the scripts its own refusals name", () => {
  const pkg = JSON.parse(readFileSync(join(HERE, "..", "..", "package.json"), "utf8"));

  test("scripts/ is in files[]", () => {
    assert.ok(pkg.files.includes("scripts/"),
      "two shipped refusals send the operator to `scripts/provision-participant-user.sh`, "
      + "which npm install does not deliver — the stranger follows the instruction into nothing");
  });

  test("and the refusals really do name one", () => {
    // Pinning the premise: if these stop citing scripts/, shipping it is dead weight.
    const iso = readFileSync(join(HERE, "..", "..", "src", "participant-isolate.js"), "utf8");
    const hooks = readFileSync(join(HERE, "..", "..", "hooks", "lib.mjs"), "utf8");
    assert.match(iso + hooks, /scripts\/provision-participant-user\.sh/);
  });

  test("nothing else was quietly added to files[]", () => {
    // A shipping list is a promise about what a stranger receives.
    assert.deepEqual(pkg.files, [
      "bin/", "hooks/", "src/", "spec/", "scripts/", "test/helpers/worker.js",
      // W1.6: the README's first command is `npm run demo`. The two scratch
      // repositories the demos build are carved back out; their absence from
      // the tarball is graded in test/the-tarball-carries-what-the-readme-promises.test.js.
      "demo/", "!demo/repo/", "!demo/twin-repo/",
      // W2.2 (D1): Apache-2.0 section 4(d) — the NOTICE travels with every copy.
      "README.md", "LICENSE", "NOTICE",
    ]);
  });
});
