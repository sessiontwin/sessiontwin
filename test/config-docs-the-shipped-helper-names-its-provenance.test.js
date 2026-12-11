/**
 * The build must not run a script from outside the repository in silence.
 *
 * THE DEFECT (found 2026-09-06, measured here — see the first test, which runs
 * the two `ls`es rather than quoting them).
 *
 * `public/helper/Connect This Mac.command` is tracked, is copied into dist/, and
 * is the executable a customer downloads and runs on their own Mac. bin/prepare.js
 * regenerated it with
 *
 *   const helperBuild = join(ROOT, "..", "scripts", "build-macos-helper.sh");
 *   if (existsSync(helperBuild)) execSync("bash ../scripts/build-macos-helper.sh", { cwd: ROOT });
 *
 * — `..` from ROOT is the PARENT of the checkout. That generator is not in this
 * repository. prepare.js is the `build` script and the first step of `test`,
 * `e2e`, all twelve `e2e:*`, `product-check` and `deploy`, so a change to an
 * untracked file beside the checkout changes what customers download, with no
 * commit describing it and no clone able to reproduce it.
 *
 * The `existsSync` guard made it worse, not better: without the parent directory
 * the step simply did not happen, and the build still printed "tip: helper
 * command present" about a file it had not built.
 *
 * WHAT IS FIXED HERE AND WHAT IS NOT. prepare.js now prefers an in-repo
 * `scripts/build-macos-helper.sh`, and says out loud when the generator is
 * outside the repository or missing entirely. The real repair — moving that
 * script into scripts/ — was not done: it means creating a file this change was
 * not permitted to write, and a test asserting the generator is tracked would
 * land red today. That is reported, not faked green.
 *
 * 2026-10-28 (production blocker P6): announcing the out-of-tree run did not
 * stop it. prepare.js now names that generator and does NOT run it, nor any
 * in-repo generator that is a symlink, untracked or edited since HEAD. The
 * behaviour is graded by running prepare.js, in
 * test/the-build-never-runs-a-generator-from-outside-the-repository.test.js;
 * this file still grades only the wording of the helper block.
 *
 * HOW THIS GRADES. Comments are STRIPPED from prepare.js before anything is
 * asserted, and the assertions are bounded to the helper block itself. A bare
 * `assert.match(src, /warn/)` over a 400-line file passes on the word appearing
 * in a comment — including in the comment that explains this very repair.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** prepare.js with every comment removed, so no assertion can match prose. */
function codeOnly(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter((l) => !/^\s*\/\//.test(l))
    .join("\n");
}

const CODE = codeOnly(readFileSync(join(ROOT, "bin", "prepare.js"), "utf8"));

/** The helper block, bounded to what it is about — never to a character count. */
function helperBlock() {
  const start = CODE.indexOf("build-macos-helper.sh");
  assert.notEqual(start, -1, "bin/prepare.js no longer mentions build-macos-helper.sh in CODE — re-derive what this grades");
  const end = CODE.indexOf("helper command missing", start);
  assert.notEqual(end, -1, "could not find the end of the helper block in bin/prepare.js");
  return CODE.slice(CODE.lastIndexOf("\n", start), end);
}

test("the generator really is outside this repository — the premise, measured", () => {
  const artifact = existsSync(join(ROOT, "public", "helper", "Connect This Mac.command"));
  const inRepo = existsSync(join(ROOT, "scripts", "build-macos-helper.sh"));
  assert.ok(artifact, "public/helper/Connect This Mac.command is gone — re-derive what this file grades");
  if (inRepo) {
    /* The real repair landed. Then there is nothing left to warn about and this
     * file should be replaced by "the generator of a shipped executable is
     * tracked", which is the stronger claim. Fail loudly rather than pass
     * quietly on a premise that stopped being true. */
    assert.fail(
      "scripts/build-macos-helper.sh now exists in the repository. Replace this test with one " +
        "that asserts every shipped executable's generator is tracked — the warning path it " +
        "grades is no longer the interesting property.",
    );
  }
});

test("the build prefers a generator inside the repository", () => {
  const block = helperBlock();
  const inRepoAt = block.search(/join\(\s*ROOT,\s*"scripts",\s*"build-macos-helper\.sh"\s*\)/);
  const outOfRepoAt = block.search(/join\(\s*ROOT,\s*"\.\.",\s*"scripts",\s*"build-macos-helper\.sh"\s*\)/);
  assert.notEqual(inRepoAt, -1,
    "bin/prepare.js has no in-repo candidate for the helper generator. The day someone moves that " +
      "script into scripts/, the build must use it rather than the copy beside the checkout.");
  assert.notEqual(outOfRepoAt, -1,
    "bin/prepare.js no longer references the out-of-repo generator at all — if that path is really " +
      "gone, this test should be replaced, not left passing.");
  assert.ok(inRepoAt < outOfRepoAt,
    "bin/prepare.js checks the out-of-repository generator before the in-repository one. " +
      "A tracked, reviewable script must win.");
});

test("running a generator from outside the repository is announced, not silent", () => {
  const block = helperBlock();
  const warns = [...block.matchAll(/console\.warn\(([\s\S]*?)\);/g)].map((m) => m[1]);
  assert.ok(warns.length >= 2,
    `only ${warns.length} console.warn in the helper block. Two cases must speak: the generator ` +
      "is outside the repository, and the generator is nowhere at all.");
  assert.ok(
    warns.some((w) => /OUTSIDE this repository/.test(w)),
    "nothing in the helper block warns that the generator is OUTSIDE this repository. The old code " +
      "ran it and printed 'tip: helper command present', which reads as provenance it did not have.",
  );
  assert.ok(
    warns.some((w) => /NOT FOUND|Unknown/.test(w)),
    "when no generator exists anywhere, the build must say the shipped artifact's provenance is " +
      "Unknown (§38) rather than say nothing and let 'helper command present' stand alone.",
  );
});
