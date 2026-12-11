/**
 * PRODUCT-CHECK RUNS EVERYTHING BUT THE DESKS — and a red test that is not a
 * desk still turns it red.
 *
 * THE DEFECT (measured 2026-10-07): bin/product-check.js ran
 * `node --test test/*.test.js`, which includes every department grader listed
 * in test/desk-graders.txt. Those are red by design until a mission writes the
 * desk, so `npm run product-check` could never exit 0 — a gate that cannot
 * pass decides nothing: a real regression and an empty desk printed the same ✗.
 *
 * WHAT IS DRIVEN HERE is product-check's own selection, through its
 * `--list-test-selection --root <dir>` seam, against a throwaway tree whose
 * test/ this file controls. The command product-check prints is the command
 * its chain runs, and this file EXECUTES it, so the proof is an exit code, in
 * both directions:
 *
 *   (1) a planted failing non-desk test makes the command exit non-zero;
 *   (2) removing it restores the prior result (exit 0, same selection);
 *   (3) a failing desk grader does not fail it — and the same desk, run, is
 *       red, so (3) is not passing on a desk that happens to be green.
 *
 * And the third state: a suite that imports browser-harness is NOT MEASURED
 * (never run, never passed) only when the harness's launch cannot find a
 * browser binary. A binary that is there runs the suite; a binary that is
 * there and crashes also runs it, so it goes red in its own words.
 *
 * MUTATIONS THAT MUST TURN THIS FILE RED:
 *   · put `node --test test/*.test.js` back in the chain
 *   · ignore desk-graders.txt in selectNodeSuites (desk runs → (3) red)
 *   · drop non-desk files from the selection (planted test unseen → (1) red)
 *   · treat "no browser" as pass (browser suite in `run` → red)
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CHECK = join(ROOT, "bin", "product-check.js");
const checkSrc = readFileSync(CHECK, "utf8");
const HAS_SEAM = checkSrc.includes("--list-test-selection");

/* A child `node --test` inherits NODE_TEST_CONTEXT from this runner and would
 * report to it instead of exiting on its own verdict. */
function childEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  delete env.NODE_TEST_CONTEXT;
  return env;
}

function select(root, env = {}) {
  const out = execFileSync(process.execPath, [CHECK, "--list-test-selection", "--root", root], {
    encoding: "utf8", env: childEnv(env), timeout: 60_000,
  });
  return JSON.parse(out.trim().split("\n").pop());
}

/** Run the exact command product-check would chain, in `root`. */
function runCommand(root, command) {
  const r = spawnSync("/bin/bash", ["-c", command], { cwd: root, env: childEnv(), encoding: "utf8", timeout: 120_000 });
  return r.status;
}

const GREEN = 'import { test } from "node:test";\ntest("green", () => {});\n';
const RED = (why) => `import { test } from "node:test";\ntest("red", () => { throw new Error(${JSON.stringify(why)}); });\n`;

let root;
function freshTree({ playwright } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "pc-select-"));
  writeFileSync(join(dir, "package.json"), '{"type":"module"}\n');
  mkdirSync(join(dir, "test"));
  writeFileSync(join(dir, "test", "a-green.test.js"), GREEN);
  writeFileSync(join(dir, "test", "a-desk.test.js"), RED("the desk is empty, by design"));
  writeFileSync(join(dir, "test", "desk-graders.txt"),
    "# a comment line is not a path\ntest/a-desk.test.js\n");
  if (playwright) {
    mkdirSync(join(dir, "node_modules", "playwright"), { recursive: true });
    writeFileSync(join(dir, "node_modules", "playwright", "package.json"), '{"main":"index.js"}\n');
    writeFileSync(join(dir, "node_modules", "playwright", "index.js"), playwright);
  }
  return dir;
}

