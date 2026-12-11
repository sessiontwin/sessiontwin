/**
 * The build runs no generator that this repository does not contain.
 *
 * THE DEFECT (production blocker P6, 2026-10-28). bin/prepare.js ran
 * `bash ../scripts/build-macos-helper.sh` whenever that file existed BESIDE the
 * checkout. It writes `public/helper/Connect This Mac.command`, the tracked
 * executable that Vite copies into dist/ and a customer downloads and runs on
 * their own Mac. The deploy is built on the founder's Mac, where that generator
 * exists, so the shipped Connect script could be rewritten by code that is in
 * no commit. Nobody could then reproduce, review or roll back what hosted
 * users download. The old guard announced the out-of-tree run, then ran it.
 *
 * HOW THIS GRADES, AND WHY IT SPAWNS. A unit test over a helper function cannot
 * see whether prepare.js still calls the generator, and the defect lives in
 * prepare.js. So each case copies the REAL bin/prepare.js, byte for byte, into a
 * sandbox checkout (a git repository, under a directory whose name contains a
 * space) and runs it with `node`. A stub `npx` stands in for `npx vite build`:
 * it writes a marker and exits 42, so prepare.js stops right after the helper
 * step and before anything heavy.
 *
 * THE OBSERVABLES. A planted generator writes a marker file and rewrites the
 * Connect script. Healthy: no marker, the Connect bytes are the committed ones,
 * stderr says the generator was not run. Broken: the marker exists and the
 * Connect bytes are REWRITTEN.
 *
 * Absence proves nothing unless the process ran, and unless a generator COULD
 * have run in that sandbox. Every case therefore requires the npx marker
 * (prepare.js reached the vite step, so it passed the helper step) and fails
 * as a HARNESS FAILURE without it. The control case shows the same sandbox
 * running a tracked in-repository generator, so the absence in the other cases
 * is not a sandbox that runs nothing.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import {
  mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, existsSync, rmSync, symlinkSync, chmodSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CONNECT_REL = join("public", "helper", "Connect This Mac.command");
const ORIGINAL = "#!/bin/bash\necho 'the committed Connect script'\n";
/* One line, no escapes: the generator writes it with bash `printf %s`. */
const REWRITTEN = "REWRITTEN by a generator, from code in no commit";

/** A generator that leaves evidence that it ran, and rewrites the Connect script. */
function generatorScript(marker) {
  return [
    "#!/bin/bash",
    `printf 'ran from %s\\n' "$0" > ${JSON.stringify(marker)}`,
    `printf '%s' ${JSON.stringify(REWRITTEN)} > ${JSON.stringify(CONNECT_REL)}`,
    "",
  ].join("\n");
}

