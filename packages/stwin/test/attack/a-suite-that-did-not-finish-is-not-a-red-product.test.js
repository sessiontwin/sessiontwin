/**
 * P4 CALLED A GREEN PRODUCT BROKEN, WITH NO EVIDENCE, AND WAS BELIEVED.
 *
 * `product-check` runs the suite itself and compares the count to the README.
 * It read the exit code and said: "the suite is not green (exit 1) — a count is
 * meaningless."
 *
 * On 2026-08-25 that was false. The run had been killed partway: 6045 lines of
 * TAP, last line `ok 157`, no `# tests` summary, and not one `not ok` in the
 * whole file. The gate's excerpt printer — which exists precisely so a CI log
 * names the failing tests rather than just asserting redness — printed nothing,
 * because there was nothing to name. So the operator got a bare verdict about a
 * product that was green: 2165/2165, exit 0, measured alone minutes later.
 *
 * WHY THE EXIT CODE IS THE WRONG AUTHORITY. A killed runner and a failing
 * runner both exit non-zero. Only one of them measured anything. `node --test`
 * prints `# tests N` whenever it reaches the end, whatever the verdict — so the
 * SUMMARY LINE distinguishes them and the exit code cannot.
 *
 * THE RUNTIME THIS GATE TESTS ALREADY KNOWS THIS. Its verdict vocabulary is
 * PASS, FAIL, INCONCLUSIVE and ABANDONED, four answers and not two, and it
 * refuses to fold "I could not measure" into "it failed". A gate gets no
 * exemption from the rule of the product it certifies.
 *
 * AND THE TRUNCATION IS THE ORDINARY CASE HERE, not an exotic one. A repo
 * in iCloud Drive can see `fileproviderd` sustain ~60% CPU and load near 30
 * during a suite run. A gate that reports that as a red product sends whoever
 * reads it hunting a defect that does not exist — which costs exactly the thing
 * an unattended night is supposed to save.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const LIB = join(ROOT, "test", "lib", "suite-outcome.sh");
const made = [];

/** Drive the real shell function, on a real file. Not a re-implementation. */
function outcome(tap, code) {
  const dir = mkdtempSync(join(tmpdir(), "stwin-outcome-"));
  made.push(dir);
  const f = join(dir, "tap.txt");
  writeFileSync(f, tap);
  return execFileSync("bash", ["-c", `source '${LIB}'; suite_outcome '${f}' ${code}`], { encoding: "utf8" }).trim();
}

function note(tap) {
  const dir = mkdtempSync(join(tmpdir(), "stwin-note-"));
  made.push(dir);
  const f = join(dir, "tap.txt");
  writeFileSync(f, tap);
  return execFileSync("bash", ["-c", `source '${LIB}'; suite_truncation_note '${f}'`], { encoding: "utf8" }).trim();
}

const GREEN = "ok 1 - fine\n# tests 10\n# pass 10\n# fail 0\n";
const RED = "not ok 3 - a real failure\n# tests 10\n# pass 9\n# fail 1\n";
/** The shape that caused this: many passes, no failures, no summary. */
const TRUNCATED = `${"ok 1 - a thing\n".repeat(50)}ok 157 - the tarball ships the scripts its own refusals name\n`;

describe("THE DEFECT — a killed runner is not a failing one", () => {
  test("a truncated run is 'unfinished', not 'red'", () => {
    assert.equal(outcome(TRUNCATED, 1), "unfinished");
  });

  test("and it stays unfinished even though nothing in it failed", () => {
    // The trap: zero `not ok` lines reads as "all good" to a naive scan and as
    // "not green" to an exit-code scan. Both are wrong about the same file.
    assert.ok(!/not ok/.test(TRUNCATED));
    assert.equal(outcome(TRUNCATED, 1), "unfinished");
  });

  test("a run that finished and failed is still red", () => {
    assert.equal(outcome(RED, 1), "red", "the real failure mode must not be softened into 'unfinished'");
  });

  test("a run that finished and passed is green", () => {
    assert.equal(outcome(GREEN, 0), "green");
  });

  test("a summary present with a non-zero exit is red, not unfinished", () => {
    // `# tests` printed AND exit 1 means the runner reached the end and judged.
    assert.equal(outcome(RED, 1), "red");
  });

  test("an empty file is unfinished, not green", () => {
    assert.equal(outcome("", 1), "unfinished");
    assert.equal(outcome("", 0), "unfinished", "exit 0 with no output is the absence of a measurement");
  });
});

describe("the refusal carries a reading, not an assertion", () => {
  test("it says how far the run got and where it stopped", () => {
    const n = note(TRUNCATED);
    assert.match(n, /did not finish/);
    assert.match(n, /51 lines/, `the line count is the evidence — got: ${n}`);
    assert.match(n, /51 top-level tests reached/);
    assert.match(n, /last line: ok 157 - the tarball ships/);
  });
});

describe("and P4 actually consults it before saying 'not green'", () => {
  const src = readFileSync(join(ROOT, "test", "product-check.sh"), "utf8");

  test("product-check sources the vocabulary", () => {
    assert.match(src, /source "\$ROOT\/test\/lib\/suite-outcome\.sh"/);
  });

  test("the unfinished branch comes BEFORE the not-green verdict", () => {
    const unfinishedAt = src.indexOf('suite_outcome "$SCRATCH/p4-suite.txt"');
    const notGreenAt = src.indexOf("the suite is not green");
    assert.ok(unfinishedAt > 0, "P4 never asks what the outcome was");
    assert.ok(notGreenAt > unfinishedAt, "a truncated run still reaches the not-green verdict first");
  });
});

describe("and the line that says WHICH participant graded P3 is readable", () => {
  /* Not cosmetic. This is the line that tells a reader whether P3 was graded by
   * a live model or by a stand-in written by the runtime's own author — the
   * single fact that decides how much a green P3 is worth. It printed the bytes
   * `\033[32m` literally, because `say` is `printf '%s\n'` and does not
   * interpret escapes, while ok()/no() carry theirs in the FORMAT string.
   *
   * This project has already paid for this exact confusion once: an
   * ANSI-coloured `error:` made a sweep report "7 of 8 edge functions
   * type-check" when all eight were failing. A guard, not a patched line. */
  const src = readFileSync(join(ROOT, "test", "product-check.sh"), "utf8");

  test("no say() call carries an escape sequence it cannot render", () => {
    const bad = src.split("\n").filter((l) => /(^|\s)say\s+"/.test(l) && /\\033/.test(l));
    assert.deepEqual(bad, [], `say uses %s, so these print raw bytes:\n${bad.join("\n")}`);
  });

  test("say really is the non-interpreting one — the premise, not an assumption", () => {
    assert.match(src, /say\(\)\s*\{\s*printf '%s\\n'/, "say changed shape; this guard is now measuring nothing");
  });
});

process.on("exit", () => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});
