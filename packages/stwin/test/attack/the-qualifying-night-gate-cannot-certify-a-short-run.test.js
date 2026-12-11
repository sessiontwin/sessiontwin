// The B3 gate cannot certify a run that did not earn it.
//
// `scripts/qualifying-night.sh` is the harness that decides whether a night counts
// as a PRODUCT B3 *qualifying night*: ≥4 hours wall-clock unattended on a real
// repository, under a contract not satisfiable by an empty diff, ending in contract
// PASS or an honest quarantine. It is the only machine-checked gate the company has
// for its single most important unshipped claim, which makes a bug in it worse than
// a bug in the runtime: the runtime failing is visible, the gate lying is not.
//
// v1 of that harness computed
//
//     meets_min_wall: wallMs >= minWallSec
//
// with `wallMs` in milliseconds and `minWallSec` in seconds (14400). The comparison
// therefore passed for any run longer than **14.4 seconds** against a **4 hour**
// floor — three orders of magnitude off, in the direction that manufactures
// evidence rather than withholding it. A ten-minute run on the throwaway
// calc.py/slugify.py scaffold would have been written to
// `qualifying-night-evidence.json` as `qualifying: true`, and that file is what the
// public writeup was going to cite. Found 2026-08-09 by running the evidence writer
// against a synthetic 3-minute run and reading the output instead of the code.
//
// The unit mismatch is invisible on inspection — both operands are numbers, both
// names end in a time word — so it is pinned by behavior at the boundary rather
// than by reading the expression. Three points bracket it: just under the floor
// (must fail), just over (must pass), and the old bug's sweet spot at ~3 minutes,
// which v1 accepted and v2 must reject.
//
// The test drives the evidence writer the way the shell does — env vars in, JSON
// out — rather than reimplementing its arithmetic, so it fails if the units drift
// again in either direction. It skips when the script is absent, because stwin
// publishes standalone and the harness lives one level up in the monorepo.

import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, existsSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

// Every temp dir this file makes, removed when the file finishes. The suite has a
// test asserting it cleans up after itself, and leaving scratch dirs behind fails it.
const scratch = [];
after(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true });
});

const SCRIPT = fileURLToPath(
  new URL("../../../scripts/qualifying-night.sh", import.meta.url),
);

/** Lift the evidence-writing node program out of the shell script verbatim. */
function extractEvidenceProgram() {
  const sh = readFileSync(SCRIPT, "utf8");
  const start = sh.indexOf("import { readFileSync, writeFileSync, existsSync }");
  const endMark = "console.log(JSON.stringify(payload, null, 2));";
  const end = sh.indexOf(endMark);
  assert.ok(start !== -1 && end !== -1,
    "qualifying-night.sh no longer contains the evidence writer in the expected shape — " +
    "update this test rather than deleting it: the gate still needs pinning.");
  // The program is embedded in a double-quoted heredoc-ish string; the shell escapes
  // \n and backticks on the way in. Undo exactly those two.
  return sh.slice(start, end + endMark.length)
    .replace(/\\\\n/g, "\\n")
    .replace(/\\`/g, "`");
}

/** Run the evidence writer for a run that started `wallMs` ago; return the JSON. */
function evidenceFor({ wallMs, realRepo = null, minWallSec = 14400, exit = 0 }) {
  const dir = mkdtempSync(join(tmpdir(), "qn-gate-"));
  scratch.push(dir);
  const prog = join(dir, "ev.mjs");
  const out = join(dir, "ev.json");
  writeFileSync(prog, extractEvidenceProgram());
  execFileSync(process.execPath, [prog], {
    env: {
      ...process.env,
      QN_WORK: dir,
      QN_EVIDENCE: out,
      QN_PHASE: "finished",
      QN_EXIT: String(exit),
      QN_MIN_WALL: String(minWallSec),
      QN_STARTED: new Date(Date.now() - wallMs).toISOString(),
      QN_STWIN: "/nonexistent",
      QN_REAL_REPO: realRepo ?? "",
      QN_GOAL: realRepo ? "a real goal" : "",
      QN_DONE_WHEN: realRepo ? "a real contract" : "",
    },
    stdio: "pipe",
  });
  return JSON.parse(readFileSync(out, "utf8"));
}

describe("the qualifying-night gate cannot certify a run that did not earn it", () => {
  const missing = !existsSync(SCRIPT);

  test("a 3-minute run does not meet a 4-hour floor (the v1 unit bug)", { skip: missing }, () => {
    const ev = evidenceFor({ wallMs: 3 * 60_000, realRepo: "/tmp/real" });
    assert.equal(ev.meets_min_wall, false,
      "3 minutes was reported as meeting a 4-hour floor — the milliseconds-vs-seconds " +
      "comparison is back");
    assert.equal(ev.qualifying, false);
    assert.ok(
      ev.disqualified_because.some((r) => r.startsWith("wall_clock_under_min")),
      "a short run must say so by name, not merely report qualifying:false",
    );
  });

  test("just under the floor fails, just over it passes", { skip: missing }, () => {
    const under = evidenceFor({ wallMs: 4 * 3600_000 - 60_000, realRepo: "/tmp/real" });
    const over = evidenceFor({ wallMs: 4 * 3600_000 + 60_000, realRepo: "/tmp/real" });
    assert.equal(under.meets_min_wall, false, "3h59m must not clear a 4h floor");
    assert.equal(over.meets_min_wall, true, "4h01m must clear a 4h floor");
  });

  test("the floor is compared in one unit, whatever the floor is", { skip: missing }, () => {
    // A different MIN_WALL must move the boundary by the same factor. If the units
    // ever diverge again this is the assertion that catches it for non-default gates.
    const ev = evidenceFor({ wallMs: 90 * 60_000, minWallSec: 3600, realRepo: "/tmp/real" });
    assert.equal(ev.meets_min_wall, true, "90 minutes must clear a 1-hour floor");
    assert.equal(ev.min_wall_ms, 3600_000);
  });

  test("the synthetic scaffold can never qualify, however long it ran", { skip: missing }, () => {
    const ev = evidenceFor({ wallMs: 9 * 3600_000, realRepo: null });
    assert.equal(ev.meets_min_wall, true, "9h does clear the wall floor");
    assert.equal(ev.qualifying, false,
      "B3 requires a real repository — the throwaway scaffold must never qualify");
    assert.ok(
      ev.disqualified_because.some((r) => r.startsWith("synthetic_scaffold")),
      "the scaffold disqualification must be named explicitly",
    );
  });

  test("a nonzero supervisor exit disqualifies even a long real run", { skip: missing }, () => {
    const ev = evidenceFor({ wallMs: 9 * 3600_000, realRepo: "/tmp/real", exit: 3 });
    assert.equal(ev.qualifying, false, "abandon/crash does not count as qualifying");
    assert.ok(ev.disqualified_because.some((r) => r.startsWith("nonzero_exit")));
  });

  test("every disqualification is stated, not left to be inferred", { skip: missing }, () => {
    const ev = evidenceFor({ wallMs: 60_000, realRepo: null, exit: 1 });
    assert.equal(ev.qualifying, false);
    // scaffold + short wall + no terminal phase + nonzero exit
    assert.equal(ev.disqualified_because.length, 4,
      `expected all four reasons named, got: ${JSON.stringify(ev.disqualified_because)}`);
  });
});