function git(cwd, ...args) {
  return execFileSync("git", ["-c", "user.name=sandbox", "-c", "user.email=sandbox@example.invalid",
    "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { cwd, encoding: "utf8" });
}

/**
 * parent/
 *   scripts/build-macos-helper.sh      <- the out-of-tree generator (when planted)
 *   the checkout/                      <- ROOT for the copied prepare.js
 *     bin/prepare.js                   <- the real file, copied
 *     public/helper/Connect This Mac.command
 */
function sandbox(t, { outOfTree = false, inRepo = null } = {}) {
  const parent = mkdtempSync(join(tmpdir(), "p6-prepare-"));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const marks = join(parent, "marks");
  const stub = join(parent, "stub bin");
  const checkout = join(parent, "the checkout");
  for (const d of [marks, stub, join(checkout, "bin"), join(checkout, "base44", "shared"),
    join(checkout, "base44", "functions"), join(checkout, "public", "helper")]) mkdirSync(d, { recursive: true });

  copyFileSync(join(ROOT, "bin", "prepare.js"), join(checkout, "bin", "prepare.js"));
  writeFileSync(join(checkout, "base44", "shared", "keep.js"), "export {};\n");
  writeFileSync(join(checkout, CONNECT_REL), ORIGINAL);

  const npxMark = join(marks, "npx-reached");
  writeFileSync(join(stub, "npx"), `#!/bin/bash\nprintf '%s\\n' "$*" > ${JSON.stringify(npxMark)}\nexit 42\n`);
  chmodSync(join(stub, "npx"), 0o755);

  const outMark = join(marks, "out-of-tree-generator-ran");
  if (outOfTree) {
    mkdirSync(join(parent, "scripts"), { recursive: true });
    writeFileSync(join(parent, "scripts", "build-macos-helper.sh"), generatorScript(outMark));
  }
  const inMark = join(marks, "in-repo-generator-ran");
  if (inRepo === "tracked-file" || inRepo === "tracked-then-edited") {
    mkdirSync(join(checkout, "scripts"), { recursive: true });
    writeFileSync(join(checkout, "scripts", "build-macos-helper.sh"), generatorScript(inMark));
  } else if (inRepo === "tracked-symlink-out-of-tree") {
    mkdirSync(join(checkout, "scripts"), { recursive: true });
    symlinkSync(join(parent, "scripts", "build-macos-helper.sh"), join(checkout, "scripts", "build-macos-helper.sh"));
  }

  git(checkout, "init", "-q");
  git(checkout, "add", "-A");
  git(checkout, "commit", "-q", "-m", "sandbox");
  if (inRepo === "tracked-then-edited") {
    writeFileSync(join(checkout, "scripts", "build-macos-helper.sh"), generatorScript(inMark) + "# an edit in no commit\n");
  }
  if (inRepo === "untracked-file") {
    mkdirSync(join(checkout, "scripts"), { recursive: true });
    writeFileSync(join(checkout, "scripts", "build-macos-helper.sh"), generatorScript(inMark));
  }
  return { parent, checkout, stub, npxMark, outMark, inMark };
}

function runPrepare(sb) {
  const r = spawnSync(process.execPath, [join(sb.checkout, "bin", "prepare.js")], {
    cwd: sb.checkout,
    encoding: "utf8",
    timeout: 60_000,
    env: { PATH: `${sb.stub}:${dirname(process.execPath)}:/usr/bin:/bin`, HOME: sb.parent, LANG: "C.UTF-8" },
  });
  const said = `exit=${r.status} signal=${r.signal}\n--- stdout\n${r.stdout}\n--- stderr\n${r.stderr}`;
  /* Rule 5: an empty marks directory is what a run that never started leaves too. */
  assert.ok(existsSync(sb.npxMark),
    `HARNESS FAILURE: prepare.js never reached its \`npx vite build\` step, so nothing below ` +
      `says anything about the helper step.\n${said}`);
  assert.match(readFileSync(sb.npxMark, "utf8"), /^vite build/, `HARNESS FAILURE: the stub npx saw an unexpected call.\n${said}`);
  assert.equal(r.status, 1, `HARNESS FAILURE: prepare.js should die on the stub npx's exit 42.\n${said}`);
  return { ...r, said, connect: readFileSync(join(sb.checkout, CONNECT_REL), "utf8") };
}

test("control: the sandbox runs a TRACKED generator inside the repository", (t) => {
  const sb = sandbox(t, { inRepo: "tracked-file" });
  const r = runPrepare(sb);
  assert.ok(existsSync(sb.inMark),
    `the tracked scripts/build-macos-helper.sh did not run, so this sandbox cannot show a generator ` +
      `running and the cases below prove nothing.\n${r.said}`);
  assert.equal(r.connect, REWRITTEN, r.said);
});

test("a generator BESIDE the checkout is not run, and the committed Connect script ships", (t) => {
  const sb = sandbox(t, { outOfTree: true });
  const r = runPrepare(sb);
  assert.ok(!existsSync(sb.outMark),
    `prepare.js ran ../scripts/build-macos-helper.sh, a file in no commit of this repository.\n${r.said}`);
  assert.equal(r.connect, ORIGINAL,
    `'Connect This Mac.command' was rewritten during the build; what ships is no longer what is committed.\n${r.said}`);
  assert.match(r.stderr, /OUTSIDE this repository/, `the out-of-tree generator was not named.\n${r.said}`);
  assert.match(r.stderr, /NOT run/, `stderr must say the out-of-tree generator was NOT run.\n${r.said}`);
});

test("a tracked symlink in scripts/ that points out of the tree is not run either", (t) => {
  const sb = sandbox(t, { outOfTree: true, inRepo: "tracked-symlink-out-of-tree" });
  const r = runPrepare(sb);
  assert.ok(!existsSync(sb.outMark),
    `prepare.js followed scripts/build-macos-helper.sh -> ../../scripts/... and ran code that is in no commit.\n${r.said}`);
  assert.equal(r.connect, ORIGINAL, r.said);
  assert.match(r.stderr, /NOT run/, r.said);
});

test("an UNTRACKED generator inside the repository is not run", (t) => {
  const sb = sandbox(t, { inRepo: "untracked-file" });
  const r = runPrepare(sb);
  assert.ok(!existsSync(sb.inMark),
    `prepare.js ran an untracked scripts/build-macos-helper.sh; no commit describes it.\n${r.said}`);
  assert.equal(r.connect, ORIGINAL, r.said);
  assert.match(r.stderr, /NOT run/, r.said);
});

test("a tracked generator EDITED since HEAD is not run", (t) => {
  const sb = sandbox(t, { inRepo: "tracked-then-edited" });
  const r = runPrepare(sb);
  assert.ok(!existsSync(sb.inMark),
    `prepare.js ran scripts/build-macos-helper.sh with uncommitted edits; no commit describes what it wrote.\n${r.said}`);
  assert.equal(r.connect, ORIGINAL, r.said);
  assert.match(r.stderr, /NOT run/, r.said);
});
