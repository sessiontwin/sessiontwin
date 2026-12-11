// A green suite run does not leave the machine dirtier than it found it.
//
// Measured with a private `TMPDIR`: **187 directories per green run**, and the
// shared temp root on the machine this was found on held **12,641** of them.
// Fifteen test files called `mkdtempSync` and contained no `rmSync` at all.
//
// Two shapes, and neither could be fixed by adding an `after()` to the file:
//
//   const tmp = () => mkdtempSync(...)   the path is returned and forgotten,
//                                        and a fixture builder calls it, so one
//                                        textual use leaks a directory per test
//                                        (twin.test.js: 3 uses, 28 directories)
//
//   new Log(mkdtempSync(...))            the path is never bound to anything,
//                                        so cleanup is not merely absent — it
//                                        is impossible without a refactor
//
// `test/helpers/scratch.js` retains what it hands out and removes it on process
// exit, which is the same moment the file finishes because `node --test` runs
// each file in its own child.
//
// This guard is structural rather than a directory count, because a count taken
// from inside the suite measures the run that is still happening. It asserts
// the discipline instead: a test file reaches for scratch space through the
// helper, or it is on a list that says why not.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const TEST_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Files allowed to call `mkdtempSync` directly, each with a reason.
 *
 * A list with reasons rather than a silent skip: an entry nobody can justify is
 * an entry that should be removed, and that argument cannot be had about a
 * regex nobody wrote down.
 */
const ALLOWED = new Map([
  ["helpers/scratch.js", "it is the helper"],
  ["helpers/mission.js", "it already removes both directories in `cleanup()`"],
  ["attack/the-lock-is-never-published-empty.test.js", "owned by a concurrent write lane; left alone deliberately — STILL LEAKS 9"],
  ["attack/lock-exclusion.test.js", "cleans up on most paths, not all — STILL LEAKS 5"],
  ["attack/demo-deletes-nothing.test.js", "removes its base in `finally`"],
  ["attack/demo-kill-scope.test.js", "removes its base in `finally`"],
  ["attack/demo-scratch-traversal.test.js", "removes its base in `finally`"],
  ["attack/path-with-space.test.js", "removes its base in `finally`"],
  // Reason strings must not spell the call this file greps for — the first
  // version of this entry wrote it out and the guard reported its own file.
  ["attack/failure-as-success.test.js", "removes its base in `finally`, except one inline unbindable temp dir — STILL LEAKS 1"],
  ["attack/a-refusal-names-what-it-wrote.test.js", "removes both directories in `cleanup()`"],
  ["attack/the-front-door-refuses-instead-of-crashing.test.js", "removes both directories in `cleanup()`"],
  ["attack/the-runtime-does-not-land-in-the-users-commits.test.js", "removes both directories in `cleanup()`"],
]);

/** Every .js under test/, relative to test/. */
function testFiles(dir = TEST_DIR, prefix = "") {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) out.push(...testFiles(join(dir, e.name), prefix + e.name + "/"));
    else if (e.name.endsWith(".js")) out.push(prefix + e.name);
  }
  return out;
}

describe("the suite cleans up after itself", () => {
  // Read this before trusting the two tests below it.
  //
  // An independent mutation run gutted `scratch()` — kept the exit handler,
  // removed its body — and BOTH of the structural tests below stayed green
  // while the suite went back to leaking 200 directories. They are source
  // greps: they read text, and text does not notice a broken mechanism.
  //
  // `scratch() removes what it hands out` is the one that caught it, because it
  // spawns a child, takes the paths back, and asks the filesystem. The greps
  // enforce the *discipline*; only that test enforces the *behaviour*. Do not
  // delete it on the grounds that the file is already covered.

  test("no test file calls mkdtempSync without cleaning up or saying why", () => {
    const offenders = [];
    for (const rel of testFiles()) {
      if (ALLOWED.has(rel)) continue;
      const src = readFileSync(join(TEST_DIR, rel), "utf8");
      // Comments are stripped: this file quotes `mkdtempSync` while explaining
      // the defect, and a guard that cannot tell a description of a defect from
      // the defect is "prose is code" pointing the wrong way.
      const code = src.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
      if (!/\bmkdtempSync\s*\(/.test(code)) continue;
      if (/\brmSync\s*\(/.test(code)) continue;   // cleans up its own way
      offenders.push(rel);
    }
    assert.deepEqual(offenders, [],
      `these files create temp directories and never remove them:\n  ${offenders.join("\n  ")}\n` +
      `use \`scratch()\` from test/helpers/scratch.js, or add an entry to ALLOWED saying why not`);
  });

  test("the allow-list has no stale entries", () => {
    // An exemption for a file that no longer exists, or that no longer calls
    // `mkdtempSync`, is an exemption nobody will notice has stopped applying.
    const present = new Set(testFiles());
    const stale = [...ALLOWED.keys()].filter((rel) => {
      if (!present.has(rel)) return true;
      return !/\bmkdtempSync\s*\(/.test(readFileSync(join(TEST_DIR, rel), "utf8"));
    });
    assert.deepEqual(stale, [],
      `these files are exempted but no longer need to be: ${stale.join(", ")}`);
  });

  test("scratch() removes what it hands out", async () => {
    // The mechanism itself, in a child process so its exit hook actually fires.
    const { spawnSync } = await import("node:child_process");
    const { tmpdir } = await import("node:os");
    const script =
      `import { scratch } from ${JSON.stringify(join(TEST_DIR, "helpers", "scratch.js"))};\n` +
      `const a = scratch("stwin-selftest-");\n` +
      `const b = scratch("stwin-selftest-");\n` +
      `process.stdout.write(JSON.stringify([a, b]));\n`;
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" });
    assert.equal(r.status, 0, `harness failure — the probe did not run: ${r.stderr}`);

    const [a, b] = JSON.parse(r.stdout);
    const { existsSync } = await import("node:fs");
    assert.ok(a.startsWith(tmpdir()) || a.includes("stwin-selftest-"), `unexpected path: ${a}`);
    assert.ok(!existsSync(a), `scratch() left ${a} behind after the process exited`);
    assert.ok(!existsSync(b), `scratch() left ${b} behind after the process exited`);
  });
});
