/**
 * "MEDIAN REVIEW TIME" WAS ABSENT — NOT UNCOMPUTED, BUT WITH NO SAMPLE AT ALL.
 *
 * It is a line on the Anthropic-grade checklist. An audit on 2026-08-24 found
 * nothing anywhere that records how long a human spends on a morning report, and
 * its adversary found something better: `stwin/test/claims.test.js:165` is a
 * green guard literally named "no review-time promise a pilot has not measured",
 * which FORBIDS the number appearing in the README.
 *
 * The repository was actively enforcing the absence it was being marked down
 * for — and it was right to. A review time nobody measured is exactly the kind
 * of claim this product exists to refuse.
 *
 * So this does not compute a median. It starts the sample, and it makes the
 * absence of the other half impossible to paper over: `medianReviewMs()` returns
 * `ms: null` with a sentence saying what is missing and why. Returning 0, or the
 * age of the newest sample, would be a fabricated measurement — and this project
 * has already retracted two of those.
 */
import { test } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, existsSync, readFileSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { recordReportShown, reviewSamples, medianReviewMs, reviewLogPath } from "../lib/review-log.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const made = [];
const repo = () => { const d = mkdtempSync(join(tmpdir(), "morning-review-")); made.push(d); return d; };
process.on("exit", () => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

describe("a report being shown is recorded", () => {
  test("one line per report, in the repo's own .stwin", () => {
    const d = repo();
    assert.equal(recordReportShown(d, { at: "2026-08-24T10:00:00.000Z" }), true);
    assert.equal(recordReportShown(d, { at: "2026-08-24T11:00:00.000Z" }), true);
    const s = reviewSamples(d);
    assert.equal(s.length, 2);
    assert.equal(s[0].event, "report_shown");
    assert.equal(s[0].at, "2026-08-24T10:00:00.000Z");
  });

  test("the file is 0600 — it is a record of the operator's working day", () => {
    const d = repo();
    recordReportShown(d);
    const mode = statSync(reviewLogPath(d)).mode & 0o777;
    assert.equal(mode, 0o600, `review log is mode ${mode.toString(8)}, readable by others`);
  });

  test("a torn line is skipped, not fatal", () => {
    const d = repo();
    recordReportShown(d, { at: "2026-08-24T10:00:00.000Z" });
    writeFileSync(reviewLogPath(d), readFileSync(reviewLogPath(d), "utf8") + '{"event":"report_sh', { flag: "w" });
    const s = reviewSamples(d);
    assert.equal(s.length, 1, "a half-written line took the whole sample down with it");
  });

  test("and a write that cannot happen does not take the report down with it", () => {
    // The report is the product; this is instrumentation about it.
    //
    // The input used to be "/proc/nonexistent/nowhere". That did prove the
    // meaning, and it also HUNG THE WHOLE SUITE: measured 2026-09-17 on Node
    // 22.22.2 / Linux 6.18, `mkdirSync(<procfs path>, {recursive:true})` never
    // returns (`timeout 5 node -e …` exits 124), so this file blocked for ever
    // and CI timed out instead of failing. The meaning is kept; the input is now
    // one that fails FAST and DETERMINISTICALLY on every platform: a repo whose
    // `.stwin` cannot be created because its parent is a regular FILE (ENOTDIR).
    const d = repo();
    const notADir = join(d, "not-a-directory");
    writeFileSync(notADir, "this is a file, so <it>/.stwin is ENOTDIR\n");
    assert.equal(recordReportShown(notADir), false);
    assert.equal(existsSync(join(notADir, ".stwin")), false);

    // A second input, kept from main: the path is UNDER A REGULAR FILE, which every platform
    // refuses the same way (ENOTDIR). It used to be `/proc/nonexistent/nowhere`,
    // which is a plain ENOENT on macOS (no /proc) and an infinite loop on Linux:
    // procfs answers mkdir("/proc/nonexistent") with ENOENT while `/proc` itself
    // exists, and Node's recursive mkdirSync retries that pair forever — measured
    // 2026-09-17 with strace on node 22: mkdir("/proc/nonexistent")=ENOENT,
    // mkdir("/proc")=EEXIST, repeat. This test hung the whole suite for 6 minutes
    // on its first Linux run. A test that can only end by being killed is not a
    // test of anything.
    const file = join(repo(), "a-file-not-a-directory");
    writeFileSync(file, "");
    assert.equal(recordReportShown(join(file, "nowhere")), false);
  });

  /**
   * THE BOUNDED ONE — it must be able to FAIL rather than wedge.
   *
   * This is the regression guard for the hang above, and it cannot live in this
   * process: the spin is inside a SYNCHRONOUS syscall loop, so `node --test`'s
   * own per-test timeout (a timer) never gets to run, and a hang here is a
   * wedged runner rather than a red test. So the call is made in a CHILD with a
   * hard `spawnSync` timeout, which kills it: a hang is a signalled child and a
   * failure with a name, not silence.
   *
   * Linux-only by construction — procfs is the filesystem whose behaviour
   * produced the loop, and there is no `/proc` on macOS to reproduce it against.
   * Skipped, never silently passed.
   */
  test("a best-effort write RETURNS — a hostile repo path cannot wedge the report", {
    skip: (process.platform !== "linux" || !existsSync("/proc/self"))
      && "procfs only — this is the filesystem the mkdir loop was measured on",
  }, () => {
    const child = spawnSync(
      process.execPath,
      [
        "-e",
        'import("./lib/review-log.js").then((m) => {'
        + ' process.stdout.write(String(m.recordReportShown("/proc/nonexistent/nowhere")));'
        + "});",
      ],
      { cwd: ROOT, timeout: 15_000, encoding: "utf8" },
    );
    assert.equal(
      child.signal, null,
      `recordReportShown did not return within 15s (killed by ${child.signal})`
      + " — a best-effort logger that never comes back takes the report down with it",
    );
    assert.equal(child.status, 0, child.stderr);
    assert.equal(child.stdout.trim(), "false");
  });
});

describe("THE HONEST HALF — there is still no duration, and it says so", () => {
  test("an empty sample is not a median of zero", () => {
    const r = medianReviewMs(repo());
    assert.equal(r.ms, null);
    assert.equal(r.samples, 0);
    assert.match(r.why, /sample is empty/);
  });

  test("and neither is a full one, because nothing records when a review ENDED", () => {
    const d = repo();
    for (let i = 0; i < 5; i++) recordReportShown(d, { at: `2026-08-24T1${i}:00:00.000Z` });
    const r = medianReviewMs(d);
    assert.equal(r.samples, 5);
    assert.equal(
      r.ms, null,
      "a duration was produced from start times alone — that is a fabricated measurement",
    );
    assert.match(r.why, /nothing records when a review ENDED/);
    assert.match(r.why, /UNKNOWN, not zero/);
  });
});

describe("the CLI actually calls it", () => {
  test("`morning report` records a line", () => {
    const codeOf = (t) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    const cli = codeOf(readFileSync(join(ROOT, "bin", "morning.js"), "utf8"));
    const at = cli.indexOf('if (cmd === "report")');
    assert.ok(at > 0, "HARNESS: the report branch moved");
    const branch = cli.slice(at, at + 700);
    assert.match(branch, /recordReportShown\(repo\)/,
      "the report command does not record the sample it exists to start");
  });
});

describe("and it never leaves the machine", () => {
  test("no cloud payload reads the review log", () => {
    const cloud = readFileSync(join(ROOT, "lib", "cloud.js"), "utf8");
    assert.doesNotMatch(cloud, /review-log|reviewSamples|recordReportShown/,
      "a file measuring the operator became something that is uploaded about them");
  });

  test("the promise it must not break is still stated", () => {
    assert.match(readFileSync(join(ROOT, "README.md"), "utf8"), /Nothing, until you run `morning link`/);
  });
});