describe("product-check's test selection", () => {
  before(() => {
    assert.ok(HAS_SEAM, "bin/product-check.js has no --list-test-selection seam — its test chain cannot be driven, "
      + "and it still runs `node --test test/*.test.js`, desks and all");
    root = freshTree();
  });
  after(() => { if (root) rmSync(root, { recursive: true, force: true }); });

  it("the chain runs the selection's command, not the bare glob", () => {
    assert.ok(HAS_SEAM, "no selection seam");
    const chainLine = checkSrc.split("\n").find((l) => /const chain = `/.test(l));
    assert.ok(chainLine, "product-check.js no longer builds a `chain`");
    assert.doesNotMatch(chainLine, /node --test test\/\*\.test\.js/, "the chain still globs every test file, desks included");
    assert.match(chainLine, /\$\{selection\.command\}/, "the chain does not run the command --list-test-selection prints");
  });

  it("(3) a red desk is excluded, and the selection exits 0 — the desk itself is red", () => {
    assert.ok(HAS_SEAM, "no selection seam");
    const sel = select(root);
    assert.deepEqual(sel.excludedDesks, ["test/a-desk.test.js"]);
    assert.deepEqual(sel.run, ["test/a-green.test.js"]);
    assert.equal(runCommand(root, sel.command), 0, `the selected suites did not pass: ${sel.command}`);
    assert.notEqual(runCommand(root, "node --test test/a-desk.test.js"), 0,
      "the planted desk is not red, so excluding it proves nothing");
  });

  it("(1) a planted red non-desk test turns the command red", () => {
    assert.ok(HAS_SEAM, "no selection seam");
    writeFileSync(join(root, "test", "b-planted.test.js"), RED("a real regression"));
    const sel = select(root);
    assert.ok(sel.run.includes("test/b-planted.test.js"), `the planted test was not selected: ${JSON.stringify(sel.run)}`);
    assert.notEqual(runCommand(root, sel.command), 0, "a red non-desk test did not turn the chain red");
  });

  it("(2) removing it restores the prior result", () => {
    assert.ok(HAS_SEAM, "no selection seam");
    rmSync(join(root, "test", "b-planted.test.js"), { force: true });
    const sel = select(root);
    assert.deepEqual(sel.run, ["test/a-green.test.js"]);
    assert.equal(runCommand(root, sel.command), 0);
  });

  it("an unreadable desk list excludes nothing, so the gate fails closed", () => {
    assert.ok(HAS_SEAM, "no selection seam");
    const dir = freshTree();
    try {
      rmSync(join(dir, "test", "desk-graders.txt"));
      const sel = select(dir);
      assert.equal(sel.deskListRead, false);
      assert.ok(sel.run.includes("test/a-desk.test.js"));
      assert.notEqual(runCommand(dir, sel.command), 0);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("a blank line in the desk list does not exclude the whole suite", () => {
    assert.ok(HAS_SEAM, "no selection seam");
    const dir = freshTree();
    try {
      writeFileSync(join(dir, "test", "desk-graders.txt"), "test/a-desk.test.js\n\n");
      writeFileSync(join(dir, "test", "b-planted.test.js"), RED("a real regression"));
      const sel = select(dir);
      assert.ok(sel.run.includes("test/b-planted.test.js"));
      assert.notEqual(runCommand(dir, sel.command), 0);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("a browser suite is NOT MEASURED only when no browser binary resolves", () => {
  const HARNESS = 'export const x = 1;\n';
  const PHONE = 'import { x } from "./browser-harness.js";\nimport { test } from "node:test";\ntest("phone", () => {});\n';
  function withPhone(playwright) {
    const dir = freshTree({ playwright });
    writeFileSync(join(dir, "test", "browser-harness.js"), HARNESS);
    writeFileSync(join(dir, "test", "c-phone.test.js"), PHONE);
    return dir;
  }

  it("no playwright → NOT MEASURED, named, not run", () => {
    assert.ok(HAS_SEAM, "no selection seam");
    const dir = withPhone(null);
    try {
      const sel = select(dir, { PLAYWRIGHT_BROWSERS_PATH: join(dir, "no-browsers") });
      assert.deepEqual(sel.browserNotMeasured, ["test/c-phone.test.js"]);
      assert.ok(!sel.run.includes("test/c-phone.test.js"), "a suite with no browser was run as if measured");
      assert.match(sel.browserReason, /playwright is not in node_modules/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("a missing executable → NOT MEASURED", () => {
    assert.ok(HAS_SEAM, "no selection seam");
    const dir = withPhone(`module.exports = { chromium: { async launch() {
      throw new Error("browserType.launch: Executable doesn't exist at /nowhere/headless_shell"); } } };\n`);
    try {
      const sel = select(dir);
      assert.deepEqual(sel.browserNotMeasured, ["test/c-phone.test.js"]);
      assert.match(sel.browserReason, /no browser binary/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("a browser that launches → the suite runs", () => {
    assert.ok(HAS_SEAM, "no selection seam");
    const dir = withPhone("module.exports = { chromium: { async launch() { return { async close() {} }; } } };\n");
    try {
      const sel = select(dir);
      assert.deepEqual(sel.browserNotMeasured, []);
      assert.ok(sel.run.includes("test/c-phone.test.js"));
      assert.equal(runCommand(dir, sel.command), 0);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("a binary that is there but crashes is not an absence → the suite runs", () => {
    assert.ok(HAS_SEAM, "no selection seam");
    const dir = withPhone('module.exports = { chromium: { async launch() { throw new Error("Target crashed"); } } };\n');
    try {
      const sel = select(dir);
      assert.deepEqual(sel.browserNotMeasured, []);
      assert.ok(sel.run.includes("test/c-phone.test.js"));
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("against this tree", () => {
  it("every test file is either run, a listed desk, or a named browser suite — none vanishes", () => {
    assert.ok(HAS_SEAM, "no selection seam");
    const sel = select(ROOT);
    const desks = readFileSync(join(ROOT, "test", "desk-graders.txt"), "utf8").split("\n")
      .filter((l) => l && !l.startsWith("#"));
    assert.deepEqual([...sel.excludedDesks].sort(), [...desks].sort(), "the excluded set is not exactly desk-graders.txt");
    const ls = execFileSync("/bin/bash", ["-c", "ls test/*.test.js"], { cwd: ROOT, encoding: "utf8" }).trim().split("\n");
    assert.deepEqual([...sel.run, ...sel.excludedDesks, ...sel.browserNotMeasured].sort(), [...ls].sort());
    for (const d of desks) assert.ok(!sel.run.includes(d), `desk ${d} is in the run`);
  });
});
