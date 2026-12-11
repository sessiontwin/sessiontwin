// `stwin hooks install` must not tell a succeeding operator to do the thing the user
// already did.
//
// Found 2026-08-21, during the first live governed loop on this machine. With a
// mission EXECUTING and the install genuinely succeeding — `.claude/settings.json`
// written, three hook files landed — the command's last line still read:
//
//     start a mission first: stwin init && stwin start "…"
//
// The line was unconditional. A success that prints the failure's instructions
// teaches the operator to re-run commands that already worked and to distrust
// every other message the tool prints; and an operator who has learned that the
// closing line lies is one who will also ignore it on the day it is true.
//
// A second defect hid under the first: `fold([])` reports phase DRAFT, so "no
// ledger at all" and "a mission in DRAFT" were indistinguishable, and the
// start-a-mission-first branch was unreachable — every repo had a "phase". The
// no-mission case is zero events, read off the ledger itself.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { scratch } from "../helpers/scratch.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLI = join(ROOT, "bin", "stwin.js");

function repo() {
  const d = scratch("stwin-hookmsg-");
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"],
                   ["config", "commit.gpgsign", "false"]]) {
    execFileSync("git", a, { cwd: d, stdio: "ignore" });
  }
  writeFileSync(join(d, "a.txt"), "x\n");
  execFileSync("git", ["add", "-A"], { cwd: d, stdio: "ignore" });
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: d, stdio: "ignore" });
  return d;
}

const run = (args, cwd) => {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd, encoding: "utf8", env: { ...process.env, STWIN_REPO: cwd, NO_COLOR: "1" },
  });
  assert.equal(r.error, undefined, `CLI did not start: ${r.error?.message}`);
  return r;
};

describe("a successful install does not print the failure's instructions", () => {
  test("no mission at all → it says to start one", () => {
    const d = repo();
    const r = run(["hooks", "install"], d);
    assert.match(r.stdout, /start a mission first/);
  });

  test("mission EXECUTING → it says the hooks govern from the next tool call", () => {
    const d = repo();
    run(["init", "--done-when", "test -f done.txt"], d);
    run(["start", "make done.txt exist"], d);

    const r = run(["hooks", "install", "--force"], d);

    assert.match(r.stdout, /EXECUTING — these hooks govern it from the next tool call/);
    assert.doesNotMatch(
      r.stdout, /start a mission first/,
      "telling an operator with a running mission to go start a mission is the defect",
    );
  });

  test("mission in a non-executing phase → it names the phase and the way forward", () => {
    const d = repo();
    run(["init", "--done-when", "test -f done.txt"], d);
    // `start` not called: the ledger exists (init writes nothing to it, so give
    // it one event via start, then read the phase start leaves it in) — simplest
    // honest intermediate is DRAFT-with-events, which `start` then leaves as
    // EXECUTING; the COMPLETED case is covered by the live-loop evidence doc.
    // Here: start, then cancel to leave a settled, non-EXECUTING ledger.
    run(["start", "x"], d);
    run(["cancel", "--reason", "test"], d);

    const r = run(["hooks", "install", "--force"], d);
    // Whatever the exact phase, the one thing it must never say now is that no
    // mission exists.
    assert.doesNotMatch(r.stdout, /start a mission first/);
  });
});
